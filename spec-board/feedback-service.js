const { createFeedbackGitHub, feedbackWindowEnd } = require('./feedback-github')
const { analyzeFeedback, feedbackRunHash, canManageFeedback } = require('./feedback')
const { batchContext, batchRunHash, batchStep, nextBatchReservation, planBatches, screenFeedback } = require('./feedback-batches')
const { feedbackSettings } = require('./feedback-ui')
const { implementsRefs } = require('./refs')

const repoName = value => typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value)
const list = value => (Array.isArray(value) ? value : String(value || '').split(',')).map(v => String(v).trim()).filter(Boolean)
// A failed roles read withholds the switch from both viewers, for different
// reasons: one is missing the approver list, the other the bot binding the
// same file carries.
const settingsReason = (manageable, rolesKnown) =>
  rolesKnown ? (manageable ? '' : 'not-approver') : (manageable ? 'bot-unknown' : 'roles-unavailable')

function createFeedbackService (deps) {
  const { store, gh, namespaces, roles, getSpecs, getState, getBots, hashBody, publicSpec } = deps
  let turn = 0
  let revisionSourceCursor = '0'
  let health = { pending: 0 }
  const discoveryErrors = new Map()
  const freshPoll = new Map()
  const provider = (progress = false) => (deps.createProvider || createFeedbackGitHub)(async (...args) => {
    try { return await gh(...args) } finally { if (progress && deps.progress) deps.progress() }
  }, { maxCalls: 64 })
  const repos = (ns, r) => list(r['implementation-repos']).length ? list(r['implementation-repos']).filter(repoName) : [ns]

  async function configuration (ns, bots, force = false, knownRoles) {
    if (!namespaces.includes(ns)) return null
    const r = knownRoles === undefined ? await roles(ns, force) : knownRoles
    if (!r || typeof r['feedback-bot'] !== 'string') return null
    const bot = bots.find(b => b.name === r['feedback-bot'] && b.namespaces.includes(ns))
    if (!bot) return null
    return { roles: r, bot, settings: await store.settings(ns), repos: repos(ns, r) }
  }

  function targetsFor (evidence, ns, specs, state) {
    const linked = new Set(evidence.links.filter(r => r.ns === ns).map(r => r.n))
    const eligible = specs.filter(s => {
      const st = state.get(s.id)
      return st && (st.namespace || s.namespace) === ns && st.spec_path && st.pr_state === 'merged' &&
        s.admitted === true && !s.trait && !st.superseded_at && publicSpec(s) && (s.topLevel ? s.statusIdx >= 3 : linked.has(st.pr_number))
    })
    return eligible.some(s => !s.topLevel) ? eligible : []
  }

  async function assertPermitted (targets) {
    const visible = await deps.permittedTargets(targets.map(t => t.id))
    if (targets.some(t => !visible.has(t.id))) throw Object.assign(new Error('Feedback target is no longer public'), { code: 'ineligible' })
  }

  async function targetsWithBodies (api, ns, specs, state) {
    const targets = []
    let commit
    for (const s of specs) {
      const canonical = await api.baseline(ns, state.get(s.id).spec_path, commit)
      commit = canonical.commit
      targets.push({ id: s.id, namespace: ns, title: s.title, topLevel: s.topLevel,
        canonical, editorHash: hashBody(s) })
    }
    return targets
  }

  async function backfill ({ namespace, sourceRepo, number }) {
    if (!namespaces.includes(namespace) || !repoName(sourceRepo) || !Number.isSafeInteger(number) || number < 1 || number > 2147483647) {
      throw Object.assign(new Error('Choose a configured feedback project, implementation repository and valid pull request number'), { code: 'invalid' })
    }
    const config = await configuration(namespace, await getBots(), true)
    if (!config?.repos.includes(sourceRepo)) throw Object.assign(new Error('Implementation feedback is not configured for this repository'), { code: 'ineligible' })
    await store.enqueue(namespace, sourceRepo, number, true)
    return { queued: true }
  }

  function isSpecPr (repo, number, state) {
    return [...state.values()].some(s => s.namespace === repo && (s.pr_number === number || s.revision_pr === number))
  }

  async function tick (input) {
    try {
      await runTick(input)
      deps.healthState?.success('feedback')
    } catch (error) {
      deps.healthState?.failure('feedback', error)
      throw error
    }
  }

  async function runTick ({ specs, state, bots, modelCall }) {
    const api = provider(true)
    const configs = new Map()
    const unknownProjects = []
    for (const ns of namespaces) {
      const r = await roles(ns)
      if (!r) unknownProjects.push(ns)
      const config = await configuration(ns, bots, false, r || null)
      if (config) configs.set(ns, config)
      if (deps.progress) deps.progress()
    }
    const scans = [...configs].flatMap(([ns, c]) => c.settings.enabled ? c.repos.map(repo => ({ ns, repo })) : [])
    const activeScans = new Set(scans.map(({ ns, repo }) => `${ns}:${repo}`))
    for (const key of discoveryErrors.keys()) if (!activeScans.has(key)) discoveryErrors.delete(key)
    for (const ns of freshPoll.keys()) if (!configs.has(ns)) freshPoll.delete(ns)
    const order = namespaces.slice(turn % Math.max(1, namespaces.length)).concat(namespaces.slice(0, turn % Math.max(1, namespaces.length)))
    const due = async () => (await store.due(1, order.filter(ns => configs.has(ns)))).find(j => configs.has(j.namespace))
    let job = freshPoll.size ? await due() : null
    if (!job) freshPoll.clear()
    const dedicated = job && freshPoll.get(job.namespace) === job.id
    if (dedicated) freshPoll.delete(job.namespace)
    const initialCalls = api.calls
    if (scans.length && !dedicated) {
      const { ns, repo } = scans[turn % scans.length]
      const key = `${ns}:${repo}`
      try {
        const settings = await store.settings(ns)
        if (settings.enabled) {
          const saved = await store.scan(key)
          if (!saved || (saved.complete && (!Number(saved.reconcileAt) || Number(saved.reconcileAt) <= Date.now()))) await api.preflight(repo)
          const result = await api.discover(repo, saved)
          const jobs = result.items.filter(p => !isSpecPr(repo, p.number, state)).filter(p => {
            return implementsRefs(p.body || '', repo).some(r => r.ns === ns)
          }).map(p => ({ namespace: ns, repo, number: p.number, updatedAt: p.updatedAt }))
          if ((await store.settings(ns)).enabled) await store.saveScan(key, result.scan, jobs)
          discoveryErrors.delete(key)
        }
      } catch (e) { discoveryErrors.set(key, e.code || 'unavailable') }
    }
    health = { ...health, discoveryFailures: discoveryErrors.size, discoveryError: discoveryErrors.values().next().value || null }
    const discoveryCalls = api.calls - initialCalls
    if (!dedicated) job = await due()
    turn++
    async function processJob (job) {
      if (!job) return
      let lease
      let mergedAt
      try {
        const config = configs.get(job.namespace)
        if (!config.repos.includes(job.repo) || isSpecPr(job.repo, job.number, state)) throw Object.assign(new Error('source is no longer eligible'), { code: 'ineligible' })
        if (!job.manual && !config.settings.enabled) return
        if (job.manual && job.manualUntil && job.manualUntil <= new Date()) return
        if (job.batchTokens) await deps.checkBudget(config.bot, job, job.batchTokens)
        if (!await api.publicRepo(job.repo)) throw Object.assign(new Error('Feedback repository is no longer public'), { code: 'ineligible' })
        const beforeEvidence = api.calls
        const evidence = await api.evidence(job.repo, job.number, { skipExpired: !job.manual && !job.available })
        mergedAt = evidence.mergedAt
        screenFeedback(evidence)
        const evidenceCalls = api.calls - beforeEvidence
        if (await store.saveEvidence(job, evidence) === null) throw new Error('source changed while collecting review evidence')
        if (!job.manual && feedbackWindowEnd(evidence.mergedAt) <= Date.now()) {
          await store.finish(job, evidence.mergedAt)
        } else {
          const selected = targetsFor(evidence, job.namespace, specs, state)
          await assertPermitted(selected)
          const initialTargetReads = selected.length ? selected.length + 1 : 0
          if (api.remaining < initialTargetReads) {
            const code = discoveryCalls && api.remaining + discoveryCalls >= initialTargetReads ? 'feedback-next-poll' : 'feedback-target-limit'
            throw Object.assign(new Error('Too many canonical targets to fetch within the feedback request budget'), { code })
          }
          const targets = await targetsWithBodies(api, job.namespace, selected, state)
          screenFeedback(targets)
          const context = batchContext(evidence, targets)
          const baseHash = feedbackRunHash(evidence, targets, config.bot)
          const activeHash = context ? batchRunHash(baseHash, evidence) : baseHash
          const runHash = context ? batchRunHash(feedbackRunHash(evidence, targets, config.bot, { includeEditorHash: false }), evidence) : baseHash
          if (!await store.prepareAnalysis(job, runHash)) return
          if (await store.analysisExists(job.id, runHash)) {
            await store.finish(job, mergedAt)
            return
          }
          const generation = config.settings.generation
          const enabled = await store.settings(job.namespace)
          if (!job.manual && (!enabled.enabled || enabled.generation !== generation)) {
            config.settings = enabled
            return
          }
          const changed = message => Object.assign(new Error(message), { code: 'feedback-changed' })
          async function verifyCurrent (full = true) {
            const current = await configuration(job.namespace, await getBots(), true)
            if (!current) throw Object.assign(new Error('Feedback bot configuration cannot be confirmed'), { code: 'budget' })
            if (!current.repos.includes(job.repo) || feedbackRunHash(evidence, targets, current.bot) !== baseHash ||
                current.settings.generation !== generation || (!job.manual && !current.settings.enabled)) throw changed('Feedback configuration changed during analysis')
            if (!job.manual && feedbackWindowEnd(mergedAt) <= Date.now()) throw Object.assign(new Error('Automatic review window ended'), { code: 'feedback-expired', mergedAt })
            for (const repo of new Set([job.repo, job.namespace])) {
              if (!await api.publicRepo(repo, true)) throw Object.assign(new Error('Feedback repository is no longer public'), { code: 'ineligible' })
            }
            if (full) {
              const latest = await api.evidence(job.repo, job.number)
              if (latest.hash !== evidence.hash || (context && batchRunHash(baseHash, latest) !== activeHash)) {
                screenFeedback(latest)
                if (await store.saveEvidence(job, latest) === null) throw changed('Source changed while validating review evidence')
                throw changed('Review discussion changed during analysis')
              }
            }
            const currentSpecs = await getSpecs()
            const currentState = await getState()
            const eligible = targetsFor(evidence, job.namespace, currentSpecs, currentState)
            if (eligible.length !== targets.length || isSpecPr(job.repo, job.number, currentState) ||
                targets.some(t => !eligible.some(s => s.id === t.id && hashBody(s) === t.editorHash && currentState.get(s.id)?.spec_path === t.canonical.path))) throw changed('Target spec changed during analysis')
            if (full) {
              const currentTargets = await targetsWithBodies(api, job.namespace, eligible, currentState)
              if (feedbackRunHash(evidence, currentTargets, current.bot) !== baseHash) throw changed('Target spec changed during analysis')
            }
            await assertPermitted(targets)
            if (lease && !await store.batchCurrent(job, lease)) throw changed('Review batch lease changed during analysis')
          }

          const repositories = new Set([job.repo, job.namespace]).size
          const fullReads = repositories + evidenceCalls + (targets.length ? targets.length + 1 : 0)
          const required = fullReads + (targets.length && evidence.groups.length ? repositories : 0)
          if (Number.isFinite(api.remaining) && api.remaining < required) {
            const code = discoveryCalls > 0 && api.remaining + discoveryCalls >= required ? 'feedback-next-poll'
              : context ? 'batch-incomplete' : 'incomplete'
            throw Object.assign(new Error('Too many review pages or target specs to validate within the feedback request budget'), { code })
          }
          if (context) {
            lease = await store.takeBatch(job, activeHash, targets, generation, mergedAt, runHash)
            if (!lease) return
            if (lease.state.phase === 'claims' && lease.state.verified !== evidence.files.length) {
              const start = lease.state.verified || 0
              if (!lease.state.treeRounds) planBatches(context, [], evidence.files)
              if (lease.state.treeRounds >= 32) throw Object.assign(new Error('The merge tree exceeds the review verification budget'), { code: 'batch-incomplete' })
              const verified = await api.verifyFiles(evidence, start)
              if (verified === start && discoveryCalls) throw Object.assign(new Error('Tree verification needs a fresh poll'), { code: 'feedback-next-poll' })
              const rounds = (lease.state.treeRounds || 0) + 1
              if (verified === start && lease.state.stalled) {
                throw Object.assign(new Error('The merge tree exceeds the review verification budget'), { code: 'batch-incomplete' })
              }
              const next = { phase: 'claims', verified, treeRounds: rounds, stalled: verified === start }
              if (verified === evidence.files.length) next.nextTokens = nextBatchReservation(config.bot, context, next)
              await store.advanceBatch(job, lease, next)
              return
            }
          }
          const step = context ? await batchStep(modelCall, config.bot, evidence, targets, context, lease.state,
            () => verifyCurrent(lease.state.phase !== 'reconcile'), job.attempts > 0)
            : { proposals: targets.length ? await analyzeFeedback(modelCall, config.bot, evidence, targets, () => verifyCurrent(false)) : [] }
          await verifyCurrent(!step.next)
          if (step.next) await store.advanceBatch(job, lease, step.next)
          else await store.recordAnalysis(job, { runHash, evidence, proposals: step.proposals, settingsGeneration: generation, lease, botName: config.bot.name })
        }
      } catch (e) {
        if (e.code === 'feedback-expired') await store.finish(job, e.mergedAt)
        else if (e.code === 'feedback-evidence-limit' || (mergedAt && ['batch-incomplete', 'SENSITIVE_CONTENT'].includes(e.code)) ||
            (lease && job.attempts >= 2 && ['batch-output', 'model-output-invalid'].includes(e.code))) {
          await store.parkOversized(job, e.message, e.mergedAt || mergedAt, lease)
        } else if (e.code === 'unmerged') await store.waitForMerge(job)
        else if (e.code === 'feedback-next-poll' || (e.code === 'budget' && !e.retryAt && api.remaining === 0 && discoveryCalls)) {
          freshPoll.set(job.namespace, job.id)
          await store.defer(job, 0, lease)
        } else if (e.code === 'budget') await store.defer(job, e.retryAt ? Math.max(0, e.retryAt - Date.now()) : 60000, lease)
        else if (e.code === 'feedback-changed' && lease) await store.cancelBatch(job, lease)
        else if (['ineligible', 'inaccessible'].includes(e.code) || (lease && e.status === 403)) await store.unavailable(job, e.message, lease)
        else await store.fail(job, e, lease)
      }
    }
    await processJob(job)
    const visible = await deps.permittedTargets(specs.filter(s => s.admitted && !s.trait && publicSpec(s)).map(s => s.id))
    if (deps.applyProposals) {
      const byNote = new Map()
      const sources = scans.map(({ ns, repo }) => ({ namespace: ns, repo }))
      const publicRepos = new Map()
      const liveConfigs = new Map()
      async function publicRepo (repo) {
        if (!publicRepos.has(repo)) {
          try { publicRepos.set(repo, await api.publicRepo(repo, true)) } catch (error) {
            if (error.code !== 'inaccessible') throw error
            publicRepos.set(repo, false)
          }
        }
        return publicRepos.get(repo)
      }
      for (const p of await store.queued(20, { withEvidence: false, sources, visibleTargets: [...visible], placementOnly: true })) {
        if (!byNote.has(p.targetNote)) byNote.set(p.targetNote, [])
        byNote.get(p.targetNote).push(p)
      }
      let budget = 3
      for (const [noteId, group] of byNote) {
        const spec = specs.find(sp => sp.id === noteId)
        const st = state.get(noteId) || {}
        const namespace = st.namespace || (spec && spec.namespace)
        if (st.superseded_at) { await store.markPlaced(group, 'unplaced'); continue }
        if (!spec || !visible.has(noteId) || !namespaces.includes(namespace) || st.pr_state !== 'merged') continue
        try {
          if (!liveConfigs.has(namespace)) liveConfigs.set(namespace, await configuration(namespace, bots, true))
          const config = liveConfigs.get(namespace)
          if (!config?.settings.enabled) continue
          const ready = new Map()
          for (const proposal of group) {
            if (proposal.targetNamespace !== namespace || !config.repos.includes(proposal.sourceRepo)) continue
            if (!await publicRepo(proposal.sourceRepo) || !await publicRepo(namespace)) {
              await store.unavailable(proposal.job, 'Feedback repository is no longer public')
              continue
            }
            const revisionRequest = deps.revisionRequestTarget?.(spec, st) === true
            if (revisionRequest || !proposal.discussionId) {
              const thread = await store.linkPending(proposal)
              if (!thread || thread.resolved || revisionRequest || thread.revision_kind === 'revision-request') continue
            }
            const author = proposal.botName || config.bot.name
            if (!ready.has(author)) ready.set(author, [])
            ready.get(author).push(proposal)
          }
          for (const [author, proposals] of ready) {
            if (budget <= 0) break
            if (await store.placePending(noteId, proposals, pending => deps.applyProposals(spec, pending, author))) budget--
          }
        } catch (e) {
          if (![409, 412].includes(e.status) && e.code !== 'budget') console.error(`feedback [${noteId}]:`, e.message)
        }
      }
      const pendingSources = await store.revisionSources?.({ after: revisionSourceCursor, sources, visibleTargets: [...visible] }) || []
      if (!pendingSources.length) revisionSourceCursor = '0'
      for (const job of pendingSources) {
        try {
          if (!await publicRepo(job.repo) || !await publicRepo(job.namespace)) {
            await store.unavailable(job, 'Feedback repository is no longer public')
          }
          revisionSourceCursor = job.id
        } catch (error) {
          if (error.code === 'budget') break
          console.error('feedback source check:', error.message)
          revisionSourceCursor = job.id
        }
      }
    }
    await store.cleanup([...configs].flatMap(([namespace, c]) => c.repos.map(repo => ({ namespace, repo }))), [...visible], unknownProjects)
    health = { ...health, ...await store.status() }
  }

  async function settingsHtml (s) {
    const bots = await getBots()
    const rows = []
    for (const ns of namespaces) {
      // Every namespace gets a row, including one this viewer cannot change:
      // the reason names what the row is waiting on.
      const r = await roles(ns)
      const manageable = canManageFeedback(s, r, deps.isAdmin(s))
      rows.push({ namespace: ns, enabled: (await store.settings(ns)).enabled,
        configured: !!await configuration(ns, bots), manageable,
        reason: settingsReason(manageable, !!r), admin: deps.isAdmin(s) })
    }
    return feedbackSettings(deps.csrfToken(s), rows)
  }

  async function post (req, res, url, s) {
    const form = new URLSearchParams(await deps.readBody(req, 10000))
    if (form.get('csrf') !== deps.csrfToken(s)) { res.writeHead(403).end('bad csrf'); return }
    const ns = form.get('namespace')
    if (!namespaces.includes(ns)) { res.writeHead(404).end('unknown project'); return }
    const r = await roles(ns, true)
    if (!canManageFeedback(s, r, deps.isAdmin(s))) { res.writeHead(403).end('not allowed to manage this project'); return }
    await store.toggle(ns, form.get('enabled') === 'on', s.login)
    deps.redirect(res, '/settings?saved=1')
  }

  async function handle (req, res, url) {
    const s = deps.session(req)
    if (!s) {
      if (req.method === 'GET') deps.startLogin(req, res, '/settings')
      else res.writeHead(401).end('not signed in')
      return
    }
    try {
      if (req.method === 'POST' && url.pathname === '/feedback/settings') await post(req, res, url, s)
      else if (req.method === 'GET') deps.redirect(res, '/settings')
      else res.writeHead(405).end('method not allowed')
    } catch (e) {
      console.warn('feedback request:', e.code || 'unavailable', e.message)
      res.writeHead(['invalid', 'ineligible', 'unmerged'].includes(e.code) ? 400 : 503).end('feedback unavailable; retry after the source or configuration is accessible')
    }
  }

  return { tick, handle, settingsHtml, targetsFor, backfill, get status () { return health } }
}

module.exports = { createFeedbackService }
