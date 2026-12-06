'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
process.env.BOARD_ADMIN_IDS = '42'
process.env.NAMESPACES = 'example/specs'
const { render, buildBoard, specsFromRows } = require('./server')

function card (who, permission = 'locked') {
  const [spec] = specsFromRows([{ shortid: 'source123', title: 'State model', permission,
    lastchangeAt: new Date().toISOString(),
    content: '---\ntags: [spec, approved]\nnamespace: example/specs\n---\nState model.\n' }])
  Object.assign(spec, { required: 0, approvals: 0, approvers: [], missingApprovers: [], rolesUnknown: false })
  return render(buildBoard([spec], new Map()), 'state', 'example/specs', { who, milestone: '3' })
}

test('only recently authenticated board admins see the locked-spec edit entry point', () => {
  const admin = { provider: 'github', subject: '42', login: 'maintainer', authenticatedAt: Date.now() }
  const html = card(admin)
  const link = /<a data-admin-edit href="([^"]+)"/.exec(html)
  assert.ok(link)
  const destination = new URL(link[1], 'https://board.example')
  assert.equal(destination.pathname, '/admin/specs/source123/edit')
  const query = new URLSearchParams(destination.searchParams.get('nextQuery'))
  assert.equal(query.get('ns'), 'example/specs')
  assert.equal(query.get('q'), 'state')
  assert.equal(query.get('milestone'), '3')
  for (const who of [null, { ...admin, subject: '99' }, { ...admin, authenticatedAt: Date.now() - 3600001 },
    { ...admin, authenticatedAt: Date.now() + 60000 }]) assert.doesNotMatch(card(who), /data-admin-edit/)
  assert.doesNotMatch(card(admin, 'editable'), /data-admin-edit/)
})
