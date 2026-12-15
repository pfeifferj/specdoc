const crypto = require('crypto')
const { legacyCandidateVersions } = require('./publication-candidate')
const { REVIEW_STATUSES } = require('./review-policy')

const fingerprint = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const subjectKey = value => String(value || '')

function pendingReviewers (review) {
  if (!review || review.public !== true || review.policyKnown !== true ||
      !REVIEW_STATUSES.has(review.status) || review.retired ||
      review.blocked || !Number.isSafeInteger(review.required) || review.required <= 0 ||
      !Array.isArray(review.approvers) || !Array.isArray(review.approved)) return []
  const roster = [...new Set(review.approvers.map(subjectKey))]
  const approved = new Set(review.approved.map(subjectKey))
  if (!roster.length || roster.length > 1000 || review.required > roster.length ||
      roster.some(subject => !/^[1-9]\d{0,19}$/.test(subject))) return []
  if (roster.filter(subject => approved.has(subject)).length >= review.required) return []
  // Ownership affects only mail recipients. Keep the full roster for quorum and versioning.
  const owner = subjectKey(review.ownerSubject)
  return roster.filter(subject => subject !== owner && !approved.has(subject)).sort()
}

function reviewVersion (review, candidateHash = review.candidateHash || review.contentHash, policyHash = review.policyHash) {
  return fingerprint([review.namespace, candidateHash, policyHash, review.required,
    [...new Set((review.approvers || []).map(subjectKey))].sort()])
}

function legacyReviewVersions (review) {
  const candidate = review.spec?.candidate
  if (!candidate || candidate.hash !== review.candidateHash || candidate.policy !== review.policyHash) return []
  return Array.from(legacyCandidateVersions(candidate), ({ hash, policy }) => reviewVersion(review, hash, policy))
}

function reminderCurrent (review, value) {
  return value && value.kind === 'review-attention' && pendingReviewers(review).includes(subjectKey(value.reviewer)) &&
    (reviewVersion(review) === value.reviewVersion || legacyReviewVersions(review).includes(value.reviewVersion))
}

