const assert = require('assert/strict')
const { positiveId, milestoneInput, decorateSpecs, filterSpecs, roadmap: projectRoadmap, implementationSpecIds } = require('./roadmap')
const { roadmapPage, staleNotice } = require('./roadmap-ui')
const { canApprove } = require('./server')
const roadmap = (specs, state, data, now) => projectRoadmap(specs, state, data, now, canApprove)
const spec = (id, deps = [], extra = {}) => ({ id, title: id, namespace: 'o/r', url: `http://editor/${id}`, statusIdx: 3, comments: 0, suggestions: 0, required: 0, approvals: 0, dependsOn: deps.map(noteId => ({ noteId })), ...extra })
const ms = { id: '1', namespace: 'o/r', title: 'First', description: '', state: 'open', dueDate: '2026-09-01', version: 1 }
const assignment = (noteId, extra = {}) => ({ noteId, namespace: 'o/r', milestoneId: '1', version: 2, implementers: [], ...extra })
const data = { milestones: [ms], assignments: ['a', 'b', 'c', 'd', 'e', 'f'].map(id => assignment(id)) }
const specs = [spec('a'), spec('b', ['a']), spec('c', ['b']), spec('d', ['e']), spec('e', ['d']), spec('f', ['e']), spec('g', ['missing']), spec('draft', [], { statusIdx: 0 })]
const model = roadmap(specs, new Map(), data, new Date('2026-09-18'))
const node = id => model.nodes.find(n => n.id === id)
assert.equal(node('a').ready, true)
assert.equal(node('draft').ready, false)
assert.equal(node('draft').wave, 0)
assert.equal(node('b').wave, 1)
assert.equal(node('c').wave, 2)
assert.equal(node('d').cycle, true)
assert.equal(node('e').cycle, true)
assert.equal(node('f').cycle, false)
assert.equal(node('f').wave, null)
assert.match(node('f').blockers.join(), /cycle/)
assert.equal(node('g').wave, null)
assert.deepEqual(node('g').dependencies, [{ id: null, title: 'Unresolved prerequisite', state: 'unresolved' }])
assert.equal(model.milestones[0].overdue, true)
assert.equal(model.milestones[0].total, 6)
assert.equal(model.milestones[0].percent, 0)
const implemented = roadmap(specs, new Map([['a', { implemented_at: 'now' }]]), data)
assert.equal(implemented.nodes.find(n => n.id === 'b').ready, true)
assert.equal(implemented.milestones[0].implemented, 1)
{
  const { withDirectDependencies } = require('./server')
  const candidates = [spec('base'), spec('adapter', ['base']), spec('format'), spec('client', ['base', 'adapter', 'format'])]
  function client (finished) {
    const state = new Map(finished.map(id => [id, { implemented_at: 'now' }]))
    const visible = withDirectDependencies(candidates, state)
    return roadmap(visible, state, { milestones: [], assignments: [] }).nodes.find(n => n.id === 'client')
  }
  const waiting = client([])
  assert.deepEqual(waiting.dependencies.map(d => d.id), ['adapter', 'format'])
  assert.equal(waiting.wave, 2)
  assert.equal(waiting.ready, false)
  // Some historical notes mark the intermediate complete before its prerequisite.
  // The shortened display must not let that move a candidate into the ready queue.
  const early = client(['adapter', 'format'])
  assert.deepEqual(early.dependencies.map(d => d.id), ['adapter', 'format'])
  assert.equal(early.ready, false)
  assert.ok(early.blockers.includes('Waiting for prerequisite implementation'))
  assert.equal(client(['base', 'adapter']).ready, false)
  assert.equal(client(['base', 'adapter', 'format']).ready, true)
  const legacy = candidates.map(s => ({ ...s, dependsOn: s.dependsOn.map(ref => ref.noteId) }))
  assert.deepEqual(roadmap(legacy, new Map(), { milestones: [], assignments: [] }).nodes
    .find(n => n.id === 'client').dependencies.map(d => d.id), ['adapter', 'format'])
}
{
  const candidates = [spec('ready'), spec('unpublished'), spec('awaiting-merge'), spec('revision-in-review', [], { statusIdx: 2 }),
    spec('approval-needed', [], { required: 1 }), spec('blocked', ['ready']), spec('after-shipped', ['shipped']),
    spec('shipped', [], { namespace: 'other/project', statusIdx: 2 }), spec('tagged-implemented', [], { statusIdx: 4 }),
    spec('retired'), spec('top-level', [], { topLevel: true }), spec('pattern', [], { trait: { slug: 'pattern' } })]
  const publications = new Map(candidates.map((s, i) => [s.id, { pr_number: i + 1, pr_state: 'merged' }]))
  publications.delete('unpublished')
  publications.get('awaiting-merge').pr_state = 'open'
  publications.get('shipped').implemented_at = 'now'
  publications.get('retired').superseded_at = 'now'
  assert.deepEqual([...implementationSpecIds(candidates, publications, 'waiting', canApprove)],
    ['ready', 'revision-in-review', 'approval-needed', 'blocked', 'after-shipped'])
  assert.deepEqual([...implementationSpecIds(candidates, publications, 'ready', canApprove)], ['after-shipped', 'ready'])
}
for (const change of [specs.slice(1), specs.map(s => s.id === 'a' ? { ...s, namespace: 'other/r' } : s), specs.map(s => s.id === 'a' ? { ...s, topLevel: true } : s)]) {
  const m = roadmap(change, new Map(), data)
  assert.equal(m.milestones[0].incomplete, true)
  assert.equal(m.milestones[0].percent, null)
}
const retired = roadmap(specs, new Map([['a', { superseded_at: 'now', implemented_at: 'now' }]]), data)
assert.equal(retired.milestones[0].implemented, 0)
assert.equal(retired.nodes.find(n => n.id === 'b').wave, null)
const ext = roadmap([spec('a', [], { namespace: 'other/r' }), spec('b', ['a'])], new Map(), { milestones: [ms], assignments: [assignment('b')] })
assert.equal(ext.nodes.find(n => n.id === 'b').dependencies[0].namespace, 'other/r')
assert.equal(ext.nodes.find(n => n.id === 'b').wave, 1)
const numbered = roadmap([spec('a'), spec('b', [], { dependsOn: [{ ns: 'o/r', n: 12 }] })], new Map([['a', { namespace: 'o/r', pr_number: 12 }]]), data)
assert.equal(numbered.nodes.find(n => n.id === 'b').dependencies[0].id, 'a')
assert.equal(roadmap([spec('a', ['a'])], new Map(), data).nodes[0].cycle, true)
assert.equal(roadmap([], new Map(), { milestones: [ms], assignments: [] }).milestones[0].percent, null)
assert.equal(milestoneInput({ title: 'Test', dueDate: '2028-02-29' }).dueDate, '2028-02-29')
for (const dueDate of ['2026-02-29', '2026-04-31', '0000-01-01', '2026-1-1', 'x']) assert.throws(() => milestoneInput({ title: 'Test', dueDate }), /date/)
assert.throws(() => milestoneInput({ title: ' ' }))
assert.equal(positiveId('9223372036854775807'), true)
assert.equal(positiveId('9223372036854775808'), false)
assert.throws(() => milestoneInput({ title: 'a', checkpointTag: 'refs/tags/other' }))
const people = { milestones: [ms], assignments: [assignment('a', { implementers: [{ id: 'u1', login: 'alice' }] }), assignment('b', { milestoneId: null })] }
const decorated = decorateSpecs(specs, people)
{
  const trait = spec('a', [], { trait: { slug: 'pattern' } })
  const [note] = decorateSpecs([trait], people)
  assert.equal(note.milestone, null)
  assert.deepEqual(note.implementers, [])
  const plan = roadmap([trait, spec('b', ['a'])], new Map(), people)
  assert.deepEqual(plan.nodes.map(n => n.id), ['b'])
  assert.equal(plan.milestones[0].incomplete, true)
  assert.equal(plan.nodes[0].dependencies[0].state, 'invalid')
  assert.equal(plan.nodes[0].ready, false)
  assert.match(plan.nodes[0].blockers.join(), /traits/i)
}
assert.equal(filterSpecs(decorated, { implementer: 'me' }, { uid: 'u1' })[0].id, 'a')
assert.equal(filterSpecs(decorated, { implementer: 'none' }).some(s => s.id === 'a'), false)
assert.equal(filterSpecs(decorated, { milestone: 'none' }).some(s => s.id === 'b'), true)
assert.equal(filterSpecs(decorated, { milestone: '1' }).length, 1)
const bad = roadmap([spec('evil', [], { title: '<img src=x onerror=alert(1)>' })], new Map(), { milestones: [], assignments: [] })
const html = roadmapPage({ model: bad, namespaces: ['o/r'], namespace: 'o/r', manageable: [], users: [], specId: 'evil' })
assert.ok(!html.includes('<img src=x'))
assert.ok(html.includes('&lt;img'))
const long = Array.from({ length: 5000 }, (_, i) => spec(`n${i}`, i ? [`n${i - 1}`] : []))
assert.equal(roadmap(long, new Map(), { milestones: [], assignments: [] }).nodes.find(n => n.id === 'n4999').wave, 4999)
for (const extra of [{ required: 1, approvals: 0 }, { comments: 1 }, { suggestions: 1 }, { rolesUnknown: true }]) {
  const result = roadmap([spec('approval', [], extra), spec('after', ['approval'])], new Map(), { milestones: [], assignments: [] })
  assert.equal(result.nodes.find(n => n.id === 'approval').ready, false)
  assert.ok(result.nodes.find(n => n.id === 'approval').blockers.includes('Approval requirements are not met'))
  assert.equal(result.nodes.find(n => n.id === 'after').wave, 1)
}
assert.equal(projectRoadmap([spec('no-gate')], new Map(), { milestones: [], assignments: [] }).nodes[0].ready, false)
const retiredMember = roadmap([spec('retired')], new Map([['retired', { superseded_at: 'now' }]]), {
  milestones: [ms], assignments: [assignment('retired', { implementers: [{ id: 'u1', login: 'alice' }] })]
})
const retiredHtml = roadmapPage({ model: retiredMember, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], specId: 'retired', csrf: 'test' })
assert.ok(retiredHtml.includes('Remove from milestone'))
assert.ok(retiredHtml.includes('Specs in this milestone'), 'a short list view carries the spec list in every edit form')
assert.ok(retiredHtml.includes('value="retired:'))
assert.ok(retiredHtml.includes('Remove implementer'))
assert.ok(!retiredHtml.includes('Find an implementer'))
assert.ok(!retiredHtml.includes('Add implementer'))
const candidateModel = roadmap([spec('open')], new Map(), { milestones: [ms], assignments: [assignment('open')] })
const candidateHtml = roadmapPage({ model: candidateModel, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], specId: 'open', csrf: 'test', userQuery: 'de', users: [{ id: 'u2', login: 'dev', name: 'Dev' }] })
assert.ok(candidateHtml.includes('<input type="hidden" name="userLabel" value="@dev">'), 'the add form carries the name it offers, so a refusal can print it')
assert.ok(candidateHtml.includes('class="implementer-picker" data-implementer-picker'))
assert.ok(candidateHtml.includes('<label for="implementer-query">Find an implementer</label>'))
assert.ok(candidateHtml.includes('class="implementer-search"') && candidateHtml.includes('<button data-find-users>Find users</button>'), 'lookup works without scripting')
assert.match(candidateHtml, /class="implementer-add" hidden>[\s\S]*?name="csrf" value="test"[\s\S]*?name="action" value="add-implementer"[\s\S]*?name="noteId" value="open"[\s\S]*?<button class="primary" disabled>Add implementer<\/button>/)
const assignedModel = roadmap([spec('assigned')], new Map(), { milestones: [], assignments: [assignment('assigned', { implementers: [{ id: 'u1', login: 'alice' }] })] })
const assignedHtml = roadmapPage({ model: assignedModel, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], specId: 'assigned', csrf: 'test', userQuery: '<al>', users: [{ id: 'u1', login: 'alice' }, { id: 'u2', name: '<Alice>' }] })
const fallback = assignedHtml.split('<div class="implementer-fallback">')[1].split('</div>')[0]
assert.ok(!fallback.includes('value="u1"'), 'already assigned people are not offered again')
assert.ok(fallback.includes('value="u2"') && fallback.includes('&lt;Alice&gt;') && !fallback.includes('<Alice>'))
assert.ok(assignedHtml.includes('value="&lt;al&gt;"'), 'a lookup query remains escaped in the input')
assert.ok(!html.includes('data-implementer-picker'), 'read-only viewers cannot look up accounts')
const withTop = roadmap([spec('constraint', [], { topLevel: true }), spec('feature', ['constraint'])], new Map(), { milestones: [], assignments: [] })
const topHtml = roadmapPage({ model: withTop, namespaces: ['o/r'], namespace: 'o/r', manageable: [], specId: 'feature' })
assert.ok(topHtml.includes('href="http://editor/constraint"'))
assert.ok(!topHtml.includes('spec=constraint'))
const crowded = roadmap(Array.from({ length: 105 }, (_, i) => spec('s' + i)), new Map(), {
  milestones: Array.from({ length: 105 }, (_, i) => ({ ...ms, id: String(i + 1), title: 'Milestone ' + String(i).padStart(3, '0') })), assignments: []
})
const crowdedHtml = roadmapPage({ model: crowded, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test' })
assert.equal((crowdedHtml.match(/class="milestone"/g) || []).length, 100)
assert.equal((crowdedHtml.match(/<article class="milestone" id="milestone-\d+">/g) || []).length, 100, 'every card is a fragment target')
assert.equal((crowdedHtml.match(/name="spec"/g) || []).length, 0)
assert.equal((crowdedHtml.match(/Add specs on the milestone/g) || []).length, 100, 'a long list view points at each milestone page instead')
assert.ok(crowdedHtml.includes('More milestones'))
assert.ok(Buffer.byteLength(crowdedHtml) < 250000)
const detailHtml = roadmapPage({ model: crowded, namespaces: ['o/r'], namespace: 'o/r', milestoneId: '1', manageable: ['o/r'], csrf: 'test' })
assert.equal((detailHtml.match(/name="spec"/g) || []).length, 100)
assert.ok(detailHtml.includes('Showing 100 of 105 specs.'))
assert.ok(detailHtml.includes('href="/?ns=o%2Fr"'))
assert.ok(detailHtml.includes('Specs in this milestone'))
assert.equal((detailHtml.match(/value="delete-milestone"/g) || []).length, 1)
assert.equal((crowdedHtml.match(/value="delete-milestone"/g) || []).length, 100)
assert.ok(detailHtml.includes('value="s0:0"'))
const multiHtml = roadmapPage({ model: crowded, namespaces: ['o/r', 'o/other'], namespace: 'o/other', manageable: ['o/r', 'o/other'], csrf: 'test' })
assert.equal((multiHtml.match(/Create milestone/g) || []).length, 1)
assert.ok(multiHtml.includes('<option value="o/other" selected>'))

const ms2 = { ...ms, id: '2', title: 'Second', dueDate: '' }
const rosterModel = roadmap([spec('ready'), spec('gated', [], { required: 1, approvals: 0 })], new Map(),
  { milestones: [ms], assignments: [assignment('ready'), assignment('gated', { implementers: [{ id: 'u1', login: 'alice' }] })] })
const rosterHtml = roadmapPage({ model: rosterModel, namespaces: ['o/r'], namespace: 'o/r', manageable: [] })
assert.ok(rosterHtml.includes('class="members"'))
assert.ok(rosterHtml.includes('>ready</a>') && rosterHtml.includes('>gated</a>'))
assert.ok(!rosterHtml.includes('<form method="post"'), 'a viewer who cannot manage gets the roster and no forms')
assert.ok(rosterHtml.includes('Ready to implement'))
assert.ok(rosterHtml.includes('Approval requirements are not met'))
assert.ok(rosterHtml.includes('@alice'))
assert.ok(rosterHtml.includes('spec=gated'))
assert.ok(rosterHtml.includes('<a href="http://editor/gated" target="_blank" rel="noopener">'), 'the roster opens a spec the way the board does')
assert.ok(rosterHtml.includes('href="/?ns=o%2Fr&amp;milestone=1&amp;implemented=1"'))
const twoMilestones = roadmap([spec('own'), spec('other')], new Map(),
  { milestones: [ms, ms2], assignments: [assignment('own'), assignment('other', { milestoneId: '2' })] })
const twoHtml = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test' })
for (const id of ['1', '2']) assert.ok(twoHtml.includes(`href="/?ns=o%2Fr&amp;milestone=${id}&amp;implemented=1"`))
const firstCard = twoHtml.split('id="milestone-1"')[1].split('id="milestone-2"')[0]
const firstFieldset = firstCard.split('<fieldset>')[1].split('</fieldset>')[0]
const firstHeld = firstFieldset.split('<details>')[1]
assert.ok(firstHeld.includes('Held by other milestones (1)'))
assert.ok(firstHeld.includes('value="other:2" aria-label="other (in Second)">'), 'a spec held elsewhere is offered unticked, with its milestone named')
assert.ok(firstHeld.includes('(in Second)</span>'))
assert.ok(firstFieldset.split('<details>')[0].includes('value="own:2" checked'))
assert.ok(!firstFieldset.includes('Showing '), 'a list that fits says nothing about what it is showing')
assert.ok(firstFieldset.includes('Ticking a spec held by another milestone moves it here.'))
assert.equal((firstCard.match(/name="member"/g) || []).length, 1, 'only this milestone\'s own members can be removed by a save')
const closedPick = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], specId: 'own', csrf: 'test' })
assert.ok(closedPick.includes('<option value="2"'), 'the spec panel lists every milestone in the namespace')
const closedTarget = { ...ms, id: '3', title: 'Third', state: 'closed' }
const withClosed = roadmap([spec('own'), spec('shut')], new Map(),
  { milestones: [ms, closedTarget], assignments: [assignment('own'), assignment('shut', { milestoneId: '3' })] })
