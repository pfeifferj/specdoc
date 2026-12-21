const assert = require('assert')
const crypto = require('crypto')
const { createFeedbackService } = require('./feedback-service')
const { createFeedbackGitHub } = require('./feedback-github')
const { createHealthState } = require('./health-state')
const { jsonRequest } = require('./model-output')

const hash = body => crypto.createHash('sha256').update(body).digest('hex')
const body = '# Recovery\nRecover state after a restart.\n'
const canonical = { commit: 'a'.repeat(40), blob: 'b'.repeat(40), body, hash: hash(body), path: 'specs/012-recovery.md' }
const owner = { uid: 'owner', login: 'alice', provider: 'github', subject: '42' }
const roles = { approvers: [{ id: '42', login: 'alice' }], 'feedback-bot': 'reviewer', 'implementation-repos': ['o/app'] }
const evidence = { repo: 'o/app', number: 9, mergedAt: new Date().toISOString(), headSha: 'c'.repeat(40), mergeSha: 'd'.repeat(40),
  body: 'implements o/specs#12', links: [{ ns: 'o/specs', n: 12 }], hash: 'source-v1',
  groups: [{ id: 'thread:1', entries: [{ id: 'inline:1', author: 'alice', body: 'Recover the journal before accepting writes.', url: 'https://github.com/o/app/pull/9#discussion_r1' }] }],
  files: [{ path: 'state.js', patch: '@@ -0,0 +1,2 @@\n+recoverJournal()\n+acceptWrites()' }] }
const output = { proposals: [{ targetNote: 'note', groupId: 'thread:1', anchor: 'note#Recovery', quote: 'Recover state after a restart.',
  amendment: 'Recover the journal before accepting writes.', rationale: 'Recovery ordering was missing.',
  sources: [{ id: 'inline:1', quote: 'Recover the journal before accepting writes.' }], finalEvidence: { path: 'state.js', quote: 'recoverJournal()\nacceptWrites()' } }] }

function fixture () {
  const f = { settings: { enabled: true, generation: 0 }, source: structuredClone(evidence), permissions: roles, manual: false,
    writes: [], failures: [], models: 0, providers: 0, proposals: [], analysisExists: false, roleReads: [],
    now: 1, cleanups: 0, statusReads: 0 }
  f.healthState = createHealthState({ now: () => f.now })
  f.spec = { id: 'note', admitted: true, namespace: 'o/specs', title: 'Recovery', ownerId: 'owner', statusIdx: 3, content: body, url: 'https://editor/note' }
  f.state = new Map([['note', { namespace: 'o/specs', pr_number: 12, pr_state: 'merged', spec_path: canonical.path }]])
  const job = () => ({ id: '1', namespace: 'o/specs', repo: 'o/app', number: 9, manual: f.manual, available: !!f.available })
  f.store = {
    settings: async () => ({ ...f.settings }), scan: async () => f.scan || null, saveScan: async (key, scan) => { f.scan = scan },
    due: async () => !f.dormant && (f.settings.enabled || f.manual) ? [job()] : [],
    saveEvidence: async () => {}, prepareAnalysis: async () => true, analysisExists: async () => f.analysisExists,
    recordAnalysis: async (j, run) => {
      if (j.manual || (f.settings.enabled && run.settingsGeneration === f.settings.generation)) {
        f.writes.push(run); f.proposals = run.proposals
      }
      return { stored: true }
    },
    finish: async (j, mergedAt) => { f.finished = { job: j, mergedAt } },
    parkOversized: async (j, reason, mergedAt) => { f.parked = { reason, mergedAt } },
    waitForMerge: async () => { f.dormant = true },
    defer: async () => {}, fail: async (j, e) => f.failures.push(e.message), unavailable: async () => {},
    cleanup: async () => { f.cleanups++ }, status: async () => { f.statusReads++; return { pending: f.proposals.length } },
    queued: async () => [], markPlaced: async () => 0, linkPending: async () => ({ id: '1', resolved: false }),
    placePending: async (noteId, group, apply) => {
      const result = await apply(group)
      if (!result) return false
      for (const status of ['placed', 'commented']) await f.store.markPlaced(group.filter(p => result[status].includes(p.id)), status)
      return true
    },
    problems: async () => [],
    toggle: async (ns, enabled, actor) => { f.settings = { enabled, generation: f.settings.generation + 1 }; f.toggle = { ns, actor } }
  }
  const deps = {
    store: f.store, healthState: f.healthState, namespaces: ['o/specs'], gh: async () => { throw new Error('unexpected network') },
    roles: async (ns, refresh = false) => { f.roleReads.push(refresh); return f.permissions }, getBots: async () => [{ name: 'reviewer', namespaces: ['o/specs'], model: 'model', url: 'https://model' }],
    getSpecs: async () => [f.spec], getState: async () => f.state, hashBody: s => hash(s.content), getBody: s => s.content, publicSpec: s => !s.private,
    permittedTargets: async ids => new Set(f.suspended ? [] : ids),
    session: req => req.user, csrfToken: who => 'csrf:' + who.login, isAdmin: s => s.login === 'admin',
    readBody: async req => req.body, startLogin: (req, res) => res.writeHead(302).end(),
    redirect: (res, location) => res.writeHead(302, { Location: location }).end(), basicPage: (title, html) => html,
    createProvider: () => {
      const start = f.providers
      return {
        get calls () { return f.providers - start }, get remaining () { return (f.budget || 64) - (f.providers - start) },
        preflight: async () => { f.preflights = (f.preflights || 0) + 1; f.providers++; if (f.preflightError) throw f.preflightError },
        discover: async () => { f.providers++; return { items: [], scan: { complete: true, reconcileAt: Date.now() + 86400000 }, complete: true } },
        evidence: async (repo, number, options) => { f.providers++; if (f.onEvidence) f.onEvidence(options); return f.source },
        publicRepo: async repo => {
          f.providers++
          if (repo === 'o/app' && f.visibilityError) throw f.visibilityError
          return !(repo === 'o/specs' ? f.privateTarget : f.privateSource)
        },
        baseline: async () => { f.providers++; return canonical },
        verifyFiles: async source => { f.verifications = (f.verifications || 0) + 1; return source.files.length },
        mergedRevision: async (ns, number, path) => ns === 'o/specs' && number === 25 && path === canonical.path
      }
    }
  }
  f.deps = deps
  f.service = createFeedbackService(deps)
  f.tick = async () => f.service.tick({ specs: [f.spec], state: f.state, bots: await deps.getBots(), modelCall: async () => {
    f.models++; if (f.onModel) f.onModel(); return structuredClone(output)
  } })
  f.request = async (path, form, user = owner) => {
    const res = { code: 0, body: '', writeHead (code, headers = {}) { this.code = code; this.headers = headers; return this }, end (text = '') { this.body = text; return this } }
    await f.service.handle({ method: form ? 'POST' : 'GET', user, body: new URLSearchParams(form || {}).toString() }, res, new URL('https://board' + path))
    return res
  }
  return f
}

