const { installFeedbackRetention } = require('./database-admin')
const { feedbackWindowEnd } = require('./feedback-github')
const { randomUUID } = require('node:crypto')

function createFeedbackStore (pool, recordAmendment = null) {
  const tx = async fn => {
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      const result = await fn(db)
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      db.release()
    }
  }
  const hashOf = evidence => {
    const hash = evidence && (evidence.hash || evidence.sourceHash)
    if (typeof hash !== 'string' || !hash) throw new Error('feedback evidence needs a hash')
    return hash
  }
  const jobOf = row => row && ({
    id: String(row.id), namespace: row.namespace, repo: row.repo, number: row.number,
    manual: row.manual, updatedAt: row.provider_updated_at, nextAt: row.next_at,
    attempts: row.attempts, error: row.error, currentHash: row.current_hash,
    analysisGeneration: row.analysis_generation, available: row.available, manualUntil: row.manual_until,
    batchTokens: Number.isSafeInteger(row.batch_tokens) && row.batch_tokens > 0 ? row.batch_tokens : null
  })
  const jobVersion = job => [job.id, job.analysisGeneration, job.currentHash, job.updatedAt, job.available]
  const sameVersion = `id = $1 AND analysis_generation = $2 AND current_hash IS NOT DISTINCT FROM $3
    AND provider_updated_at IS NOT DISTINCT FROM $4 AND available = $5`
  const ensureSettings = async (db, namespace) => db.query(
    'INSERT INTO spec_board_feedback_settings (namespace) VALUES ($1) ON CONFLICT DO NOTHING', [namespace])
  const clearBatch = (db, id) => db.query('DELETE FROM spec_board_feedback_batches WHERE job_id=$1', [id])

  async function migrate () {
    await tx(async db => {
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_settings (
        namespace text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true,
        generation integer NOT NULL DEFAULT 0, changed_at timestamptz NOT NULL DEFAULT now()
      )`)
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_scans (
        key text PRIMARY KEY, value jsonb NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
      )`)
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_jobs (
        id bigserial PRIMARY KEY, namespace text NOT NULL, repo text NOT NULL, number integer NOT NULL,
        provider_updated_at timestamptz, manual boolean NOT NULL DEFAULT false,
        next_at timestamptz DEFAULT now(), attempts integer NOT NULL DEFAULT 0, error text,
        current_hash text, analysis_generation integer NOT NULL DEFAULT 0,
        available boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (namespace, repo, number), CHECK (number > 0)
      )`)
      await db.query('CREATE INDEX IF NOT EXISTS spec_board_feedback_due ON spec_board_feedback_jobs (next_at)')
      const { rows: [prior] } = await db.query("SELECT to_regclass('spec_board_feedback_batches') IS NOT NULL AS batching")
      await db.query(`ALTER TABLE spec_board_feedback_jobs ADD COLUMN IF NOT EXISTS manual_until timestamptz,
        ADD COLUMN IF NOT EXISTS current_run text`)
      if (!prior.batching) {
        await db.query("UPDATE spec_board_feedback_jobs SET manual_until=now()+interval '30 days' WHERE manual")
        await db.query(`UPDATE spec_board_feedback_jobs SET next_at=now() WHERE NOT available AND next_at>now()
          AND error IN ('Changed files exceeds the feedback evidence byte limit','Review evidence exceeds the feedback evidence byte limit',
            'GitHub feedback text exceeds the feedback evidence byte limit')`)
      }
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_batches (
        job_id bigint PRIMARY KEY REFERENCES spec_board_feedback_jobs(id) ON DELETE CASCADE,
        run_hash text NOT NULL, source_hash text NOT NULL, generation integer NOT NULL,
        provider_updated_at timestamptz, settings_generation integer NOT NULL, target_ids text[] NOT NULL,
        state jsonb NOT NULL, ordinal integer NOT NULL DEFAULT 0, expires_at timestamptz NOT NULL,
        lease uuid, lease_until timestamptz, CHECK ((lease IS NULL) = (lease_until IS NULL))
      )`)
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_evidence (
        job_id bigint NOT NULL REFERENCES spec_board_feedback_jobs(id), hash text NOT NULL,
        payload jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (job_id, hash)
      )`)
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_runs (
        job_id bigint NOT NULL REFERENCES spec_board_feedback_jobs(id), hash text NOT NULL,
        generation integer NOT NULL, source_hash text NOT NULL,
        proposal_count integer NOT NULL, payload jsonb, created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (job_id, hash, generation)
      )`)
      if (!prior.batching) await db.query(`UPDATE spec_board_feedback_jobs j SET current_run=(
        SELECT r.hash FROM spec_board_feedback_runs r WHERE r.job_id=j.id AND r.generation=j.analysis_generation
          AND r.source_hash=j.current_hash ORDER BY r.created_at DESC,r.hash LIMIT 1) WHERE j.current_hash IS NOT NULL`)
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_proposals (
        id bigserial PRIMARY KEY, job_id bigint NOT NULL REFERENCES spec_board_feedback_jobs(id),
        target_note text NOT NULL, target_namespace text NOT NULL, group_id text NOT NULL,
        source_hash text NOT NULL, payload jsonb, status text NOT NULL DEFAULT 'pending',
        version integer NOT NULL DEFAULT 1, stale boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(), changed_at timestamptz NOT NULL DEFAULT now(),
        decided_at timestamptz, UNIQUE (job_id, group_id, target_note),
        CHECK (status IN ('pending', 'stale', 'accepted', 'dismissed', 'incorporated'))
      )`)
      await db.query('CREATE INDEX IF NOT EXISTS spec_board_feedback_proposal_namespace ON spec_board_feedback_proposals (target_namespace, changed_at)')
      await db.query(`ALTER TABLE spec_board_feedback_proposals DROP CONSTRAINT IF EXISTS spec_board_feedback_proposals_status_check`)
      await db.query(`ALTER TABLE spec_board_feedback_proposals ADD CONSTRAINT spec_board_feedback_proposals_status_check
        CHECK (status IN ('pending', 'stale', 'placed', 'commented', 'unplaced', 'accepted', 'dismissed', 'incorporated'))`)
      await db.query(`CREATE TABLE IF NOT EXISTS spec_board_feedback_decisions (
        id bigserial PRIMARY KEY, proposal_id bigint REFERENCES spec_board_feedback_proposals(id),
        namespace text NOT NULL, action text NOT NULL, actor jsonb NOT NULL,
        extra jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
      )`)
      await db.query('CREATE INDEX IF NOT EXISTS spec_board_feedback_decision_proposal ON spec_board_feedback_decisions (proposal_id, id)')
      await installFeedbackRetention(db)
    })
  }

  async function settings (namespace) {
    const { rows } = await pool.query('SELECT enabled, generation FROM spec_board_feedback_settings WHERE namespace = $1', [namespace])
    return rows[0] || { enabled: true, generation: 0 }
  }

  async function toggle (namespace, enabled, actor) {
    return tx(async db => {
      await ensureSettings(db, namespace)
      const { rows } = await db.query(`UPDATE spec_board_feedback_settings
        SET enabled = $2, generation = generation + 1, changed_at = now()
        WHERE namespace = $1 RETURNING enabled, generation`, [namespace, !!enabled])
      await db.query(`INSERT INTO spec_board_feedback_decisions (namespace, action, actor, extra)
        VALUES ($1, 'toggle', $2, $3)`, [namespace, JSON.stringify(actor), JSON.stringify(rows[0])])
      await db.query(`DELETE FROM spec_board_feedback_batches b USING spec_board_feedback_jobs j
        WHERE b.job_id=j.id AND j.namespace=$1`, [namespace])
      return rows[0]
    })
  }

  async function scan (key) {
    const { rows } = await pool.query('SELECT value FROM spec_board_feedback_scans WHERE key = $1', [key])
    return rows.length ? rows[0].value : null
  }

  async function queue (db, candidate) {
    const { namespace, repo, number, manual = false, updatedAt = null } = candidate
    await ensureSettings(db, namespace)
    const { rows } = await db.query(`INSERT INTO spec_board_feedback_jobs
      (namespace, repo, number, manual, provider_updated_at,manual_until)
      VALUES ($1, $2, $3, $4, $5,CASE WHEN $4 THEN now()+interval '30 days' END)
      ON CONFLICT (namespace, repo, number) DO UPDATE SET
        manual = spec_board_feedback_jobs.manual OR EXCLUDED.manual,
        manual_until = CASE WHEN EXCLUDED.manual THEN EXCLUDED.manual_until ELSE spec_board_feedback_jobs.manual_until END,
        analysis_generation = spec_board_feedback_jobs.analysis_generation + CASE WHEN EXCLUDED.manual THEN 1 ELSE 0 END,
        provider_updated_at = GREATEST(spec_board_feedback_jobs.provider_updated_at, EXCLUDED.provider_updated_at),
        next_at = CASE WHEN EXCLUDED.manual OR EXCLUDED.provider_updated_at IS NULL
          OR spec_board_feedback_jobs.provider_updated_at IS NULL
          OR EXCLUDED.provider_updated_at > spec_board_feedback_jobs.provider_updated_at
          THEN LEAST(spec_board_feedback_jobs.next_at, now()) ELSE spec_board_feedback_jobs.next_at END
      RETURNING *`, [namespace, repo, number, manual, updatedAt])
    const job = jobOf(rows[0])
    if (manual) await clearBatch(db, job.id)
    else await db.query(`UPDATE spec_board_feedback_batches SET lease=NULL,lease_until=NULL
      WHERE job_id=$1 AND lease IS NOT NULL AND provider_updated_at IS DISTINCT FROM $2`, [job.id, job.updatedAt])
    return job
  }

  async function saveScan (key, value, jobs = []) {
    return tx(async db => {
      for (const job of jobs) await queue(db, job)
      await db.query(`INSERT INTO spec_board_feedback_scans (key, value) VALUES ($1, $2)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, changed_at = now()`, [key, JSON.stringify(value)])
    })
  }

  async function enqueue (namespace, repo, number, manual = false) {
    return tx(db => queue(db, { namespace, repo, number, manual }))
  }

  async function due (limit = 10, namespaces = null) {
    const { rows } = await pool.query(`SELECT * FROM (
      SELECT j.*, CASE WHEN b.state->>'phase' IN ('claims','batch','reconcile') THEN b.state->'nextTokens' END AS batch_tokens,
        row_number() OVER (PARTITION BY j.namespace ORDER BY j.next_at, j.id) AS namespace_rank
      FROM spec_board_feedback_jobs j JOIN spec_board_feedback_settings s USING (namespace)
      LEFT JOIN spec_board_feedback_batches b ON b.job_id=j.id AND b.expires_at>now()
        AND b.generation=j.analysis_generation AND b.source_hash=j.current_hash AND b.settings_generation=s.generation
        AND b.provider_updated_at IS NOT DISTINCT FROM j.provider_updated_at
      WHERE j.next_at <= now() AND (j.manual OR s.enabled)
        AND (b.lease_until IS NULL OR b.lease_until<=now())
        AND ($2::text[] IS NULL OR j.namespace = ANY($2))
      ) due ORDER BY CASE WHEN $2::text[] IS NOT NULL THEN array_position($2, namespace)
        ELSE namespace_rank END, next_at, id LIMIT $1`, [Math.max(1, Math.min(100, limit)), namespaces])
    return rows.map(jobOf)
  }

  async function currentJob (db, job, lease) {
    const current = await db.query(`SELECT 1 FROM spec_board_feedback_jobs WHERE ${sameVersion} FOR UPDATE`, jobVersion(job))
    if (!current.rowCount || !lease) return !!current.rowCount
    return ownsLease(db, job, lease)
  }

  async function ownsLease (db, job, lease) {
    const result = await db.query(`SELECT 1 FROM spec_board_feedback_batches WHERE job_id=$1
      AND lease=$2 AND ordinal=$3 AND run_hash=$4 AND lease_until>clock_timestamp() AND expires_at>clock_timestamp() FOR UPDATE`,
    [job.id, lease.token, lease.ordinal, lease.runHash])
    return !!result.rowCount
  }

  async function reschedule (job, lease, sql, args) {
    await tx(async db => {
      if (!await currentJob(db, job, lease)) return
      await db.query(sql, [...jobVersion(job), ...args])
      if (lease) await db.query('UPDATE spec_board_feedback_batches SET lease=NULL,lease_until=NULL WHERE job_id=$1', [job.id])
    })
  }

  async function defer (job, ms = 86400000, lease) {
    await reschedule(job, lease, `UPDATE spec_board_feedback_jobs SET next_at = now() + $6 * interval '1 millisecond'
      WHERE ${sameVersion}`, [Math.max(0, ms)])
  }

  async function finishWith (db, job, mergedAt) {
    const refresh = !mergedAt || feedbackWindowEnd(mergedAt) > Date.now()
    const { rowCount } = await db.query(`UPDATE spec_board_feedback_jobs SET attempts = 0, error = NULL,
      manual = false, manual_until=NULL, next_at = CASE WHEN $6 THEN now() + interval '1 day' ELSE NULL END
      WHERE ${sameVersion}`, [...jobVersion(job), refresh])
    if (rowCount) await clearBatch(db, job.id)
  }

  async function finish (job, mergedAt) {
    await tx(db => finishWith(db, job, mergedAt))
  }

  async function waitForMerge (job) {
    await pool.query(`UPDATE spec_board_feedback_jobs SET attempts = 0, error = NULL,
      manual = false, next_at = NULL WHERE ${sameVersion}`, jobVersion(job))
  }

  async function fail (job, error, lease) {
    await reschedule(job, lease, `UPDATE spec_board_feedback_jobs SET attempts = attempts + 1, error = $6,
      next_at = now() + LEAST(86400, 60 * power(2, LEAST(attempts, 10))) * interval '1 second'
      WHERE ${sameVersion}`,
    [String(error && error.message ? error.message : error).slice(0, 1000)])
  }

  async function staleProposals (db, jobId) {
    await db.query(`UPDATE spec_board_feedback_proposals SET stale = true,
      status = CASE WHEN status = 'pending' THEN 'stale' ELSE status END,
      version = version + 1, changed_at = now() WHERE job_id = $1 AND NOT stale`, [jobId])
  }

  async function parkOversized (job, reason, mergedAt, lease) {
    const deadline = new Date(feedbackWindowEnd(mergedAt))
    await tx(async db => {
      if (!await currentJob(db, job, lease)) return
      const { rowCount } = await db.query(`UPDATE spec_board_feedback_jobs SET available = false,
        analysis_generation = analysis_generation + 1, attempts = 0, error = $6, manual = false,
        next_at = CASE WHEN manual AND $7::timestamptz <= now() THEN NULL ELSE $7 END
        WHERE ${sameVersion}`, [...jobVersion(job), reason.slice(0, 1000), deadline])
      if (rowCount) { await staleProposals(db, job.id); await clearBatch(db, job.id) }
    })
  }

  async function unavailable (job, reason, lease) {
    await tx(async db => {
      if (!await currentJob(db, job, lease)) return
      const { rowCount } = await db.query(`UPDATE spec_board_feedback_jobs SET available = false, error = $6,
        analysis_generation = analysis_generation + CASE WHEN available THEN 1 ELSE 0 END,
        next_at = now() + interval '1 day' WHERE ${sameVersion}`, [...jobVersion(job), String(reason).slice(0, 1000)])
      if (rowCount) { await staleProposals(db, job.id); await clearBatch(db, job.id) }
    })
  }

  async function saveEvidence (job, evidence) {
    const hash = hashOf(evidence)
    const result = await tx(async db => {
      const { rows: locked } = await db.query(`SELECT * FROM spec_board_feedback_jobs
        WHERE id = $1 AND provider_updated_at IS NOT DISTINCT FROM $2 FOR UPDATE`, [job.id, job.updatedAt])
      if (!locked.length) return null
      if (locked[0].analysis_generation !== (job.analysisGeneration || 0) ||
          (locked[0].current_hash !== (job.currentHash || null) && locked[0].current_hash !== hash)) return null
      await db.query(`INSERT INTO spec_board_feedback_evidence (job_id, hash, payload) VALUES ($1, $2, $3)
        ON CONFLICT (job_id, hash) DO UPDATE SET payload = CASE WHEN spec_board_feedback_evidence.payload IS NULL THEN EXCLUDED.payload
          ELSE spec_board_feedback_evidence.payload || jsonb_build_object('inventory',EXCLUDED.payload->'inventory') END
        WHERE spec_board_feedback_evidence.payload IS NULL OR
          (EXCLUDED.payload ? 'inventory' AND NOT (spec_board_feedback_evidence.payload ? 'inventory'))`, [job.id, hash, JSON.stringify(evidence)])
      if (locked[0].current_hash !== hash) {
        await clearBatch(db, job.id)
        await db.query(`UPDATE spec_board_feedback_proposals SET stale = true,
          status = CASE WHEN status = 'pending' THEN 'stale' ELSE status END,
          version = version + 1, changed_at = now()
          WHERE job_id = $1 AND source_hash <> $2 AND NOT stale`, [job.id, hash])
      }
      const { rows } = await db.query(`UPDATE spec_board_feedback_jobs
        SET current_hash = $2, available = true, error = NULL WHERE id = $1 RETURNING *`, [job.id, hash])
      return jobOf(rows[0])
    })
    if (result) {
      job.currentHash = hash
      job.available = true
    }
    return result
  }

  async function analysisExists (jobId, runHash) {
    const { rows } = await pool.query(`SELECT 1 FROM spec_board_feedback_runs r
      JOIN spec_board_feedback_jobs j ON j.id = r.job_id AND j.analysis_generation = r.generation
      WHERE r.job_id = $1 AND r.hash = $2`, [jobId, runHash])
    return !!rows.length
  }

  async function prepareAnalysis (job, runHash) {
    const generation = await tx(async db => {
      const { rows: [current] } = await db.query(`SELECT current_run FROM spec_board_feedback_jobs WHERE ${sameVersion} FOR UPDATE`, jobVersion(job))
      if (!current) return null
      if (current.current_run === runHash) return job.analysisGeneration
      const replacing = current.current_run !== null
      if (replacing) {
        await clearBatch(db, job.id)
        await db.query(`UPDATE spec_board_feedback_proposals SET status='stale',stale=true,version=version+1,changed_at=now()
          WHERE job_id=$1 AND status='pending'`, [job.id])
      }
      const { rows: [updated] } = await db.query(`UPDATE spec_board_feedback_jobs SET current_run=$2,
        analysis_generation=analysis_generation+$3 WHERE id=$1 RETURNING analysis_generation`, [job.id, runHash, Number(replacing)])
      return updated.analysis_generation
    })
    if (generation === null) return false
    job.analysisGeneration = generation
    return true
  }

  async function takeBatch (job, runHash, targets, settingsGeneration, mergedAt, completedHash = runHash) {
    return tx(async db => {
      const { rows: [settings] } = await db.query('SELECT * FROM spec_board_feedback_settings WHERE namespace=$1 FOR SHARE', [job.namespace])
      if (!settings || settings.generation !== settingsGeneration || (!job.manual && !settings.enabled) || !await currentJob(db, job)) return null
      if ((await db.query('SELECT 1 FROM spec_board_feedback_runs WHERE job_id=$1 AND hash=$2 AND generation=$3',
        [job.id, completedHash, job.analysisGeneration])).rowCount) return null
      await db.query(`DELETE FROM spec_board_feedback_batches WHERE job_id=$1 AND
        (run_hash<>$2 OR generation<>$3 OR settings_generation<>$4 OR source_hash<>$5)`,
      [job.id, runHash, job.analysisGeneration, settingsGeneration, job.currentHash])
      await db.query(`INSERT INTO spec_board_feedback_batches
        (job_id,run_hash,source_hash,generation,provider_updated_at,settings_generation,target_ids,state,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'{"phase":"claims"}', $8) ON CONFLICT DO NOTHING`,
      [job.id, runHash, job.currentHash, job.analysisGeneration, job.updatedAt, settingsGeneration, targets.map(t => t.id),
        job.manual ? job.manualUntil : new Date(feedbackWindowEnd(mergedAt))])
      const { rows: [batch] } = await db.query(`UPDATE spec_board_feedback_batches
        SET lease=$2,lease_until=now()+interval '10 minutes',provider_updated_at=$3
        WHERE job_id=$1 AND (lease IS NULL OR lease_until<=now()) AND expires_at>now() RETURNING state,ordinal,lease`, [job.id, randomUUID(), job.updatedAt])
      return batch ? { state: batch.state, ordinal: batch.ordinal, token: batch.lease, runHash, completedHash } : null
    })
  }

  async function batchCurrent (job, lease) {
    return tx(db => currentJob(db, job, lease))
  }

  async function cancelBatch (job, lease) {
    await tx(async db => {
      if (await currentJob(db, job, lease)) await clearBatch(db, job.id)
    })
  }

  async function advanceBatch (job, lease, state) {
    return tx(async db => {
      if (!await currentJob(db, job, lease)) return false
      await db.query(`UPDATE spec_board_feedback_batches SET state=$2,ordinal=ordinal+1,lease=NULL,lease_until=NULL WHERE job_id=$1`,
        [job.id, JSON.stringify(state)])
      await db.query('UPDATE spec_board_feedback_jobs SET attempts=0,error=NULL,next_at=now() WHERE id=$1', [job.id])
      return true
    })
  }

  async function recordAnalysis (job, { runHash, evidence, proposals, settingsGeneration, lease, botName }) {
    const hash = hashOf(evidence)
    return tx(async db => {
      const { rows: options } = await db.query('SELECT * FROM spec_board_feedback_settings WHERE namespace = $1 FOR UPDATE', [job.namespace])
      const option = options[0]
      if (!job.manual && (!option || !option.enabled || option.generation !== settingsGeneration)) {
        return { stored: false, reason: 'settings changed' }
      }
      const { rows: jobs } = await db.query(`SELECT * FROM spec_board_feedback_jobs
        WHERE id = $1 AND provider_updated_at IS NOT DISTINCT FROM $2 FOR UPDATE`, [job.id, job.updatedAt])
      const current = jobs[0]
      if (!current || !current.available || current.current_hash !== hash || current.analysis_generation !== (job.analysisGeneration || 0) ||
          (current.manual && current.manual_until && current.manual_until <= new Date())) {
        return { stored: false, reason: 'source or analysis generation changed' }
      }
      if (lease && (lease.state.phase !== 'reconcile' || lease.completedHash !== runHash || current.current_run !== runHash ||
          option?.generation !== settingsGeneration || !await ownsLease(db, job, lease))) {
        return { stored: false, reason: 'batch lease changed' }
      }
      const { rows: inserted } = await db.query(`INSERT INTO spec_board_feedback_runs
        (job_id, hash, generation, source_hash, proposal_count) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT DO NOTHING RETURNING job_id`, [job.id, runHash, current.analysis_generation, hash, proposals.length])
      if (!inserted.length) return { stored: false, reason: 'already analyzed' }
      await db.query(`UPDATE spec_board_feedback_proposals SET status = 'stale', stale = true,
        version = version + 1, changed_at = now() WHERE job_id = $1 AND status = 'pending'`, [job.id])
      for (const proposal of proposals) {
        if (proposal.sourceHash !== hash || proposal.targetNamespace !== job.namespace) throw new Error('feedback proposal source or namespace mismatch')
        await db.query(`UPDATE spec_board_feedback_proposals SET stale = true,
          version = version + 1, changed_at = now()
          WHERE job_id = $1 AND group_id = $2 AND target_note = $3 AND NOT stale
            AND status IN ('accepted', 'dismissed', 'incorporated')
            AND (source_hash <> $4 OR payload #>> '{canonical,hash}' IS DISTINCT FROM $5
              OR payload ->> 'editorHash' IS DISTINCT FROM $6)`,
        [job.id, proposal.groupId, proposal.targetNote, hash, proposal.canonical && proposal.canonical.hash, proposal.editorHash])
        const { rows: [saved] } = await db.query(`INSERT INTO spec_board_feedback_proposals
          (job_id, target_note, target_namespace, group_id, source_hash, payload)
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (job_id, group_id, target_note) DO UPDATE SET
            payload = EXCLUDED.payload, source_hash = EXCLUDED.source_hash,
            target_namespace = EXCLUDED.target_namespace, status = 'pending', stale = false,
            version = spec_board_feedback_proposals.version + 1, changed_at = now()
          WHERE spec_board_feedback_proposals.status IN ('pending', 'stale') AND spec_board_feedback_proposals.payload IS NOT NULL
          RETURNING id,version`,
        [job.id, proposal.targetNote, proposal.targetNamespace, proposal.groupId, hash, JSON.stringify({ ...proposal, analysisHash: runHash, botName })])
        if (saved && recordAmendment) {
          const thread = await recordAmendment(db, { ...proposal, id: saved.id, botName })
          if (thread.resolved) await markPlaced([saved], 'unplaced', db)
        }
      }
      await finishWith(db, job, evidence.mergedAt || (evidence.pr && evidence.pr.merged_at))
      return { stored: true, count: proposals.length }
    })
  }

  const select = withEvidence => `SELECT p.*, row_to_json(j) AS job, ${withEvidence ? 'e.payload' : 'NULL'} AS evidence,
    ${recordAmendment ? 't.id' : 'NULL'} AS discussion_id,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('action', d.action, 'actor', d.actor,
      'extra', d.extra, 'at', d.created_at) ORDER BY d.id)
      FROM spec_board_feedback_decisions d WHERE d.proposal_id = p.id), '[]'::jsonb) AS audit
    FROM spec_board_feedback_proposals p JOIN spec_board_feedback_jobs j ON j.id = p.job_id
    ${recordAmendment ? 'LEFT JOIN spec_board_review_threads t ON t.amendment_proposal_id=p.id' : ''}
    ${withEvidence ? 'LEFT JOIN spec_board_feedback_evidence e ON e.job_id = p.job_id AND e.hash = p.source_hash' : ''}`
  const proposalOf = row => row && ({
    ...(row.payload || {}), id: row.id, version: row.version, status: row.status,
    discussionId: row.discussion_id,
    stale: row.stale, targetNote: row.target_note, targetNamespace: row.target_namespace,
    groupId: row.group_id, sourceHash: row.source_hash,
    createdAt: row.created_at, changedAt: row.changed_at, decidedAt: row.decided_at,
    purged: row.payload == null, job: jobOf(row.job), evidence: row.evidence,
    currentSourceHash: row.job.current_hash, sourceRepo: row.job.repo, sourceNumber: row.job.number,
    audit: row.audit
  })

  async function queued (limit = 20, { withEvidence = true, sources = null, visibleTargets = null, placementOnly = false } = {}) {
    const { rows } = await pool.query(`${select(withEvidence)}
      WHERE p.status = 'pending' AND NOT p.stale AND p.payload IS NOT NULL AND j.available AND p.source_hash=j.current_hash AND p.target_namespace=j.namespace
        AND ($2::jsonb IS NULL OR EXISTS (SELECT 1 FROM jsonb_to_recordset($2) AS s(namespace text,repo text)
          WHERE s.namespace=j.namespace AND s.repo=j.repo))
        AND ($3::text[] IS NULL OR p.target_note=ANY($3))
        ${recordAmendment && placementOnly ? "AND t.revision_kind IS DISTINCT FROM 'revision-request'" : ''}
      ORDER BY ${recordAmendment ? '(t.id IS NULL) DESC,' : ''}p.id LIMIT $1`,
    [Math.max(1, Math.min(200, limit)), sources && JSON.stringify(sources), visibleTargets])
    return rows.map(proposalOf)
  }

  async function revisionSources ({ after, sources, visibleTargets }) {
    if (!recordAmendment || !sources.length || !visibleTargets.length) return []
    const { rows } = await pool.query(`SELECT j.* FROM spec_board_feedback_jobs j
      WHERE j.id>$1 AND j.available AND EXISTS (SELECT 1 FROM jsonb_to_recordset($2) AS s(namespace text,repo text)
        WHERE s.namespace=j.namespace AND s.repo=j.repo)
        AND EXISTS (SELECT 1 FROM spec_board_feedback_proposals p
          JOIN spec_board_review_threads t ON t.amendment_proposal_id=p.id
          WHERE p.job_id=j.id AND p.target_note=ANY($3::text[]) AND p.status='pending' AND NOT p.stale
            AND p.source_hash=j.current_hash AND t.revision_kind='revision-request' AND NOT t.resolved)
      ORDER BY j.id LIMIT 10`, [after, JSON.stringify(sources), visibleTargets])
    return rows.map(jobOf)
  }

  async function linkPending (proposal) {
    return tx(async db => {
      const { rows: [row] } = await db.query(`SELECT p.* FROM spec_board_feedback_proposals p
        JOIN spec_board_feedback_jobs j ON j.id=p.job_id JOIN spec_board_feedback_settings s ON s.namespace=j.namespace
        WHERE p.id=$1 AND p.version=$2 AND p.status='pending' AND NOT p.stale AND p.payload IS NOT NULL
        AND p.target_namespace=j.namespace AND j.available AND j.current_hash=p.source_hash AND s.enabled
        FOR UPDATE OF p FOR SHARE OF j,s`, [proposal.id, proposal.version])
      if (!row) return null
      const thread = await recordAmendment(db, { ...row.payload, id: row.id, targetNote: row.target_note, targetNamespace: row.target_namespace })
      if (thread.resolved) await markPlaced([row], 'unplaced', db)
      return thread
    })
  }

  async function markPlaced (proposals, status, db = pool) {
    if (!['placed', 'commented', 'unplaced'].includes(status)) throw new Error('unknown placement status')
    if (!proposals.length) return 0
    const { rowCount } = await db.query(`UPDATE spec_board_feedback_proposals p
      SET status=$3, version=p.version+1, decided_at=now(), changed_at=now()
      FROM unnest($1::bigint[],$2::int[]) AS wanted(id,version)
      WHERE p.id=wanted.id AND p.version=wanted.version AND p.status='pending'`,
    [proposals.map(p => p.id), proposals.map(p => p.version), status])
    return rowCount
  }

  async function placePending (noteId, proposals, apply) {
    return tx(async db => {
      // Resolution locks its thread before the proposal. Use the same order and leave busy work queued.
      const { rows: threads } = await db.query(`SELECT amendment_proposal_id AS id FROM spec_board_review_threads
        WHERE note_id=$1 AND amendment_proposal_id=ANY($2::bigint[]) AND NOT resolved
          AND revision_kind IS DISTINCT FROM 'revision-request'
        ORDER BY id FOR SHARE SKIP LOCKED`, [noteId, proposals.map(p => p.id)])
      if (!threads.length) return false
      const { rows } = await db.query(`SELECT p.id FROM spec_board_feedback_proposals p
        JOIN spec_board_feedback_jobs j ON j.id=p.job_id JOIN spec_board_feedback_settings s ON s.namespace=j.namespace
        JOIN unnest($1::bigint[],$2::int[]) AS wanted(id,version) ON p.id=wanted.id AND p.version=wanted.version
        WHERE p.id=ANY($3::bigint[]) AND p.target_note=$4 AND p.target_namespace=j.namespace
          AND p.status='pending' AND NOT p.stale AND p.payload IS NOT NULL AND j.available AND j.current_hash=p.source_hash AND s.enabled
        ORDER BY p.id FOR UPDATE OF p SKIP LOCKED FOR SHARE OF j,s SKIP LOCKED`,
      [proposals.map(p => p.id), proposals.map(p => p.version), threads.map(t => t.id), noteId])
      const current = new Set(rows.map(row => row.id))
      const pending = proposals.filter(p => current.has(p.id))
      if (!pending.length) return false
      const result = await apply(pending)
      if (!result) return false
      for (const status of ['placed', 'commented']) {
        const ids = new Set(result[status])
        await markPlaced(pending.filter(p => ids.has(p.id)), status, db)
      }
      return true
    })
  }

  async function status () {
    const { rows } = await pool.query(`SELECT
      (SELECT count(*)::integer FROM spec_board_feedback_jobs WHERE next_at <= now()) AS due,
      (SELECT count(*)::integer FROM spec_board_feedback_jobs WHERE error IS NOT NULL) AS failing,
      (SELECT count(*)::integer FROM spec_board_feedback_proposals WHERE status = 'pending') AS pending,
      (SELECT count(*)::integer FROM spec_board_feedback_batches WHERE expires_at>now()) AS batching,
      (SELECT count(*)::integer FROM spec_board_feedback_proposals WHERE stale) AS stale,
      (SELECT count(*)::integer FROM spec_board_feedback_settings WHERE NOT enabled) AS paused`)
    return rows[0]
  }

  async function problems (namespaces, limit = 50) {
    const { rows } = await pool.query(`SELECT namespace, repo, number, error, next_at
      FROM spec_board_feedback_jobs WHERE error IS NOT NULL AND namespace = ANY($1::text[])
      ORDER BY next_at NULLS LAST, id LIMIT $2`, [namespaces, Math.max(1, Math.min(100, limit))])
    return rows.map(row => ({ namespace: row.namespace, repo: row.repo, number: row.number, error: row.error, nextAt: row.next_at }))
  }

  async function cleanup (sources, visibleTargets, unknownProjects = []) {
    return tx(async db => {
      await db.query(`UPDATE spec_board_feedback_jobs j SET next_at=NULL,manual=false,attempts=0,
        error='The review expired before analysis finished'
        WHERE (j.manual AND j.manual_until<=now()) OR EXISTS (SELECT 1 FROM spec_board_feedback_batches b WHERE b.job_id=j.id
          AND b.generation=j.analysis_generation AND b.provider_updated_at IS NOT DISTINCT FROM j.provider_updated_at AND b.expires_at<=now())`)
      await db.query(`DELETE FROM spec_board_feedback_batches b USING spec_board_feedback_jobs j WHERE b.job_id=j.id
        AND (b.expires_at<=now() OR ($2::text[] IS NOT NULL AND NOT (b.target_ids <@ $2)) OR ($1::jsonb IS NOT NULL AND j.namespace<>ALL($3) AND NOT EXISTS
          (SELECT 1 FROM jsonb_to_recordset($1) AS s(namespace text,repo text) WHERE s.namespace=j.namespace AND s.repo=j.repo)))`,
      [sources ? JSON.stringify(sources) : null, visibleTargets ?? null, unknownProjects])
      const proposals = await db.query(`UPDATE spec_board_feedback_proposals SET payload = NULL
        WHERE status IN ('placed', 'commented', 'unplaced', 'dismissed', 'incorporated') AND decided_at < now() - interval '90 days' AND payload IS NOT NULL`)
      const evidence = await db.query(`UPDATE spec_board_feedback_evidence e SET payload = NULL
        WHERE e.payload IS NOT NULL AND e.created_at < now() - interval '90 days'
          AND NOT EXISTS (SELECT 1 FROM spec_board_feedback_proposals p
            WHERE p.job_id = e.job_id AND p.source_hash = e.hash AND p.payload IS NOT NULL)`)
      await db.query(`UPDATE spec_board_feedback_runs r SET payload = NULL
        WHERE r.payload IS NOT NULL`)
      await db.query('SELECT specdoc_purge_feedback_reasons()')
      return { proposals: proposals.rowCount, evidence: evidence.rowCount }
    })
  }

  return { migrate, settings, toggle, scan, saveScan, enqueue, due, defer, finish, waitForMerge, fail, saveEvidence,
    unavailable, parkOversized, prepareAnalysis, analysisExists, takeBatch, batchCurrent, cancelBatch, advanceBatch, recordAnalysis,
    linkPending: recordAmendment ? linkPending : null, placePending: recordAmendment ? placePending : null,
    queued, revisionSources, markPlaced, status, problems, cleanup }
}

module.exports = { createFeedbackStore }
