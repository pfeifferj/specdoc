const { fail, digest } = require('./review-store')
const { assertNoCredentials } = require('./sensitive-content')
const { normalizeFinding } = require('./generated-findings')

const MAX_BODY = 8000
const revisionKind = 'revision-request'
const projectBound = thread => !!thread.amendment || thread.kind === revisionKind
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
const publicPermission = value => value == null || ['freely', 'editable', 'locked'].includes(value)
const noteIdOf = value => {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw fail(400, 'Invalid note ID.')
  return value
}
const idOf = (value, label) => {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) throw fail(400, `Invalid ${label}.`)
  return value
}

function actorOf (actor) {
  const login = actor?.login || actor?.username
  if (actor?.provider !== 'github' || typeof actor.subject !== 'string' || !/^[1-9]\d{0,19}$/.test(actor.subject) ||
      typeof login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(login)) {
    throw fail(401, 'A current GitHub identity from the editor is required.')
  }
  return { provider: 'github', subject: actor.subject, login,
    ...(Number.isSafeInteger(actor.authenticatedAt) ? { authenticatedAt: actor.authenticatedAt } : {}) }
}

function actionInput (action, input) {
  if (!['thread', 'reply', 'resolve', 'reopen'].includes(action)) throw fail(400, 'Unknown review action.')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'Invalid review payload.')
  const allowed = action === 'thread' ? ['body', 'requestId', 'kind'] : action === 'reply'
    ? ['threadId', 'version', 'body', 'requestId'] : ['threadId', 'version', 'requestId', ...(action === 'resolve' ? ['recover'] : [])]
  if (Object.keys(input).some(key => !allowed.includes(key))) throw fail(400, 'Unknown review payload field.')
  if (typeof input.requestId !== 'string' || !/^[\w-]{16,128}$/.test(input.requestId)) throw fail(400, 'A request ID of 16 to 128 letters, digits, underscores or hyphens is required.')
  const payload = { requestId: input.requestId }
  if (Object.hasOwn(input, 'kind')) {
    if (input.kind !== revisionKind) throw fail(400, 'Unknown discussion kind.')
    payload.kind = input.kind
  }
  if (input.recover != null) {
    if (input.recover !== true) throw fail(400, 'Recovery must be explicitly requested.')
    payload.recover = true
  }
  if (action === 'thread' || action === 'reply') {
    if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > MAX_BODY || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.body)) {
      throw fail(400, `Write a discussion message of 1 to ${MAX_BODY} characters.`)
    }
    payload.body = input.body.trim()
    try { assertNoCredentials(payload.body) } catch (error) {
      if (error.code !== 'SENSITIVE_CONTENT') throw error
      throw fail(422, error.message, 'review-sensitive-content')
    }
  }
  if (action !== 'thread') {
    payload.threadId = idOf(input.threadId, 'thread ID')
    if (!Number.isSafeInteger(input.version) || input.version < 1 || input.version >= 2147483647) throw fail(400, 'A current discussion version is required.')
    payload.version = input.version
  }
  return { payload, requestHash: digest(JSON.stringify(stable({ action, payload: input }))) }
}

function pageOptions (options = {}) {
  const out = {}
  if (options.visibleThreads != null) {
    if (typeof options.visibleThreads !== 'string') throw fail(400, 'Invalid visible thread IDs.')
    const ids = options.visibleThreads.split(',')
    if (ids.length > 100) throw fail(400, 'Too many visible thread IDs.')
    out.visibleThreads = [...new Set(ids.map(id => idOf(id, 'visible thread ID')))]
  }
  for (const field of ['after', 'activityAfter', 'threadId', 'messageAfter']) if (options[field] != null && options[field] !== '') out[field] = idOf(options[field], field)
  if (out.messageAfter && !out.threadId) throw fail(400, 'Message pagination requires a thread ID.')
  if (out.after && out.threadId) throw fail(400, 'Select a thread or a thread page, not both.')
  for (const [field, fallback, max] of [['limit', 20, 20], ['messageLimit', 20, 20], ['activityLimit', 50, 50]]) {
    const value = options[field] == null ? fallback : options[field]
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw fail(400, `Invalid ${field}.`)
    out[field] = value
  }
  return out
}

function sourceDTO (source) {
  return { id: source.id, title: String(source.title || '').slice(0, 500), namespace: source.namespace,
    owner: { subject: source.ownerSubject || null, login: String(source.ownerLogin || source.authorLogin || '').slice(0, 39) },
    contentHash: source.contentHash || (typeof source.content === 'string' ? digest(source.content) : null) }
}

