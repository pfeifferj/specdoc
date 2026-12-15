'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { Readable } = require('node:stream')
const { execFile, execFileSync } = require('node:child_process')
const { main } = require('../lib/main')
const { specPathMatches } = require('../lib/context/refs')

const namespace = 'example/specs'
const specPath = 'core/201-lease'
const row = changes => ({ id: 'lease-note', namespace, specPath: specPath + '.md', kind: 'feature', pr: 83, prState: 'merged', ...changes })
const snapshot = (rows = [row()], changes = {}) => ({ at: '2026-12-02T12:00:00.000Z', stale: false, next: null, specs: rows, ...changes })

async function fixture (t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'specdoc-trailers-'))
  let response = snapshot()
  let status = 200
  const requests = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    requests.push({ method: req.method, url, authorization: req.headers.authorization })
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(typeof response === 'function' ? response(url) : response))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const origin = `http://127.0.0.1:${server.address().port}`
  const env = { SPECDOC_CONFIG_DIR: directory, SPECDOC_BOARD_URL: origin, SPECDOC_TOKEN: 'unused-author-secret', SPECDOC_BOT_TOKEN: 'unused-bot-secret' }
  async function run (args) {
    if (process.env.SPECDOC_TEST_BINARY) {
      return new Promise(resolve => execFile(process.execPath, [process.env.SPECDOC_TEST_BINARY, ...args],
        { env: { ...process.env, ...env }, encoding: 'utf8' },
        (error, stdout, stderr) => resolve({ code: error?.code || 0, stdout, stderr })))
    }
    let stdout = ''; let stderr = ''
    const code = await main(args, { env, stdin: Readable.from([]), stdout: { write: value => { stdout += value } }, stderr: { write: value => { stderr += value } } })
    return { code, stdout, stderr }
  }
  return { run, origin, requests, respond: (body, code = 200) => { response = body; status = code } }
}

const command = (...flags) => ['spec', 'trailers', specPath, '--namespace', namespace, ...flags]
const failure = (result, code) => {
  assert.notEqual(result.code, 0)
  assert.equal(result.stdout, '')
  assert.equal(JSON.parse(result.stderr).error.code, code, result.stderr)
}

test('trailers derive the original publication reference in one public metadata request', async t => {
  const h = await fixture(t)
  h.respond(snapshot([row({ revisionPr: 120, publication: { number: 120 }, body: 'This source must not be returned.' })]))
  const result = await h.run(command('--complete', '--format=json'))
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stderr, '')
  const data = JSON.parse(result.stdout).data
  assert.equal(data.text, 'Spec: core/201-lease\nImplements: example/specs#83')
  assert.equal(data.reference, 'example/specs#83')
  assert.equal(data.path, specPath)
  assert.equal(data.specPath, specPath + '.md')
  assert.equal(data.id, 'lease-note')
  assert.deepEqual(data.provenance, { source: 'board-snapshot', origin: h.origin, observedAt: '2026-12-02T12:00:00.000Z', originalPullRequestVerified: false })
  assert.ok(!Object.hasOwn(data, 'body'))
  assert.ok(!Object.hasOwn(data, 'checkedRef'))
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].method, 'GET')
  assert.equal(h.requests[0].url.pathname, '/api/specs')
  assert.deepEqual(Object.fromEntries(h.requests[0].url.searchParams), { ns: namespace, path: specPath, limit: '2' })
  assert.equal(h.requests[0].authorization, undefined)
})

test('generated text forms a Git trailer block alongside other trailers', async t => {
  const h = await fixture(t)
  const result = await h.run(command('--complete'))
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, 'Spec: core/201-lease\nImplements: example/specs#83\n')
  const message = 'Complete lease renewal\n\n' + result.stdout + 'Signed-off-by: Example <example@example.test>\n'
  const parsed = execFileSync('git', ['-c', 'trailer.separators=:', 'interpret-trailers', '--parse'], { input: message, encoding: 'utf8' })
  assert.equal(parsed, result.stdout + 'Signed-off-by: Example <example@example.test>\n')
})

test('Spec-only output retains its repository path and accepts top-level specifications', async t => {
  const h = await fixture(t)
  let result = await h.run(command())
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, 'Spec: core/201-lease\n')
  h.respond(snapshot([row({ specPath: 'principles/project-philosophy.md', kind: 'top-level', pr: null, prState: null })]))
  result = await h.run(['spec', 'trailers', 'principles/project-philosophy.md', '--namespace', namespace])
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, 'Spec: principles/project-philosophy\n')
  assert.equal(h.requests.at(-1).url.searchParams.get('path'), 'principles/project-philosophy.md')
})

test('published traits support contributions but never feature completion', async t => {
  const h = await fixture(t)
  h.respond(snapshot([row({ specPath: 'traits/lease-clock.md', kind: 'trait' })]))
  const args = ['spec', 'trailers', 'traits/lease-clock', '--namespace', namespace]
  const result = await h.run(args)
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, 'Spec: traits/lease-clock\n')
  failure(await h.run([...args, '--complete', '--format=json']), 'COMPLETION_UNAVAILABLE')
  failure(await h.run([...args, '--check-ref', 'example/specs#83', '--format=json']), 'COMPLETION_UNAVAILABLE')
})