const closedOffer = roadmapPage({ model: withClosed, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], specId: 'own', csrf: 'test' })
assert.ok(closedOffer.includes('<option disabled value="3">Third (closed)</option>'), 'a closed milestone is not an option')
const closedHolder = roadmapPage({ model: withClosed, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], specId: 'shut', csrf: 'test' })
assert.ok(!closedHolder.includes('<option value="3"'), 'the closed milestone the spec holds is not an option, because the store refuses that post')
assert.ok(closedHolder.includes('<p>Milestone: Third (closed). <a href="/roadmap?ns=o%2Fr&milestone=3#milestone-3">Reopen it on planning</a> to assign more work to it.</p>'), closedHolder)
assert.ok(closedHolder.includes('<label>Move to another milestone<select name="milestoneId"><option value="1">First</option></select></label><button class="primary">Set milestone</button>'), closedHolder)
assert.ok(closedHolder.includes('<input type="hidden" name="milestoneId" value=""><button class="danger">Remove from milestone</button>'), closedHolder)
const closedAlone = roadmapPage({ model: roadmap([spec('shut')], new Map(), { milestones: [closedTarget], assignments: [assignment('shut', { milestoneId: '3' })] }), namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], specId: 'shut', csrf: 'test' })
assert.ok(!closedAlone.includes('<select name="milestoneId">'), 'with no open milestone to move to, only the removal is offered')
assert.ok(closedAlone.includes('<button class="danger">Remove from milestone</button>'), closedAlone)
const readOnly = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: [], specId: 'own' })
assert.ok(readOnly.includes('Only project approvers and board admins can change this'))
assert.ok(readOnly.includes('Milestone: First'))
const movedNotice = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: [], saved: 'members', savedCounts: { added: 2, moved: 1, removed: 1 } })
assert.ok(movedNotice.includes('Milestone saved. Added 2 (1 moved from another milestone), removed 1.'))
for (const [saved, text] of [['members', 'Milestone saved. Added 2, removed 1.'], ['milestone-deleted', 'Milestone deleted. Its specs are now unassigned.'], ['detached', 'Removed from planning.']]) {
  const notice = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: [], saved, savedCounts: { added: 2, removed: 1 } })
  assert.ok(notice.includes('<p class="notice" role="status">'))
  assert.ok(notice.includes(text))
}
assert.ok(!roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: [], saved: 'nonsense' }).includes('role="status"'))
// the board, the library and this page read one snapshot, so all three carry
// the same sentence and the same age clause for it
const staleAt = Date.now() - 2 * 3600 * 1000
const stalePage = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: [], stale: true, staleAt })
assert.ok(stalePage.includes(staleNotice(staleAt)), stalePage)
assert.ok(stalePage.includes('<div class="warn" role="status">Updates are delayed. Review and pull request information may be out of date. Last updated 2h ago.</div>'), stalePage)
assert.ok(roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: [], stale: true }).includes('No update has landed yet.'))
assert.ok(!roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: [] }).includes('Updates are delayed'))
// the milestone save reads the same here as on the board card that posts it
const specSaved = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test', specId: 'own', saved: 'spec-milestone' })
assert.ok(specSaved.includes('<p class="notice" role="status">own is now in First.</p>'), specSaved)
assert.ok(specSaved.includes('<button class="primary">Set milestone</button>'), specSaved)
const unassigned = roadmap([spec('solo')], new Map(), { milestones: [ms], assignments: [] })
assert.ok(roadmapPage({ model: unassigned, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test', specId: 'solo', saved: 'spec-milestone' })
  .includes('<p class="notice" role="status">solo has no milestone.</p>'))
assert.ok(!roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test', saved: 'spec-milestone' }).includes('role="status"'))
// and the panel carries the name the board card links to, for either viewer
for (const who of [['o/r'], []]) {
  const panel = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: who, csrf: 'test', specId: 'own' })
  assert.ok(panel.includes('<h2>Implementation plan</h2>'), panel)
  assert.ok(!panel.includes('Assign implementation'), panel)
}

const pairModel = roadmap([spec('alpha'), spec('beta')], new Map(),
  { milestones: [ms], assignments: [assignment('alpha', { implementers: [{ id: 'u1', login: 'alice' }] }), assignment('beta')] })
const pairHtml = roadmapPage({ model: pairModel, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test' })
const pairFieldset = pairHtml.split('class="edit">')[1].split('<fieldset>')[1].split('</fieldset>')[0]
for (const title of ['alpha', 'beta']) assert.equal(pairFieldset.split(`>${title}</a>`).length - 1, 1, 'the ticking list names each member once')
const alphaRow = pairFieldset.split('<li>').find(row => row.includes('>alpha</a>'))
assert.ok(alphaRow.startsWith('<input type="checkbox" name="spec" value="alpha:2" checked'), 'the checkbox is the row\'s first child')
assert.ok(alphaRow.includes('class="badge">approved') && alphaRow.includes('@alice'), 'the row a manager ticks carries the facts')
assert.ok(pairHtml.includes('href="/roadmap?ns=o%2Fr&spec=alpha#spec-panel"'), 'Details lands on the panel without narrowing a page that lists every milestone')
assert.ok(!pairHtml.includes('&milestone=1&spec='), 'a reader with no milestone filter does not get one from Details')
const pairFiltered = roadmapPage({ model: pairModel, namespaces: ['o/r'], namespace: 'o/r', milestoneId: '1', manageable: ['o/r'], csrf: 'test' })
assert.ok(pairFiltered.includes('href="/roadmap?ns=o%2Fr&milestone=1&spec=alpha#spec-panel"'), 'Details keeps a milestone filter the reader already chose')
assert.ok(pairHtml.includes('<a href="http://editor/alpha" target="_blank" rel="noopener">'))
assert.ok(!pairHtml.includes('Only project approvers and board admins can add or edit milestones'))

const mixed = roadmap([spec('mine'), spec('loose'), spec('elsewhere')], new Map(),
  { milestones: [ms, ms2], assignments: [assignment('mine'), assignment('elsewhere', { milestoneId: '2' })] })
const mixedFieldset = roadmapPage({ model: mixed, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test' })
  .split('id="milestone-1"')[1].split('<fieldset>')[1].split('</fieldset>')[0]
const [mixedRows, mixedHeld] = mixedFieldset.split('<details>')
assert.ok(mixedRows.includes('>mine</a>') && mixedRows.includes('>loose</a>'))
assert.ok(!mixedRows.includes('>elsewhere</a>'))
assert.ok(mixedHeld.includes('Held by other milestones (1)') && mixedHeld.includes('>elsewhere</a>'))

const crowd = roadmap(Array.from({ length: 140 }, (_, i) => spec('q' + i)), new Map(), { milestones: [ms], assignments: [] })
const crowdHtml = roadmapPage({ model: crowd, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test' })
assert.ok(crowdHtml.includes('Showing 100 of 140 specs.'))
assert.ok(crowdHtml.includes('href="/?ns=o%2Fr"'))

const panelFrom = roadmapPage({ model: pairModel, namespaces: ['o/r'], namespace: 'o/r', milestoneId: '1', specId: 'alpha', manageable: [] })
assert.ok(panelFrom.includes('<section class="panel" id="spec-panel">'))
assert.ok(panelFrom.includes('#milestone-1">Back to First</a>'))
const panelAlone = roadmapPage({ model: pairModel, namespaces: ['o/r'], namespace: 'o/r', specId: 'alpha', manageable: [] })
assert.ok(panelAlone.includes('>Close<') && !panelAlone.includes('Back to'))
// a reader who came from a board card leaves by the view they came from
const fromBoard = roadmapPage({ model: pairModel, namespaces: ['o/r'], namespace: 'o/r', specId: 'alpha', manageable: [], boardLink: '/?ns=o%2Fr&q=lease' })
assert.ok(fromBoard.includes('<a href="/?ns=o%2Fr&amp;q=lease">Back to the board</a>'), fromBoard)
assert.ok(!fromBoard.includes('>Close<'))
const fromBoardNarrowed = roadmapPage({ model: pairModel, namespaces: ['o/r'], namespace: 'o/r', milestoneId: '1', specId: 'alpha', manageable: [], boardLink: '/?ns=o%2Fr' })
assert.ok(fromBoardNarrowed.includes('>Back to the board</a>') && !fromBoardNarrowed.includes('Back to First'))
assert.ok(panelAlone.includes('Only project approvers and board admins can add or edit milestones'))

const emptyModel = roadmap([], new Map(), { milestones: [], assignments: [] })
const emptyManager = roadmapPage({ model: emptyModel, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test' })
assert.ok(emptyManager.includes('<details class="disclosure" open id="create-milestone">'), 'an empty page opens the create form')
assert.equal((emptyManager.match(/Create a milestone/g) || []).length, 1, 'the open form is the only control named for creating one')
assert.ok(emptyManager.includes('<h3>No milestones in o/r yet</h3>'), 'an unfiltered empty page names the project it is empty in')
assert.ok(!emptyManager.includes('this selection'))
const emptyAll = roadmapPage({ model: emptyModel, namespaces: ['o/r', 'o/other'], namespace: '', manageable: ['o/r'], csrf: 'test' })
assert.ok(emptyAll.includes('<h3>No milestones yet</h3>'), 'with no project chosen the heading names no project')
const emptyGuest = roadmapPage({ model: emptyModel, namespaces: ['o/r'], namespace: 'o/r', manageable: [] })
assert.ok(!emptyGuest.includes('id="create-milestone"'), 'a viewer who cannot create one is offered no create form')
assert.ok(!emptyGuest.includes('Show all milestones'))
assert.ok(!emptyGuest.includes('<h3>'), 'a viewer who cannot create one gets the sentence alone')
assert.ok(emptyGuest.includes('Milestones group specifications into a shared implementation goal.'))
const emptyOther = roadmapPage({ model: emptyModel, namespaces: ['o/r', 'o/other'], namespace: 'o/other', manageable: ['o/r'], csrf: 'test' })
assert.ok(emptyOther.includes('<h3>No milestones in o/other yet</h3>'), 'a project the viewer cannot add to names itself when it is empty')
assert.equal((emptyOther.match(/approvers and board admins can add or edit milestones/g) || []).length, 1, 'and states the cause once, where the emptiness is')
assert.ok(emptyOther.includes('Only o/other approvers and board admins can add or edit milestones.'), 'naming the project that gates it')
assert.ok(!emptyOther.includes('id="create-milestone"') && !emptyOther.includes('Create a milestone'), 'no control creates into a project the filter excludes')
const narrowedByMilestone = roadmapPage({ model: emptyModel, namespaces: ['o/r'], namespace: 'o/r', milestoneId: '9', manageable: ['o/r'], csrf: 'test' })
assert.ok(narrowedByMilestone.includes('No milestones match this filter'))
assert.ok(narrowedByMilestone.includes('<a href="/roadmap?ns=o%2Fr">Show all milestones</a>'))
const closedOnly = roadmap([], new Map(), { milestones: [ms], assignments: [] })
closedOnly.filterState = 'closed'
const closedHtml = roadmapPage({ model: closedOnly, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test' })
assert.ok(closedHtml.includes('No milestones match this filter'), 'a state filter that lists nothing names itself')
assert.ok(!closedHtml.includes('open id="create-milestone"'), 'a narrowed page routes out of the filter instead of opening a form')

const deleteCard = twoHtml.split('id="milestone-1"')[1].split('id="milestone-2"')[0]
// the gate and the act carry different names, so neither is pressed for the other
assert.ok(deleteCard.includes('<details class="danger-zone"><summary>Delete this milestone</summary>'))
assert.ok(deleteCard.includes('Its specs stay, unassigned. This cannot be undone.'))
assert.ok(deleteCard.includes('<button class="danger">Delete permanently</button>'))
assert.ok(!deleteCard.includes('>Delete milestone<'))
assert.ok(!twoHtml.includes('onsubmit'), 'no control needs scripting to warn before it destroys')
assert.ok(!twoHtml.includes('<nav class="pagination"'), 'one page of milestones has no page links')
assert.ok(crowdedHtml.includes('<nav class="pagination" aria-label="Milestone pages"><a href="/roadmap?ns=o%2Fr&milestonePage=1">More milestones</a></nav>'))
assert.ok(twoHtml.includes('<form method="get" action="/roadmap" class="filters" data-autosubmit>'))
// the commit is named for what it produces, not for the mechanism
assert.ok(twoHtml.includes('<button data-apply>Show these milestones</button>'))
assert.ok(!twoHtml.includes('>Apply<'))
assert.ok(retiredHtml.includes('<button class="danger">Remove implementer</button>'))
assert.ok(retiredHtml.includes('<button class="danger">Remove from milestone</button>'))
const deletedPanel = roadmapPage({ model: twoMilestones, namespaces: ['o/r'], namespace: 'o/r', manageable: ['o/r'], csrf: 'test', deleted: [{ noteId: 'gone', namespace: 'o/r', version: 1, milestoneId: null }] })
assert.ok(deletedPanel.includes('<button class="danger">Remove from planning</button>'))

console.log('roadmap unit tests passed')
