'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { adminEdit } = require('../lib/admin-edit')
const { digest } = require('../lib/client')
const { parse } = require('../lib/main')
const { schema } = require('../lib/registry')
const { execute } = require('../lib/operations')

const operationId = '105b1f61-447f-49b9-83a4-85aaf6361413'
const actor = { provider: 'github', subject: '1234', username: 'reviewer', id: 'af1cb8d6-362d-49a0-8919-d014be48d56b' }
const canonicalId = 'kUtVZBh7RzulY-h7MR0tcQ'
const noteId = 'Example123'
const original = '---\ntags: [spec]\nnamespace: org/specs\nsupersedes: #15\n---\nλ\nno final newline'
const updated = original.replace('supersedes: #15', 'supersedes: 15')
const guard = '"' + digest('original full note representation') + '"'
const device = { device_code: 'd'.repeat(64), user_code: 'ABCD-EFGH', verification_uri_complete: 'https://board.test/admin/cli/authorize?code=ABCD-EFGH', expires_in: 600, interval: 5 }
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })

function fixture (t, dispatch = () => null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'specdoc-admin-cli-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const state = path.join(dir, 'source.specdoc.json'); const bodyFile = path.join(dir, 'source.md')
  fs.writeFileSync(state, JSON.stringify({ version: 1, representation: 'raw', id: canonicalId,
    origin: 'https://editor.test', source: original, digest: digest(original), etag: guard }), { mode: 0o600 })
  fs.writeFileSync(bodyFile, updated, { mode: 0o600 })
  let output = ''; let time = Date.now(); const calls = []; const waits = []; const opened = []
  const options = { state, bodyFile, reason: ' Fix supersedes reference ', namespace: 'org/specs', operationKey: operationId }
  const saved = { version: 1, noteId, permission: 'locked', applied: true, contentHash: digest(updated),
    audit: { operationId, actor, reason: options.reason.trim(), beforeHash: digest(original), afterHash: digest(updated),
      etag: '"' + digest('new full representation') + '"', createdAt: new Date(time).toISOString() } }
  const context = { config: { profile: 'default', configDir: path.join(dir, 'config'), boardOrigin: 'https://board.test', editorOrigin: 'https://editor.test', authorToken: 'author-secret-never-send', botToken: 'bot-secret-never-send' },
    stdin: Readable.from([]), stderr: { write: text => { output += text } }, signals: false,
    now: () => time, sleep: async ms => { waits.push(ms); time += ms }, openBrowser: async url => { opened.push(url) },
    fetch: async (url, init) => {
      assert.equal(new URL(url).origin, 'https://board.test')
      assert.equal(init.redirect, 'error')
      assert.notEqual(init.headers.authorization, 'Bearer author-secret-never-send')
      assert.notEqual(init.headers.authorization, 'Bearer bot-secret-never-send')
      const call = { route: new URL(url).pathname, init, body: init.body && JSON.parse(init.body) }
      calls.push(call)
      const custom = await dispatch(call, { calls, options, saved, context })
      if (custom) return custom
      if (call.route === '/.well-known/specdoc') return json({ protocolVersion: 1, boardOrigin: 'https://board.test', editorOrigin: 'https://editor.test', capabilities: { adminEdits: true } })
      if (call.route === '/api/specs/' + noteId) return json({ id: noteId, urlId: canonicalId, namespace: 'org/specs' })
      if (call.route === '/api/admin/edits/authorize') return json(device)
      if (call.route === '/api/admin/edits/status') return json({ state: 'approved', actor })
      if (call.route === `/api/admin/specs/${noteId}/edit`) return json(saved)
      if (call.route === '/api/admin/edits/cancel') return json({ state: 'cancelled' })
      throw new Error('Unexpected fixture request ' + call.route)
    } }
  const recordFile = () => path.join(context.config.configDir, 'admin-edits', digest(JSON.stringify(['default', 'https://board.test', operationId])) + '.json')
  return { dir, context, options, saved, calls, waits, opened, recordFile, output: () => output }
}

