'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')

for (const [name, refs] of [
  ['CLI', require('../lib/context/refs')],
  ['board', require('../../spec-board/refs')]
]) {
  test(`${name} completion discovery accepts canonical trailers and legacy occurrences`, () => {
    for (const keyword of ['Implements:', 'implements', 'IMPLEMENTS:']) {
      assert.deepEqual(refs.implementsRefs(`Subject\n\n${keyword} other/specs#12\n${keyword} #7`, 'owner/code'), [
        { ns: 'other/specs', n: 12 }, { ns: 'owner/code', n: 7 }
      ])
    }
    assert.deepEqual(refs.implementsRefs('Example: Implements: other/specs#12suffix and implements other/specs#12', 'owner/code'), [
      { ns: 'other/specs', n: 12 }, { ns: 'other/specs', n: 12 }
    ])
    for (const message of ['reimplements other/specs#12', 'Implements:other/specs#12', 'Implements:  other/specs#12', 'Implements:\tother/specs#12']) {
      assert.deepEqual(refs.implementsRefs(message, 'owner/code'), [], message)
    }
  })

  test(`${name} canonical paths preserve exact names and reject invalid targets`, () => {
    assert.equal(refs.canonicalSpecPath('core/201-lease.md'), 'core/201-lease')
    assert.equal(refs.canonicalSpecPath('core/201-lease'), 'core/201-lease')
    assert.equal(refs.canonicalSpecPath('Core/201-Lease.MD'), 'Core/201-Lease.MD')
    for (const value of [undefined, '', '.', '..', '.md', '..md', '...md', 'core/.md', 'core/..md', 'core/...md', '../outside', '/absolute', 'core//lease', 'core/../lease', 'core/lease\n']) {
      assert.equal(refs.canonicalSpecPath(value), null, String(value))
    }
  })

  test(`${name} path matching retains both filename and canonical interpretations`, () => {
    const published = ['core/lease.md', 'core/lease.md.md']
    assert.deepEqual(published.filter(path => refs.specPathMatches('core/lease', path)), ['core/lease.md'])
    assert.deepEqual(published.filter(path => refs.specPathMatches('core/lease.md', path)), published)
    assert.deepEqual(published.filter(path => refs.specPathMatches('core/lease.md.md', path)), ['core/lease.md.md'])
    for (const input of ['.md', 'core/.md', 'core/..md', 'core/...md']) {
      assert.equal(refs.validSpecPath(input), true, input)
      assert.equal(refs.specPathMatches(input, `${input}.md`), true, input)
      assert.equal(refs.specPathMatches(input, input), false, 'an invalid published canonical target cannot match')
    }
    for (const input of [undefined, '', '.', '..', '/core/lease', 'core//lease', 'core/../lease', 'core/lease\n']) {
      assert.equal(refs.validSpecPath(input), false, String(input))
      assert.equal(refs.specPathMatches(input, 'core/lease.md'), false, String(input))
    }
    assert.equal(refs.specPathMatches('Core/lease', 'core/lease.md'), false)
  })
}
