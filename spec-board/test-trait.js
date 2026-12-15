'use strict'

const assert = require('node:assert/strict')
const yaml = require('js-yaml')
const { parseTrait, traitPath, traitDocument } = require('./trait')

function run () {
  const fields = { description: 'Clients reuse the connection pool.', when: 'Opening a database connection' }
  const note = { kind: 'trait', title: 'db-pool', tags: ['spec', 'draft'], owner: 'writer', namespace: 'team/repo', ...fields }
  for (const kind of [undefined, 'feature', 'top-level']) {
    assert.equal(parseTrait({ ...note, kind }), null)
  }
  assert.equal(traitDocument(null, '# Feature'), '# Feature')
  assert.equal(traitPath(note.title), 'traits/db-pool.md')
  const minimal = parseTrait(note)
  assert.equal(minimal.error, null)
  assert.equal(traitDocument(minimal),
    '---\ndescription: "Clients reuse the connection pool."\nwhen: "Opening a database connection"\n---\n\n')

  const body = 'Intro.\n\n## Why\n\n> # Quoted reason\n\n## Pattern\n\n~~~js\n# Example\n~~~\n\n## Exceptions\n\nMigrations.\n'
  for (const paths of ['src/**', ['src/**', 'tests/*.js']]) {
    const metadata = {
      description: 'Clients use "pool" in C:\\src. #1', when: 'Editing: [clients]', paths, existing: 'aligned',
      check: { test: 'pool.test.js::database', covers: 'Clients share one pool.' }
    }
    const trait = parseTrait({ ...note, ...metadata }, body)
    assert.equal(trait.error, null)
    const [start, header, content] = traitDocument(trait, '\n' + body).split(/(?:^|\n)---\n/)
    assert.equal(start, '')
    assert.deepEqual(yaml.load(header, { schema: yaml.CORE_SCHEMA }), metadata)
    assert.equal(content, '\n' + body)
  }
  for (const section of ['Intro.', '## Pattern', '## Exceptions', '## Why\n\n## Exceptions']) {
    assert.equal(parseTrait(note, section).error, null)
  }
  for (const body of ['# Title', '## Requirements', '### Why', '## Pattern\n\n## Why', '## Exceptions\n\n## Exceptions']) {
    assert.match(parseTrait(note, body).error, /headings/)
  }
  for (const title of ['', undefined, 12, 'One', 'a--b', 'a-', 'a/b', '../x', 'x.md', 'readme', 'spec', 'audit', 'a'.repeat(253)]) {
    assert.equal(traitPath(title), null)
    assert.match(parseTrait({ ...note, title }).error, /title/)
  }
  for (const invalid of [
    { description: null }, { description: 'a\nb' }, { when: ' ' }, { when: ['activity'] },
    { paths: [] }, { paths: ['src/**', false] }, { paths: null }, { existing: true },
    { check: null }, { check: { test: 'x' } }, { check: { covers: 'x' } },
    { check: { test: 'x', covers: 'y', extra: 'z' } }
  ]) {
    const trait = parseTrait({ ...note, ...invalid })
    assert.ok(trait.error)
    assert.equal(trait.frontmatter, '')
    assert.throws(() => traitDocument(trait, 'Body'), { message: trait.error })
  }
}

module.exports = { run }
if (require.main === module) run()