test('admin command exposes explicit guards and cannot use a normal token as admin consent', () => {
  const args = ['note', 'admin-edit', noteId, '--state', 'state', '--body-file', 'body', '--reason', 'fix', '--namespace', 'org/specs', '--operation-key', operationId]
  assert.equal(parse(args).name, 'note.admin-edit')
  assert.deepEqual(schema('note.admin-edit').requiredFlags, ['state', 'body-file', 'reason', 'namespace', 'operation-key'])
  for (const flag of ['--state', '--body-file', '--reason', '--namespace', '--operation-key']) {
    const copy = [...args]; copy.splice(copy.indexOf(flag), 2)
    assert.throws(() => parse(copy), { code: 'USAGE' })
  }
  assert.throws(() => parse([...args, '--token-stdin']), { code: 'USAGE' })
  assert.throws(() => parse(args.map(value => value === 'org/specs' ? 'org/specs\n' : value)), { code: 'USAGE' })
})

test('consent follows the exact local diff and sends only metadata before approval', async t => {
  let polls = 0
  const f = fixture(t, call => {
    if (call.route === '/api/admin/edits/status' && ++polls < 3) return json({ state: 'pending' })
  })
  const result = await execute('note.admin-edit', { ...f.options, openBrowser: true }, [noteId], f.context)
  assert.deepEqual(result.data.audit, f.saved.audit)
  const start = f.calls.find(call => call.route.endsWith('/authorize'))
  assert.deepEqual(start.body, { noteId, operationId, namespace: 'org/specs', expectedHash: digest(original), expectedETag: guard, contentHash: digest(updated), reason: 'Fix supersedes reference' })
  assert.equal(start.init.headers.authorization, undefined)
  assert.equal(JSON.stringify(start.body).includes('no final newline'), false)
  const write = f.calls.find(call => call.route.endsWith('/edit'))
  assert.equal(write.body.content, updated)
  assert.equal(write.body.expectedETag, guard)
  assert.equal(write.init.headers.authorization, 'Bearer ' + device.device_code)
  assert.deepEqual(f.waits, [5000, 5000, 5000])
  assert.deepEqual(f.opened, [device.verification_uri_complete])
  assert.ok(f.output().indexOf('-supersedes: #15') < f.output().indexOf('authorize this edit'))
  assert.match(f.output(), /\+supersedes: 15/)
  assert.equal(f.output().includes(device.device_code), false)
  assert.equal(fs.readFileSync(f.options.bodyFile, 'utf8'), updated)
  assert.equal(fs.statSync(f.recordFile()).mode & 0o777, 0o600)
  const record = JSON.parse(fs.readFileSync(f.recordFile()))
  assert.equal(record.state, 'completed'); assert.equal(record.grant, null)
  assert.equal(JSON.stringify(record).includes(updated), false)
})

test('CRLF normalization retains the same bytes, digest and missing final newline in consent and save', async t => {
  const f = fixture(t)
  fs.writeFileSync(f.options.bodyFile, updated.replace(/\n/g, '\r\n'))
  await adminEdit(noteId, f.options, f.context)
  assert.equal(f.calls.find(call => call.route.endsWith('/authorize')).body.contentHash, digest(updated))
  assert.equal(f.calls.find(call => call.route.endsWith('/edit')).body.content, updated)
})

test('oversized UTF-8 and escaped JSON requests fail before any service read or browser consent', async t => {
  const f = fixture(t)
  const content = '\u0001界"\\\n'.repeat(100000)
  assert.ok(Buffer.byteLength(content, 'utf8') < 1000000)
  assert.ok(Buffer.byteLength(JSON.stringify({ content }), 'utf8') > 1000000)
  fs.writeFileSync(f.options.bodyFile, content)
  await assert.rejects(adminEdit(noteId, f.options, f.context), cause => cause.code === 'USAGE' && /1,000,000-byte/.test(cause.message))
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.opened, [])
  assert.equal(f.output(), '')
  assert.equal(fs.existsSync(f.recordFile()), false)
})

