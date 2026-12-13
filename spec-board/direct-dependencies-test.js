'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { dependencyGraph } = require('./direct-dependencies')

const ref = noteId => ({ noteId })
const spec = (id, ...ids) => ({ id, namespace: 'example/specs', dependsOn: ids.map(ref) })

test('direct prerequisites survive in their declared order and each witness is retained', () => {
  const root = spec('root', 'base', 'other', 'mid', 'left', 'right')
  const specs = [root, spec('base'), spec('mid', 'base'), spec('left', 'mid'), spec('right', 'mid'), spec('other')]
  const graph = dependencyGraph(specs)
  assert.deepEqual(graph.direct(root), ['other', 'left', 'right'].map(ref))
  const redundant = graph.redundant(root)
  assert.deepEqual(redundant.map(d => d.reference), [ref('base'), ref('mid')])
  assert.deepEqual(dependencyGraph(specs.reverse()).redundant(root), redundant)
  for (const { reference, via } of redundant) {
    assert.ok(root.dependsOn.includes(reference))
    assert.ok(graph.direct(root).includes(via))
    assert.ok(['left', 'right'].includes(via.noteId))
  }
  const sibling = spec('sibling', 'base')
  assert.deepEqual(graph.direct(sibling), [ref('base')])
})

test('preserve cyclic alternatives and never use a path back through the author', () => {
  const root = spec('root', 'a', 'b', 'c', 'end')
  const graph = dependencyGraph([root, spec('a', 'b'), spec('b', 'a'), spec('c', 'end'), spec('end')])
  assert.deepEqual(graph.direct(root), ['a', 'b', 'c'].map(ref))
  const current = spec('revision', 'parent', 'base')
  const old = spec('revision', 'base')
  const back = dependencyGraph([old, spec('parent', 'revision'), spec('base')])
  assert.deepEqual(back.direct(current), current.dependsOn)
})

test('unresolved notes, hidden paths, retired notes, and invalid drafts do not prove redundancy', () => {
  const root = spec('root', 'private', 'missing', 'bad', 'retired', 'superseding', 'base')
  const graph = dependencyGraph([root, spec('base'), { ...spec('superseding'), supersedes: ref('base') },
    { ...spec('bad', 'base'), relationIssues: [{ severity: 'error', code: 'INVALID_REFERENCE' }] },
    spec('retired', 'base')], new Map([
    ['retired', { superseded_at: new Date() }],
    ['private', { namespace: 'example/specs', pr_number: 10, publication_receipt: { relations: { dependsOn: [ref('base')] } } }]
  ]))
  assert.deepEqual(graph.direct(root), root.dependsOn)
  assert.equal(graph.resolve({ ns: 'example/specs', n: 10 }), null)
  assert.equal(graph.resolve(ref('private')), null)
})

test('deduce only from the published receipt when a target has a publication', () => {
  const root = spec('root', 'published', 'from-receipt', 'from-draft')
  const published = { ...spec('published', 'from-draft'), namespace: 'other/specs', alias: 'alias', urlId: 'encoded' }
  const receipt = { noteId: published.id, namespace: published.namespace, commit: 'a'.repeat(40),
    relations: { dependsOn: [ref('from-receipt')] } }
  const row = { namespace: published.namespace, pr_number: 3, publication_receipt: receipt }
  const specs = [root, published, spec('from-receipt'), spec('from-draft')]
  const state = new Map([['published', row]])
  const graph = dependencyGraph(specs, state)
  for (const key of [ref('published'), ref('encoded'), ref('alias'), { ns: 'other/specs', n: 3 }]) {
    assert.equal(graph.resolve(key), 'published')
    const source = { ...root, dependsOn: [key, ...root.dependsOn.slice(1)] }
    assert.deepEqual(graph.direct(source), [key, ref('from-draft')])
    assert.deepEqual(graph.redundant(source), [{ reference: ref('from-receipt'), via: key }])
  }
  assert.equal(graph.resolve({ ns: 'example/specs', n: 3 }), null)
  for (const unverified of [undefined, { ...receipt, commit: null }, { ...receipt, noteId: 'wrong' },
    { ...receipt, namespace: 'wrong/repo' }]) {
    const incomplete = new Map([['published', { ...row, publication_receipt: unverified }]])
    assert.deepEqual(dependencyGraph(specs, incomplete).direct(root), root.dependsOn)
  }
})

test('ambiguous names and multiple references to one target stay visible', () => {
  const root = spec('root', 'collision', 'first', 'first-alias', 'base')
  const graph = dependencyGraph([root, { ...spec('first', 'base'), alias: 'first-alias', urlId: 'collision' },
    { ...spec('second', 'base'), alias: 'collision' }, spec('base')])
  assert.equal(graph.resolve(ref('collision')), null)
  assert.deepEqual(graph.direct(root), root.dependsOn)
})

test('visible notes excluded from dependency evidence remain explicitly cited', () => {
  const root = spec('root', 'eligible', 'excluded', 'base')
  for (const reason of [{ dependencyWitness: false }, { validNamespace: false }]) {
    const excluded = { ...spec('excluded', 'intermediate', 'base'), ...reason }
    const candidates = [root, spec('eligible', 'excluded'), excluded, spec('intermediate', 'base'), spec('base')]
    const receipt = { noteId: excluded.id, namespace: excluded.namespace, commit: 'a'.repeat(40),
      relations: { dependsOn: excluded.dependsOn } }
    for (const state of [new Map(), new Map([[excluded.id, { pr_number: 5, publication_receipt: receipt }]])]) {
      const graph = dependencyGraph(candidates, state)
      assert.equal(graph.resolve(ref('excluded')), 'excluded')
      assert.deepEqual(graph.direct(root), root.dependsOn)
      assert.deepEqual(graph.direct(excluded), excluded.dependsOn)
    }
  }
})

test('long dependency chains are independent of the JavaScript call-stack limit', () => {
  const chain = [spec('0')]
  for (let i = 1; i < 15000; i++) chain.push(spec(String(i), String(i - 1)))
  const root = spec('root', '0', chain.at(-1).id)
  assert.deepEqual(dependencyGraph([root, ...chain]).direct(root), [ref(chain.at(-1).id)])
})

test('each note can keep its immediate prerequisite when the whole chain also cites its base', () => {
  const chain = [spec('base'), spec('1', 'base')]
  for (let i = 2; i < 5000; i++) {
    const adjacent = String(i - 1)
    chain.push(i % 2 ? spec(String(i), 'base', adjacent) : spec(String(i), adjacent, 'base'))
  }
  const graph = dependencyGraph(chain)
  for (let i = chain.length - 1; i >= 2; i--) {
    assert.deepEqual(graph.redundant(chain[i]), [{ reference: ref('base'), via: ref(String(i - 1)) }])
  }
})