function createReviewService ({ store, loadSource, authorize, prepareAuthorize = async () => undefined,
  authorizeAutomation = async () => false, prepareAutomation = async () => undefined,
  notify = async () => {}, onNotificationError = () => {} }) {
  if (!store || typeof loadSource !== 'function' || typeof authorize !== 'function') throw new Error('Review storage, a fresh source loader and authorization are required')
  async function source (noteId, db, lock = false) {
    const current = await loadSource(noteId, db, { lock })
    if (!current || current.id !== noteId || !publicPermission(current.permission) || current.hidden === true) throw fail(404, 'Unknown spec.')
    if (typeof current.namespace !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(current.namespace)) throw fail(404, 'Unknown spec.')
    return current
  }

  async function act (noteId, who, action, input) {
    noteIdOf(noteId)
    const actor = actorOf(who)
    const { payload, requestHash } = actionInput(action, input)
    await store.admit(actor)
    const authorization = await prepareAuthorize({ actor, action, noteId, payload })
    let current
    let sources = []
    const result = await store.mutate({ noteId, actor, action, payload, requestHash,
      validate: async (db, thread, { replayed = false } = {}) => {
        current = await source(noteId, db, true)
        sources = []
        for (const association of thread?.associations || [{ noteId }]) {
          let item
          try { item = association.noteId === noteId ? current : await source(association.noteId, db, true) } catch (error) {
            if (![403, 404].includes(error.status)) throw error
            if (!payload.recover || !association.namespace) {
              throw fail(409, 'A shared discussion includes an unavailable source.', 'review-context-restricted')
            }
            item = { id: association.noteId, namespace: association.namespace, unavailable: true }
          }
          if (payload.recover && association.noteId !== noteId && association.namespace && item.namespace !== association.namespace) {
            item = { id: association.noteId, namespace: association.namespace, unavailable: true }
          }
          if (thread && projectBound(thread) && association.namespace !== current.namespace) {
            if (!payload.recover) throw fail(409, 'The amendment belongs to a previous project for this spec.', 'review-context-restricted')
            item = { id: association.noteId, namespace: current.namespace, unavailable: true }
          }
          sources.push(item)
        }
        for (const item of sources) {
          if (item.namespace !== current.namespace) throw fail(409, 'A shared discussion includes an unavailable source.', 'review-context-restricted')
          if (!await authorize({ actor, action, source: item,
            sources, thread, db, authorization, payload, replayed, recovery: !!payload.recover })) {
            throw fail(403, 'You cannot perform this discussion action.')
          }
        }
        return { namespace: current.namespace, ...(payload.kind === revisionKind ? { baseSourceHash: sourceDTO(current).contentHash } : {}) }
      } })
    if (!result.replayed) {
      try { await notify({ ...result, actor, body: payload.body || null, source: sourceDTO(current),
        sources: sources.filter(item => !item.unavailable).map(sourceDTO) }) } catch (error) {
        try { onNotificationError(error) } catch (_) {}
      }
    }
    return result
  }

  async function read (noteId, options = {}) {
    noteIdOf(noteId)
    const parsed = pageOptions(options)
    let current
    const result = await store.read(noteId, parsed, async db => { current = await source(noteId, db) })
    current = await source(noteId)
    return { ...await visible(result, current), source: sourceDTO(current) }
  }

  async function visible (result, current, contextOnly = false) {
    const sources = new Map([[current.id, current]])
    const accessible = async id => {
      if (!sources.has(id)) {
        try { sources.set(id, await source(id)) } catch (error) {
          if (![403, 404].includes(error.status)) throw error
          sources.set(id, null)
        }
      }
      return sources.get(id)
    }
    const threads = []
    const visibility = []
    for (const thread of result.threads) {
      const associated = []
      for (const item of thread.associations || [{ noteId: current.id }]) associated.push(await accessible(item.noteId))
      const restricted = associated.some(item => !item || item.namespace !== current.namespace) ||
        (projectBound(thread) && thread.associations.some(a => a.namespace !== current.namespace))
      visibility.push([thread.id, thread.version, thread.resolved, restricted])
      if (restricted) {
        if (contextOnly) continue
        threads.push({ id: thread.id, version: thread.version, resolved: thread.resolved, restricted: true,
          messages: [], associations: [], evidence: [], occurrenceKinds: [], nextMessageCursor: null })
      } else {
        const evidence = thread.evidence || []
        threads.push({ ...thread, restricted: false,
          associations: associated.map(item => ({ noteId: item.id, title: sourceDTO(item).title, namespace: item.namespace,
            contentHash: sourceDTO(item).contentHash })),
          evidence: evidence.map(({ body, ...item }) => ({ ...item, title: sourceDTO(sources.get(item.noteId)).title })),
          evidenceStale: evidence.some(item => sourceDTO(sources.get(item.noteId)).contentHash !== item.contentHash) })
      }
    }
    const activity = []
    for (const { associatedNoteIds = [current.id], amendmentNamespace, ...event } of result.activity || []) {
      if (amendmentNamespace && amendmentNamespace !== current.namespace) continue
      let allowed = true
      for (const id of associatedNoteIds) {
        const item = await accessible(id)
        if (!item || item.namespace !== current.namespace) allowed = false
      }
      if (allowed) activity.push(event)
    }
    const restricted = new Set(result.visibleThreads || [])
    const visibleThreadStates = []
    for (const check of result.visibilityChecks || []) {
      let allowed = true
      for (const association of check.associations) {
        const item = await accessible(association.noteId)
        if (!item || item.namespace !== current.namespace || (projectBound(check) && association.namespace !== current.namespace)) allowed = false
      }
      if (allowed) restricted.delete(check.id)
      visibleThreadStates.push({ id: check.id, version: check.version, resolved: check.resolved, restricted: !allowed,
        ...(allowed && check.amendment ? { amendment: check.amendment } : {}),
        ...(allowed && check.kind ? { kind: check.kind, disposition: check.disposition } : {}) })
    }
    for (const thread of threads) if (thread.restricted) restricted.add(thread.id)
    const { visibleThreads, visibilityChecks, ...data } = result
    return { ...data, threads, ...(result.activity ? { activity } : {}),
      ...(contextOnly ? { fingerprint: digest(JSON.stringify([result.fingerprint, visibility])) }
        : { restrictedThreadIds: [...restricted], visibleThreadStates }) }
  }

  async function context (noteId, options = {}) {
    noteIdOf(noteId)
    for (const [key, fallback, max] of [['maxBytes', 64000, 1000000], ['maxMessages', 200, 1000], ['maxThreads', 100, 500]]) {
      if (options[key] == null) options = { ...options, [key]: fallback }
      if (!Number.isSafeInteger(options[key]) || options[key] < 1 || options[key] > max) throw fail(400, `Invalid ${key}.`)
    }
    const result = await store.context(noteId, options, db => source(noteId, db))
    const current = await source(noteId)
    return visible(result, current, true)
  }

  async function evidence (noteId, threadId, sourceNoteId) {
    noteIdOf(noteId)
    noteIdOf(sourceNoteId)
    idOf(threadId, 'thread ID')
    const thread = await store.findingEvidence(noteId, threadId)
    const current = await source(noteId)
    const checked = await visible({ threads: [thread] }, current, true)
    if (!checked.threads.length) throw fail(409, 'A shared discussion includes an unavailable source.', 'review-context-restricted')
    const snapshot = thread.evidence.find(item => item.noteId === sourceNoteId)
    if (!snapshot) throw fail(404, 'Unknown discussion source.')
    for (const association of thread.associations) {
      let item
      try { item = await source(association.noteId) } catch (error) {
        if (association.noteId === noteId || ![403, 404].includes(error.status)) throw error
        throw fail(409, 'A shared discussion includes an unavailable source.', 'review-context-restricted')
      }
      if (item.namespace !== current.namespace) throw fail(409, 'A shared discussion includes an unavailable source.', 'review-context-restricted')
    }
    return { ...snapshot, title: checked.threads[0].associations.find(item => item.noteId === sourceNoteId).title }
  }

  async function recordFinding (input) {
    const normalized = normalizeFinding(input)
    const finding = { ...normalized, actor: { ...normalized.actor, subject: 'automation:' + normalized.actor.id } }
    const noteIds = finding.evidence.map(item => item.noteId).sort()
    const authorization = await prepareAutomation({ actor: finding.actor, noteIds })
    let sources
    const result = await store.upsertFinding({ finding, validate: async db => {
      sources = []
      for (const noteId of noteIds) sources.push(await source(noteId, db, true))
      if (new Set(sources.map(item => item.namespace)).size !== 1) throw fail(422, 'Shared findings require sources in one namespace.')
      for (const item of sources) {
        const evidence = finding.evidence.find(entry => entry.noteId === item.id)
        if (sourceDTO(item).contentHash !== evidence.contentHash || (item.body ?? item.content) !== evidence.body) {
          throw fail(409, 'A finding source changed. Review its current text before saving.', 'review-source-changed')
        }
        if (!await authorizeAutomation({ actor: finding.actor, source: item, sources, finding, db, authorization })) {
          throw fail(403, 'This automation cannot create a shared discussion.')
        }
      }
      return { namespace: sources[0].namespace }
    } })
    if (result.created && !result.resolved && !result.replayed) {
      try { await notify({ ...result, actor: finding.actor, body: finding.body,
        source: sourceDTO(sources[0]), sources: sources.map(sourceDTO) }) } catch (error) {
        try { onNotificationError(error) } catch (_) {}
      }
    }
    return result
  }

  return { act, read, context, evidence, recordFinding }
}

module.exports = { createReviewService, actorOf, actionInput, pageOptions, sourceDTO, MAX_BODY }