test('initial target identity, namespace and service pairing must match before authorization', async t => {
  for (const wrong of [{ id: noteId, urlId: 'different', namespace: 'org/specs' }, { id: noteId, urlId: canonicalId, namespace: 'other/specs' }]) {
    const f = fixture(t, call => call.route.startsWith('/api/specs/') ? json(wrong) : null)
    await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'TARGET_MISMATCH' })
    assert.equal(f.calls.some(call => call.route.endsWith('/authorize')), false)
  }
  const f = fixture(t, call => call.route.includes('.well-known') ? json({ protocolVersion: 1, boardOrigin: 'https://board.test', editorOrigin: 'https://other.test', capabilities: { adminEdits: true } }) : null)
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'ORIGIN_MISMATCH' })
  assert.equal(f.calls.length, 1)
})

test('unsupported board, foreign reference and invalid verification links never reach save', async t => {
  const unsupported = fixture(t, call => call.route.includes('.well-known') ? json({ capabilities: {} }) : null)
  await assert.rejects(adminEdit(noteId, unsupported.options, unsupported.context), { code: 'UNSUPPORTED_FEATURE' })
  assert.equal(unsupported.calls.length, 1)
  const foreign = fixture(t)
  await assert.rejects(adminEdit('https://foreign.test/' + noteId, foreign.options, foreign.context), { code: 'USAGE' })
  assert.equal(foreign.calls.length, 0)
  for (const link of ['https://foreign.test/admin/cli/authorize?code=ABCD-EFGH', 'https://board.test/admin/cli/authorize?code=WRONG', `https://board.test/admin/cli/authorize?code=ABCD-EFGH&secret=${device.device_code}`]) {
    const f = fixture(t, call => call.route.endsWith('/authorize') ? json({ ...device, verification_uri_complete: link }) : null)
    await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'INVALID_RESPONSE' })
    assert.equal(f.calls.some(call => call.route.endsWith('/edit')), false)
    assert.equal(f.output().includes(device.device_code), false)
  }
})

test('non-interactive mode cannot begin or silently approve an authorization', async t => {
  const f = fixture(t)
  await assert.rejects(adminEdit(noteId, { ...f.options, nonInteractive: true }, f.context), { code: 'INTERACTION_REQUIRED' })
  assert.equal(f.calls.some(call => call.route.endsWith('/authorize')), false)
})

test('a lost save response resumes with the same grant and old guard even when catalogue metadata disappears', async t => {
  let saves = 0
  const f = fixture(t, call => {
    if (call.route.endsWith('/edit') && ++saves === 1) throw new Error('connection dropped after commit')
    if (call.route.startsWith('/api/specs/') && saves) throw new Error('replay must not depend on catalogue')
  })
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'OUTCOME_UNKNOWN' })
  const pending = JSON.parse(fs.readFileSync(f.recordFile()))
  assert.equal(pending.state, 'unknown'); assert.equal(pending.grant.device_code, device.device_code)
  const result = await adminEdit(noteId, { ...f.options, nonInteractive: true }, f.context)
  assert.equal(result.audit.operationId, operationId)
  const writes = f.calls.filter(call => call.route.endsWith('/edit'))
  assert.deepEqual(writes[0].body, writes[1].body)
  assert.equal(f.calls.filter(call => call.route.endsWith('/authorize')).length, 1)
  assert.equal(f.calls.filter(call => call.route.startsWith('/api/specs/')).length, 1)
  assert.equal(f.calls.some(call => call.route.endsWith('/cancel')), false)
  const count = f.calls.length
  const cached = await adminEdit(noteId, f.options, f.context)
  assert.equal(cached.historical, true); assert.equal(cached.recovered, true)
  assert.equal(f.calls.length, count)
})

test('conflicting body, reason or checkout cannot reuse a saved operation key', async t => {
  const f = fixture(t)
  await adminEdit(noteId, f.options, f.context)
  const count = f.calls.length
  await assert.rejects(adminEdit(noteId, { ...f.options, reason: 'different' }, f.context), { code: 'IDEMPOTENCY_CONFLICT' })
  fs.appendFileSync(f.options.bodyFile, '\nchanged')
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'IDEMPOTENCY_CONFLICT' })
  assert.equal(f.calls.length, count)
})

