'use strict'

const DiffMatchPatch = require('diff-match-patch')
const { canonical, candidate, digest } = require('./publication-candidate')
const { headingTitle, openCommentEnds } = require('./approval-candidate')

// HedgeDoc keeps the first document in lastContent, forward patches between
// revisions, and a full copy of the latest document. Older rows may contain
// the literal string "null" where the editor cleared their full copy.
async function * revisionSources (db, noteId) {
  const dmp = new DiffMatchPatch()
  let previous = null
  let time = null
  let id = null
  while (true) {
    const { rows } = await db.query(`SELECT id, "createdAt"::text AS time, content, "lastContent", patch, length
      FROM "Revisions" WHERE "noteId"=$1
        AND ($2::timestamptz IS NULL OR ("createdAt",id)>($2::timestamptz,$3::uuid))
      ORDER BY "createdAt",id LIMIT 32`, [noteId, time, id])
    for (const row of rows) {
      if (row.content != null && row.content.length === row.length && row.content !== 'null') {
        previous = row.content
      } else if (row.lastContent != null && row.lastContent.length === row.length && !row.patch) {
        previous = row.lastContent
      } else if (previous != null && row.patch) {
        try {
          const [content, applied] = dmp.patch_apply(dmp.patch_fromText(row.patch), previous)
          previous = applied.every(Boolean) && content.length === row.length ? content : null
        } catch {
          previous = null
        }
      } else {
        previous = null
      }
      if (previous != null) yield previous
    }
    if (rows.length < 32) return
    const last = rows[rows.length - 1]
    time = last.time
    id = last.id
  }
}

// Roles are fetched from GitHub at runtime. Their digest is already part of
// the signed candidate. Only the resulting area needs to be recovered from
// the note or board state. Every reconstruction must match the complete hash.
function editorCandidates (row, content, { specsFromRows, stripFrontmatter, slug }) {
  const [spec] = specsFromRows([{ ...row, content }], new Map([[row.shortid, row]]))
  if (!spec) return []
  const value = candidate(spec, stripFrontmatter(content)).value
  const areas = new Set([row.category, spec.area, spec.area && slug(spec.area), '',
    ...spec.tags.filter(tag => /^[\w.-]+$/.test(tag))])
  const titles = new Set([value.title])
  if (content !== row.content && spec.titleFromHeading && value.body.includes('{>>')) {
    const title = headingTitle(value.body)
    if (title !== null) titles.add(title)
  }
  return [...areas].filter(area => typeof area === 'string')
    .flatMap(area => [...titles].map(title => ({ ...value, area, title })))
}

async function backfillApprovalCandidates (db, parsers) {
  // Version 14 writes the offsets with new receipts. Replaying every old
  // unprovable receipt on all subsequent schema upgrades would reread history.
  const { rows: [schema] } = await db.query("SELECT to_regclass('spec_board_schema') IS NOT NULL AS present")
  if (schema.present && (await db.query('SELECT 1 FROM spec_board_schema WHERE singleton AND version>=14')).rowCount) return 0
  const pending = await db.query(`SELECT DISTINCT s.note_id
    FROM spec_board_snapshots s JOIN spec_board_snapshot_bodies b ON b.hash=s.hash
    WHERE s.kind='approval' AND s.provider='github' AND s.subject ~ '^[1-9][0-9]{0,19}$'
      AND s.open_comment_ends IS NULL AND s.candidate_hash ~ '^[0-9a-f]{64}$'
      AND s.policy_hash ~ '^[0-9a-f]{64}$' AND b.redacted_at IS NULL`)
  let changed = 0
  let revisionsAvailable
  for (const { note_id: noteId } of pending.rows) {
    const { rows: [row] } = await db.query(`SELECT n.id,n.shortid,n.content,n.title,n.permission,
      u.profile AS owner_profile,u.profileid AS owner_profileid,st.pr_number,st.namespace,st.category
      FROM "Notes" n LEFT JOIN "Users" u ON u.id=n."ownerId"
      LEFT JOIN spec_board_state st ON st.note_id=n.shortid
      WHERE n.shortid=$1 AND (n.permission IS NULL OR n.permission IN ('freely','editable','locked'))
        AND NOT EXISTS (SELECT 1 FROM spec_board_moderation_notes m WHERE m.note_id=n.shortid AND m.state='hidden')`, [noteId])
    if (!row) continue
    const { rows: receipts } = await db.query(`SELECT DISTINCT s.candidate_hash,s.policy_hash
      FROM spec_board_snapshots s JOIN spec_board_snapshot_bodies b ON b.hash=s.hash
      WHERE s.note_id=$1 AND s.kind='approval' AND s.open_comment_ends IS NULL
        AND s.candidate_hash ~ '^[0-9a-f]{64}$' AND s.policy_hash ~ '^[0-9a-f]{64}$'
        AND s.provider='github' AND s.subject ~ '^[1-9][0-9]{0,19}$' AND b.redacted_at IS NULL`, [noteId])
    const missing = new Map(receipts.map(receipt => [receipt.candidate_hash, receipt.policy_hash]))
    async function record (value) {
      if (value?.format !== 1 || value.noteId !== noteId || typeof value.body !== 'string') return
      const hash = digest(canonical(value))
      if (!missing.has(hash) || missing.get(hash) !== value.policy) return
      const result = await db.query(`UPDATE spec_board_snapshots s SET open_comment_ends=$4
        WHERE s.note_id=$1 AND s.candidate_hash=$2 AND s.policy_hash=$3 AND s.kind='approval'
          AND s.open_comment_ends IS NULL AND s.provider='github' AND s.subject ~ '^[1-9][0-9]{0,19}$'
          AND EXISTS (SELECT 1 FROM spec_board_snapshot_bodies b WHERE b.hash=s.hash AND b.redacted_at IS NULL)`,
      [noteId, hash, value.policy, openCommentEnds(value.body)])
      missing.delete(hash)
      changed += result.rowCount
    }
    async function checkSource (content) {
      const policies = new Set(missing.values())
      for (const value of editorCandidates(row, content, parsers)) {
        for (const policy of policies) await record({ ...value, policy })
        if (!missing.size) break
      }
    }
    if (missing.size) await checkSource(row.content)
    if (missing.size) {
      const { rows: intents } = await db.query(`SELECT candidate FROM spec_board_publication_intents
        WHERE note_id=$1 AND candidate_hash=ANY($2::text[]) AND redacted_at IS NULL`, [noteId, [...missing.keys()]])
      for (const intent of intents) await record(intent.candidate)
    }
    if (missing.size && revisionsAvailable === undefined) {
      revisionsAvailable = (await db.query(`SELECT to_regclass('"Revisions"') IS NOT NULL AS present`)).rows[0].present
    }
    if (missing.size && revisionsAvailable) {
      for await (const content of revisionSources(db, row.id)) {
        await checkSource(content)
        if (!missing.size) break
      }
    }
  }
  return changed
}

module.exports = { backfillApprovalCandidates }