function createReviewReminders ({ db, withTx, loadReview, recipients, enqueue, delayHours = 24, batchLimit = 8 }) {
  if (!Number.isFinite(delayHours) || delayHours < 0 || delayHours > 8760) throw new Error('Invalid review reminder delay')
  const limit = Math.max(1, Math.min(100, batchLimit))

  async function migrate () {
    await db.query(`CREATE TABLE IF NOT EXISTS spec_board_review_reminders (
      note_id text NOT NULL, reviewer text NOT NULL, version text NOT NULL,
      first_seen_at timestamptz NOT NULL DEFAULT now(), queued_at timestamptz, last_attempt_at timestamptz,
      PRIMARY KEY (note_id, reviewer, version))`)
    await db.query('ALTER TABLE spec_board_review_reminders ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz')
    await db.query('ALTER TABLE spec_board_review_reminders ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now()')
    await db.query('CREATE INDEX IF NOT EXISTS spec_board_review_reminders_seen ON spec_board_review_reminders (last_seen_at)')
  }

  async function cleanup () {
    const { rowCount } = await db.query(`DELETE FROM spec_board_review_reminders WHERE (note_id, reviewer, version) IN
      (SELECT r.note_id, r.reviewer, r.version FROM spec_board_review_reminders r
       WHERE r.last_seen_at < now() - interval '90 days'
         OR NOT EXISTS (SELECT 1 FROM "Notes" n WHERE n.shortid=r.note_id)
       ORDER BY r.last_seen_at LIMIT 1000)`)
    return rowCount
  }

  async function observe (noteId) {
    if (!delayHours) return { queued: 0 }
    const review = await loadReview(noteId)
    if (!review || review.policyKnown !== true) return { queued: 0 }
    const version = reviewVersion(review)
    const previous = legacyReviewVersions(review)
    await db.query(`UPDATE spec_board_review_reminders SET last_seen_at=now()
      WHERE note_id=$1 AND version=ANY($2::text[]) AND last_seen_at < now() - interval '1 day'`, [noteId, [version, ...previous]])
    const pending = pendingReviewers(review)
    if (!pending.length) return { queued: 0 }
    // Preserve each reviewer's waiting period, sent reminder and retry backoff
    // when an older version differs only in the feedback bot's policy digest.
    await db.query(`INSERT INTO spec_board_review_reminders AS r
        (note_id, reviewer, version, first_seen_at, queued_at, last_attempt_at)
      SELECT $1, p.reviewer, $3, COALESCE(min(old.first_seen_at), now()), max(old.queued_at), max(old.last_attempt_at)
      FROM unnest($2::text[]) AS p(reviewer)
      LEFT JOIN spec_board_review_reminders old ON old.note_id=$1 AND old.reviewer=p.reviewer AND old.version=ANY($4::text[])
      GROUP BY p.reviewer
      ON CONFLICT (note_id, reviewer, version) DO UPDATE SET
        first_seen_at=least(r.first_seen_at, EXCLUDED.first_seen_at),
        queued_at=greatest(r.queued_at, EXCLUDED.queued_at),
        last_attempt_at=greatest(r.last_attempt_at, EXCLUDED.last_attempt_at)
      WHERE EXCLUDED.first_seen_at < r.first_seen_at OR EXCLUDED.queued_at > COALESCE(r.queued_at, '-infinity')
        OR EXCLUDED.last_attempt_at > COALESCE(r.last_attempt_at, '-infinity')`, [noteId, pending, version, previous])
    const { rows: due } = await db.query(`SELECT 1 FROM spec_board_review_reminders
      WHERE note_id=$1 AND version=$2 AND queued_at IS NULL AND reviewer=ANY($4::text[])
        AND first_seen_at <= now() - ($3 * interval '1 hour')
        AND (last_attempt_at IS NULL OR last_attempt_at < now() - interval '1 hour') LIMIT 1`, [noteId, version, delayHours, pending])
    if (!due.length) return { queued: 0 }
    const backoff = () => db.query(`UPDATE spec_board_review_reminders SET last_attempt_at=now()
      WHERE note_id=$1 AND version=$2 AND queued_at IS NULL
        AND first_seen_at <= now() - ($3 * interval '1 hour')`, [noteId, version, delayHours])
    let fresh
    try { fresh = await loadReview(noteId, db, { refreshPolicy: true }) } catch (error) {
      await backoff()
      throw error
    }
    if (!fresh || fresh.policyKnown !== true) { await backoff(); return { queued: 0 } }
    if (reviewVersion(fresh) !== version) return { queued: 0 }
    let queued = 0
    try {
      await withTx(async client => {
        const { rows } = await client.query(`SELECT reviewer, version FROM spec_board_review_reminders
          WHERE note_id=$1 AND version=$2 AND queued_at IS NULL AND reviewer=ANY($5::text[])
            AND first_seen_at <= now() - ($3 * interval '1 hour')
            AND (last_attempt_at IS NULL OR last_attempt_at < now() - interval '1 hour')
          ORDER BY COALESCE(last_attempt_at, first_seen_at), reviewer LIMIT $4 FOR UPDATE SKIP LOCKED`, [noteId, version, delayHours, limit, pending])
        if (!rows.length) return
        const current = await loadReview(noteId, client, { policySnapshot: fresh.policySnapshot })
        if (!current || current.policyKnown !== true || reviewVersion(current) !== version) return
        const stillPending = new Set(pendingReviewers(current))
        for (const row of rows) {
          if (!stillPending.has(row.reviewer)) continue
          await client.query(`UPDATE spec_board_review_reminders SET last_attempt_at=now()
            WHERE note_id=$1 AND reviewer=$2 AND version=$3`, [noteId, row.reviewer, version])
          const addresses = await recipients(current, row.reviewer, client)
          if (!addresses.length) continue
          await enqueue(current, {
            version: 1, kind: 'review-attention', reviewer: row.reviewer, reviewVersion: version,
            namespace: current.namespace, noteUrl: current.url, url: current.reviewUrl || current.url,
            line: `Your review is needed on "${current.title}".`, reasons: ['review-requested']
          }, addresses, client)
          await client.query(`UPDATE spec_board_review_reminders SET queued_at=now()
            WHERE note_id=$1 AND reviewer=$2 AND version=$3`, [noteId, row.reviewer, version])
          queued++
        }
      })
    } catch (error) {
      await backoff()
      throw error
    }
    return { queued }
  }

  async function partition (rows, email) {
    const loaded = new Map()
    const visible = []
    const deferred = []
    const unavailable = []
    for (const row of rows) {
      if (row.event?.kind !== 'review-attention') { visible.push(row); continue }
      if (!delayHours) continue
      if (!loaded.has(row.note_id)) loaded.set(row.note_id, await loadReview(row.note_id, db, { refreshPolicy: true }))
      const review = loaded.get(row.note_id)
      if (review?.public && review.policyKnown !== true) { deferred.push(row); unavailable.push(row); continue }
      if (!reminderCurrent(review && { ...review, blocked: false }, row.event)) continue
      if (email) {
        const addresses = await recipients(review, row.event.reviewer, db)
        if (!addresses.some(address => address.email.toLowerCase() === email.toLowerCase())) continue
      }
      if (review.blocked) deferred.push(row)
      else visible.push(row)
    }
    return { visible, deferred, unavailable }
  }

  async function filter (rows, email) {
    const result = await partition(rows, email)
    if (result.deferred.length) throw new Error('Review reminders are waiting for policy or discussion resolution')
    return result.visible
  }

  return { migrate, cleanup, observe, filter, partition }
}

module.exports = { createReviewReminders, pendingReviewers, reviewVersion, reminderCurrent }