test('busy and stale source failures retain the exact submitted request for deliberate retry', async t => {
  for (const status of [409, 412]) {
    let attempts = 0
    const f = fixture(t, call => call.route.endsWith('/edit') && ++attempts === 1 ? json({ error: status === 409 ? 'Editors are still typing' : 'Source changed' }, status) : null)
    await assert.rejects(adminEdit(noteId, f.options, f.context), cause => cause.status === status && cause.details.operationKey === operationId)
    await adminEdit(noteId, f.options, f.context)
    const bodies = f.calls.filter(call => call.route.endsWith('/edit')).map(call => call.body)
    assert.deepEqual(bodies[0], bodies[1])
    assert.equal(bodies[1].expectedETag, guard)
  }
})

test('expired consent can be renewed for an unknown operation without replacing its version or UUID', async t => {
  let saves = 0; let polls = 0
  const f = fixture(t, call => {
    if (call.route.endsWith('/edit') && ++saves === 1) throw new Error('lost reply')
    if (call.route.endsWith('/status') && ++polls === 2) return json({ state: 'expired' })
  })
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'OUTCOME_UNKNOWN' })
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'AUTH_EXPIRED' })
  await assert.rejects(adminEdit(noteId, { ...f.options, nonInteractive: true }, f.context), { code: 'INTERACTION_REQUIRED' })
  await adminEdit(noteId, f.options, f.context)
  const starts = f.calls.filter(call => call.route.endsWith('/authorize'))
  assert.equal(starts.length, 2); assert.deepEqual(starts[0].body, starts[1].body)
  const writes = f.calls.filter(call => call.route.endsWith('/edit'))
  assert.deepEqual(writes[0].body, writes[1].body)
})

test('unconfirmed receipts and a different consenting subject never become a successful result', async t => {
  for (const alter of [saved => ({ ...saved, contentHash: digest('wrong') }), saved => ({ ...saved, audit: { ...saved.audit, actor: { ...actor, subject: '9999' } } })]) {
    const f = fixture(t, (call, { saved }) => call.route.endsWith('/edit') ? json(alter(saved)) : null)
    await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'OUTCOME_UNKNOWN' })
    assert.equal(JSON.parse(fs.readFileSync(f.recordFile())).state, 'unknown')
  }
})

test('explicit interruption cancels before save, but never cancels an ambiguous save', async t => {
  const aborter = new AbortController()
  const f = fixture(t, call => call.route.endsWith('/status') ? json({ state: 'pending' }) : null)
  f.context.signal = aborter.signal
  f.context.sleep = async () => { aborter.abort(); throw new Error('aborted') }
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'INTERRUPTED' })
  assert.equal(f.calls.some(call => call.route.endsWith('/cancel')), true)
  assert.equal(f.calls.some(call => call.route.endsWith('/edit')), false)
  const saving = new AbortController()
  const other = fixture(t, call => { if (call.route.endsWith('/edit')) { saving.abort(); throw new Error('aborted during save') } })
  other.context.signal = saving.signal
  await assert.rejects(adminEdit(noteId, other.options, other.context), { code: 'OUTCOME_UNKNOWN' })
  assert.equal(other.calls.some(call => call.route.endsWith('/cancel')), false)
})

test('private recovery records and terminal output do not expose device secrets', async t => {
  const f = fixture(t, call => call.route.endsWith('/edit') ? json({ error: 'refused ' + device.device_code, token: device.device_code }, 403) : null)
  await assert.rejects(adminEdit(noteId, f.options, f.context), cause => !JSON.stringify(cause).includes(device.device_code))
  assert.equal(f.output().includes(device.device_code), false)
  fs.chmodSync(f.recordFile(), 0o644)
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'RECOVERY_PERMISSIONS' })
})

test('initial polling waits for the advertised interval and resumed polling respects Retry-After', async t => {
  let polls = 0; let saves = 0; let startedAt
  const f = fixture(t, (call, { context }) => {
    if (call.route.endsWith('/authorize')) startedAt = context.now()
    if (call.route.endsWith('/status')) {
      assert.ok(context.now() - startedAt >= 5000)
      if (++polls === 2) return json({ code: 'slow_down', error: 'Wait before polling again' }, 429, { 'retry-after': '7' })
    }
    if (call.route.endsWith('/edit') && ++saves === 1) throw new Error('lost reply')
  })
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'OUTCOME_UNKNOWN' })
  await adminEdit(noteId, { ...f.options, nonInteractive: true }, f.context)
  assert.deepEqual(f.waits, [5000, 7000])
  assert.equal(f.calls.filter(call => call.route.endsWith('/authorize')).length, 1)
})