test('published filenames and canonical paths ending in .md round-trip without losing another extension', async t => {
  const h = await fixture(t)
  for (const publishedPath of ['core/201-lease.md.md', 'core/.md.md', '.md.md']) {
    const records = [row({ specPath: publishedPath })]
    h.respond(url => snapshot(records.filter(spec => spec.namespace === url.searchParams.get('ns') &&
      specPathMatches(url.searchParams.get('path'), spec.specPath))))
    for (const input of [publishedPath, publishedPath.slice(0, -3)]) {
      const result = await h.run(['spec', 'trailers', input, '--namespace', namespace, '--complete', '--format=json'])
      assert.equal(result.code, 0, result.stderr)
      const data = JSON.parse(result.stdout).data
      assert.equal(data.path, publishedPath.slice(0, -3))
      assert.equal(data.specPath, publishedPath)
      assert.equal(data.text, `Spec: ${publishedPath.slice(0, -3)}\nImplements: example/specs#83`)
      assert.equal(h.requests.at(-1).url.searchParams.get('path'), input)
    }
  }
  assert.equal(h.requests.length, 6)
})

test('an ambiguous canonical path and filename alias cannot be disambiguated by completion reference', async t => {
  const h = await fixture(t)
  const records = [row(), row({ id: 'double-extension', specPath: specPath + '.md.md', pr: 84 })]
  h.respond(url => snapshot(records.filter(spec => spec.namespace === url.searchParams.get('ns') &&
    specPathMatches(url.searchParams.get('path'), spec.specPath))))
  for (const flags of [[], ['--complete'], ['--check-ref', 'example/specs#83'], ['--check-ref', 'example/specs#84']]) {
    const before = h.requests.length
    failure(await h.run(['spec', 'trailers', specPath + '.md', '--namespace', namespace, ...flags, '--format=json']), 'AMBIGUOUS_REFERENCE')
    assert.equal(h.requests.length, before + 1)
    assert.equal(h.requests.at(-1).url.searchParams.get('path'), specPath + '.md')
  }
  for (const [input, id, outputPath, number] of [
    [specPath, 'lease-note', specPath, 83],
    [specPath + '.md.md', 'double-extension', specPath + '.md', 84]
  ]) {
    const result = await h.run(['spec', 'trailers', input, '--namespace', namespace, '--check-ref', `example/specs#${number}`, '--format=json'])
    assert.equal(result.code, 0, result.stderr)
    const data = JSON.parse(result.stdout).data
    assert.equal(data.id, id)
    assert.equal(data.path, outputPath)
    assert.equal(data.text, `Spec: ${outputPath}\nImplements: example/specs#${number}`)
    assert.equal(h.requests.at(-1).url.searchParams.get('path'), input)
  }
  assert.equal(h.requests.length, 6)
})

test('an ordinary filename alias resolves its unique canonical path', async t => {
  const h = await fixture(t)
  const records = [row()]
  h.respond(url => snapshot(records.filter(spec => spec.namespace === url.searchParams.get('ns') &&
    specPathMatches(url.searchParams.get('path'), spec.specPath))))
  const result = await h.run(['spec', 'trailers', specPath + '.md', '--namespace', namespace, '--complete'])
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, `Spec: ${specPath}\nImplements: example/specs#83\n`)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].url.searchParams.get('path'), specPath + '.md')
})

test('checking a reference implies completion and rejects a revision PR or filename number', async t => {
  const h = await fixture(t)
  h.respond(snapshot([row({ revisionPr: 120 })]))
  for (const flags of [[], ['--complete']]) {
    const result = await h.run(command('--check-ref', 'example/specs#83', ...flags, '--format=json'))
    assert.equal(result.code, 0, result.stderr)
    const data = JSON.parse(result.stdout).data
    assert.equal(data.checkedRef, 'example/specs#83')
    assert.equal(data.text, 'Spec: core/201-lease\nImplements: example/specs#83')
  }
  for (const number of [120, 201]) {
    const before = h.requests.length
    const result = await h.run(command('--check-ref', `example/specs#${number}`, '--format=json'))
    failure(result, 'REFERENCE_MISMATCH')
    assert.equal(JSON.parse(result.stderr).error.details.expected, 'example/specs#83')
    assert.equal(h.requests.length, before + 1)
  }
})

