'use strict'

async function migrate (db) {
  await db.query(`CREATE TABLE IF NOT EXISTS spec_board_pending_approvals (
    note_id text PRIMARY KEY, operation_id uuid NOT NULL UNIQUE, operation jsonb NOT NULL,
    checked_at timestamptz NOT NULL DEFAULT now()
  )`)
}

async function save (db, noteId, operation) {
  await db.query('INSERT INTO spec_board_pending_approvals(note_id,operation_id,operation) VALUES ($1,$2,$3)',
    [noteId, operation.operationId, operation])
}

async function load (db, noteId) {
  const { rows: [row] } = await db.query('SELECT operation FROM spec_board_pending_approvals WHERE note_id=$1', [noteId])
  return row?.operation || null
}

async function remove (db, noteId, operationId) {
  await db.query('DELETE FROM spec_board_pending_approvals WHERE note_id=$1 AND operation_id=$2', [noteId, operationId])
}

async function pending (db, limit = 20) {
  const { rows } = await db.query(`WITH batch AS (
    SELECT note_id FROM spec_board_pending_approvals ORDER BY checked_at,note_id LIMIT $1 FOR UPDATE SKIP LOCKED
  ) UPDATE spec_board_pending_approvals p SET checked_at=now() FROM batch
    WHERE p.note_id=batch.note_id RETURNING p.note_id`, [limit])
  return rows.map(row => row.note_id)
}

async function receipt (db, noteId, operationId) {
  const { rows: [row] } = await db.query(`SELECT m.result FROM "SpecBoardMutations" m JOIN "Notes" n ON n.id=m."noteId"
    WHERE n.shortid=$1 AND m."operationId"=$2`, [noteId, operationId])
  return row?.result || null
}

module.exports = { migrate, save, load, remove, pending, receipt }