function largeSource (f) {
  f.source.files[0].patch = '@@ -0,0 +1,3 @@\n+recoverJournal()\n+acceptWrites()\n+' + 'x'.repeat(90000)
  f.source.files.push({ path: 'other.js', patch: '@@ -0,0 +1 @@\n+' + 'y'.repeat(90000) })
}

async function main () {
  {
    const f = fixture()
    f.spec.trait = { slug: 'pattern' }
    const top = { ...f.spec, id: 'principle', trait: null, topLevel: true }
    f.state.set(top.id, { ...f.state.get('note'), pr_number: 13 })
    assert.deepEqual(f.service.targetsFor(f.source, 'o/specs', [f.spec, top], f.state), [])
    const feature = { ...f.spec, id: 'feature', trait: null }
    f.state.set(feature.id, { ...f.state.get('note'), pr_number: 14 })
    const mixed = { ...f.source, links: [...f.source.links, { ns: 'o/specs', n: 14 }] }
    assert.deepEqual(f.service.targetsFor(mixed, 'o/specs', [f.spec, top, feature], f.state), [top, feature])
    await f.tick()
    assert.equal(f.models, 0, 'a link to a trait does not request implementation feedback')
  }
  for (const change of ['complete', 'private source', 'target edit', 'new discussion', 'credential', 'suspended', 'invalid output', 'retry claims', 'park claims', 'reconcile changed']) {
    const f = fixture()
    f.budget = 12
    largeSource(f)
    let saved = { phase: 'claims' }
    let stored = 0
    let dispatched = 0
    let withdrawn = false
    const identities = []
    f.store.takeBatch = async (job, active, targets, generation, mergedAt, completed) => {
      identities.push({ active, completed })
      return { state: saved }
    }
    f.store.advanceBatch = async (j, lease, next) => { saved = next }
    f.store.batchCurrent = async () => true
    f.store.cancelBatch = f.store.unavailable = async () => { withdrawn = true }
    f.store.saveEvidence = async () => { stored++ }
    if (change === 'invalid output') f.store.due = async () => [{ id: '1', namespace: 'o/specs', repo: 'o/app', number: 9, attempts: 2 }]
    const badClaim = change === 'retry claims' || change === 'park claims'
    if (badClaim) f.store.due = async () => [{ id: '1', namespace: 'o/specs', repo: 'o/app', number: 9, attempts: f.failures.length }]
    let firstPrompt
    const modelCall = async (bot, system, text, name, schema, tokens, { beforeDispatch, responseSchema }) => {
      const { payload, validate } = jsonRequest(bot, system, text, name, schema, tokens, { responseSchema })
      const reservation = Buffer.byteLength(JSON.stringify(payload)) + tokens + 1024
      if (change === 'invalid output' || (badClaim && dispatched)) {
        if (firstPrompt) assert.notEqual(system, firstPrompt)
        assert.ok(reservation <= saved.nextTokens)
      } else assert.equal(saved.nextTokens, reservation)
      if (saved.phase === 'batch' && change === 'private source') f.privateSource = true
      if (saved.phase === 'batch' && change === 'target edit') f.spec.content += '\nMore context.'
      if (saved.phase === 'batch' && change === 'new discussion') f.source = { ...f.source, hash: 'edited' }
      await beforeDispatch()
      dispatched++
      if (change === 'invalid output') throw Object.assign(new Error('Model response did not complete'), { code: 'model-output-invalid' })
      if (saved.phase === 'batch' && change === 'suspended') f.suspended = true
      if (saved.phase === 'reconcile' && change === 'reconcile changed') f.source = { ...f.source, hash: 'edited-during-reconcile' }
      const data = JSON.parse(text)
      if (saved.phase === 'claims') {
        firstPrompt ||= system
        const quote = change === 'park claims' || (badClaim && dispatched === 1) ? 'paraphrased evidence' : 'Recover the journal'
        return validate({ claims: [{ sourceId: 'inline:1', quote, question: 'Must recovery finish first?' }] })
      }
      if (saved.phase === 'batch') {
        const supported = data.files.some(f => f.path === 'state.js')
        return { observations: [{ claimId: 'c1', status: supported ? 'supported' : 'irrelevant',
          path: supported ? 'state.js' : '', quote: supported ? output.proposals[0].finalEvidence.quote : '', reason: supported ? 'Recovery precedes writes.' : '' }] }
      }
      return { proposals: [{ ...output.proposals[0], claimId: 'c1' }] }
    }
    if (change === 'credential') f.source.files[1].patch += '\n+' + 'ghp_' + 'z'.repeat(36)
    const tick = () => f.service.tick({ specs: [f.spec], state: f.state, bots: [{ name: 'reviewer', namespaces: ['o/specs'], model: 'model', url: 'https://model' }], modelCall })
    await tick()
    assert.equal(f.writes.length, 0)
    if (change === 'credential') {
      assert.equal(dispatched, 0)
      assert.equal(stored, 0)
      assert.match(f.parked.reason, /credentials/)
      continue
    }
    assert.equal(dispatched, 0)
    assert.equal(saved.verified, 2)
    await tick()
    if (change === 'invalid output') {
      assert.equal(f.parked.reason, 'Model response did not complete')
      continue
    }
    if (badClaim) {
      const reason = 'Review claim 1 quotation does not match the cited entry'
      assert.deepEqual(f.failures, [reason])
      assert.equal(saved.phase, 'claims')
      await tick()
      assert.equal(dispatched, 2)
      if (change === 'park claims') {
        assert.deepEqual(f.failures, [reason, reason])
        await tick()
        assert.equal(dispatched, 3)
        assert.equal(f.parked.reason, reason)
      } else {
        assert.equal(saved.phase, 'batch')
        assert.equal(saved.claims[0].groupId, 'thread:1')
      }
      assert.equal(f.verifications, 1)
      assert.equal(f.writes.length, 0)
      continue
    }
    assert.equal(dispatched, 1)
    assert.equal(f.verifications, 1)
    await tick()
    if (change !== 'complete' && change !== 'reconcile changed') {
      assert.equal(dispatched, change === 'suspended' ? 2 : 1)
      assert.equal(withdrawn, true)
      assert.equal(f.writes.length, 0)
      continue
    }
    assert.equal(dispatched, 2)
    assert.equal(f.writes.length, 0)
    await tick()
    assert.equal(dispatched, 3)
    assert.equal(f.writes.length, 0)
    await tick()
    assert.equal(dispatched, 4)
    assert.equal(f.verifications, 1)
    if (change === 'reconcile changed') {
      assert.equal(withdrawn, true)
      assert.equal(f.writes.length, 0, 'reconciliation discards a result when its discussion changes during dispatch')
      continue
    }
    assert.equal(f.writes.length, 1)
    assert.equal(f.writes[0].proposals.length, 1)
    const completed = f.writes[0].runHash
    const active = identities[0].active
    f.store.analysisExists = async (id, key) => key === completed
    f.spec.content += '\nA suggestion was placed in the editor.'
    await tick()
    assert.ok(f.finished)
    assert.equal(dispatched, 4, 'an editor-only change preserves the completed review')
    f.store.analysisExists = async () => false
    saved = { phase: 'claims' }
    await tick()
    assert.notEqual(identities.at(-1).active, active, 'an unfinished run still binds the live editor revision')
    assert.equal(identities.at(-1).completed, completed)
  }
  {
    const f = fixture()
    largeSource(f)
    f.suspended = true
    let reason
    f.store.unavailable = async (_, message) => { reason = message }
    f.store.takeBatch = assert.fail
    f.store.cleanup = async (sources, visible) => assert.deepEqual(visible, [])
    await f.tick()
    assert.match(reason, /target is no longer public/i)
    assert.equal(f.verifications || 0, 0)
    assert.deepEqual(f.failures, [])
  }
  for (const [budget, deferred] of [[11, true], [9, false]]) {
    const f = fixture()
    largeSource(f)
    f.budget = budget
    let delay, next
    f.store.defer = async (_, milliseconds) => { delay = milliseconds }
    f.store.takeBatch = async () => ({ state: { phase: 'claims' } })
    f.store.advanceBatch = async (_, lease, state) => { next = state }
    await f.tick()
    assert.equal(f.verifications || 0, 0)
    if (deferred) {
      assert.equal(delay, 0)
      assert.equal(f.parked, undefined)
      const scan = f.scan
      await f.tick()
      assert.equal(f.scan, scan, 'the retry gets a dedicated provider budget')
      assert.equal(f.verifications, 1)
      assert.ok(next.nextTokens > 5000)
    } else {
      assert.match(f.parked.reason, /request budget/)
      assert.equal(delay, undefined)
    }
    assert.deepEqual(f.failures, [])
  }
  {
    const f = fixture()
    f.source.files[0].patch = '@@ -0,0 +1 @@\n+' + 'x'.repeat(160000)
    f.store.takeBatch = async () => ({ state: { phase: 'claims' } })
    await f.tick()
    assert.match(f.parked.reason, /single diff line/)
    assert.equal(f.verifications || 0, 0)
    assert.equal(f.models, 0)
  }
  {
    const f = fixture()
    f.budget = 8
    const specs = [f.spec]
    for (let i = 0; i < 12; i++) {
      const spec = { ...f.spec, id: 'root-' + i, topLevel: true }
      specs.push(spec)
      f.state.set(spec.id, { ...f.state.get(f.spec.id), spec_path: 'specs/root-' + i + '.md' })
    }
    await f.service.tick({ specs, state: f.state, bots: await f.deps.getBots(), modelCall: assert.fail })
    assert.deepEqual(f.failures, ['Too many canonical targets to fetch within the feedback request budget'])
    assert.equal(f.parked, undefined)
  }
  {
    const f = fixture()
    const retryAt = Date.now() + 5 * 3600000
    f.store.due = async () => [{ id: '1', namespace: 'o/specs', repo: 'o/app', number: 9, batchTokens: 98543 }]
    f.deps.checkBudget = async (bot, job, tokens) => {
      assert.equal(bot.name, 'reviewer')
      assert.equal(tokens, 98543)
      throw Object.assign(new Error('Daily model budget exhausted'), { code: 'budget', retryAt })
    }
    let wake
    f.onEvidence = assert.fail
    f.store.defer = async (_, milliseconds) => { wake = Date.now() + milliseconds }
    await f.tick()
    assert.ok(Math.abs(wake - retryAt) < 1000)
    assert.equal(f.models, 0)
    assert.deepEqual(f.failures, [])
  }
  {
    const f = fixture()
    const queued = []
    f.store.enqueue = async (...args) => { queued.push(args) }
    f.settings.enabled = false
    const source = { namespace: 'o/specs', sourceRepo: 'o/app', number: 9 }
    assert.deepEqual(await f.service.backfill(source), { queued: true })
    assert.deepEqual(f.roleReads, [true])
    for (const invalid of [{ number: 0 }, { number: 2147483648 }, { number: '3' }, { namespace: 'other/specs' }]) {
      await assert.rejects(f.service.backfill({ ...source, ...invalid }), { code: 'invalid' })
    }
    await assert.rejects(f.service.backfill({ ...source, sourceRepo: 'other/app' }), { code: 'ineligible' })
    f.permissions = null
    await assert.rejects(f.service.backfill(source), { code: 'ineligible' })
    assert.deepEqual(queued, [['o/specs', 'o/app', 9, true]])
  }
  {
    const f = fixture()
    f.settings.enabled = false
    const cleanup = f.store.cleanup
    const failure = Object.assign(new Error('private database connection details'), { code: '42501' })
    f.store.cleanup = async () => { throw failure }
    await assert.rejects(f.tick(), error => error === failure)
    assert.deepStrictEqual(f.healthState.get('feedback'), {
      ok: false, lastSuccessAt: null, lastFailureAt: 1, consecutiveFailures: 1, error: '42501'
    })
    assert.ok(!JSON.stringify(f.healthState.status()).includes(failure.message))
    assert.strictEqual(f.statusReads, 0, 'a failed cleanup must not report refreshed counters')
    f.now = 2
    f.store.cleanup = cleanup
    await f.tick()
    assert.deepStrictEqual(f.healthState.get('feedback'), {
      ok: true, lastSuccessAt: 2, lastFailureAt: 1, consecutiveFailures: 0, error: null
    })
    assert.strictEqual(f.cleanups, 1)
    assert.strictEqual(f.statusReads, 1)
  }
  {
    const f = fixture()
    f.settings.enabled = false
    f.store.due = async () => [{ id: '1', namespace: 'o/specs', repo: 'o/app', number: 9, manual: false }]
    let queuedReads = 0
    f.store.queued = async () => { queuedReads++; return [{ id: '7', targetNote: 'note', targetNamespace: 'o/specs', sourceRepo: 'o/app' }] }
    let applied = 0
    f.deps.applyProposals = async () => { applied++; return { placed: [], commented: [] } }
    await f.tick()
    assert.strictEqual(f.providers, 0)
    assert.strictEqual(f.models, 0)
    assert.strictEqual(applied, 0)
    assert.strictEqual(queuedReads, 1, 'a disabled job must not skip processing queued proposals')
    assert.strictEqual(f.cleanups, 1, 'a disabled job must not skip retention')
    assert.strictEqual(f.statusReads, 1)
    assert.strictEqual(f.healthState.get('feedback').ok, true)
  }
  {
    const f = fixture()
    f.settings.enabled = false
    await f.tick()
    assert.strictEqual(f.providers, 0)
    assert.strictEqual(f.models, 0)
  }
  {
    const f = fixture()
    await f.tick()
    assert.strictEqual(f.models, 1)
    assert.strictEqual(f.writes.length, 1)
    assert.strictEqual(f.proposals[0].targetNote, 'note')
    assert.strictEqual(f.spec.content, body)
    assert.strictEqual(f.state.get('note').pr_number, 12)
  }
  for (const change of ['disable', 'generation']) {
    const f = fixture()
    f.onEvidence = () => { if (change === 'disable') f.settings.enabled = false; f.settings.generation++ }
    let queuedReads = 0
    f.store.queued = async () => { queuedReads++; return [{ id: '7', targetNote: 'note', targetNamespace: 'o/specs', sourceRepo: 'o/app' }] }
    let applied = 0
    f.deps.applyProposals = async () => { applied++; return { placed: [], commented: [] } }
    await f.tick()
    assert.strictEqual(f.models, 0, 'a toggle before dispatch prevents the model request')
    assert.strictEqual(applied, change === 'disable' ? 0 : 1, 'placement must respect the updated setting')
    assert.strictEqual(queuedReads, 1, 'a cancelled job must not skip queued proposals')
    assert.strictEqual(f.cleanups, 1, 'a cancelled job must not skip retention')
    assert.strictEqual(f.statusReads, 1)
    assert.strictEqual(f.healthState.get('feedback').ok, true)
  }
  {
    const f = fixture()
    f.store.due = async () => []
    f.preflightError = Object.assign(new Error('GitHub feedback request failed (403)'), { code: 'inaccessible' })
    await f.tick()
    assert.strictEqual(f.scan, undefined, 'failed preflight must not advance discovery')
    assert.strictEqual(f.service.status.discoveryFailures, 1)
    f.preflightError = null
    await f.tick()
    assert.strictEqual(f.service.status.discoveryFailures, 0)
    assert.strictEqual(f.service.status.discoveryError, null)
    await f.tick()
    assert.strictEqual(f.preflights, 2, 'successful preflight is reused until daily reconciliation')
    f.scan.reconcileAt = Date.now() - 1
    await f.tick()
    assert.strictEqual(f.preflights, 3)
  }
  {
    const f = fixture()
    f.onModel = () => { f.settings.enabled = false; f.settings.generation++ }
    await f.tick()
    assert.strictEqual(f.writes.length, 0, 'in-flight results carry the original settings generation')
  }
  {
    const f = fixture()
    f.settings.enabled = false; f.manual = true; f.analysisExists = true
    f.source.mergedAt = '2020-01-01T00:00:00Z'
    await f.tick()
    assert.strictEqual(f.models, 0)
    assert.ok(f.finished, 'an unchanged historical import must finish its one-off refresh')
  }
  for (const state of ['open', 'closed']) {
    const f = fixture()
    f.deps.createProvider = createFeedbackGitHub
    let merged = false
    const completion = state === 'open' ? 'Implements: o/specs#12' : 'implements o/specs#12'
    const calls = []
    f.deps.gh = async (method, path) => {
      calls.push(path)
      if (path === '/repos/o/app' || path === '/repos/o/specs') return { private: false, default_branch: 'master' }
      if (path.endsWith('per_page=1')) return []
      if (path.startsWith('/repos/o/app/issues?')) return [{ id: 9, number: 9, updated_at: new Date().toISOString(), pull_request: {}, body: completion }]
      if (path === '/repos/o/app/pulls/9') return { number: 9, state, body: completion, head: { sha: 'c'.repeat(40) },
        base: { repo: { full_name: 'o/app' } }, updated_at: evidence.mergedAt,
        merged_at: merged ? evidence.mergedAt : null, merge_commit_sha: merged ? 'd'.repeat(40) : null }
      if (path.includes('/files?')) return [{ filename: 'state.js', patch: '@@ -0,0 +1 @@\n+recoverJournal()' }]
      if (/\/(reviews|comments)\?/.test(path)) return []
      if (path === '/repos/o/specs/commits/master') return { sha: canonical.commit }
      if (path.startsWith('/repos/o/specs/contents/')) return { type: 'file', encoding: 'base64', content: Buffer.from(body).toString('base64'), sha: canonical.blob }
      throw new Error('unexpected provider route: ' + path)
    }
    f.dormant = true
    f.store.saveScan = async (key, scan, jobs) => { f.scan = scan; if (jobs.length) f.dormant = false }
    const specs = [f.spec]
    if (state === 'open') {
      for (let n = 0; n < 12; n++) {
        const id = `principle-${n}`
        specs.push({ ...f.spec, id, topLevel: true })
        f.state.set(id, { namespace: 'o/specs', pr_state: 'merged', spec_path: `principles/${n}.md` })
      }
    }
    f.deps.getSpecs = async () => specs
    const service = createFeedbackService(f.deps)
    const tick = async () => service.tick({ specs, state: f.state, bots: await f.deps.getBots(), modelCall: async () => { f.models++ } })
    await tick()
    assert.strictEqual(f.dormant, true, 'unmerged PRs wait for discovery updates')
    assert.deepStrictEqual(f.failures, [])
    assert.strictEqual(f.models, 0)
    assert.ok(!calls.some(path => path.includes('/reviews?')))
    merged = true; f.scan.nextAt = 0
    await tick()
    assert.ok(calls.some(path => path.includes('/reviews?')), 'a merged discovery update resumes evidence collection')
    assert.deepStrictEqual(f.failures, [])
    assert.strictEqual(f.writes.length, 1)
    assert.strictEqual(calls.filter(path => path.endsWith('/commits/master')).length, 2, 'each snapshot pins one HEAD even for thirteen targets')
  }
  for (const [manual, available] of [[false, false], [false, true], [true, false]]) {
    const f = fixture()
    Object.assign(f, { manual, available })
    const mergedAt = '2020-01-01T00:00:00Z'
    f.onEvidence = options => {
      assert.equal(options.skipExpired, !manual && !available)
      const code = options.skipExpired ? 'feedback-expired' : 'feedback-evidence-limit'
      throw Object.assign(new Error('Pull request exceeds the evidence byte limit'), { code, mergedAt })
    }
    f.store.saveEvidence = assert.fail
    await f.tick()
    if (!manual && !available) assert.equal(f.finished.mergedAt, mergedAt)
    else assert.deepEqual(f.parked, { reason: 'Pull request exceeds the evidence byte limit', mergedAt })
    assert.deepEqual(f.failures, [])
    assert.equal(f.models, 0)
    assert.equal(f.writes.length, 0)
  }
  {
    const f = fixture()
    f.onModel = () => { f.spec.content += 'Concurrent edit.\n' }
    await f.tick()
    assert.strictEqual(f.writes.length, 0)
    assert.match(f.failures[0], /spec changed/)
  }
  {
    const f = fixture()
    f.budget = 7
    await f.tick()
    assert.strictEqual(f.models, 0, 'reserve enough requests to validate after the model call')
    assert.match(f.failures[0], /request budget/)
  }
  {
    const f = fixture()
    assert.strictEqual((await f.request('/feedback/settings', { csrf: 'bad', namespace: 'o/specs' })).code, 403)
    assert.strictEqual((await f.request('/feedback/settings', { csrf: 'csrf:outsider', namespace: 'o/specs' }, { login: 'outsider' })).code, 403)
    assert.strictEqual((await f.request('/feedback/settings', { csrf: 'csrf:alice', namespace: 'o/specs' })).code, 302)
    const unknown = await f.request('/feedback/settings', { csrf: 'csrf:alice', namespace: 'o/other' })
    assert.strictEqual(unknown.code, 404)
    assert.strictEqual(unknown.body, 'unknown project', 'the refusal uses the word the pages use')
    assert.strictEqual(f.settings.enabled, false)
    assert.deepStrictEqual(f.toggle, { ns: 'o/specs', actor: 'alice' })
    f.permissions = null
    assert.strictEqual((await f.request('/feedback/settings', { csrf: 'csrf:alice', namespace: 'o/specs', enabled: 'on' })).code, 403)
    assert.strictEqual(f.spec.content, body)
    assert.strictEqual((await f.request('/feedback')).code, 302, 'the old inbox route sends people to settings')
  }
  {
    const f = fixture()
    const queued = [{ id: '7', targetNote: 'note', targetNamespace: 'o/specs', sourceRepo: 'o/app', quote: 'Recover state after a restart.',
      amendment: 'Recover the journal before accepting writes.', rationale: 'Ordering.', job: { repo: 'o/app', number: 9 } }]
    f.store.queued = async () => queued
    const marks = []
    f.store.markPlaced = async (proposals, status) => { if (proposals.length) marks.push([proposals.map(p => p.id), status]) }
    let applied = null
    f.deps.applyProposals = async (spec, group, bot) => { applied = { spec: spec.id, ids: group.map(p => p.id), bot }; return { placed: ['7'], commented: [] } }
    await f.tick()
    assert.deepStrictEqual(applied, { spec: 'note', ids: ['7'], bot: 'reviewer' })
    assert.deepStrictEqual(marks, [[['7'], 'placed']])
    marks.length = 0
    f.deps.applyProposals = async () => null
    await f.tick()
    assert.deepStrictEqual(marks, [], 'a busy note keeps its proposals queued')
    f.settings.enabled = false
    f.deps.applyProposals = async () => { throw new Error('must not place while paused') }
    await f.tick()
    assert.deepStrictEqual(marks, [])
    f.settings.enabled = true
    f.state.get('note').superseded_at = 'now'
    await f.tick()
    assert.deepStrictEqual(marks, [[['7'], 'unplaced']], 'a retired target parks its proposals')
  }
  {
    const f = fixture()
    f.dormant = true
    const base = { targetNote: 'note', targetNamespace: 'o/specs', sourceRepo: 'o/app', job: { repo: 'o/app', number: 9 } }
    f.store.queued = async (_, options) => {
      assert.equal(options.placementOnly, true)
      return [{ ...base, id: '7' }, { ...base, id: '8', discussionId: '32' }]
    }
    const linked = []
    f.store.linkPending = async p => { linked.push(p.id); return { id: p.discussionId || '31', revision_kind: 'revision-request' } }
    f.deps.revisionRequestTarget = (spec, state) => spec.statusIdx >= 3 || Boolean(state.implemented_at)
    f.deps.applyProposals = () => assert.fail('a sealed feedback request must not be placed inline')
    await f.tick()
    assert.deepEqual(linked, ['7', '8'], 'backfill missing discussions and upgrade an existing linked discussion in place')
  }
  {
    const f = fixture()
    f.dormant = true
    f.privateSource = true
    const cursors = []
    const unavailable = []
    f.store.revisionSources = async options => {
      cursors.push(options.after)
      return options.after === '0' ? [{ id: '6', repo: 'o/app', namespace: 'o/specs' }] : []
    }
    f.store.unavailable = async job => unavailable.push(job.id)
    f.deps.applyProposals = () => assert.fail('source revalidation must not place proposals')
    await f.tick()
    assert.deepEqual(unavailable, ['6'], 'hide linked source evidence when its repository stops being public')
    await f.tick()
    assert.deepEqual(cursors, ['0', '6'], 'advance through source jobs in bounded pages')
  }
  for (const blocked of ['none', 'removed repo', 'private source', 'private target', 'unavailable source', 'request budget', 'hidden note', 'trait', 'revoked proposal']) {
    const f = fixture()
    f.dormant = true
    const job = { id: '9', repo: 'o/app', number: 9 }
    const legacy = { id: '7', version: 1, sourceRepo: job.repo, targetNote: 'note', targetNamespace: 'o/specs', job }
    const linked = { ...legacy, id: '8', discussionId: '32', botName: 'Original reviewer' }
    let reads = 0
    f.store.queued = async (limit, { withEvidence, visibleTargets }) => {
      assert.equal(withEvidence, false)
      assert.deepEqual(visibleTargets, ['hidden note', 'trait'].includes(blocked) ? [] : ['note'])
      if (blocked === 'removed repo') f.permissions = { ...roles, 'implementation-repos': ['o/replacement'] }
      return [legacy, linked]
    }
    const checked = []
    f.store.linkPending = async p => { checked.push(p.id); return blocked === 'revoked proposal' ? null : { id: '31' } }
    const unavailable = []
    f.store.unavailable = async job => { unavailable.push(job.id) }
    f.privateSource = blocked === 'private source'
    f.privateTarget = blocked === 'private target'
    f.suspended = blocked === 'hidden note'
    if (blocked === 'trait') f.spec.trait = { slug: 'pattern' }
    if (blocked === 'unavailable source') f.visibilityError = Object.assign(new Error('Repository unavailable'), { code: 'inaccessible' })
    if (blocked === 'request budget') f.visibilityError = Object.assign(new Error('Retry later'), { code: 'budget' })
    const notes = []
    f.deps.applyProposals = async (spec, pending, author) => {
      reads++
      notes.push([author, pending.map(p => p.id)])
      return null
    }
    await f.tick()
    if (blocked === 'none' || blocked === 'revoked proposal') {
      assert.deepEqual(checked, ['7'])
      assert.deepEqual(notes, [...(blocked === 'none' ? [['reviewer', ['7']]] : []), ['Original reviewer', ['8']]])
    } else {
      assert.deepEqual(checked, [])
      assert.equal(reads, 0)
    }
    assert.equal(unavailable.length > 0, ['private source', 'private target', 'unavailable source'].includes(blocked))
  }
  {
    const f = fixture()
    const managed = await f.service.settingsHtml(owner)
    assert.ok(managed.includes('action="/feedback/settings"'))
    assert.ok(managed.includes('o/specs'))

    f.permissions = { approvers: [{ id: '43', login: 'bob' }], 'feedback-bot': 'reviewer', 'implementation-repos': ['o/app'] }
    const notApprover = await f.service.settingsHtml(owner)
    assert.ok(notApprover.includes('o/specs'), 'a namespace the viewer cannot change keeps its row')
    assert.ok(!notApprover.includes('<form'))
    assert.ok(notApprover.includes('Automatic spec amendment proposals: on. Only project approvers and board admins can change this.'))
    f.settings.enabled = false
    assert.ok((await f.service.settingsHtml(owner)).includes('Automatic spec amendment proposals: off.'), 'a row nobody can change still shows the value in force')
    f.settings.enabled = true

    f.permissions = null
    const unreadable = await f.service.settingsHtml(owner)
    assert.ok(!unreadable.includes('<form'))
    assert.ok(unreadable.includes('could not be read just now'))
    assert.ok(!unreadable.includes('No review bot is bound'), 'an unreadable roles file is not evidence that no bot is bound')
    const adminUnreadable = await f.service.settingsHtml({ uid: 'x', login: 'admin' })
    assert.ok(adminUnreadable.includes('Automatic spec amendment proposals: on.'), 'an admin sees the value in force when the roles read fails')
    assert.ok(!adminUnreadable.includes('No review bot is bound'), 'an admin whose roles read failed is not told the project has no bot either')
    assert.ok(!adminUnreadable.includes('<form'), 'an admin gets no switch while the binding is unknown')
    assert.ok(adminUnreadable.includes('could not be read just now'), 'an admin without a switch is told why')
    // The row withholds the form; post() re-reads the roles file and lets an
    // admin through whatever it says. Both sides are asserted here so the
    // sentence cannot drift back into claiming a refusal.
    assert.ok(!adminUnreadable.includes('cannot be changed here'))
    const adminToggle = await f.request('/feedback/settings', { csrf: 'csrf:admin', namespace: 'o/specs' }, { uid: 'x', login: 'admin' })
    assert.strictEqual(adminToggle.code, 302)
    assert.deepStrictEqual(f.toggle, { ns: 'o/specs', actor: 'admin' })
    assert.strictEqual(f.settings.enabled, false)

    f.permissions = roles
    assert.ok((await f.service.settingsHtml({ uid: 'x', login: 'admin' })).includes('action="/feedback/settings"'))
  }
  console.log('feedback service ok')
}

main().catch(e => { console.error(e); process.exitCode = 1 })