test('invalid local identity and unknown scope fail before network access', async t => {
  const h = await fixture(t)
  const invalid = [
    ['spec', 'trailers', specPath],
    ['spec', 'trailers', specPath, '--namespace', 'example'],
    ['spec', 'trailers', specPath, '--namespace', '../specs'],
    ['spec', 'trailers', specPath, '--namespace', 'example/specs,other/specs'],
    ['spec', 'trailers', specPath, '--namespace', 'example/specs\n'],
    ...['', '.', '..', '../outside', './core/lease', '/absolute', 'core//lease', 'core/.', 'core/..', 'core/../lease', 'core\\lease', 'core/lease\n', 'core/lease\nImplements: other/specs#1'].map(value => ['spec', 'trailers', value, '--namespace', namespace]),
    ...['#83', '83', 'example/specs#0', 'example/specs#083', 'example/specs#9007199254740992', 'other/specs#83', 'example/specs#83\n'].map(value => command('--check-ref', value))
  ]
  for (const args of invalid) {
    const result = await h.run([...args, '--format=json'])
    failure(result, 'USAGE')
    assert.equal(result.code, 2)
  }
  assert.equal(h.requests.length, 0)
})

test('lookup refuses incomplete, ambiguous, stale and mismatched results without another request', async t => {
  const h = await fixture(t)
  const cases = [
    ['missing', snapshot([]), 'NOT_FOUND'],
    ['duplicate mapping', snapshot([row(), row({ id: 'duplicate' })]), 'AMBIGUOUS_REFERENCE'],
    ['ignored path filter', snapshot([row(), row({ id: 'other', specPath: 'core/202-clock.md' })]), 'AMBIGUOUS_REFERENCE'],
    ['continuation', snapshot([row()], { next: 'another-page' }), 'INCOMPLETE_LOOKUP'],
    ['missing continuation', snapshot([row()], { next: undefined }), 'INVALID_RESPONSE'],
    ['stale', snapshot([row()], { stale: true }), 'STALE_SOURCE'],
    ['unknown freshness', snapshot([row()], { stale: undefined }), 'INVALID_RESPONSE'],
    ['invalid timestamp', snapshot([row()], { at: 'yesterday' }), 'INVALID_RESPONSE'],
    ['impossible timestamp', snapshot([row()], { at: '2026-02-30T12:00:00.000Z' }), 'INVALID_RESPONSE'],
    ['wrong namespace', snapshot([row({ namespace: 'other/specs' })]), 'INVALID_RESPONSE'],
    ['wrong path', snapshot([row({ specPath: 'core/202-clock.md' })]), 'INVALID_RESPONSE'],
    ['missing path', snapshot([row({ specPath: null })]), 'INVALID_RESPONSE'],
    ['missing note', snapshot([row({ id: undefined })]), 'INVALID_RESPONSE'],
    ['invalid note', snapshot([row({ id: 'lease-note\n' })]), 'INVALID_RESPONSE'],
    ['missing kind', snapshot([row({ kind: undefined })]), 'INVALID_RESPONSE'],
    ['invalid PR type', snapshot([row({ pr: '83' })]), 'INVALID_RESPONSE'],
    ['unsafe PR', snapshot([row({ pr: Number.MAX_SAFE_INTEGER + 1 })]), 'INVALID_RESPONSE'],
    ['invalid publication state', snapshot([row({ prState: 'unknown' })]), 'INVALID_RESPONSE']
  ]
  for (const [label, body, code] of cases) {
    await t.test(label, async () => {
      h.respond(body)
      const before = h.requests.length
      failure(await h.run(command('--complete', '--format=json')), code)
      assert.equal(h.requests.length, before + 1)
    })
  }
})

test('completion requires a merged feature with its original publication number', async t => {
  const h = await fixture(t)
  for (const changes of [{ kind: 'top-level' }, { prState: 'open' }, { prState: 'closed' }, { pr: null, prState: null, revisionPr: 120 }]) {
    h.respond(snapshot([row(changes)]))
    failure(await h.run(command('--complete', '--format=json')), 'COMPLETION_UNAVAILABLE')
    failure(await h.run(command('--check-ref', 'example/specs#83', '--format=json')), 'COMPLETION_UNAVAILABLE')
  }
})

test('remote failures never reuse a successful mapping or fetch another endpoint', async t => {
  const h = await fixture(t)
  assert.equal((await h.run(command('--complete'))).code, 0)
  for (const [status, code] of [[404, 'NOT_FOUND'], [503, 'UNAVAILABLE']]) {
    h.respond({ error: 'Specification unavailable' }, status)
    const before = h.requests.length
    failure(await h.run(command('--complete', '--format=json')), code)
    assert.equal(h.requests.length, before + 1)
  }
})

test('offline help and schema describe the required namespace and check-ref completion behavior', async t => {
  const h = await fixture(t)
  const schema = await h.run(['schema', 'spec.trailers', '--format=json'])
  assert.equal(schema.code, 0, schema.stderr)
  const data = JSON.parse(schema.stdout).data
  assert.equal(data.sideEffects, false)
  assert.deepEqual(data.arguments, ['path'])
  assert.deepEqual(data.requiredFlags, ['namespace'])
  assert.match(data.flags['check-ref'].description, /implies.*complete/i)
  const help = await h.run(['spec', 'trailers', '--help'])
  assert.equal(help.code, 0, help.stderr)
  assert.match(help.stdout, /--check-ref/)
  assert.match(help.stdout, /implies.*complete/i)
  assert.equal(h.requests.length, 0)
})
