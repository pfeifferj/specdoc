const assert = require('assert/strict')
const fs = require('fs')
const path = require('path')
const Module = require('module')
const crypto = require('crypto')
const { EventEmitter } = require('events')
process.env.NAMESPACES = 'a/specs,old/specs'
process.env.SPEC_BOARD_BASE_URL = 'https://board.example.test'
process.env.BOARD_OAUTH_CLIENT_ID = 'fixture'
process.env.BOARD_OAUTH_CLIENT_SECRET = 'fixture'
process.env.SESSION_SECRET = 'privacy-test-session'
const file = path.join(__dirname, 'server.js')
const title = 'Withdrawn title sentinel'
const publicText = 'Withdrawn body sentinel.'
const savedText = 'Saved since the last board poll.'
const privateText = 'Fresh private snapshot sentinel.'
const revisionText = 'Raw revision sentinel.'
const hash = text => crypto.createHash('sha256').update(text).digest('hex')
const queries = []
const external = []
let permission = 'editable'
let databaseFailure = false
const otherVisibleNotes = new Set(['companion'])
const suspended = new Set()
const dependencyOwners = new Map()
const reviewReceipts = new Map()
const visible = () => permission !== 'deleted' && (permission == null || ['freely', 'editable', 'locked'].includes(permission))
const rows = [
  { id: 1, note_id: 'fixture', kind: 'status', label: 'draft', hash: hash(publicText), taken_at: new Date() },
  { id: 2, note_id: 'fixture', kind: 'status', label: 'in-review', hash: hash(privateText), taken_at: new Date() }
]
const milestone = { id: '1', namespace: 'a/specs', title: 'Public milestone', description: '', state: 'open', version: 1 }
const assignments = ['fixture', 'companion'].map(noteId => ({ noteId, namespace: 'a/specs', milestoneId: '1', version: 1,
  implementers: noteId === 'fixture' ? [{ id: 'secret-user', login: 'WithdrawnImplementer', name: 'Withdrawn implementer' }] : [] }))
class FakePool extends EventEmitter {
  async query (sql, args) {
    queries.push(sql)
    if (databaseFailure) throw Object.assign(new Error('fixture database unavailable'), { code: 'ECONNREFUSED' })
    if (sql.includes('SELECT n.shortid, n.permission, a.subject AS suspended_subject')) {
      assert.ok(sql.includes('permission'), 'bulk visibility must query current permissions')
      return { rows: args[0].filter(id => otherVisibleNotes.has(id) || (id === 'fixture' && visible()))
        .map(shortid => ({ shortid, permission: shortid === 'fixture' ? permission : 'editable', ...dependencyOwners.get(shortid) })) }
    }
    if (sql.includes('SELECT subject FROM spec_board_moderation_accounts')) {
      return { rows: args[0].filter(id => suspended.has(id)).map(subject => ({ subject })) }
    }
    if (sql.includes('SELECT note_id, label, hash, candidate_hash')) {
      return { rows: args[0].flatMap(id => (reviewReceipts.get(id) || []).map(row => ({ ...row, note_id: id }))) }
    }
    if (sql.includes('SELECT n.id, n.shortid, n.alias') && sql.includes('WHERE n.shortid=$1')) {
      assert.deepEqual(args, ['fixture'])
      return { rows: permission === 'deleted' ? [] : [{ ...savedNote, permission }] }
    }
    if (sql.includes('SELECT * FROM spec_board_state WHERE note_id=$1')) return { rows: state.has(args[0]) ? [state.get(args[0])] : [] }
    if (sql.includes("pg_advisory_xact_lock(hashtext('specdoc-moderation'))")) return { rows: [] }
    if (sql.includes('SELECT 1 FROM spec_board_moderation_notes WHERE note_id=$1')) return { rows: suspended.has(args[1]) ? [{}] : [] }
    if (sql.includes('SELECT 1 FROM "Notes"')) return { rows: visible() ? [{ exists: true }] : [] }
    if (sql.includes('FROM spec_board_review_thread_notes')) {
      if (!visible()) assert.ok(!args[0].includes('fixture'), 'a withdrawn note is excluded before discussion counts are read')
      return { rows: [] }
    }
    if (sql.includes('SELECT id, note_id, kind')) return { rows }
    if (sql.includes('SELECT b.body')) return { rows: [{ body: args[0] === 2 ? privateText : publicText }] }
    throw new Error('Unexpected database request: ' + sql)
  }
}
const mod = new Module(file + '.privacy-test', module)
mod.filename = file
mod.paths = Module._nodeModulePaths(__dirname)
const realRequire = mod.require.bind(mod)
mod.require = id => {
  if (id === 'pg') return { Pool: FakePool }
  if (id === './roadmap-store') return { createRoadmapStore: () => ({ read: async ({ namespaces = null, noteIds = null } = {}) => ({
    milestones: !namespaces || namespaces.includes(milestone.namespace) ? [milestone] : [],
    assignments: assignments.filter(a => (!namespaces || namespaces.includes(a.namespace)) && (!noteIds || noteIds.includes(a.noteId)))
  }) }) }
  return realRequire(id)
}
mod._compile(fs.readFileSync(file, 'utf8') + '\nmodule.exports.fixture = { server, cache: (specs, state) => { snapshot = { specs, state, graph: specGraph(specs, state), at: Date.now() }; lastPollOk = Date.now() } };', file)
const fixture = mod.exports.fixture
const note = (shortid, name, body, extra = '') => ({ shortid, id: shortid, title: name, permission: 'editable',
  lastchangeAt: new Date().toISOString(), content: `---\ntags: [spec, approved]\nnamespace: a/specs\n${extra}---\n# ${name}\n\n${body}\n` })
