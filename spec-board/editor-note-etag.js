'use strict'

const { contentHash } = require('./editor-client')

// This representation is shared with the editor's raw-note API.
function editorNoteEtag (row) {
  return '"' + contentHash(JSON.stringify([row.id, row.alias, row.title, row.content,
    row.permission, row.owner_id, row.lastchangeAt || row.updatedAt])) + '"'
}

module.exports = { editorNoteEtag }
