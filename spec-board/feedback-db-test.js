const assert = require('assert/strict')
const crypto = require('crypto')
const { Pool } = require('pg')
const { createFeedbackStore } = require('./feedback-store')

const connectionString = process.env.FEEDBACK_TEST_DATABASE_URL
if (!connectionString) {
  console.error('Set FEEDBACK_TEST_DATABASE_URL to an explicit PostgreSQL test database.')
  process.exit(1)
}

async function main () {
  const schema = 'feedback_test_' + crypto.randomBytes(12).toString('hex')
  const admin = new Pool({ connectionString, max: 1 })
  let pool
  let created = false
  try {
    await admin.query(`CREATE SCHEMA ${schema}`)
    created = true
    pool = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 })
    assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema)
    let store = createFeedbackStore(pool)
    await store.migrate()
    await store.migrate()
    const actor = { uid: 'owner-1', login: 'owner' }
    const evidence = hash => ({ hash, mergedAt: new Date().toISOString(), sources: [{ id: 'comment:1', body: 'Persist the deadline.' }] })
    const proposal = (hash, extra = {}) => ({
      targetNote: 'note-one', targetNamespace: 'spec/project', groupId: 'thread:1',
      anchor: 'R1', quote: 'Keep the deadline.', amendment: 'Persist the deadline across restarts.',
      rationale: 'The implementation review identified restart behavior.', sourceIds: ['comment:1'],
      sourceHash: hash, canonical: { commit: 'commit-1', blob: 'blob-1', body: 'Keep the deadline.', hash: 'canonical-1', path: 'specs/001-deadline.md' },
      editorHash: 'editor-1', ...extra
    })
    const ready = async (number, hash = 'source-1', manual = false) => {
      const job = await store.enqueue('spec/project', 'code/project', number, manual)
      return store.saveEvidence(job, evidence(hash))
    }
    const publish = async (job, hash, runHash = 'run-1', changes = {}) => store.recordAnalysis(job, {
      runHash, evidence: evidence(hash), proposals: [proposal(hash)],
      settingsGeneration: (await store.settings(job.namespace)).generation, ...changes
    })
    const forJob = async job => (await pool.query('SELECT * FROM spec_board_feedback_proposals WHERE job_id = $1 ORDER BY id', [job.id])).rows

    assert.deepEqual(await store.settings('spec/project'), { enabled: true, generation: 0 })
    await store.saveScan('discovery', { cursor: '2026-09-01', page: 2 }, [
      { namespace: 'spec/project', repo: 'code/project', number: 1, updatedAt: '2026-09-01T00:00:00Z' }
    ])
    await store.saveScan('discovery', { cursor: '2026-09-01', page: 2 }, [
      { namespace: 'spec/project', repo: 'code/project', number: 1, updatedAt: '2026-09-01T00:00:00Z' }
    ])
    assert.equal((await store.due()).length, 1)
    await assert.rejects(store.saveScan('discovery', { cursor: 'lost' }, [
      { namespace: 'spec/project', repo: 'code/project', number: 2 },
      { namespace: 'spec/project', repo: 'code/project', number: 0 }
    ]), /check constraint/)
    assert.deepEqual(await store.scan('discovery'), { cursor: '2026-09-01', page: 2 })
    assert.equal((await store.due()).length, 1)

    let job = await ready(1)
    assert.deepEqual(await publish(job, 'source-1'), { stored: true, count: 1 })
    store = createFeedbackStore(pool)
    assert.equal(await store.analysisExists(job.id, 'run-1'), true)
    assert.equal((await publish(job, 'source-1')).stored, false)
    const [first] = await forJob(job)
    assert.equal((await forJob(job)).length, 1)
    assert.equal(first.payload.amendment, proposal('source-1').amendment)
    assert.equal(first.status, 'pending')
    await store.saveEvidence(job, { ...evidence('source-1'), inventory: { count: 1 }, sources: [{ id: 'comment:1', body: 'A conflicting payload under the same hash.' }] })
    let waiting = await store.queued()
    assert.ok(waiting.some(p => p.id === first.id))
    assert.equal(waiting.find(p => p.id === first.id).evidence.sources[0].body, 'Persist the deadline.')
    assert.equal(waiting.find(p => p.id === first.id).evidence.inventory.count, 1)
    assert.equal(waiting.find(p => p.id === first.id).sourceRepo, 'code/project')

    assert.equal(await store.markPlaced([first.id], 'placed'), 1)
    assert.equal(await store.markPlaced([first.id], 'placed'), 0, 'placement is recorded once')
    await assert.rejects(store.markPlaced([first.id], 'accepted'), /placement status/)
    assert.ok(!(await store.queued()).some(p => p.id === first.id))
    assert.equal((await forJob(job))[0].status, 'placed')

    const changedJob = await store.saveEvidence(job, evidence('source-2'))
    await publish(changedJob, 'source-2', 'run-2', { proposals: [proposal('source-2', { amendment: 'Changed wording after placement.' })] })
    const [afterChange] = await forJob(job)
    assert.equal(afterChange.status, 'placed', 'a placed suggestion is not re-queued by a new analysis')
    assert.equal(afterChange.payload.amendment, proposal('source-1').amendment)

    const staleJob = await ready(4)
    const staleReader = { ...staleJob }
    await publish(staleJob, 'source-1')
    const nextJob = await store.saveEvidence(staleJob, evidence('source-new'))
    assert.equal(await store.saveEvidence(staleReader, evidence('source-1')), null)
    assert.equal((await publish(staleJob, 'source-1', 'obsolete-run')).stored, false)
    assert.equal(await store.analysisExists(staleJob.id, 'obsolete-run'), false)
    const beforeRollback = await forJob(staleJob)
    await assert.rejects(publish(nextJob, 'source-new', 'invalid-run', {
      proposals: [proposal('source-new', { targetNamespace: 'other/namespace' })]
    }), /namespace mismatch/)
    assert.equal(await store.analysisExists(staleJob.id, 'invalid-run'), false)
    assert.deepEqual(await forJob(staleJob), beforeRollback)
    await publish(nextJob, 'source-new', 'run-new')
    const [requeued] = await forJob(staleJob)
    assert.equal(requeued.status, 'pending')
    assert.equal(requeued.payload.sourceHash, 'source-new', 'a pending proposal follows its source')

    const racingJob = await ready(5)
    const generation = (await store.settings(racingJob.namespace)).generation
    assert.deepEqual(await store.toggle(racingJob.namespace, false, actor), { enabled: false, generation: generation + 1 })
    assert.ok(!(await store.due(100)).some(j => j.namespace === racingJob.namespace && !j.manual))
    const disabled = await publish(racingJob, 'source-1', 'paused-run', { settingsGeneration: generation })
    assert.equal(disabled.stored, false)
    await store.toggle(racingJob.namespace, true, actor)

    const lockedGeneration = (await store.settings(racingJob.namespace)).generation
    const holder = await pool.connect()
    await holder.query('BEGIN')
    await holder.query('SELECT namespace FROM spec_board_feedback_settings WHERE namespace = $1 FOR UPDATE', [racingJob.namespace])
    const waitingPublication = store.recordAnalysis(racingJob, {
      runHash: 'locked-toggle-run', evidence: evidence('source-1'), proposals: [proposal('source-1')], settingsGeneration: lockedGeneration
    })
    await holder.query('UPDATE spec_board_feedback_settings SET enabled = false, generation = generation + 1 WHERE namespace = $1', [racingJob.namespace])
    await holder.query('COMMIT')
    holder.release()
    assert.equal((await waitingPublication).stored, false)
    await store.toggle(racingJob.namespace, true, actor)
    assert.equal((await publish(racingJob, 'source-1', 'paused-run', { settingsGeneration: generation })).stored, false)
    await store.toggle(racingJob.namespace, false, actor)
    await store.migrate()
    store = createFeedbackStore(pool)
    assert.equal((await store.settings(racingJob.namespace)).enabled, false)
    const manualJob = await ready(6, 'manual-source', true)
    assert.ok((await store.due(100)).some(j => j.id === manualJob.id))
    assert.equal((await publish(manualJob, 'manual-source')).stored, true)
    assert.equal((await pool.query('SELECT manual FROM spec_board_feedback_jobs WHERE id = $1', [manualJob.id])).rows[0].manual, false)
    const oldManual = await ready(60, 'unchanged-old-source', true)
    await store.finish(oldManual, '2020-01-01T00:00:00Z')
    const finished = await pool.query('SELECT manual, next_at FROM spec_board_feedback_jobs WHERE id = $1', [oldManual.id])
    assert.deepEqual(finished.rows[0], { manual: false, next_at: null })
    const reimported = await store.enqueue(oldManual.namespace, oldManual.repo, oldManual.number, true)
    await store.finish(oldManual, '2020-01-01T00:00:00Z')
    assert.ok((await store.due(100)).some(j => j.id === reimported.id && j.manual))
    await store.toggle(racingJob.namespace, true, actor)

    const emptyJob = await ready(7)
    assert.equal((await publish(emptyJob, 'source-1', 'empty-run', { proposals: [] })).stored, true)
    assert.equal(await store.analysisExists(emptyJob.id, 'empty-run'), true)
    assert.equal((await forJob(emptyJob)).length, 0)

    let unavailableJob = await ready(8)
    await publish(unavailableJob, 'source-1')
    const [unavailable] = await forJob(unavailableJob)
    await store.unavailable(unavailableJob, 'repository is private')
    assert.equal((await forJob(unavailableJob))[0].status, 'stale')
    assert.ok(!(await store.queued()).some(p => p.id === unavailable.id), 'a lost source parks its proposals')
    assert.equal((await publish(unavailableJob, 'source-1', 'old-request')).stored, false)
    unavailableJob = await ready(8)
    assert.equal(await store.analysisExists(unavailableJob.id, 'run-1'), false)
    assert.equal((await publish(unavailableJob, 'source-1')).stored, true)
    assert.ok((await store.queued()).some(p => p.id === unavailable.id), 'a source that comes back re-queues')

    const expiringJob = await ready(9)
    await publish(expiringJob, 'source-1')
    const [expiring] = await forJob(expiringJob)
    await store.markPlaced([expiring.id], 'commented')
    await pool.query("UPDATE spec_board_feedback_proposals SET decided_at = now() - interval '91 days' WHERE id = $1", [expiring.id])
    await pool.query("UPDATE spec_board_feedback_evidence SET created_at = now() - interval '91 days' WHERE job_id = $1", [expiringJob.id])
    await pool.query("UPDATE spec_board_feedback_runs SET created_at = now() - interval '91 days' WHERE job_id = $1", [expiringJob.id])
    assert.deepEqual(await store.cleanup(), { proposals: 1, evidence: 1 })
    const [tombstone] = await forJob(expiringJob)
    assert.equal(tombstone.payload, null)
    assert.equal(tombstone.status, 'commented')
    assert.equal((await pool.query('SELECT payload FROM spec_board_feedback_runs WHERE job_id = $1', [expiringJob.id])).rows[0].payload, null)
    assert.ok(!(await store.queued()).some(p => p.id === tombstone.id), 'a purged row never queues')

    const siblings = await ready(599)
    const pair = [proposal('source-1', { groupId: 'closed', amendment: 'Expired amendment text' }),
      proposal('source-1', { groupId: 'active', amendment: 'Active amendment text' })]
    await publish(siblings, 'source-1', 'siblings', { proposals: pair })
    const closed = (await forJob(siblings)).find(p => p.group_id === 'closed')
    await store.markPlaced([closed.id], 'placed')
    await pool.query("UPDATE spec_board_feedback_proposals SET decided_at=now() - interval '91 days' WHERE id=$1", [closed.id])
    await pool.query("UPDATE spec_board_feedback_runs SET payload=$1, created_at=now() - interval '91 days' WHERE job_id=$2", [JSON.stringify(pair), siblings.id])
    await store.cleanup()
    assert.equal((await forJob(siblings)).find(p => p.group_id === 'closed').payload, null)
    assert.equal((await forJob(siblings)).find(p => p.group_id === 'active').payload.amendment, 'Active amendment text')
    assert.equal((await pool.query('SELECT payload FROM spec_board_feedback_runs WHERE job_id=$1', [siblings.id])).rows[0].payload, null)
    assert.equal(await store.analysisExists(siblings.id, 'siblings'), true)

    const dormant = await store.enqueue('spec/waiting', 'code/waiting', 1)
    await store.waitForMerge(dormant)
    assert.deepEqual(await store.due(1, ['spec/waiting']), [])
    assert.deepEqual(await store.problems(['spec/waiting']), [])
    await store.saveScan('waiting', {}, [{ namespace: 'spec/waiting', repo: 'code/waiting', number: 1, updatedAt: new Date().toISOString() }])
    assert.equal((await store.due(1, ['spec/waiting']))[0].id, dormant.id, 'a provider update wakes a dormant unmerged PR')

    for (let number = 100; number < 210; number++) await store.enqueue('busy/namespace', 'busy/code', number)
    const fairJob = await store.enqueue('quiet/namespace', 'quiet/code', 1)
    assert.ok((await store.due(100)).some(j => j.id === fairJob.id))
    assert.equal((await store.due(1, ['quiet/namespace']))[0].id, fairJob.id)
    assert.equal((await store.due(1, ['quiet/namespace', 'busy/namespace']))[0].namespace, 'quiet/namespace')
    assert.equal((await store.due(1, ['busy/namespace', 'quiet/namespace']))[0].namespace, 'busy/namespace')
    assert.deepEqual(await store.due(100, []), [])

    await store.fail(racingJob, new Error('provider timeout'))
    assert.equal((await store.status()).failing, 1)
    assert.deepEqual((await store.problems(['spec/project'])).map(p => [p.repo, p.number, p.error]), [
      ['code/project', racingJob.number, 'provider timeout']
    ])
    assert.deepEqual(await store.problems(['other/namespace']), [])
    await store.defer(racingJob, 0)
    assert.ok((await store.due(100)).some(j => j.id === racingJob.id))

    const candidate = { namespace: 'spec/project', repo: 'code/project', number: 601, updatedAt: '2026-09-01T00:00:00Z' }
    const discoverLimited = updatedAt => store.saveScan('limited', {}, [{ ...candidate, updatedAt }])
    const scheduled = async () => (await store.due(100, [candidate.namespace])).find(j => j.number === candidate.number)
    await discoverLimited(candidate.updatedAt)
    const limited = await ready(candidate.number)
    const pastDecision = proposal('source-1', { groupId: 'closed' })
    await publish(limited, 'source-1', 'before-limit', { proposals: [proposal('source-1'), pastDecision] })
    const placed = (await forJob(limited)).find(p => p.group_id === 'closed')
    await store.markPlaced([placed.id], 'placed')
    const mergedAt = new Date().toISOString()
    const reason = 'Changed files exceed the feedback evidence byte limit'
    await store.parkOversized(limited, reason, mergedAt)
    const parked = (await store.problems([candidate.namespace])).find(p => p.number === candidate.number)
    assert.equal(parked.error, reason)
    assert.equal(parked.nextAt.getTime(), Date.parse(mergedAt) + 30 * 86400000)
    const held = await forJob(limited)
    assert.ok(held.every(p => p.stale))
    assert.equal(held.find(p => p.id === placed.id).status, 'placed')
    assert.equal(held.find(p => p.id !== placed.id).status, 'stale')
    assert.ok(!(await store.queued()).some(p => p.job.id === limited.id))
    assert.equal(await store.saveEvidence(limited, evidence('source-1')), null)
    await store.fail(limited, new Error('late worker'))
    await discoverLimited(candidate.updatedAt)
    assert.equal(await scheduled(), undefined, 'the same discovery version stays parked')

    await discoverLimited('2026-09-02T00:00:00Z')
    const woken = await scheduled()
    assert.equal(woken.available, false)
    assert.equal(woken.attempts, 0)
    assert.equal(woken.error, reason)
    assert.equal(woken.analysisGeneration, limited.analysisGeneration + 1)
    await discoverLimited('2026-09-03T00:00:00Z')
    await store.parkOversized(woken, reason, mergedAt)
    await store.finish(woken, '2020-01-01T00:00:00Z')
    assert.equal(await store.saveEvidence(woken, evidence('obsolete')), null)
    const latest = await scheduled()
    assert.equal(latest.analysisGeneration, woken.analysisGeneration, 'a stale collection cannot park or expire newer work')
    await store.finish(latest, '2020-01-01T00:00:00Z')
    assert.equal(await scheduled(), undefined)
    assert.ok(!(await store.problems([candidate.namespace])).some(p => p.number === candidate.number))

    const manual = await store.enqueue(candidate.namespace, candidate.repo, candidate.number, true)
    await store.parkOversized(manual, reason, '2020-01-01T00:00:00Z')
    const stopped = (await store.problems([candidate.namespace])).find(p => p.number === candidate.number)
    assert.equal(stopped.nextAt, null)
    assert.equal(stopped.error, reason)
    await store.enqueue(candidate.namespace, candidate.repo, candidate.number, true)
    assert.equal((await scheduled()).manual, true)
    const batchJob = await ready(89)
    const gen = (await store.settings(batchJob.namespace)).generation
    const targets = [{ id: 'note-one' }]
    const take = (hash = 'large') => store.takeBatch(batchJob, hash, targets, gen, mergedAt)
    assert.equal(await store.prepareAnalysis(batchJob, 'previous'), true)
    await publish(batchJob, 'source-1', 'previous')
    assert.equal(await store.prepareAnalysis(batchJob, 'large'), true)
    const leases = (await Promise.all([take(), take()])).filter(Boolean)
    assert.equal(leases.length, 1)
    const [firstLease] = leases
    assert.deepEqual(firstLease.state, { phase: 'claims' })
    assert.equal((await forJob(batchJob))[0].status, 'stale')
    assert.equal((await store.status()).batching, 1)
    assert.equal((await publish(batchJob, 'source-1', 'large', { lease: firstLease })).stored, false)
    await pool.query("UPDATE spec_board_feedback_batches SET lease_until=now()-interval '1 second' WHERE job_id=$1", [batchJob.id])
    const resumed = await take()
    assert.equal(resumed.ordinal, firstLease.ordinal)
    assert.notEqual(resumed.token, firstLease.token)
    assert.equal(await store.advanceBatch(batchJob, firstLease, { phase: 'batch' }), false)
    await store.parkOversized(batchJob, 'expired worker', mergedAt, firstLease)
    await store.fail(batchJob, new Error('expired worker'), firstLease)
    assert.equal(await store.batchCurrent(batchJob, resumed), true)
    const next = { phase: 'reconcile', claims: [], count: 1, reports: [[]] }
    assert.equal(await store.advanceBatch(batchJob, resumed, next), true)
    store = createFeedbackStore(pool)
    const final = await take()
    assert.deepEqual(final.state, next)
    assert.equal(final.ordinal, 1)
    assert.equal((await publish(batchJob, 'source-1', 'large', { lease: resumed })).stored, false)
    assert.equal((await publish(batchJob, 'source-1', 'large', { lease: final })).stored, true)
    assert.equal(await take(), null)
    assert.equal((await store.status()).batching, 0)
    await store.prepareAnalysis(batchJob, 'replacement')
    const privateLease = await take('replacement')
    await store.cleanup([{ namespace: batchJob.namespace, repo: batchJob.repo }], ['other'])
    assert.equal(await store.batchCurrent(batchJob, privateLease), false)
    await store.prepareAnalysis(batchJob, 'large')
    assert.equal(await store.analysisExists(batchJob.id, 'large'), false, 'reverting to a stale result requires a fresh analysis')
    assert.equal((await store.queued(20, { withEvidence: false })).every(p => p.evidence === null), true)
    const changed = await take('new target')
    await store.saveEvidence(batchJob, evidence('changed source'))
    assert.equal(await store.advanceBatch(batchJob, changed, next), false)
    const disabledLease = await take('changed source')
    await store.toggle(batchJob.namespace, false, actor)
    assert.equal(await store.batchCurrent(batchJob, disabledLease), false)
    await store.toggle(batchJob.namespace, true, actor)
    const tracked = await ready(91, 'same patch')
    const trackingGeneration = (await store.settings(tracked.namespace)).generation
    const active = (job, editor, identity = 'canonical') => store.takeBatch(job, editor, targets, trackingGeneration, mergedAt, identity)
    await store.prepareAnalysis(tracked, 'canonical')
    const start = await active(tracked, 'first editor text')
    const nextWithBudget = { ...next, nextTokens: 75000 }
    await store.advanceBatch(tracked, start, nextWithBudget)
    assert.equal((await store.due(100)).find(j => j.id === tracked.id).batchTokens, 75000)
    const interrupted = await active(tracked, 'first editor text')
    await store.saveScan('metadata-wake', {}, [{ namespace: tracked.namespace, repo: tracked.repo, number: 91, updatedAt: mergedAt }])
    const wokenBatch = (await store.due(100)).find(j => j.id === tracked.id)
    assert.ok(wokenBatch, 'a provider update releases a leased job for revalidation')
    assert.equal(wokenBatch.batchTokens, null, 'a stale provider stamp cannot defer new evidence')
    assert.equal(await store.advanceBatch(tracked, interrupted, next), false)
    await store.saveEvidence(wokenBatch, evidence('same patch'))
    const continued = await active(wokenBatch, 'first editor text')
    assert.deepEqual(continued.state, nextWithBudget, 'fresh evidence with the same active identity retains the checkpoint')
    assert.equal(continued.ordinal, interrupted.ordinal)
    assert.equal(await store.advanceBatch(wokenBatch, interrupted, next), false)
    assert.equal(await store.advanceBatch(wokenBatch, continued, nextWithBudget), true)
    assert.equal((await store.due(100)).find(j => j.id === tracked.id).batchTokens, 75000)
    const edited = await active(wokenBatch, 'edited during analysis')
    assert.equal(edited.ordinal, 0, 'a changed live editor identity starts a new checkpoint')
    assert.deepEqual(edited.state, { phase: 'claims' })
    await store.advanceBatch(wokenBatch, edited, next)
    const complete = await active(wokenBatch, 'edited during analysis')
    assert.equal((await publish(wokenBatch, 'same patch', 'wrong canonical', { lease: complete })).stored, false)
    assert.equal((await publish(wokenBatch, 'same patch', 'canonical', { lease: complete })).stored, true)
    await store.prepareAnalysis(wokenBatch, 'canonical')
    assert.equal(await store.analysisExists(wokenBatch.id, 'canonical'), true)
    assert.equal(await active(wokenBatch, 'suggestion placed after completion'), null)
    assert.equal((await forJob(wokenBatch))[0].status, 'pending')

    const historical = await ready(90, 'historical', true)
    const manualGeneration = (await store.settings(historical.namespace)).generation
    const oldLease = await store.takeBatch(historical, 'old', targets, manualGeneration, '2020-01-01T00:00:00Z')
    await store.cleanup([], ['note-one'], [historical.namespace])
    assert.equal(await store.batchCurrent(historical, oldLease), true, 'an unreadable roles file keeps its checkpoint')
    await store.cancelBatch(historical, oldLease)
    await store.takeBatch(historical, 'edited target', targets, manualGeneration, '2020-01-01T00:00:00Z')
    const savedDeadline = (await pool.query('SELECT expires_at FROM spec_board_feedback_batches WHERE job_id=$1', [historical.id])).rows[0].expires_at
    assert.equal(savedDeadline.getTime(), historical.manualUntil.getTime(), 'restarting after an edit keeps the manual import deadline')
    await pool.query("UPDATE spec_board_feedback_batches SET expires_at=now()-interval '1 second' WHERE job_id=$1", [historical.id])
    await store.cleanup()
    const expiredJob = (await pool.query('SELECT manual,next_at FROM spec_board_feedback_jobs WHERE id=$1', [historical.id])).rows[0]
    assert.deepEqual(expiredJob, { manual: false, next_at: null })
    const unbatched = await ready(92, 'manual', true)
    await pool.query("UPDATE spec_board_feedback_jobs SET manual_until=now()-interval '1 second' WHERE id=$1", [unbatched.id])
    await store.cleanup()
    const timeout = (await store.problems([unbatched.namespace])).find(p => p.number === 92)
    assert.equal(timeout.nextAt, null)
    assert.match(timeout.error, /expired/i)
    assert.doesNotMatch(timeout.error, /batch/i)
    await pool.query('DROP TABLE spec_board_feedback_batches')
    const oldReason = 'Changed files exceeds the feedback evidence byte limit'
    await pool.query(`INSERT INTO spec_board_feedback_jobs(namespace,repo,number,error,next_at) VALUES
      ('legacy','source',201,$1,now()+interval '5 days'),('legacy','source',202,$1,NULL),
      ('legacy','source',203,'Review summaries exceeds the feedback pagination limit',now()+interval '5 days')`, [oldReason])
    await store.migrate()
    const schedule = () => pool.query(`SELECT number,next_at<=now() AS due FROM spec_board_feedback_jobs WHERE namespace='legacy' ORDER BY number`)
    assert.deepEqual((await schedule()).rows.map(r => r.due), [true, null, false])
    await pool.query("UPDATE spec_board_feedback_jobs SET next_at=now()+interval '5 days' WHERE namespace='legacy' AND number=201")
    await store.migrate()
    assert.deepEqual((await schedule()).rows.map(r => r.due), [false, null, false])
    console.log('feedback persistence tests passed')
  } finally {
    if (pool) await pool.end()
    if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`)
    await admin.end()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