const savedNote = { ...note('fixture', title, savedText), alias: 'withdrawn-alias' }
const cachedSpecs = mod.exports.specsFromRows([
  { ...note('fixture', title, publicText), alias: 'withdrawn-alias' },
  note('companion', 'Companion visible spec', 'Unrelated public text.', 'depends-on: [fixture]\n')
]).map(spec => mod.exports.applyRoles(spec, null))
const state = new Map([
  ['fixture', { namespace: 'a/specs', pr_number: 1, pr_state: 'merged', implemented_at: new Date().toISOString() }],
  ['companion', { namespace: 'a/specs', pr_number: 2, pr_state: 'merged' }]
])
fixture.cache(cachedSpecs, state)
const originalFetch = global.fetch
global.fetch = async url => {
  external.push(url)
  if (!visible()) return { ok: false, status: 404 }
  return new Response(JSON.stringify(url.endsWith('/revision')
    ? { revision: [{ time: 1000, length: revisionText.length }] } : { content: revisionText }))
}
let requestNumber = 0
async function request (url, headers = {}) {
  queries.length = 0
  external.length = 0
  const req = { method: 'GET', url, headers, socket: { remoteAddress: 'privacy-test-' + (++requestNumber) } }
  const res = {
    writeHead (code, headers = {}) { this.code = code; this.headers = headers; return this },
    end (body) { this.body = String(body); return this }
  }
  await fixture.server.listeners('request')[0](req, res)
  return res
}
const collections = ['/', '/index.html', '/?q=Withdrawn', '/map', '/map?format=mermaid', '/api/specs', '/roadmap', '/api/roadmap', '/api/milestones', '/api/milestones/1']
const notes = ['/api/note/fixture', '/api/note/withdrawn-alias', '/api/specs/fixture', '/api/specs/withdrawn-alias',
  '/api/specs/fixture/revisions', '/api/specs/fixture/revisions/current', '/api/specs/fixture/revisions/1000',
  '/changes/fixture?from=1&to=2', '/api/specs/fixture/changes?from=1&to=2']