test('a save-time expired grant can be renewed without changing the original proposal', async t => {
  let saves = 0
  const f = fixture(t, call => call.route.endsWith('/edit') && ++saves === 1 ? json({ code: 'expired_token', error: 'Consent expired' }, 410) : null)
  await assert.rejects(adminEdit(noteId, f.options, f.context), cause => cause.status === 410)
  assert.equal(JSON.parse(fs.readFileSync(f.recordFile())).grant, null)
  await adminEdit(noteId, f.options, f.context)
  const starts = f.calls.filter(call => call.route.endsWith('/authorize'))
  assert.equal(starts.length, 2); assert.deepEqual(starts[0].body, starts[1].body)
})

test('denied consent never saves and terminal control characters are displayed as escaped source', async t => {
  const f = fixture(t, call => call.route.endsWith('/status') ? json({ state: 'denied' }) : null)
  fs.writeFileSync(f.options.bodyFile, updated + '\u001b[2J')
  await assert.rejects(adminEdit(noteId, f.options, f.context), { code: 'AUTH_DENIED' })
  assert.equal(f.calls.some(call => call.route.endsWith('/edit')), false)
  assert.equal(f.output().includes('\u001b'), false)
  assert.match(f.output(), /\\u001b\[2J/)
})

test('CLI executable emits only the receipt on stdout and keeps administrator consent origin-bound', async t => {
  const http = require('node:http')
  const { spawn } = require('node:child_process')
  const f = fixture(t)
  let startedAt; let starts = 0; let writes = 0
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk
    const send = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    assert.notEqual(req.headers.authorization, 'Bearer author-secret-never-send')
    if (req.url === '/.well-known/specdoc') return send(200, { protocolVersion: 1, boardOrigin: service, editorOrigin: service, capabilities: { adminEdits: true } })
    if (req.url === '/api/specs/' + noteId) return send(200, { id: noteId, urlId: canonicalId, namespace: 'org/specs' })
    if (req.url === '/api/admin/edits/authorize') {
      starts++; startedAt = Date.now()
      assert.equal(Object.hasOwn(JSON.parse(raw), 'content'), false)
      return send(200, { ...device, verification_uri_complete: service + '/admin/cli/authorize?code=' + device.user_code })
    }
    assert.equal(req.headers.authorization, 'Bearer ' + device.device_code)
    if (req.url === '/api/admin/edits/status') {
      assert.ok(Date.now() - startedAt >= 4900)
      return send(200, { state: 'approved', actor })
    }
    if (req.url === `/api/admin/specs/${noteId}/edit`) {
      writes++
      assert.equal(JSON.parse(raw).content, updated)
      return send(200, f.saved)
    }
    send(404, { error: 'unknown route' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const service = `http://127.0.0.1:${server.address().port}`
  const state = JSON.parse(fs.readFileSync(f.options.state)); state.origin = service
  fs.writeFileSync(f.options.state, JSON.stringify(state))
  const binary = process.env.SPECDOC_TEST_BINARY || path.resolve(__dirname, '../bin/specdoc.js')
  const child = spawn(process.execPath, [binary, 'note', 'admin-edit', noteId, '--state', f.options.state, '--body-file', f.options.bodyFile,
    '--reason', f.options.reason, '--namespace', 'org/specs', '--operation-key', operationId, '--board-url', service, '--editor-url', service, '--format', 'json'],
  { env: { ...process.env, SPECDOC_CONFIG_DIR: f.context.config.configDir }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''; let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk }); child.stderr.on('data', chunk => { stderr += chunk })
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
  assert.equal(code, 0, stderr)
  assert.equal(JSON.parse(stdout).data.audit.operationId, operationId)
  assert.match(stderr, /-supersedes: #15/)
  assert.equal(stdout.includes(device.device_code) || stderr.includes(device.device_code), false)
  assert.equal(starts, 1); assert.equal(writes, 1)
})