async function checkReviewQueue () {
  const viewer = { provider: 'github', subject: '17', login: 'renamed', purpose: 'board-session', authenticatedAt: Date.now(), exp: Date.now() + 60000 }
  const headers = { cookie: 'sb_session=' + mod.exports.signToken(viewer) }
  const roles = { approvers: [{ id: '17', login: 'old-login' }, { id: '18', login: 'other' }], authors: ['19'], 'approvals-required': 1 }
  function spec (id, status = 'in-review', ns = 'a/specs') {
    const row = note(id, 'Title ' + id, 'Body.')
    row.content = row.content.replace('spec, approved', 'spec, ' + status).replace('namespace: a/specs', 'namespace: ' + ns)
    row.owner_profile = JSON.stringify({ id: '19', username: 'author', provider: 'github' })
    row.owner_profileid = 'github:19'
    if (id !== 'fixture') otherVisibleNotes.add(id)
    return mod.exports.applyRoles(mod.exports.specsFromRows([row])[0], roles)
  }
  const covered = spec('covered')
  const moved = spec('moved')
  const alreadyApproved = mod.exports.applyRoles(spec('own-approval'), { ...roles, 'approvals-required': 2 })
  const receipt = { provider: 'github', subject: '18', label: 'other', candidate_hash: covered.candidate.hash, policy_hash: covered.candidate.policy }
  covered.approvalReceipts = [receipt]
  moved.approvalReceipts = [{ ...receipt, subject: '17', label: 'old-login', candidate_hash: 'previous' }]
  alreadyApproved.approvalReceipts = [{ ...receipt, subject: '17', label: 'old-login', candidate_hash: alreadyApproved.candidate.hash, policy_hash: alreadyApproved.candidate.policy }]
  for (const item of [covered, moved, alreadyApproved]) {
    reviewReceipts.set(item.id, item.approvalReceipts)
    mod.exports.countApprovals(item)
  }
  const drafts = Array.from({ length: 201 }, (_, i) => spec('draft' + i, 'draft'))
  const candidates = [...drafts, covered, moved, alreadyApproved, spec('fixture', 'ready-for-review'), spec('companion', 'in-review', 'old/specs'),
    spec('approved', 'approved'), spec('implemented', 'implemented'), spec('retired')]
  fixture.cache(candidates, new Map([['retired', { superseded_at: new Date() }]]))
  const board = async (path, credentials = headers) => {
    const res = await request(path, credentials)
    assert.equal(res.code, 200, path)
    return { cards: [...res.body.matchAll(/<article class="card[^"]*" id="spec-([^"]+)"/g)].map(match => match[1]).sort(),
      count: Number(/<a class="pill"[^>]*>(\d+)<\/a>/.exec(res.body)?.[1] || 0) }
  }
  permission = 'editable'
  assert.deepEqual(await board('/?chips=review'), { cards: ['companion', 'fixture', 'moved'], count: 3 })
  assert.deepEqual(await board('/?chips=review&ns=a%2Fspecs&reviewSubject=18'), { cards: ['fixture', 'moved'], count: 2 })
  assert.deepEqual(await board('/?chips=review&ns=old%2Fspecs'), { cards: ['companion'], count: 1 })
  assert.deepEqual((await board('/?chips=review&reviewSubject=17', {})).cards, ['companion', 'fixture', 'moved'])
  assert.equal((await board('/privacy')).count, 3)
  const current = { ...receipt, subject: '17', label: 'renamed', candidate_hash: moved.candidate.hash, policy_hash: moved.candidate.policy }
  reviewReceipts.set('moved', [current])
  assert.equal((await board('/privacy')).count, 2, 'recording an approval updates the count before the next poll')
  reviewReceipts.delete('moved')
  assert.equal((await board('/privacy')).count, 3, 'retracting an approval immediately restores the request')
  suspended.add('18')
  assert.equal((await board('/privacy')).count, 4, 'a suspended approver receipt no longer meets quorum')
  suspended.clear()
  for (const subject of ['17', '19']) {
    suspended.add(subject)
    assert.deepEqual(await board('/?chips=review'), { cards: [], count: 0 }, 'both the owner and approving account must be active')
    const empty = await request('/?chips=review', headers)
    assert.match(empty.body, /id="no-matches">/)
    assert.match(empty.body, /id="no-specs" hidden>/)
    suspended.clear()
  }
  permission = null
  assert.equal((await board('/privacy')).count, 2, 'a legacy guest-readable permission does not allow approval')
  permission = 'private'
  assert.equal((await board('/privacy')).count, 2)
  assert.deepEqual(await board('/?chips=review&ns=a%2Fspecs'), { cards: ['moved'], count: 1 })
  const queue = Array.from({ length: 201 }, (_, i) => spec('pending' + i))
  const authored = { ...spec('authored', 'draft'), authorLogin: 'another-author' }
  fixture.cache([...queue, authored], new Map())
  const union = '/?chips=review&person=another-author'
  const firstPage = await request(union, headers)
  assert.match(firstPage.body, /value="another-author">another-author<\/option>/, 'the selected person is retained across pages')
  assert.deepEqual(await board(union + '&page=2'), { cards: ['authored', 'pending200'], count: 201 })
}
async function checkDependencyVisibility () {
  const rows = [
    note('base', 'Base', 'Base.'),
    note('adapter', 'Adapter', 'Adapter.', 'depends-on: [base]\n'),
    note('consumer', 'Consumer', 'Consumer.', 'depends-on: [base, adapter]\n')
  ]
  for (const row of rows) otherVisibleNotes.add(row.shortid)
  const specs = mod.exports.specsFromRows(rows)
  // A cached restriction also has to clear immediately after an account is restored.
  specs.find(spec => spec.id === 'adapter').dependencyWitness = false
  fixture.cache(specs, new Map())
  const summary = async () => {
    const response = await request('/api/specs/consumer')
    assert.equal(response.code, 200)
    return JSON.parse(response.body)
  }
  dependencyOwners.set('adapter', { suspended_subject: '17', owner_profile: JSON.stringify({ provider: 'github', id: '17' }) })
  assert.deepEqual((await summary()).dependsOn, ['base', 'adapter'])
  assert.equal((await request('/api/specs/adapter')).code, 200, 'the note stays visible while its owner is suspended')
  dependencyOwners.delete('adapter')
  assert.deepEqual((await summary()).dependsOn, ['adapter'])
  dependencyOwners.set('adapter', { suspended_subject: '17', owner_profile: 'legacy malformed profile' })
  assert.deepEqual((await summary()).dependsOn, ['adapter'], 'an unrelated account cannot restrict a note')
  dependencyOwners.clear()
}
async function main () {
  try {
    for (const next of ['editable', 'private', 'locked', 'limited', 'protected', null, 'deleted', 'unexpected', 'freely']) {
      permission = next
      for (const url of [...collections, ...notes]) {
        const res = await request(url)
        assert.equal(res.code, notes.includes(url) && !visible() ? 404 : 200, `${next} ${url}`)
        assert.ok(queries[0].includes('permission'), `visibility precedes reading ${url}`)
        if (!visible()) {
          for (const secret of [title, publicText, savedText, privateText, revisionText, 'WithdrawnImplementer']) assert.ok(!res.body.includes(secret), `${next} ${url} leaked ${secret}`)
          assert.equal(external.length, 0, 'a withdrawn note never reaches the editor revision fetch')
          if (notes.includes(url)) assert.ok(queries.slice(1).every(sql => sql.includes('FROM spec_board_review_thread_notes')),
            'a denied note reads no bodies; only visible peer discussion counts may be hydrated')
        }
        if (url === '/api/specs/fixture/revisions/current' && visible()) {
          assert.equal(res.body, savedNote.content, 'current reads the saved note before the next poll')
          assert.equal(res.headers['Cache-Control'], 'no-store')
        }
        if (url === '/api/specs') {
          const listed = JSON.parse(res.body).specs
          assert.equal(listed.some(s => s.id === 'fixture'), visible())
          assert.equal(res.headers['Cache-Control'], 'no-store')
        }
        if (url === '/api/roadmap') {
          const result = JSON.parse(res.body)
          assert.equal(result.nodes.some(n => n.id === 'fixture'), visible())
          assert.equal(result.milestones[0].incomplete, !visible())
          assert.equal(result.milestones[0].percent, visible() ? 50 : null)
        }
        if (url === '/map' && visible()) assert.ok(res.body.includes(title), 'the map was actually populated before revocation')
        if (url.includes('/changes') || url.startsWith('/changes/')) {
          assert.equal(res.body.includes('Fresh'), visible(), 'cached diffs also recheck visibility')
        }
      }
      const markdown = await request('/api/specs/fixture', { accept: 'text/markdown' })
      assert.equal(markdown.code, visible() ? 200 : 404)
      assert.equal(markdown.body.includes(publicText), visible())
    }
    permission = 'editable'
    databaseFailure = true
    const originalError = console.error
    console.error = () => {}
    try {
      for (const url of [...collections, ...notes]) {
        const res = await request(url)
        assert.equal(res.code, 500, url)
        assert.equal(res.body, 'server error')
        assert.equal(queries.length, 1)
        assert.equal(external.length, 0)
      }
    } finally { console.error = originalError; databaseFailure = false }
    const pinned = mod.exports.specsFromRows([note('pinned', 'Pinned', 'Body.', 'depends-on: ["#9"]\n')],
      new Map([['pinned', { namespace: 'old/specs', pr_number: 3 }]]))[0]
    assert.equal(pinned.namespace, 'old/specs')
    assert.deepEqual(pinned.dependsOn, [{ ns: 'old/specs', n: 9 }], 'bare references use the pinned namespace before roles are resolved')
    // Whatever the served scripts keep in the browser must be named on the
    // privacy page, and nothing else.
    const wording = { localStorage: 'local storage', sessionStorage: 'session storage' }
    const privacy = (await request('/privacy')).body
    const written = new Map()
    for (const script of ['/board.js', '/shell.js']) {
      const source = (await request(script)).body
      for (const match of source.matchAll(/\b([A-Za-z]+Storage)\.setItem/g)) {
        if (!written.has(match[1])) written.set(match[1], new Set())
        written.get(match[1]).add(script)
      }
    }
    for (const api of written.keys()) assert.ok(wording[api], `/privacy has no wording for ${api}`)
    for (const [api, phrase] of Object.entries(wording)) {
      assert.equal(written.has(api), privacy.includes(phrase), `${api} and the "${phrase}" sentence on /privacy disagree`)
    }
    // Both things the tab's session storage holds are named, not just the first,
    // and so is each moment a served script writes one of them.
    const session = /<p>[^<]*session storage[^<]*<\/p>/.exec(privacy)
    assert.ok(session, 'the session storage sentence is one paragraph')
    assert.ok(session[0].includes("the text you type into the board's filter box"), session[0])
    assert.ok(session[0].includes('the ids of the specs its activity check reports as changed'), session[0])
    const writers = written.get('sessionStorage') || new Set()
    for (const [script, moment] of Object.entries({ '/board.js': 'pressing Refresh', '/shell.js': 'changing a filter' })) {
      assert.equal(writers.has(script), session[0].includes(moment),
        `${script} and "${moment}" on /privacy disagree`)
    }
    await checkReviewQueue()
    await checkDependencyVisibility()
    console.log('privacy route tests passed')
  } finally { global.fetch = originalFetch }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
