const assert = require('assert')
const { wordDiff, requirementMap, requirementDelta, diffHtml, diffText } = require('./prosediff')
process.env.GITHUB_TOKEN = 'test-token' // openSpecPr's gh() reads it at module load
process.env.SESSION_SECRET = 'test-secret' // hmac for signToken/verifyToken
process.env.NAMESPACES = 'o/r' // specRefTarget only resolves allowlisted namespaces
process.env.WEBHOOK_URL = 'https://webhook.test'
process.env.MODEL_ALLOWED_ORIGINS = 'https://m.test,https://m,https://api.openai.com'
const { render, frontmatter, metaTags, recordedApprovals: recordedApprovalsActual, countApprovals: countApprovalsActual, snapshotPlan, voidedApprovals, revisionNote, resolveSnapshotRef, defaultFrom, changesPage, resolveCritic, fenceRanges, countCommentThreads, countSuggestions, commentAnchorHash, threadAnchors, reviewHash, injectComments, callBot, botFailed, REVIEW_SYSTEM, validateBot, specsFromRows, applyRoles: applyRolesActual, quorumMet, canApprove, canPublish, relationsValid, supersessionTarget, parseSpecRelations, commitPrefix, buildBoard, slug, numberedSlug, normSpecsDir, stripFrontmatter, specAbstract, implementsRefs, specRef, dependsOnRefs, specGraph: specGraphActual, specRefTarget, noteRecord, mermaidMap, mapPage, namespaceMapDoc: namespaceMapDocActual, clientIp, rateLimited, specPage, encodeCursor, specsGet, specGet, revisionsGet, revisionGet, specSummary, specList, revisionList, checkpointTags, checkpointBlockers, checkpointChanges, parseSummary, CHANGELOG_SYSTEM, checkpointMessage, checkpointsPage, inBatches, overlapCorpus, openSpecPr, revisionPlan, lockPlan, publishedBody, publishedHash, publicSpecs, shiftAuthorship, commentReviewers, reviewContext, reviewPeers, reviewLookup, splitFindings, mergePr, renderDigest, emailFooter, profileEmail, resolveRecipients, signToken, verifyToken } = require('./server')

// Presentation fixtures explicitly provide attested identities and merged receipts.
// publication-security-test.js exercises the production gates without these fixtures.
const subjectFor = login => BigInt('0x' + require('crypto').createHash('sha256').update(login.toLowerCase()).digest('hex').slice(0, 14)).toString()
const receiptFor = (label, spec) => ({ label, provider: 'github', subject: subjectFor(label), candidate_hash: spec.candidate?.hash || '', policy_hash: spec.candidate?.policy || '' })
const countApprovals = spec => { spec.approvalReceipts = (spec.approvedBy || []).map(label => receiptFor(label, spec)); countApprovalsActual(spec) }
function applyRoles (spec, policy) {
  const labels = spec.approvedBy || []
  spec.ownerSubject ||= '9000'
  spec.permission ||= 'editable'
  const entries = policy?.approvers == null ? [] : Array.isArray(policy.approvers) ? policy.approvers : String(policy.approvers).split(',').map(v => v.trim()).filter(Boolean)
  const roles = policy && { ...policy, authors: ['9000'], approvers: entries.map(login => ({ id: subjectFor(login), login })),
    ...(!policy.approvers && policy['approvals-required'] === undefined ? { 'approvals-required': 0 } : {}) }
  applyRolesActual(spec, roles)
  spec.approvedBy = labels
  countApprovals(spec)
  return spec
}
function recordedApprovals (specs, rows, identities) {
  return recordedApprovalsActual(specs, new Map([...rows].map(([id, labels]) => [id, labels.map(label => receiptFor(label, {}))])),
    new Map([...identities].map(([login, user]) => [subjectFor(login), user])))
}
function receiptState (specs, state) {
  const next = new Map([...state].map(([id, row]) => [id, { ...row }]))
  for (const spec of specs) {
    const row = next.get(spec.id)
    if (row?.pr_number) row.publication_receipt ||= { noteId: spec.id, namespace: spec.namespace, commit: 'a'.repeat(40),
      relations: { supersedes: relationsValid(spec) ? spec.supersedes : null, dependsOn: spec.dependsOn || [] } }
  }
  for (const spec of specs) {
    const ref = next.get(spec.id)?.publication_receipt?.relations?.supersedes
    const target = ref && (ref.noteId || [...next].find(([, row]) => row.namespace === ref.ns && row.pr_number === ref.n)?.[0])
    if (target && next.has(target)) next.get(target).supersession_receipt ||= { noteId: spec.id }
  }
  return next
}
const specGraph = (specs, state) => specGraphActual(specs, receiptState(specs, state))
const namespaceMapDoc = (specs, state, spec, number) => namespaceMapDocActual(specs, receiptState(specs, state), spec, number)

const note = (content, extra) => ({ shortid: 'abc', title: 'T', content, lastchangeAt: new Date().toISOString(), ...extra })

for (const value of ['60s', '0', '-1', 'Infinity']) {
  const result = require('child_process').spawnSync(process.execPath, ['-e', "require('./server')"], {
    cwd: __dirname, env: { ...process.env, POLL_SECONDS: value }, timeout: 5000
  })
  assert.notStrictEqual(result.status, 0)
  assert.ok(!result.error)
}

// ensureState is forward-only DDL run at startup, so rolling an image back can
// leave an older binary against a newer schema. Destructive statements make
// that unrecoverable without a restore, so each one has to be listed here.
{
  const src = require('fs').readFileSync(require('path').join(__dirname, 'server.js'), 'utf8')
  const body = src.slice(src.indexOf('async function ensureState'))
  const destructive = body.slice(0, body.indexOf('\n}\n'))
    .match(/\b(?:DROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT)|RENAME\s+COLUMN|ALTER\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b[^'`\n]*/gi) || []
  assert.deepStrictEqual(destructive.map(s => s.trim()), [
    'DROP CONSTRAINT IF EXISTS spec_board_notify_email_pkey',
    'DROP TABLE spec_board_email_optout',
    'DROP COLUMN IF EXISTS reviewed_hash',
    // An older binary reviews with a token-only bot, fails its call and backs off.
    'ALTER COLUMN url DROP NOT NULL, ALTER COLUMN model DROP NOT NULL',
    'DROP COLUMN IF EXISTS body',
    'DROP TABLE IF EXISTS spec_board_conflicts'
  ])
}

assert.deepStrictEqual(metaTags(frontmatter('---\ntags: [spec, draft]\nowner: josie\n---\nbody').meta), ['spec', 'draft'])
assert.deepStrictEqual(metaTags(frontmatter('---\ntags: spec, in-review\n---\n').meta), ['spec', 'in-review'])
assert.deepStrictEqual(metaTags(frontmatter('no frontmatter').meta), [])
assert.deepStrictEqual(metaTags(frontmatter('---\n: bad yaml [\n---\n').meta), [])

assert.strictEqual(
  resolveCritic('a {++new++} b {--old--}c {~~x~>y~~} {==hl==} {>>note<<}d'),
  'a new b c y hl d')
assert.strictEqual(resolveCritic('plain'), 'plain')

// comment count matches the preview: separate threads count, adjacent
// replies merge into one, and comments inside fenced code are ignored.
assert.strictEqual(countCommentThreads('x {>>a<<} {>>b<<}'), 2)
assert.strictEqual(countCommentThreads('x {>>a<<}{>>reply<<}'), 1)
assert.strictEqual(countCommentThreads('```\n{>>infence<<}\n```\n{>>real<<}'), 1)
assert.strictEqual(countCommentThreads('no comments here'), 0)

// resolved threads (Resolve button appends {>>%%resolved%%<<}) do not block approval
assert.strictEqual(countCommentThreads('x {>>@a: fix<<}{>>%%resolved%%<<}'), 0)
assert.strictEqual(countCommentThreads('x {>>open<<} y {>>@a: fix<<}{>>%%resolved%%<<}'), 1)
assert.strictEqual(countCommentThreads('{>>%%resolved%%<<}'), 0) // lone sentinel
// a reply after the sentinel reopens the thread
assert.strictEqual(countCommentThreads('{>>@a: fix<<}{>>%%resolved%%<<}{>>@b: more<<}'), 1)
// an authored comment quoting the mark is a real comment, not the sentinel
assert.strictEqual(countCommentThreads('{>>@a: %%resolved%%<<}'), 1)
// sentinel inside fenced code is ignored, the open thread still counts
assert.strictEqual(countCommentThreads('```\n{>>%%resolved%%<<}\n```\n{>>open<<}'), 1)
// resolveCritic strips a resolved thread and its sentinel from PR content
assert.strictEqual(resolveCritic('a {>>@x: fix<<}{>>%%resolved%%<<} b'), 'a  b')

for (const count of [8, 17, 33]) {
  const source = 'Term `\n' + Array.from({ length: count }, (_, index) =>
    ': {>>body ' + index + (index === count - 1 ? '`' : '') + '<<}\n').join('') + '===\n'
  assert.strictEqual(countCommentThreads(source), 0, 'setext headings must keep literal review markers as the editor does')
  assert.strictEqual(resolveCritic(source), source)
}

// suggestions publish in their accepted form, so a pending one is unreviewed
// text heading for the PR; highlights carry their content through unchanged
assert.strictEqual(countSuggestions('a {++add++} b'), 1)
assert.strictEqual(countSuggestions('a {--cut--} b {~~old~>new~~}'), 2)
assert.strictEqual(countSuggestions('{==just a highlight==}'), 0)
assert.strictEqual(countSuggestions('a {>>comment<<} b'), 0)
assert.strictEqual(countSuggestions('```\n{++infence++}\n```\n{++real++}'), 1)
assert.strictEqual(countSuggestions('no markup at all'), 0)

for (const literal of [
  'Use `{>>comment<<}` and `{++addition++}` in examples.',
  '<code>{>>comment<<} {++addition++}</code>',
  '```markdown\n{>>comment<<} {++addition++}\n```',
  '    {>>comment<<} {++addition++}'
]) {
  assert.strictEqual(countCommentThreads(literal), 0)
  assert.strictEqual(countSuggestions(literal), 0)
  assert.strictEqual(resolveCritic(literal), literal)
}

// Cross-service gate lock: the editor's test/spec-approval.js runs pendingReview
// on the SAME source and must reach these two numbers. The board withholds the
// PR on exactly what the editor's approvals menu reports, so a divergence in
// either scanner fails one side's suite. Keep the two fixtures identical.
{
  const src = 'a {++add++} b {--cut--} c {~~o~>n~~} d {==hl==} e {>>@a: open<<} f {>>@b: done<<}{>>%%resolved%%<<}\n```\n{++fenced++} {>>fenced<<}\n```\n'
  assert.strictEqual(countSuggestions(src), 3)
  assert.strictEqual(countCommentThreads(src), 1)
}

const specs = specsFromRows([
  note('---\ntags: [spec, draft, approved]\nowner: josie\n---\nx {>>a<<} {>>b<<}'),
  note('---\ntags: [other]\n---\n', { shortid: 'skip' })
])
assert.strictEqual(specs.length, 1)
assert.strictEqual(specs[0].statusIdx, 3) // approved wins over draft
assert.strictEqual(specs[0].comments, 2)
assert.strictEqual(specs[0].author, 'josie') // frontmatter owner wins

// DB profiles: owner name fallback, editor surfaced separately
const dbSpecs = specsFromRows([
  note('---\ntags: [spec]\n---\n', {
    owner_profile: JSON.stringify({ displayName: 'Josie P' }),
    editor_profile: JSON.stringify({ username: 'sam' })
  })
])
assert.strictEqual(dbSpecs[0].author, 'Josie P')
assert.strictEqual(dbSpecs[0].editor, 'sam')
assert.strictEqual(specsFromRows([note('---\ntags: [spec]\n---\n', { owner_profile: 'not json' })])[0].author, '')

// implemented specs bucket into the Implemented lane (render hides it behind a
// toggle) so replacing a shipped spec stays reachable
const buckets = buildBoard(specs, new Map([['abc', { pr_number: 7, pr_state: 'merged', implemented_at: new Date().toISOString() }]]))
assert.strictEqual(buckets[4].length, 1) // implemented in its (hidden) lane
assert.strictEqual(buckets[3].length, 0) // and not left in approved
// a spec retired by a replacement is hidden from every lane
const supd = buildBoard(specs, new Map([['abc', { pr_number: 7, superseded_at: new Date().toISOString() }]]))
assert.strictEqual(supd.reduce((n, b) => n + b.length, 0), 0)
// non-implemented spec keeps its PR + state on its card
const shown = buildBoard(specs, new Map([['abc', { pr_number: 9 }]]))
// the header's New spec menu offers all kinds, each aimed at the namespace
{
  const menu = /<details class="new">[\s\S]*?<\/details>/.exec(render(buildBoard([], new Map()), '', ''))[0]
  assert.ok(menu.includes('>New spec · o/r '), menu)
  assert.ok(menu.includes('/new/spec?namespace=o%2Fr">Feature spec<'), menu)
  assert.ok(menu.includes('/new/spec?kind=trait&amp;namespace=o%2Fr">Code trait<'), menu)
  assert.ok(menu.includes('/new/spec?kind=top-level&amp;namespace=o%2Fr">Top-level spec<'), menu)
}
assert.strictEqual(shown[3][0].pr, 9)
assert.strictEqual(shown[3][0].prState, 'open')

{
  const spec = applyRoles(specs[0], { approvers: ['alice'] })
  const stages = ['draft', 'ready-for-review', 'in-review', 'approved', 'implemented']
  const cards = stages.map((stage, statusIdx) => Array.from({ length: 7 }, (_, i) => ({
    ...spec, statusIdx, id: stage + '-' + i, changed: new Date(Date.UTC(2026, 0, i + 1)).toISOString()
  })))
  const board = (lanes, q = '', planning = {}) => render(buildBoard(lanes.flat(), new Map()), q, 'o/r', planning)
  const laneFor = (page, stage) => new RegExp('<section[^>]*data-status="' + stage + '"[^>]*>[\\s\\S]*?</section>').exec(page)[0]
  const disclosure = /<details class="older-specs"[^>]*>/
  const ids = html => [...html.matchAll(/<article\b[^>]*\bid="spec-([^"]+)"/g)].map(match => match[1])
  const page = board(cards)
  for (const stage of stages) {
    const lane = laneFor(page, stage)
    const [preview, older] = lane.split(disclosure)
    assert.ok(older, stage + ' groups older cards')
    const toggle = lane.match(disclosure)[0]
    assert.match(toggle, /data-preview-limit="5"/)
    assert.doesNotMatch(toggle, /\bopen\b/, stage + ' starts collapsed')
    assert.match(lane, /class="count">7<\/span>/)
    assert.deepStrictEqual(ids(preview), [6, 5, 4, 3, 2].map(i => stage + '-' + i))
    assert.deepStrictEqual(ids(older), [stage + '-1', stage + '-0'])
    assert.match(older, new RegExp('<summary[^>]*aria-describedby="stage-' + stage + '"[^>]*>2 older specs', 'i'))
    assert.match(older, /<\/article>\s*<\/details>/, 'the disclosure contains the older cards')
    assert.ok(older.includes('aria-label="Actions for'), 'older cards retain their actions')
  }
  assert.match(laneFor(page, 'implemented'), /^<section[^>]*\bhidden\b[^>]*>/)
  const sizes = [0, 5, 6, 1, 7]
  const mixed = board(cards.map((items, i) => items.slice(0, sizes[i])))
  for (const [i, stage] of stages.entries()) {
    const lane = laneFor(mixed, stage)
    assert.strictEqual(disclosure.test(lane), sizes[i] > 5, stage + ' uses its own count')
    assert.strictEqual(ids(lane).length, sizes[i])
  }
  assert.match(laneFor(mixed, 'draft'), /<p class="empty">No specs in this stage/)
  assert.match(laneFor(mixed, 'in-review'), /1 older spec\b/i)
  for (const result of [board(cards, 'search term'), board(cards, '', { implementation: 'ready' }),
    board(cards, '', { milestone: 'none' }), board(cards, '', { implementer: 'me' }),
    board(cards, '', { reviewFilter: '42||' })]) {
    assert.ok(!disclosure.test(result), 'explicit search and work queues show all matching cards')
    assert.strictEqual(ids(result).length, cards.flat().length)
  }
}

// a revised spec carries its revision PR onto the card alongside the original
const revised = buildBoard(specs, new Map([['abc', { pr_number: 9, pr_state: 'merged', revision: 2, revision_pr: 31 }]]))
assert.strictEqual(revised[3][0].pr, 9)
assert.strictEqual(revised[3][0].revPr, 31)
assert.strictEqual(revised[3][0].revision, 2)
assert.strictEqual(shown[3][0].revPr, undefined) // absent until one is published

{
  const spec = applyRoles(specsFromRows([note('---\ntags: [spec, in-review]\nnamespace: o/r\napproved-by: [alice]\n---\nx')])[0], {
    approvers: ['alice', 'bob', 'carol'], 'approvals-required': 2
  })
  const page = (extra, state = new Map()) => render(buildBoard([{ ...spec, ...extra }], state), '', '')
  // Approval progress is not an alert, so it is plain text beside the badges.
  assert.ok(page({}).includes('<span class="approvals" title="Waiting on: bob, carol">1/2 approved</span>'))
  assert.ok(!page({}).includes('class="approvals met"'))
  assert.ok(!page({}).includes('class="waiting"'), 'who is waited on is the tooltip, not a second line saying it again')
  assert.ok(page({ missingApprovers: ['bob', 'carol', 'dan', 'erin'] }).includes('title="Waiting on: bob, carol, dan, erin"'))
  // the age is the tooltip; the badge itself stays put so a daily turnover is
  // not read as a change to the note
  const old = page({ changed: new Date(Date.now() - 20 * 86400000).toISOString() })
  assert.ok(old.includes('>Stale</span>') && old.includes('title="No change for 20 days"'))
  assert.ok(render(buildBoard([{ ...spec, stale: true, changed: null }], new Map()), '', '').includes('No change for over '))
  const shared = page({ statusIdx: 3, comments: 0, openDiscussions: 1 })
  assert.ok(shared.includes('#discussion'), 'shared findings use the existing Discussion link')
  assert.ok(!shared.includes('possible conflict'), 'the card does not duplicate findings')
  const amended = page({ statusIdx: 4, comments: 0, suggestions: 0, openDiscussions: 1, openAmendments: 1, firstAmendment: '17' })
  assert.ok(amended.includes('#discussion-17">1 code-review amendment</a>'))
  assert.match(amended, /data-status="implemented" aria-labelledby="stage-implemented">/)
  assert.ok(amended.includes('data-amendment>'))
  const multiple = page({ openDiscussions: 2, openAmendments: 2, firstAmendment: '17' })
  assert.ok(multiple.includes('#discussion">2 code-review amendments</a>'))
  assert.strictEqual(canApprove({ ...spec, comments: 0, suggestions: 0, approvals: 2, openDiscussions: 1 }), false)
  const quorum = page({ approvals: 2, missingApprovers: ['carol'], staleApprovals: ['alice'] })
  assert.ok(quorum.includes('class="approvals met"'))
  assert.ok(quorum.includes('2/2 approved'))
  assert.ok(quorum.includes('changed since 1 approval'))
  assert.ok(quorum.includes('Approval requirement met'))
  assert.ok(page({ required: 0 }).includes('No approvals required'))
  const unknown = page({ required: 0, rolesUnknown: true })
  assert.ok(unknown.includes('Reviewers unavailable'))
  assert.ok(!unknown.includes('No approvals required'))
  // Comment threads and suggestions gate approval on the same terms, so they
  // are one count; the tooltip keeps the breakdown a reader needs to act.
  const blocked = page({ statusIdx: 3, approvals: 2, comments: 1, suggestions: 2 })
  assert.ok(blocked.includes('>3 unresolved</span>'))
  assert.ok(blocked.includes('title="1 comment thread, 2 suggestions. Resolve before publication."'))
  assert.ok(page({ comments: 2, suggestions: 0 }).includes('title="2 comment threads. Resolve before publication."'))
  const discussed = page({ statusIdx: 3, approvals: 2, comments: 0, suggestions: 0, openDiscussions: 1 })
  assert.ok(discussed.includes('1 general discussion. Resolve before publication.'))
  assert.strictEqual(canApprove({ ...spec, comments: 0, suggestions: 0, approvals: 2, openDiscussions: 1 }), false)

  // A PR puts a second action on the card, so the menu (and its label) exists
  const hostile = page({ title: '"><img src=x onerror=alert(1)>', author: '<author>', editor: '"<editor>', namespace: '<namespace>', category: '<area>',
    implementers: [{ login: '<implementer>' }], milestone: { id: '1', title: '<milestone>' } }, new Map([['abc', { pr_number: 4 }]]))
  for (const text of ['<img src=x', '<author>', '<editor>', '<namespace>', '<area>', '<implementer>', '<milestone>']) assert.ok(!hostile.includes(text), text)
  assert.ok(hostile.includes('aria-label="Actions for &quot;&gt;&lt;img'))
  assert.ok(page({ topLevel: true }).includes('top-level'))
  const landed = new Map([['abc', { implemented_at: new Date().toISOString() }]])
  const shipped = render(buildBoard([{ ...spec, statusIdx: 3 }], landed), '', '')
  assert.ok(shipped.includes('aria-labelledby="stage-implemented" hidden'))
  assert.ok(shipped.includes('supersedes=abc'))
  assert.ok(shipped.includes('<noscript>'))
  const reopened = render(buildBoard([spec], landed), '', '')
  assert.ok(!reopened.includes('supersedes=abc'), 'a shipped spec tagged back into review is under review')
  assert.ok(reopened.includes('<section class="col" data-status="in-review"'))
  assert.match(reopened, /id="stage-in-review">[\s\S]*?In review <span class="count">1<\/span>/)
  assert.match(reopened, /id="stage-implemented">[\s\S]*?Implemented <span class="count">0<\/span>/)
  assert.ok(!page({ changed: null }).includes('1970-01-01'))
}

// the card menu edits the milestone in place for a viewer who may assign, and
// offers the panel to everyone else
{
  const spec = applyRoles(specsFromRows([note('---\ntags: [spec, approved]\nnamespace: o/r\n---\nx')])[0], { approvers: ['alice'], 'approvals-required': 1 })
  const planned = { ...spec, planningVersion: 4, milestone: { id: '2', title: 'API surface' } }
  const milestones = [{ id: '1', namespace: 'o/r', title: 'Core networking', state: 'open' },
    { id: '2', namespace: 'o/r', title: 'API surface', state: 'open' },
    { id: '3', namespace: 'o/r', title: 'Shipped', state: 'closed' },
    { id: '4', namespace: 'other/r', title: 'Elsewhere', state: 'open' }]
  const who = { login: 'alice', uid: 'u1' }
  const board = (extra, common = {}) => render(buildBoard([{ ...planned, ...extra }], new Map()), '', 'o/r',
    { who, milestones, csrf: 'csrf-alice', manageable: ['o/r'], ...common })
  const menu = html => /<details class="card-actions">[\s\S]*?<\/details>/.exec(html)[0]
  const mine = menu(board({}))
  assert.ok(mine.includes('<form class="assign" method="post" action="/roadmap" data-guard>'), mine)
  assert.ok(mine.includes('name="milestoneId"'), mine)
  assert.ok(mine.includes('<input type="hidden" name="version" value="4">'), mine)
  assert.ok(mine.includes('<input type="hidden" name="csrf" value="csrf-alice">'), mine)
  assert.ok(mine.includes('<input type="hidden" name="next" value="board">'), mine)
  // the server's own filters only: stage, person, chips, layout and implemented
  // are browser state, and the board restores them on the next load
  assert.ok(mine.includes('<input type="hidden" name="nextQuery" value="ns=o%2Fr">'), mine)
  // the commit button of a form is primary wherever that form is rendered, so
  // the card and the spec panel weigh the same command the same
  assert.ok(mine.includes('<button class="primary" type="submit">Set milestone</button>'), mine)
  // one name for the panel, whether or not the viewer may assign, and it comes
  // back to the board this card is on
  const planHref = /<a href="([^"]+)">Implementation plan<\/a>/.exec(mine)
  assert.ok(planHref, mine)
  assert.ok(planHref[1].includes('next=board') && planHref[1].includes('nextQuery='), planHref[1])
  assert.strictEqual(new URL(planHref[1].replace(/&amp;/g, '&'), 'https://board.test').searchParams.get('nextQuery'), 'ns=o%2Fr')
  // the same option set as the planning panel: none first, own namespace only,
  // and a closed milestone labelled and refused rather than offered
  assert.ok(mine.includes('<option value="">No milestone</option>'), mine)
  assert.ok(mine.includes('<option value="2" selected>API surface</option>'), mine)
  assert.ok(mine.includes('<option value="3" disabled>Shipped (closed)</option>'), mine)
  assert.ok(!mine.includes('Elsewhere'), mine)
  // the card already in a closed milestone can still see and leave it, and the
  // link above the menu reads the milestone the same way the select does
  const closedCard = board({ milestone: { id: '3', title: 'Shipped', state: 'closed' } })
  const closed = menu(closedCard)
  assert.ok(closed.includes('<option value="3" selected>Shipped (closed)</option>'), closed)
  assert.ok(closedCard.includes('<a href="/roadmap?milestone=3">Shipped (closed)</a>'), closedCard)
  assert.ok(board({}).includes('<a href="/roadmap?milestone=2">API surface</a>'), 'an open milestone carries no suffix')
  // a closed milestone takes no new work, so it sorts behind the open ones
  // whatever its due date says, and the first option is one the reader can pick
  const dueDated = [{ id: '3', namespace: 'o/r', title: 'Shipped', state: 'closed', dueDate: '2026-01-01' },
    { id: '1', namespace: 'o/r', title: 'Core networking', state: 'open', dueDate: '2026-06-01' },
    { id: '2', namespace: 'o/r', title: 'API surface', state: 'open', dueDate: '2026-09-01' }]
  const order = html => [.../<select name="milestoneId">([\s\S]*?)<\/select>/.exec(html)[1]
    .matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map(m => m[1])
  assert.deepStrictEqual(order(menu(board({}, { milestones: dueDated }))),
    ['No milestone', 'Core networking', 'API surface', 'Shipped (closed)'])
  // a project with no milestone yet: the page says so once, above the lanes
  // and with its own route to the page that makes one, instead of a select
  // holding one option that saves nothing
  const barePage = board({ milestone: null }, { milestones: [] })
  const bare = /<article class="card[\s\S]*?<\/article>/.exec(barePage)[0]
  assert.ok(!bare.includes('class="assign"') && !bare.includes('name="milestoneId"'), bare)
  assert.ok(!bare.includes('No milestones in'), bare)
  assert.ok(barePage.includes('<div class="warn">No milestones in o/r yet. Create one on <a href="/roadmap?ns=o%2Fr">Planning</a>.</div>'), barePage)
  assert.ok(menu(bare).includes('Implementation plan'), bare)
  // the cause belongs to the project, so a second card of it repeats nothing
  const twoBare = render(buildBoard([{ ...planned, milestone: null }, { ...planned, id: 'def', milestone: null }], new Map()), '', 'o/r',
    { who, milestones: [], csrf: 'csrf-alice', manageable: ['o/r'] })
  assert.strictEqual(twoBare.split('No milestones in').length - 1, 1, twoBare)
  // a viewer the board cannot place is told why in the same place
  const coldPage = board({ rolesUnknown: true }, { manageable: [] })
  const cold = /<article class="card[\s\S]*?<\/article>/.exec(coldPage)[0]
  assert.ok(!cold.includes('Approver list unavailable'), cold)
  assert.ok(coldPage.includes('<div class="warn">Approver list unavailable for o/r. Reload to set a milestone.</div>'), coldPage)
  assert.ok(!cold.includes('<details class="card-actions">'), cold)
  assert.ok(!cold.includes('Implementation plan'), cold)
  assert.ok(!cold.includes('<form') && !cold.includes('name="milestoneId"'), cold)
  // signed out, an unread roles file says nothing: the reader could not assign either way
  const guest = board({ rolesUnknown: true }, { who: null, manageable: [] })
  assert.ok(guest.includes('Implementation plan') && !guest.includes('Approver list unavailable'), guest)
  // one action is still a menu: the card text beside it is facts about the
  // spec, and an action read as one more fact is the wrong shape
  const theirs = board({}, { manageable: [] })
  assert.ok(menu(theirs).includes('Implementation plan'), theirs)
  assert.ok(!/<div class="card-meta">(?:(?!<\/div>)[\s\S])*?Implementation plan/.test(theirs), theirs)
  // a second action joins it there
  const two = render(buildBoard([planned], new Map([['abc', { pr_number: 4 }]])), '', 'o/r', { who, milestones, manageable: [] })
  assert.ok(menu(two).includes('Implementation plan') && menu(two).includes('Replace this spec'), menu(two))
  // a top-level spec has no implementation relation at all
  const top = board({ topLevel: true })
  assert.ok(!top.includes('class="assign"'), top)
  assert.ok(!top.includes('Implementation plan'), top)
  // every card names itself, for the return anchor and the refresh signature
  assert.ok(board({}).includes('id="spec-abc" data-id="abc"'), board({}))
  const notice = html => [...html.matchAll(/<p class="notice" role="status">[\s\S]*?<\/p>/g)].map(m => m[0])
  const saved = notice(board({}, { saved: 'spec-milestone', spec: 'abc' }))
  assert.deepStrictEqual(saved, ['<p class="notice" role="status">T is now in API surface.</p>'], saved.join('|'))
  assert.deepStrictEqual(notice(board({ milestone: null }, { saved: 'spec-milestone', spec: 'abc' })),
    ['<p class="notice" role="status">T has no milestone.</p>'])
  // the save that moved the spec out of the reader's filter still reports itself
  const filtered = notice(render(buildBoard([], new Map()), '', 'o/r',
    { who, milestones, manageable: ['o/r'], milestone: 'none', saved: 'spec-milestone', spec: 'abc', savedSpec: planned }))
  assert.deepStrictEqual(filtered,
    ['<p class="notice" role="status">T is now in API surface. It no longer matches your milestone filter.</p>'], filtered.join('|'))
  // no other save code, and no spec of that id, says anything
  assert.deepStrictEqual(notice(board({}, { saved: 'implementer-added', spec: 'abc' })), [])
  assert.deepStrictEqual(notice(board({}, { saved: 'spec-milestone', spec: 'gone' })), [])
}

// a Ready for review card carries its missing approvers, so the nav pill and the
// To review chip count the same specs
{
  const spec = applyRoles(specsFromRows([note('---\ntags: [spec, ready-for-review]\nnamespace: o/r\napproved-by: [alice]\n---\nx')])[0], {
    approvers: ['alice', 'bob'], 'approvals-required': 2
  })
  const col = /<section class="col" data-status="ready-for-review"[\s\S]*?<\/section>/.exec(render(buildBoard([spec], new Map()), '', ''))[0]
  assert.ok(col.includes(`data-review="${subjectFor('bob')}"`), col)
  assert.ok(col.includes('title="Waiting on: bob"'), col)
  assert.ok(col.includes('1/2 approved'), col)
}

{
  const page = render(buildBoard([], new Map()), '<search>', 'o/r', { milestone: 'missing', implementer: 'me', implementation: 'ready' })
  assert.ok(page.includes('value="missing" selected>missing (unavailable)'))
  assert.ok(page.includes('Assigned to me (sign in required)'))
  // the box filters what is on screen; the token is the only display of the server term
  assert.ok(page.includes('Search: &lt;search&gt;'))
  const box = /<input type="search"[^>]*>/.exec(page)[0]
  assert.ok(!box.includes('value="'), box)
  assert.ok(!box.includes('placeholder="Search specifications'), box)
  assert.ok(box.includes('placeholder="Filter these specs, Enter searches every word"'), box)
  // the instruction is the box's own, so it rides in the box rather than in a
  // line of prose beside it; the label carries it for a reader who cannot see
  // a placeholder
  assert.ok(box.includes('aria-label="Filter these specs. Press Enter to search the full text of every spec."'), box)
  assert.ok(!box.includes('aria-describedby'), box)
  assert.ok(page.includes('aria-label="Search the full text of every spec"'), 'the submit button is the full-text search')
  // the selects apply themselves; the commit button names what it does and
  // stays in the markup for a page without scripting
  assert.ok(page.includes('<form class="toolbar" id="board-filters" method="get" action="/" role="search" data-autosubmit>'), page)
  assert.ok(page.includes('<button class="primary" type="submit" data-apply>Show these specs</button>'), page)
  // the library's filter row commits the same way, so it carries the same name
  const libraryFilters = mapPage([], 'other/repo', new Map())
  assert.ok(libraryFilters.includes('<button data-apply>Show these specs</button>'), libraryFilters)
  assert.ok(!libraryFilters.includes('>Apply<'), libraryFilters)
  assert.ok(page.includes('Project, milestone, implementer and implementation status reload the board. Stage and person filter it here.'), page)
  assert.ok(page.includes('<select name="implementation" aria-label="Filter by implementation status"><option value="">Any implementation status</option><option value="waiting">Waiting to be implemented</option><option value="ready" selected>Ready to implement</option>'), page)
  assert.ok(page.includes('aria-label="Remove filter: Ready to implement"'), page)
  const backlog = render(buildBoard([], new Map()), '', '', { implementation: 'waiting' })
  assert.ok(backlog.includes('<option value="waiting" selected>Waiting to be implemented</option>'), backlog)
  assert.ok(backlog.includes('aria-label="Remove filter: Waiting to be implemented"'), backlog)
  // the personal filter is on the list whether or not it can be used
  assert.ok(page.includes('<option value="me" selected disabled>Assigned to me (sign in required)</option>'), page)
  assert.ok(render(buildBoard([], new Map()), '', '').includes('<option value="me" disabled>Assigned to me (sign in required)</option>'))
  assert.ok(render(buildBoard([], new Map()), '', '', { who: { login: 'alice', uid: 'u1' } }).includes('<option value="me">Assigned to me</option>'))
  for (const key of ['ns', 'q', 'milestone', 'implementer', 'implementation']) {
    const link = new RegExp('data-url-filter="' + key + '" href="([^"]+)"').exec(page)
    assert.ok(link, key)
    const params = new URL(link[1].replace(/&amp;/g, '&'), 'https://board.test').searchParams
    assert.strictEqual(params.has(key), false)
    for (const [other, value] of Object.entries({ ns: 'o/r', q: '<search>', milestone: 'missing', implementer: 'me', implementation: 'ready' })) {
      if (other !== key) assert.strictEqual(params.get(other), value)
    }
  }
}

assert.strictEqual(slug('My Spec: The (2nd) Try!'), 'my-spec-the-2nd-try')

{
  const { basicPage, settingsPage, botsPage, privacyPage, unsubGet } = require('./server')
  const { feedbackSettings } = require('./feedback-ui')
  const forms = html => [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(m => m[0])
  const user = { uid: 'account-id', provider: 'github', subject: '42', authenticatedAt: 100, login: 'alice', emails: ['alice@example.test'] }
  const csrf = identity => require('crypto').createHmac('sha256', process.env.SESSION_SECRET).update('csrf:' + JSON.stringify([identity.provider, identity.subject, identity.authenticatedAt])).digest('base64url')
  const preferences = settingsPage(user, new Map([['o/r', 'watch']]), new Map([['', 'alice@example.test']]), new Map(), true, false,
    feedbackSettings('proposal-csrf', [{ namespace: 'o/r', manageable: true, configured: true, enabled: true }]))
  const prefs = forms(preferences)
  assert.strictEqual(prefs.length, 3)
  assert.ok(prefs[0].includes('name="action" value="reenable"'))
  const fields = [...prefs[1].matchAll(/name="([^"]+)"/g)].map(m => m[1]).sort()
  assert.deepStrictEqual(fields, ['csrf', 'email:', 'email:o/r', 'lvl:o/r', 'notify:', 'notify:o/r'])
  assert.ok(prefs[1].includes(`name="csrf" value="${csrf(user)}"`))
  assert.ok(prefs[1].includes('value="watch" selected'))
  assert.ok(prefs[2].includes('action="/feedback/settings"'))
  assert.ok(prefs[2].includes('name="csrf" value="proposal-csrf"'))
  const bot = { name: 'reviewer', url: 'https://model.test', model: 'review-model', has_key: true, api_key: 'never-render-this-key', namespaces: ['o/r'], enabled: true }
  const bots = botsPage(user, [bot], { error: 'Bad endpoint', echo: { ...bot, url: '<bad endpoint>' } })
  const botForms = forms(bots)
  assert.strictEqual(botForms.length, 4)
  assert.ok(botForms[2].includes('name="action" value="token">Issue token'))
  assert.ok(!botForms[2].includes('revoke_token'))
  const withToken = botsPage(user, [{ ...bot, has_token: true }], { token: { name: 'reviewer', value: 'plain-token-value' } })
  assert.ok(withToken.includes('<code>plain-token-value</code>'))
  assert.ok(withToken.includes('value="revoke_token"'))
  assert.ok(bots.includes('<details open>'))
  assert.ok(bots.includes('value="&lt;bad endpoint&gt;"'))
  assert.ok(!bots.includes(bot.api_key))
  assert.ok(botForms[0].includes('type="password" name="api_key" value=""'))
  assert.ok(botForms[0].includes('name="clear_key"'))
  assert.ok(botForms[0].includes(`name="csrf" value="${csrf(user)}"`))
  assert.ok(botForms[1].includes('name="action" value="delete"'))
  // the gate and the act carry different names, so neither is pressed for the other
  assert.ok(botForms[1].includes('<details class="danger-zone"><summary>Delete this bot</summary>'))
  assert.ok(botForms[1].includes('Its project assignments go, the comments it has written stay. This cannot be undone.'))
  assert.ok(botForms[1].includes('<button type="submit" class="danger">Delete permanently</button>'))
  assert.ok(!bots.includes('onsubmit'), 'no control needs scripting to warn before it destroys')
  for (const html of [preferences, bots, privacyPage(), basicPage('Planning', '<h1>Planning</h1>', { page: 'planning', ns: 'o/r' })]) {
    assert.strictEqual((html.match(/<main\b/g) || []).length, 1)
    assert.match(html, /href="\/ui.css\?v=[a-f0-9]+"/)
    assert.ok(!html.includes('src="/board.js'))
    assert.match(html, /src="\/shell.js\?v=[a-f0-9]+"/) // every page closes its own menus
    assert.ok(html.includes('>Planning</a>') && html.includes('>Spec library</a>'))
  }
  const boardHtml = render(buildBoard([], new Map()), '', '')
  assert.ok(boardHtml.includes('src="/board.js') && boardHtml.includes('src="/shell.js'), boardHtml)
  assert.match(basicPage('Planning', '', { page: 'planning' }), /src="\/implementer-picker.js\?v=[a-f0-9]+"/)
  assert.ok(!boardHtml.includes('src="/implementer-picker.js'))
  // the chips are revealed by the same pass as every other scripted control
  assert.match(boardHtml, /<div class="mefilters"[^>]*data-enhanced/)
  assert.ok(boardHtml.includes('<h2 id="no-matches-title">'), boardHtml)
  // with no OAuth configured the sign-in control would lead to a 404
  assert.ok(!basicPage('x', '', {}).includes('data-signin'))
  // Both personal filters use the account displayed in the board header.
  assert.ok(basicPage('x', '', { page: 'board', who: { login: 'Josie' } }).includes('data-login="josie"'))
  assert.ok(basicPage('x', '', { page: 'board' }).includes('data-login=""'))
  assert.ok(basicPage('<unsafe>', '', { page: 'library', ns: 'o/r' }).includes('href="/map?ns=o%2Fr" aria-current="page"'))
  // a page in the board's nav place without the lanes board.js reads
  const boardProse = basicPage('x', '<p>Could not save</p>', { page: 'board-prose' })
  assert.ok(boardProse.includes('href="/" aria-current="page"'), boardProse)
  assert.ok(!boardProse.includes('/board.js') && !boardProse.includes('/board.css'), boardProse)
  assert.ok(boardProse.includes('<main id="main" class="page page-board-prose">'), boardProse)
  assert.ok(basicPage('<unsafe>', '').includes('&lt;unsafe&gt; · specdoc'))
  const token = signToken({ purpose: 'unsubscribe', u: 'alice@example.test', exp: Date.now() + 60000 })
  let confirmation
  unsubGet({ writeHead: () => {}, end: html => { confirmation = html } }, new URL('https://board.test/unsub?t=' + token))
  assert.ok(confirmation.includes(`method="post" action="/unsub?t=${token}"`))
  assert.ok(!confirmation.includes('name="csrf"'))
}

// a "SPEC-N" title numbers the spec and drops the prefix from the slug; a
// plain title leaves the number for the caller to allocate
const emdash = String.fromCharCode(0x2014)
assert.deepStrictEqual(numberedSlug('SPEC-000 ' + emdash + ' Project Setup'), { num: '000', slug: 'project-setup' })
assert.deepStrictEqual(numberedSlug('SPEC-6 CLI'), { num: '006', slug: 'cli' })
assert.deepStrictEqual(numberedSlug('Plain Title'), { num: null, slug: 'plain-title' })

assert.strictEqual(stripFrontmatter('---\ntags: [spec]\n---\n\n# Title\nbody'), '# Title\nbody')
assert.strictEqual(stripFrontmatter('# No frontmatter\n'), '# No frontmatter\n')

// approvers come only from namespace roles.yml, never the editable note
const nsSpec = applyRoles(specsFromRows([
  note('---\ntags: [spec, in-review]\nnamespace: o/r\napproved-by: [bob]\n---\nx')
])[0], { approvers: ['alice', 'bob', 'carol'], 'approvals-required': 2 })
assert.strictEqual(nsSpec.namespace, 'o/r')
assert.strictEqual(nsSpec.required, 2)
assert.strictEqual(nsSpec.approvals, 1)
assert.deepStrictEqual(nsSpec.missingApprovers, ['alice', 'carol'])
// no roles -> no approvers, even if the note lists some
const noRoles = applyRoles(specsFromRows([note('---\ntags: [spec]\napprovers: [dave]\n---\nx')])[0], null)
assert.deepStrictEqual(noRoles.approvers, [])
assert.strictEqual(noRoles.required, 1)
// note-level approvers are ignored; only roles.yml counts
const ignored = applyRoles(specsFromRows([
  note('---\ntags: [spec, in-review]\napprovers: [dave]\napproved-by: [dave]\n---\nx')
])[0], { approvers: ['alice'], 'approvals-required': 1 })
assert.deepStrictEqual(ignored.approvers, ['alice'])
assert.strictEqual(ignored.approvals, 0)

// owner token only trusted for github-provider profiles
const tok = specsFromRows([
  note('---\ntags: [spec]\n---\nx', {
    owner_profile: JSON.stringify({ provider: 'github', username: 'josie' }),
    owner_token: 'gho_x'
  }),
  note('---\ntags: [spec]\n---\nx', {
    shortid: 'kc',
    owner_profile: JSON.stringify({ provider: 'oauth2', username: 'josie' }),
    owner_token: 'kc-token'
  })
])
assert.strictEqual(tok[0].ownerToken, undefined)
assert.strictEqual(tok[1].ownerToken, undefined)

// abstract: first prose paragraph after the top heading
assert.strictEqual(
  specAbstract('# Spec: X\n\nThis demonstrates the flow.\nSecond line.\n\n## Section\nrest'),
  'This demonstrates the flow. Second line.')
assert.strictEqual(specAbstract('# Only heading\n\n## Straight to section\nrest'), '')
assert.strictEqual(specAbstract('no heading at all'), '')

// quorum gate: forged "approved" tag without sign-offs must not open a PR
const gov = applyRoles(specsFromRows([
  note('---\ntags: [spec, approved]\nnamespace: o/r\n---\nx')
])[0], { approvers: ['alice', 'bob'], 'approvals-required': 2 })
assert.strictEqual(quorumMet(gov), false) // 0/2, tag forged
gov.approvedBy = ['alice', 'bob']; applyRoles(gov, { approvers: ['alice', 'bob'], 'approvals-required': 2 })
assert.strictEqual(quorumMet(gov), true) // 2/2
// An approval is a row the board recorded from the editor's button. The
// note's own approved-by list is kept as claimedBy and counts for nothing.
{
  const idMap = new Map([['alice', { id: 'u-alice' }]])
  const flow = '---\ntags: [spec, approved]\napproved-by: [alice, bob]\n---\nx'
  const [spec] = recordedApprovals(specsFromRows([note(flow)]), new Map([['abc', ['Alice']]]), idMap)
  assert.deepStrictEqual(spec.approvedBy, ['Alice'])
  assert.deepStrictEqual(spec.claimedBy, ['alice', 'bob'])
  assert.deepStrictEqual([...spec.approverUsers.keys()], [subjectFor('alice')])
  applyRoles(spec, { approvers: ['alice', 'bob'], 'approvals-required': 2 })
  assert.strictEqual(quorumMet(spec), false)
  spec.approvedBy = ['Alice', 'bob']
  countApprovals(spec)
  assert.strictEqual(quorumMet(spec), true)
  assert.deepStrictEqual(spec.missingApprovers, [])
  const [none] = recordedApprovals(specsFromRows([note(flow)]), new Map(), idMap)
  assert.deepStrictEqual(none.approvedBy, [])
  // The assertion the editor signs verifies against the shared secret only.
  const token = signToken({ id: 'u-alice', username: 'alice', exp: Date.now() + 60000 }, 'editor-secret')
  assert.strictEqual(verifyToken(token, 'editor-secret').username, 'alice')
  assert.strictEqual(verifyToken(token), null, 'not the session secret')
  assert.strictEqual(verifyToken(signToken({ username: 'alice', exp: Date.now() - 1 }, 'editor-secret'), 'editor-secret'), null)
}
// Snapshots: one status row per transition unless the newest already holds
// that text; approval rows come from the editor's button, not the plan.
{
  const row = (kind, label, hash) => ({ kind, label, hash })
  let p = snapshotPlan({ status: 'draft', prevStatus: null, rows: [], hash: 'h1' })
  assert.deepStrictEqual(p, { inserts: [{ kind: 'status', label: 'draft' }] })
  p = snapshotPlan({ status: 'draft', prevStatus: 'draft', rows: [row('status', 'draft', 'h1')], hash: 'h2' })
  assert.deepStrictEqual(p.inserts, [], 'no transition, no row')
  p = snapshotPlan({ status: 'in-review', prevStatus: 'draft', rows: [row('status', 'draft', 'h1')], hash: 'h1' })
  assert.deepStrictEqual(p.inserts, [{ kind: 'status', label: 'in-review' }], 'same text, new status still marks the transition')
  p = snapshotPlan({ status: 'in-review', prevStatus: 'draft', rows: [row('status', 'in-review', 'h1')], hash: 'h1' })
  assert.deepStrictEqual(p.inserts, [], 'a replayed transition with the same text is not a second row')
  p = snapshotPlan({ status: 'approved', prevStatus: 'in-review', rows: [row('approval', 'alice', 'h0')], hash: 'h3' })
  assert.deepStrictEqual(p.inserts, [{ kind: 'status', label: 'approved' }], 'approval rows are left alone')
  // a note published before snapshots existed gets its published row while its text still matches
  p = snapshotPlan({ status: 'approved', prevStatus: 'approved', rows: [], hash: 'h9', publishedHash: 'h9', revision: 2 })
  assert.deepStrictEqual(p.inserts, [{ kind: 'published', label: 'r2' }])
  p = snapshotPlan({ status: 'approved', prevStatus: 'approved', rows: [row('published', 'r2', 'h9')], hash: 'h9', publishedHash: 'h9', revision: 2 })
  assert.deepStrictEqual(p.inserts, [], 'already on record')
  p = snapshotPlan({ status: 'approved', prevStatus: 'approved', rows: [], hash: 'h10', publishedHash: 'h9', revision: 2 })
  assert.deepStrictEqual(p.inserts, [], 'the text moved on; the published text is not on hand')
}
// Approvals from a round that reached approved are void once the spec is back
// below approved; one given after the reopen stands.
{
  const row = (kind, label, t) => ({ kind, label, taken_at: new Date(t) })
  const APPROVED = 3
  const IN_REVIEW = 2
  const rows = [row('approval', 'alice', 1), row('approval', 'bob', 2), row('status', 'approved', 3), row('status', 'in-review', 4), row('approval', 'carol', 5)]
  assert.deepStrictEqual(voidedApprovals(rows, APPROVED), [], 'still approved')
  assert.deepStrictEqual(voidedApprovals(rows, IN_REVIEW), ['alice', 'bob'])
  assert.deepStrictEqual(voidedApprovals([row('approval', 'alice', 1), row('status', 'implemented', 2)], 0), ['alice'], 'implemented cuts too')
  assert.deepStrictEqual(voidedApprovals([row('approval', 'alice', 1), row('status', 'in-review', 2)], IN_REVIEW), [], 'never approved')
  assert.deepStrictEqual(voidedApprovals([row('status', 'approved', 1), row('approval', 'alice', 2)], IN_REVIEW), [], 're-approved after the reopen')
}
// Prose diff: whole-word edits, folded unchanged runs, escaped output.
{
  const d = wordDiff('the quick brown fox\njumps', 'the slow brown fox\njumps high')
  assert.deepStrictEqual(d.filter(([op]) => op !== 0), [[-1, 'quick'], [1, 'slow'], [1, ' high']])
  assert.strictEqual(d.map(([, t]) => t).join('').includes('brown fox'), true)
  assert.deepStrictEqual(wordDiff('same', 'same'), [[0, 'same']])
  const long = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n')
  const html = diffHtml(wordDiff(`start\n${long}\nend`, `begin\n${long}\nend`))
  assert.match(html, /^<del>start<\/del><ins>begin<\/ins>/)
  assert.match(html, /<span class="fold">\d+ unchanged lines<\/span>/)
  assert.doesNotMatch(html, /line 5/, 'the middle of a long unchanged run is folded')
  assert.match(diffHtml([[1, '<script>'], [-1, '"x"']]), /^<ins>&lt;script&gt;<\/ins><del>&quot;x&quot;<\/del>$/)

  const before = '# T\n\n- **FR-001**: The X MUST a\n  and b.\n- **FR-002**: The Y MUST c.\n\n**SC-001**: one\n**SC-002**: two\n'
  const after = '# T\n\n- **FR-001**: The X MUST a and b.\n- **FR-003**: The Z MUST d.\n\n**SC-001**: one changed\n'
  const a = requirementMap(before)
  assert.deepStrictEqual([...a.keys()], ['FR-001', 'FR-002', 'SC-001', 'SC-002'])
  assert.strictEqual(a.get('FR-001'), 'The X MUST a and b.', 'continuation lines join, whitespace collapses')
  assert.deepStrictEqual(requirementDelta(a, requirementMap(after)), { added: ['FR-003'], removed: ['FR-002', 'SC-002'], changed: ['SC-001'] })
  assert.strictEqual(requirementMap('no items').size, 0)
  const fenced = '- **FR-001**: a\n```\n- **FR-002**: in code\n```\n## Heading\n- **FR-003**: c\nmore'
  assert.deepStrictEqual([...requirementMap(fenced)], [['FR-001', 'a'], ['FR-003', 'c more']], 'fences skipped, a heading ends an item')
}

// Snapshot refs and the returning reviewer's default.
{
  const rows = [
    { id: 3, kind: 'status', label: 'draft', hash: 'a', taken_at: '2026-09-01T00:00:00Z' },
    { id: 5, kind: 'approval', label: 'Alice', hash: 'b', taken_at: '2026-09-02T00:00:00Z' },
    { id: 7, kind: 'status', label: 'approved', hash: 'b', taken_at: '2026-09-02T00:01:00Z' },
    { id: 9, kind: 'published', label: 'r0', hash: 'b', taken_at: '2026-09-02T00:02:00Z' }
  ]
  const spec = { id: 'abc', title: 'T', url: 'u', changed: '2026-09-03T00:00:00Z', content: '---\ntags: [spec, approved]\n---\nbody' }
  assert.strictEqual(resolveSnapshotRef(rows, '5', spec).label, 'Alice')
  assert.strictEqual(resolveSnapshotRef(rows, 'approval:alice', spec).id, 5, 'logins match case-insensitively')
  assert.strictEqual(resolveSnapshotRef(rows, 'status:approved', spec).id, 7)
  assert.strictEqual(resolveSnapshotRef(rows, 'published:r0', spec).id, 9)
  assert.strictEqual(resolveSnapshotRef(rows, 'current', spec).kind, 'current')
  assert.strictEqual(resolveSnapshotRef(rows, 'nope', spec), null)
  assert.strictEqual(resolveSnapshotRef(rows, 'status:in-review', spec), null)
  assert.strictEqual(defaultFrom(rows, 'ALICE'), 'approval:Alice')
  assert.strictEqual(defaultFrom(rows, 'bob'), 'status:approved')
  assert.strictEqual(defaultFrom(rows.filter(r => r.label !== 'approved'), null), 'status:draft')
  assert.strictEqual(defaultFrom(rows.filter(r => r.kind === 'approval'), null), '5')
  assert.strictEqual(defaultFrom([], null), null)

  const data = { from: resolveSnapshotRef(rows, '5', spec), to: resolveSnapshotRef(rows, 'current', spec), same: false, requirements: { added: ['FR-009'], removed: [], changed: ['SC-001'] }, diff: [[0, 'keep '], [-1, 'old'], [1, 'new']] }
  const html = changesPage(spec, rows, data, {})
  assert.ok(html.includes('<option value="approval:Alice" selected>'))
  assert.ok(html.includes('requirements changed SC-001; added FR-009'))
  assert.ok(!html.includes('<p class="meta">This pair applies when you press Compare.</p>'), 'no instruction to compare above a comparison already shown')
  const cur = changesPage(spec, rows, { ...data, from: resolveSnapshotRef(rows, 'current', spec), same: true }, {})
  assert.ok(cur.includes('<option value="current" selected>current text'))
  assert.ok(cur.includes('current text → current text'))
  assert.ok(html.includes('<del>old</del><ins>new</ins>'))
  assert.ok(cur.includes('No change in the published text'))
  assert.ok(!html.includes('This compares the text you approved'), 'no viewer, no claim about whose approval it is')
  const mine = changesPage(spec, rows, data, {}, { login: 'alice' })
  assert.ok(mine.includes('This compares the text you approved'))
  assert.ok(!changesPage(spec, rows, data, {}, { login: 'bob' }).includes('This compares the text you approved'))
  assert.ok(mine.includes('>Back to the board</a>'))
  assert.match(html, /<a class="button" href="[^"]*" target="_blank" rel="noopener">Open spec<\/a>/)
  assert.ok(changesPage(spec, [], null, {}).includes('No snapshots yet'))
  const unknown = changesPage(spec, rows, null, { from: 'x', to: 'y' })
  assert.ok(unknown.includes('Unknown snapshot x or y'))
  assert.ok(unknown.includes('<p class="meta">This pair applies when you press Compare.</p>'), 'the state with nothing to compare names the next act')
  const missing = changesPage(spec, rows, data, { missing: 'approval:zed or current' })
  assert.ok(missing.includes('no longer exists') && !missing.includes('This pair applies when you press Compare.'))
  const unk = changesPage(spec, rows, null, { from: '<b>', to: '"' })
  assert.ok(!unk.includes('<b>') && unk.includes('&lt;b&gt;') && unk.includes('&quot;'))
  assert.strictEqual(resolveSnapshotRef(rows, '99', spec), null, 'a row id the note does not own resolves nothing')
  assert.strictEqual(resolveSnapshotRef(rows, '-3', spec), null)
  const hostile = changesPage({ ...spec, title: '<script>t</script>', url: '" onclick="x' }, [{ ...rows[1], label: '<b>' }], { ...data, requirements: { added: ['<i>'], removed: [], changed: [] }, diff: [[1, '<img>']] }, {})
  assert.ok(!hostile.includes('<script>') && hostile.includes('&lt;script&gt;'))
  assert.ok(!hostile.includes('<b>') && hostile.includes('&lt;b&gt;'))
  assert.ok(!hostile.includes('<i>') && hostile.includes('&lt;i&gt;'))
  assert.ok(!hostile.includes('<img>') && hostile.includes('&lt;img&gt;'))
  assert.ok(!hostile.includes('" onclick'))
  const proposal = { status: 'ready', before: { hash: data.from.hash }, afterHash: data.to.hash,
    change: 'Allow maintenance without an unrelated spec reference.', reason: null }
  const summarized = changesPage(spec, rows, data, {}, null, proposal)
  assert.ok(summarized.includes('Allow maintenance without an unrelated spec reference.'))
  assert.ok(summarized.includes('No reason stated in the supplied text.'))
  assert.ok(!changesPage(spec, rows, data, {}, null, { ...proposal, before: { hash: 'another-version' } }).includes(proposal.change),
    'a canonical summary must not describe a different selected comparison')
  const escapedSummary = changesPage(spec, rows, data, {}, null, { ...proposal, change: '<script>run()</script>', reason: '<img src=x>' })
  assert.ok(!escapedSummary.includes('<script>run()'))
  assert.ok(escapedSummary.includes('&lt;script&gt;run()&lt;/script&gt;'))
  assert.ok(escapedSummary.includes('Stated reason: &lt;img src=x&gt;'))
}
// A revision PR opens with what moved; the checkpoint changelog names the
// same ids per revised spec.
{
  const v1 = '# T\n\n- **FR-001**: a\n- **FR-002**: b\n'
  const v2 = '# T\n\n- **FR-001**: a changed\n- **FR-003**: c\n'
  const rn = revisionNote({ label: 'r0', body: v1 }, v2, 1, 'abc')
  assert.strictEqual(rn, 'Since r0: changed FR-001; added FR-003; removed FR-002.', 'no board origin configured here, so no link line')
  assert.match(revisionNote({ label: 'r1', body: v1 }, v1 + '\nmore prose\n', 2, 'abc'), /^Since r1: wording only/)
  const text = diffText(wordDiff(v1, v2))
  assert.ok(text.includes('{+ changed+}'), text)
  assert.ok(text.includes('[-'), text)
  assert.match(diffText([[0, Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n')]]), /\[\.\.\. 26 unchanged lines \.\.\.\]/)
  assert.strictEqual(diffText([[0, 'abc'], [1, 'def']], 5), 'abc\n[... cut ...]', 'the cut lands between edits, no marker left open')
  assert.strictEqual(diffText([[0, 'abc'], [1, 'd']], 8), 'abc{+d+}')
  const e = { label: '007', title: 'Static routes', pr: 7, revision: 2, revisionPr: 22, requirements: { changed: ['FR-004'], added: [], removed: ['SC-002'] } }
  assert.strictEqual(checkpointMessage('specs/v3', [], 'o/r', null, { from: 'specs/v2', truncated: false, added: [], revised: [e], retired: [], implemented: [] }).includes('revised 007 Static routes (rev 2, #22) [changed FR-004; removed SC-002]'), true)
  // the board card names how many approvals the text moved past
  const card = buildBoard(specsFromRows([note('---\ntags: [spec, in-review]\n---\nx')]).map(s => ({ ...applyRoles(s, null), staleApprovals: ['alice', 'bob'] })), new Map())
  const page = render(card, '', '')
  assert.ok(page.includes('changed since 2 approvals'), page.slice(0, 200))
  assert.ok(page.includes('href="/changes/abc"'))
}
// ungoverned spec (no approvers anywhere) still opens on the tag
const ungov = applyRoles(specsFromRows([note('---\ntags: [spec, approved]\n---\nx')])[0], null)
assert.strictEqual(quorumMet(ungov), false)
// roles fetch failure (undefined, vs null = confirmed absent) fails the gate closed
const unknown = applyRoles(specsFromRows([note('---\ntags: [spec, approved]\nnamespace: o/r\n---\nx')])[0], undefined)
assert.strictEqual(quorumMet(unknown), false)
// explicit approvals-required: 0 is respected; malformed values default to 1
const zeroReq = applyRoles(specsFromRows([note('---\ntags: [spec, approved]\n---\nx')])[0], { approvers: ['a'], 'approvals-required': 0 })
assert.strictEqual(zeroReq.required, 0)
assert.strictEqual(quorumMet(zeroReq), true)
const badReq = applyRoles(specsFromRows([note('---\ntags: [spec]\n---\nx')])[0], { approvers: ['a', 'b'], 'approvals-required': 'lots' })
assert.strictEqual(badReq.required, 1)

// a comment thread on ready-for-review advances it to in-review (computed,
// tag untouched); draft never advances, resolving all threads reverts
assert.strictEqual(specsFromRows([note('---\ntags: [spec, ready-for-review]\n---\nx {>>q<<}')])[0].statusIdx, 2)
assert.strictEqual(specsFromRows([note('---\ntags: [spec, ready-for-review]\n---\nx')])[0].statusIdx, 1)
assert.strictEqual(specsFromRows([note('---\ntags: [spec, draft]\n---\nx {>>q<<}')])[0].statusIdx, 0)

// unresolved comment threads block approval even at full quorum
const commented = applyRoles(specsFromRows([
  note('---\ntags: [spec, approved]\napproved-by: [alice]\n---\nx {>>open thread<<}')
])[0], { approvers: ['alice'], 'approvals-required': 1 })
assert.strictEqual(quorumMet(commented), true)
assert.strictEqual(canApprove(commented), false) // 1 open thread
const resolved = applyRoles(specsFromRows([
  note('---\ntags: [spec, approved]\napproved-by: [alice]\n---\nx')
])[0], { approvers: ['alice'], 'approvals-required': 1 })
assert.strictEqual(canApprove(resolved), true)
// comments also gate ungoverned specs (quorum trivially met)
const ungovCommented = applyRoles(specsFromRows([note('---\ntags: [spec, approved]\n---\n{>>c<<}')])[0], null)
assert.strictEqual(canApprove(ungovCommented), false)

// a pending suggestion blocks approval the same way: resolveCritic would
// publish it as accepted, so approving with one ships text nobody accepted
const suggested = applyRoles(specsFromRows([
  note('---\ntags: [spec, approved]\napproved-by: [alice]\n---\nx {++unreviewed++}')
])[0], { approvers: ['alice'], 'approvals-required': 1 })
assert.strictEqual(quorumMet(suggested), true)
assert.strictEqual(suggested.suggestions, 1)
assert.strictEqual(canApprove(suggested), false)
// accepting it (the markup is gone) clears the gate
const accepted = applyRoles(specsFromRows([
  note('---\ntags: [spec, approved]\napproved-by: [alice]\n---\nx unreviewed')
])[0], { approvers: ['alice'], 'approvals-required': 1 })
assert.strictEqual(canApprove(accepted), true)
// a highlight is not an edit and does not block
const highlighted = applyRoles(specsFromRows([
  note('---\ntags: [spec, approved]\napproved-by: [alice]\n---\nx {==noted==}')
])[0], { approvers: ['alice'], 'approvals-required': 1 })
assert.strictEqual(canApprove(highlighted), true)

// area routing: `area` frontmatter wins, tag match is the fallback, both
// validated against roles areas (legacy key: categories)
const catRoles = { categories: ['api', 'design'] }
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec]\narea: API\n---\nx')])[0], { areas: ['api'] }).category, 'api') // frontmatter area, case-folded
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec, design]\narea: api\n---\nx')])[0], catRoles).category, 'api') // area beats tag
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec, design]\narea: client\n---\nx')])[0], catRoles).category, 'design') // undeclared area falls back to tag
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec, in-review, api]\n---\nx')])[0], catRoles).category, 'api')
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec, design, api]\n---\nx')])[0], catRoles).category, 'design') // frontmatter order
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec, client]\n---\nx')])[0], catRoles).category, '') // unlisted tag ignored
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec]\n---\nx')])[0], catRoles).category, '') // no area
// no declared list: any `area:` routes as its slug, tags never route
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec, api]\narea: api\n---\nx')])[0], null).category, 'api')
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec]\narea: My Area!\n---\nx')])[0], {}).category, 'my-area')
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec, api]\n---\nx')])[0], null).category, '') // tag alone needs a declared list

// specs-dir normalization: apex forms, root default, traversal rejected
assert.strictEqual(normSpecsDir(undefined, false), 'specs')
assert.strictEqual(normSpecsDir(undefined, true), '') // root roles.yml defaults to the apex
assert.strictEqual(normSpecsDir('.', false), '')
assert.strictEqual(normSpecsDir('', false), '')
assert.strictEqual(normSpecsDir('/rfcs/', false), 'rfcs')
assert.strictEqual(normSpecsDir('docs/specs', false), 'docs/specs')
assert.strictEqual(normSpecsDir('../up', false), 'specs') // traversal falls back
assert.strictEqual(normSpecsDir('a/../b', false), 'specs') // nested traversal too
assert.strictEqual(normSpecsDir('../up', true), '') // fallback respects the apex default
assert.strictEqual(normSpecsDir('a//b', false), 'specs') // empty segment
assert.strictEqual(normSpecsDir('r?fs', false), 'specs') // URL-significant chars
assert.strictEqual(normSpecsDir('a#b', false), 'specs')
assert.strictEqual(normSpecsDir('a\\b', true), '')

// undeclared-charset areas never route: they would land in git refs and paths
assert.strictEqual(applyRoles(specsFromRows([note('---\ntags: [spec]\narea: a/b\n---\nx')])[0], { areas: ['a/b'] }).category, '')

// a top-level spec has no area, whatever the note or a tag declares
{
  const top = applyRoles(specsFromRows([note('---\ntags: [spec, api]\nkind: Top-Level\narea: api\n---\nx')])[0], catRoles)
  assert.strictEqual(top.topLevel, true)
  assert.strictEqual(top.category, '')
  assert.strictEqual(specsFromRows([note('---\ntags: [spec]\nkind: feature\n---\nx')])[0].topLevel, false)
}

require('./test-trait').run()

// A trait can consist of a header alone. The exported file and the source
// reviewed for approval contain the pattern but no board metadata.
{
  const body = '---\ndescription: "Clients share one pool."\nwhen: "Opening connections"\n---\n\n'
  const content = body.replace('---\n', '---\ntitle: pool-use\ntags: [spec, approved]\nnamespace: o/r\nkind: trait\narea: api\n')
  const get = (text, state) => applyRoles(specsFromRows([note(text)], state)[0], { areas: ['api'] })
  const trait = get(content)
  const summary = specSummary(trait, new Map())
  assert.deepStrictEqual([summary.kind, summary.title, summary.area, summary.abstract, summary.when],
    ['trait', 'pool-use', '', 'Clients share one pool.', 'Opening connections'])
  assert.strictEqual(trait.topLevel, false)
  assert.strictEqual(canPublish(trait), true)
  assert.strictEqual(publishedBody(trait), body)
  assert.match(reviewContext(trait, [trait], new Map()).text, /code trait/)
  assert.strictEqual(canPublish(get(content.replace('area: api', 'supersedes: 7'))), false)
  assert.strictEqual(canPublish(get(content.replace('area: api', 'depends-on: [7]'))), false)
  assert.strictEqual(publishedBody({ content }), body)
  const changed = content.replace('Opening connections', 'Opening multiple connections')
  assert.notStrictEqual(reviewHash(content), reviewHash(changed))
  assert.notStrictEqual(trait.candidate.hash, get(changed).candidate.hash)
  assert.strictEqual(reviewHash(content), reviewHash(content.replace('approved', 'draft')))
  const invalid = get(content + '# Feature\n')
  assert.ok(specSummary(invalid, new Map()).traitError)
  assert.strictEqual(canPublish(invalid), false)
  const card = render(buildBoard([trait], new Map()), '', '')
  assert.ok(card.includes('Clients share one pool.') && card.includes('Opening connections'))
  assert.ok(!card.includes('Implementation plan'))
  const state = new Map([['abc', { pr_number: 5, spec_path: 'traits/pool-use.md', pr_state: 'merged',
    publication_receipt: { metadata: { trait: { slug: 'pool-use' }, title: 'pool-use', topLevel: false } } }]])
  assert.ok(canPublish(get(changed, state)))
  assert.ok(!canPublish(get(content.replace('pool-use', 'new-pool'), state)))
  assert.ok(!canPublish(get(content.replace('kind: trait', 'kind: top-level'), state)))
  const graph = specGraphActual([get(content.replace('pool-use', 'new-pool'), state)], state)
  assert.strictEqual(graph[0].slug, 'traits/pool-use')
  assert.strictEqual(graph[0].area, 'traits')
}

// commit prefix: default spec, custom, empty bare, trailing-colon dedupe
assert.strictEqual(commitPrefix(null), 'spec: ')
assert.strictEqual(commitPrefix({ 'commit-prefix': 'docs(specs)' }), 'docs(specs): ')
assert.strictEqual(commitPrefix({ 'commit-prefix': 'docs(specs):' }), 'docs(specs): ')
assert.strictEqual(commitPrefix({ 'commit-prefix': '' }), '')

// implements refs: bare = scanned repo, cross-repo = explicit
assert.deepStrictEqual(implementsRefs('feat: x\n\nimplements #12', 'o/spec'), [{ ns: 'o/spec', n: 12 }])
assert.deepStrictEqual(
  implementsRefs('implements o/spec#3 and Implements #4', 'o/code'),
  [{ ns: 'o/spec', n: 3 }, { ns: 'o/code', n: 4 }])
assert.deepStrictEqual(implementsRefs('nothing here', 'o/r'), [])

// supersedes ref: bare number or #N targets the note's namespace (YAML reads
// an unquoted leading # as a comment, so the number form is the safe default),
// owner/repo#N crosses, empty/malformed -> null
assert.deepStrictEqual(specRef(5, 'o/r'), { ns: 'o/r', n: 5 })
assert.deepStrictEqual(specRef('#5', 'o/r'), { ns: 'o/r', n: 5 })
assert.deepStrictEqual(specRef('a/b#12', 'o/r'), { ns: 'a/b', n: 12 })
// a note shortid (PR-less spec) resolves by id, not number
assert.deepStrictEqual(specRef('rBk2X-Y_z', 'o/r'), { noteId: 'rBk2X-Y_z' })
assert.strictEqual(specRef(undefined, 'o/r'), null)
assert.strictEqual(specRef('', 'o/r'), null)
assert.strictEqual(specRef('a b', 'o/r'), null) // spaces are not a valid ref
// specsFromRows surfaces the parsed link on the spec
assert.deepStrictEqual(
  specsFromRows([note('---\ntags: [spec]\nnamespace: o/r\nsupersedes: a/b#3\n---\nx')])[0].supersedes,
  null)

// depends-on takes the same ref forms as supersedes but is list-valued, in
// either YAML spelling. A repeat is a typo, not a second edge.
assert.deepStrictEqual(dependsOnRefs({ 'depends-on': [12, '#7', 'a/b#3'] }, 'o/r'),
  [{ ns: 'o/r', n: 12 }, { ns: 'o/r', n: 7 }, { ns: 'a/b', n: 3 }])
assert.deepStrictEqual(dependsOnRefs({ 'depends-on': '12, 7' }, 'o/r'),
  [{ ns: 'o/r', n: 12 }, { ns: 'o/r', n: 7 }])
assert.deepStrictEqual(dependsOnRefs({ 'depends-on': 12 }, 'o/r'), [{ ns: 'o/r', n: 12 }])
assert.deepStrictEqual(dependsOnRefs({ 'depends-on': ['12', '#12'] }, 'o/r'), [{ ns: 'o/r', n: 12 }])
assert.deepStrictEqual(dependsOnRefs({ 'depends-on': ['a b', ''] }, 'o/r'), [])
assert.deepStrictEqual(dependsOnRefs({}, 'o/r'), [])
// a note naming its own shortid is dropped; the ns#pr spelling of the same
// thing cannot be seen here (the note has no number yet) and dies in specGraph
assert.deepStrictEqual(dependsOnRefs({ 'depends-on': ['self', '4'] }, 'o/r', 'self'), [{ ns: 'o/r', n: 4 }])
assert.deepStrictEqual(specsFromRows([note('---\ntags: [spec]\nnamespace: o/r\ndepends-on: [3]\n---\nx')])[0].dependsOn,
  [{ ns: 'o/r', n: 3 }])

const invalidRelationSpec = specsFromRows([note('---\ntags: [spec, approved]\nnamespace: o/r\ndepends-on: [0, "a b"]\n---\nx')])[0]
assert.ok(Array.isArray(invalidRelationSpec.relationIssues), 'malformed relation declarations remain visible on the spec')
assert.strictEqual(invalidRelationSpec.relationIssues.filter(issue => issue.severity === 'error').length, 2)
applyRoles(invalidRelationSpec, { approvers: [], 'approvals-required': 0 })
assert.strictEqual(canApprove(invalidRelationSpec), true, 'relation corrections do not change human approval eligibility')
assert.strictEqual(canPublish(invalidRelationSpec), false, 'invalid relationships block publication independently from approval')
assert.deepStrictEqual(specSummary(invalidRelationSpec, new Map()).relationIssues, invalidRelationSpec.relationIssues)
assert.deepStrictEqual(noteRecord(invalidRelationSpec.id, [invalidRelationSpec], new Map()).relationIssues, invalidRelationSpec.relationIssues)
const relationDisclosure = html => html.match(/<details\b[^>]*class="relation-issues"[^>]*>[\s\S]*?<\/details>/)?.[0]
const invalidRelationHtml = render(buildBoard([invalidRelationSpec], new Map()), '', null)
const invalidRelationWarning = relationDisclosure(invalidRelationHtml)
assert.ok(invalidRelationWarning, 'relation problems have a persistent disclosure on their card')
assert.strictEqual((invalidRelationHtml.match(/class="relation-issues"/g) || []).length, 1,
  'multiple relation problems share one disclosure')
assert.match(invalidRelationWarning, /<summary\b[^>]*>Cannot publish: invalid references<\/summary>/)
assert.strictEqual((invalidRelationWarning.match(/<li\b/g) || []).length, invalidRelationSpec.relationIssues.length,
  'each problem remains available as a separate list item')
for (const issue of invalidRelationSpec.relationIssues) assert.ok(invalidRelationWarning.includes(issue.message))
assert.strictEqual((invalidRelationWarning.match(/>Open spec<\/a>/g) || []).length, 1,
  'one correction link serves every problem with the same note')
assert.deepStrictEqual(checkpointBlockers({ ns: 'o/r', specsDir: '', nodes: [{ id: invalidRelationSpec.id, ns: 'o/r', n: 8 }],
  specs: [invalidRelationSpec], state: new Map(), paths: new Set(), committedMap: null, banners: new Map()
}).map(blocker => blocker.kind), ['invalid-relation', 'invalid-relation'])
const blankRelations = specsFromRows([note('---\ntags: [spec, approved]\nnamespace: o/r\nsupersedes:\ndepends-on:\n---\nx')])[0]
applyRoles(blankRelations, { approvers: [], 'approvals-required': 0 })
assert.strictEqual(canPublish(blankRelations), true, 'normal template blanks remain publishable')
const selfNumber = specsFromRows([note('---\ntags: [spec]\nnamespace: o/r\ndepends-on: [7]\n---\nx')], new Map([['abc', { namespace: 'o/r', pr_number: 7 }]]))[0]
assert.strictEqual(selfNumber.relationIssues[0].code, 'SELF_REFERENCE')
const commentedRelation = specsFromRows([note('---\ntags: [spec]\nnamespace: o/r\nsupersedes: #12\n---\nx')])[0]
assert.strictEqual(commentedRelation.relationIssues[0].line, 4)
applyRoles(commentedRelation, { approvers: [], 'approvals-required': 0 })
const commentedRelationHtml = render(buildBoard([commentedRelation], new Map()), '', null)
const commentedRelationWarning = relationDisclosure(commentedRelationHtml)
assert.ok(commentedRelationWarning)
assert.match(commentedRelationWarning, /<summary\b[^>]*>Cannot publish: invalid reference<\/summary>/,
  'the collapsed warning states why publication cannot proceed')
assert.doesNotMatch(commentedRelationWarning.match(/^<details\b[^>]*>/)[0], /\s(?:open|hidden)(?:\s|=|>)/,
  'the warning starts collapsed without hiding its summary')
assert.match(commentedRelationWarning, /line 4/i, 'the correction retains the source line')
assert.ok(commentedRelationWarning.includes('supersedes: remove the # or put the reference in quotes. An unquoted # starts a YAML comment.'))
assert.strictEqual((commentedRelationWarning.match(/supersedes/g) || []).length, 1,
  'the field name is not repeated in the same diagnostic')
assert.strictEqual(canPublish(commentedRelation), false, 'shorter warning text does not change the publication gate')

{
  const escapedSpec = { ...commentedRelation, url: 'https://notes.example/specific-note?view=read&from=board',
    relationIssues: [{ code: 'FUTURE_REFERENCE_ERROR', severity: 'error', field: 'supersedes', line: 4,
      message: '<img src=x onerror="alert(1)"> & inspect "this" reference' }] }
  const warning = relationDisclosure(render(buildBoard([escapedSpec], new Map()), '', null))
  assert.ok(warning.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; inspect &quot;this&quot; reference'),
    'unrecognized diagnostic messages remain readable escaped text')
  assert.doesNotMatch(warning, /<img\b/)
  assert.match(warning, /<a\b[^>]*href="https:\/\/notes\.example\/specific-note\?view=read&amp;from=board"[^>]*>Open spec<\/a>/,
    'correction opens the exact affected note URL')
}

const validRelations = specsFromRows([note('---\ntags: [spec, approved]\nnamespace: o/r\nsupersedes: 12\ndepends-on: [3, "#4"]\n---\nx')])[0]
applyRoles(validRelations, { approvers: [], 'approvals-required': 0 })
assert.strictEqual(canPublish(validRelations), true)
for (const spec of [validRelations, blankRelations]) {
  assert.strictEqual(relationDisclosure(render(buildBoard([spec], new Map()), '', null)), undefined,
    'valid or blank reference fields do not render an empty warning')
}

const mapNote = (id, fm, body = 'Abstract line.') =>
  note(`---\ntags: [spec, ${fm.status || 'approved'}${fm.tags ? ', ' + fm.tags : ''}]\nnamespace: ${fm.ns || 'o/r'}\n` +
    `${fm.kind ? `kind: ${fm.kind}\n` : ''}${fm.area ? `area: ${fm.area}\n` : ''}${fm.deps ? `depends-on: [${fm.deps}]\n` : ''}` +
    `${fm.supersedes ? `supersedes: ${fm.supersedes}\n` : ''}---\n# H\n\n${body}\n`,
  { shortid: id, title: fm.title || `Spec ${id}` })

const mapSpecs = rows => specsFromRows(rows).map(s => applyRoles(s, { areas: ['networking', 'storage'] }))

{
  const { withDirectDependencies } = require('./server')
  const specs = mapSpecs([
    mapNote('base', {}),
    mapNote('bridge', { deps: 'base' }),
    mapNote('middle', { deps: 'bridge' }),
    mapNote('sibling', { deps: 'base' }),
    mapNote('consumer', { deps: 'base, middle, sibling', status: 'draft' })
  ])
  const state = new Map()
  const editorSource = specs.find(s => s.id === 'consumer')
  const authored = JSON.parse(JSON.stringify(editorSource))
  const visible = withDirectDependencies(specs, state)
  const entry = specList(visible, state).find(s => s.id === 'consumer')
  assert.deepStrictEqual(entry.dependsOn, ['middle', 'sibling'])
  assert.strictEqual(entry.relationIssues.length, 1)
  assert.deepStrictEqual([entry.relationIssues[0].code, entry.relationIssues[0].field, entry.relationIssues[0].severity],
    ['REDUNDANT_DEPENDENCY', 'depends-on', 'error'])
  assert.ok(entry.relationIssues[0].message.includes('base'))
  assert.ok(['middle', 'sibling'].some(id => entry.relationIssues[0].message.includes(id)))
  const editor = noteRecord('consumer', visible, state)
  assert.deepStrictEqual(editor.relationIssues, entry.relationIssues)
  assert.deepStrictEqual(editor.declaredDependsOn, ['base', 'middle', 'sibling'])
  assert.deepStrictEqual(editorSource.dependsOn, authored.dependsOn)
  assert.strictEqual(editorSource.content, authored.content)
  assert.strictEqual(editorSource.candidate.hash, authored.candidate.hash)
  assert.deepStrictEqual(editorSource.relationIssues, [])

  // A hidden intermediate cannot prove that a visible prerequisite is redundant.
  // Keep the visible references even when a numbered state row survived the filter.
  const filtered = visible.filter(s => s.id !== 'bridge' && s.id !== 'sibling')
  const hiddenState = new Map([['bridge', { namespace: 'o/r', pr_number: 17 }]])
  const limited = withDirectDependencies(filtered, hiddenState)
  const summary = specList(limited, hiddenState).find(s => s.id === 'consumer')
  assert.deepStrictEqual(summary.dependsOn, ['base', 'middle', 'sibling'])
  assert.deepStrictEqual(summary.relationIssues, [])
  assert.ok(!JSON.stringify(noteRecord('consumer', limited, hiddenState)).includes('bridge'))
}

{
  const merged = mapSpecs([
    mapNote('base', {}),
    mapNote('facility', { deps: '1' }),
    mapNote('independent', {}),
    mapNote('consumer', { deps: '1, 2, 3', supersedes: '5' }),
    mapNote('retired', {})
  ])
  const state = receiptState(merged, new Map(merged.map((s, i) => [s.id, {
    namespace: 'o/r', pr_number: i + 1, pr_state: 'merged'
  }])))
  state.get('retired').superseded_at = '2026-09-01'
  const original = JSON.stringify([...state])
  const live = mapSpecs([
    mapNote('base', {}),
    mapNote('facility', { deps: '3' }),
    mapNote('independent', {}),
    mapNote('consumer', { deps: '3' }),
    mapNote('retired', {})
  ])
  const graph = specGraphActual(live, state)
  const node = id => graph.find(n => n.id === id)
  assert.deepStrictEqual(node('consumer').dependsOn.map(r => r.id), ['facility', 'independent'])
  assert.deepStrictEqual(node('base').neededBy.map(r => r.id), ['facility'])
  assert.deepStrictEqual(node('independent').neededBy.map(r => r.id), ['consumer'])
  const projected = require('./server').withDirectDependencies(merged, state)
  const replacement = projected.find(s => s.id === 'consumer')
  assert.ok(replacement.relationIssues.some(issue => issue.code === 'REDUNDANT_DEPENDENCY'))
  const checkpointGraph = specGraphActual(projected, state)
  assert.deepStrictEqual(checkpointGraph.find(n => n.id === 'consumer').retired.map(r => r.id), ['retired'],
    'a current dependency diagnostic cannot undo a supersession recorded when the replacement merged')
  assert.strictEqual(JSON.stringify([...state]), original, 'projecting old declarations must preserve the recorded receipts')
}

for (const status of ['draft', 'approved']) {
  // Even an approved note without a publication number is absent from the
  // committed map. It cannot provide that map's only path to a published spec.
  const specs = mapSpecs([
    mapNote('base', {}),
    mapNote('unpublished', { status, deps: '1' }),
    mapNote('consumer', { deps: 'unpublished, 1' })
  ])
  const state = receiptState(specs, new Map([
    ['base', { namespace: 'o/r', pr_number: 1, pr_state: 'merged' }],
    ['consumer', { namespace: 'o/r', pr_number: 2, pr_state: 'merged' }]
  ]))
  const nodes = specGraphActual(specs, state)
  assert.ok(mermaidMap(nodes, 'o/r').includes('no_r_2 --> no_r_1'),
    `a ${status} note without a publication cannot hide the edge to the published base`)
}

{
  const state = new Map([
    ['old', { namespace: 'o/r', pr_number: 12 }],
    ['replacement', { namespace: 'o/r', pr_number: 13, pr_state: 'open' }]
  ])
  const invalid = mapSpecs([
    mapNote('old', { title: 'Old' }),
    mapNote('replacement', { title: 'Replacement', supersedes: '12', deps: '0' })
  ])
  const replacement = invalid.find(spec => spec.id === 'replacement')
  assert.strictEqual(relationsValid(replacement), false)
  assert.deepStrictEqual(replacement.supersedes, { ns: 'o/r', n: 12 })
  assert.strictEqual(supersessionTarget(replacement, state), null, 'a valid supersedes subset cannot retire a spec while another relation is malformed')
  assert.deepStrictEqual(specGraph(invalid, state).find(node => node.id === 'replacement').retired, [])
  assert.ok(namespaceMapDoc(invalid, state, replacement, 13).includes('| 012 | Old |'), 'an invalid replacement cannot project retirement into a publication map')

  const valid = mapSpecs([
    mapNote('old', { title: 'Old' }),
    mapNote('replacement', { title: 'Replacement', supersedes: '12' })
  ])
  const corrected = valid.find(spec => spec.id === 'replacement')
  assert.strictEqual(relationsValid(corrected), true)
  assert.strictEqual(supersessionTarget(corrected, state), null, 'valid live declarations cannot retire before a verified merge')
  assert.strictEqual(supersessionTarget({ ...corrected, supersedes: { noteId: 'old' } }, state), null)
  assert.strictEqual(supersessionTarget(corrected, state, { pr_number: null }), null, 'an unpublished replacement cannot retire another spec')
  assert.deepStrictEqual(specGraphActual(valid, state).find(node => node.id === 'replacement').retired, [])
  assert.ok(namespaceMapDocActual(valid, state, corrected, 13).includes('| 012 | Old |'))
}

{
  const specs = mapSpecs([
    mapNote('a', { area: 'networking', deps: '7', title: 'Route policy' }, 'Replaces static route tables.'),
    mapNote('b', { area: 'networking', title: 'Static routes' }),
    mapNote('c', { status: 'draft', area: 'storage', title: 'Volume attach' }),
    mapNote('d', { area: 'storage', title: 'Snapshots' })
  ])
  const state = new Map([
    ['a', { namespace: 'o/r', pr_number: 12 }],
    ['b', { namespace: 'o/r', pr_number: 7 }],
    ['c', { namespace: 'o/r', pr_number: 30 }],
    ['d', { namespace: 'o/r', pr_number: 20, implemented_at: new Date().toISOString() }]
  ])
  const nodes = specGraph(specs, state)
  // in flight stays on the board; the map is what the system is. sorted by
  // namespace, then area, then number, so b (#7) leads a (#12)
  assert.deepStrictEqual(nodes.map(n => n.id), ['b', 'a', 'd'])
  assert.strictEqual(nodes.find(n => n.id === 'd').status, 'implemented')
  assert.strictEqual(nodes.find(n => n.id === 'a').abstract, 'Replaces static route tables.')
  // the depends-on edge resolves by namespace#pr, and its reverse comes free
  const a = nodes.find(n => n.id === 'a')
  assert.deepStrictEqual(a.dependsOn.map(r => [r.id, r.n, r.title]), [['b', 7, 'Static routes']])
  assert.deepStrictEqual(nodes.find(n => n.id === 'b').neededBy.map(r => r.id), ['a'])
  const scene = focus => mapPage(nodes, 'o/r', new Map(), null, focus).split('id="relationships"')[1].split('</section>')[0]
  assert.match(scene('a'), /name="spec"[^>]*>.*value="a" selected/s)
  assert.match(scene('a'), /href="\/map\?ns=o%2Fr&amp;spec=b#relationships"><span[^>]*>Depends on /)
  assert.match(scene('b'), /href="\/map\?ns=o%2Fr&amp;spec=a#relationships"><span[^>]*>Needed by /)
  assert.ok(scene('d').includes('This spec has no recorded dependencies or replacements.'))
  assert.ok(!scene('c').includes('Volume attach'), 'drafts outside the library cannot be selected by URL')
  assert.deepStrictEqual(nodes.map(n => n.area), ['networking', 'networking', 'storage'])

  // a title that would break the mermaid parser survives quoting, and '#' never
  // reaches a label (mermaid reads it as the start of an entity code)
  const odd = mapSpecs([mapNote('x', { area: 'networking', title: 'Say "hi" [maybe]' })])
  const doc = mermaidMap(specGraph(odd, new Map([['x', { namespace: 'o/r', pr_number: 5 }]])), 'o/r')
  assert.ok(doc.includes('["005 Say #quot;hi#quot; [maybe]"]'), doc)
  assert.ok(doc.includes('subgraph area_networking["networking"]'), doc)

  // The README is committed to the namespace repo, so it lists only specs that
  // have a file there. A numberless spec would otherwise put the title of a
  // note guests may not even see into a public repo.
  const unnumbered = mapSpecs([mapNote('u', { area: 'networking', title: 'Unpublished secret' })])
  assert.strictEqual(mermaidMap(specGraph(unnumbered, new Map()), 'o/r').includes('Unpublished secret'), false)

  // A note-authored title can carry newlines and backticks, which would end the
  // row and leave the rest of it as markdown in the repo.
  const nasty = mapSpecs([mapNote('x', { title: 'Fence ```js\nalert(1)\n``` out' })])
  const nastyDoc = mermaidMap(specGraph(nasty, new Map([['x', { namespace: 'o/r', pr_number: 5 }]])), 'o/r')
  assert.strictEqual(nastyDoc.split('\n').filter(l => l.startsWith('```')).length, 2, nastyDoc)
  assert.ok(nastyDoc.includes('| 005 | Fence \\`\\`\\`js alert(1) \\`\\`\\` out |'), nastyDoc)

  // a top-level spec leads the graph under its own pseudo-area, named by its
  // file once published and by its title's slug before that
  const withTop = specGraph(
    [...specs, ...mapSpecs([mapNote('p', { kind: 'top-level', area: 'storage', title: 'Philosophy' })])],
    new Map([...state, ['p', { namespace: 'o/r', pr_number: 13 }]]))
  assert.deepStrictEqual([withTop[0].area, withTop[0].slug, withTop[0].n], ['top-level', 'philosophy', 13])
  assert.strictEqual(specGraph(mapSpecs([mapNote('p', { kind: 'top-level', title: 'Renamed' })]),
    new Map([['p', { namespace: 'o/r', pr_number: 13, spec_path: 'specs/philosophy.md' }]]))[0].slug, 'philosophy')

  const topDoc = mermaidMap(withTop, 'o/r')
  assert.ok(topDoc.indexOf('subgraph area_top_level["top-level"]') < topDoc.indexOf('subgraph area_networking'), topDoc)
  assert.ok(topDoc.includes('| philosophy | Philosophy | top-level | approved | [#13](https://github.com/o/r/pull/13) |'), topDoc)
  const topHtml = mapPage(withTop, 'o/r')
  assert.ok(topHtml.indexOf('<h3>top-level') < topHtml.indexOf('<h3>networking'), topHtml)
  assert.ok(topHtml.includes('>Philosophy</a>') && topHtml.includes('>philosophy</code>'), topHtml)

  const full = mermaidMap(nodes, 'o/r')
  assert.ok(full.includes('```mermaid'))
  assert.ok(full.includes('no_r_12 --> no_r_7'), full)
  assert.ok(full.includes('| 012 | Route policy | networking | approved | [#12](https://github.com/o/r/pull/12) |'), full)
  // another namespace's specs are not this repo's business
  assert.ok(mermaidMap(nodes, 'other/repo').includes('No approved specs yet'))
}

{
  // a retired spec leaves the map as a node and reappears under its replacement
  const specs = mapSpecs([
    mapNote('old', { title: 'Static routes' }),
    mapNote('new', { supersedes: '7', title: 'Route policy' })
  ])
  const state = new Map([
    ['old', { namespace: 'o/r', pr_number: 7, superseded_at: new Date().toISOString() }],
    ['new', { namespace: 'o/r', pr_number: 12 }]
  ])
  const nodes = specGraph(specs, state)
  assert.deepStrictEqual(nodes.map(n => n.id), ['new'])
  assert.deepStrictEqual(nodes[0].retired.map(r => [r.id, r.n]), [['old', 7]])
  assert.ok(mermaidMap(nodes, 'o/r').includes('-.->|supersedes|'))
  // the retired spec has no entry on the page, so it links out to its PR
  // rather than to an anchor that goes nowhere
  const html = mapPage(nodes, 'o/r')
  assert.ok(html.includes('supersedes <a href="https://github.com/o/r/pull/7"'), html)
  assert.ok(!html.includes('#s-old'), html)
  assert.ok(html.includes('id="s-new"'))
  assert.match(html, /class="replacement"><a class="relation-node" href="[^"]+"><span[^>]*>Supersedes /)
  // the library reads the same snapshot the board does, and says so when it is old
  assert.ok(html.includes('<div class="warn" role="status">Updates are delayed.'), html)
}

{
  // an unresolvable ref renders rather than vanishing, so the author sees it
  const specs = mapSpecs([mapNote('a', { deps: '999' })])
  const nodes = specGraph(specs, new Map([['a', { namespace: 'o/r', pr_number: 1 }]]))
  assert.deepStrictEqual(nodes[0].dependsOn, [{ id: null, ns: 'o/r', n: 999, title: '', url: '', noteUrl: '' }])
  assert.match(mapPage(nodes, 'o/r'), /class="relation-node missing">.*?Unknown spec #999<\/strong>/s)
}

{
  // one destination per spec: the title opens the note, the number opens the
  // published PR
  const specs = mapSpecs([mapNote('a', { area: 'networking', title: 'Route policy' })])
  const nodes = specGraph(specs, new Map([['a', { namespace: 'o/r', pr_number: 12 }]]))
  assert.notStrictEqual(nodes[0].noteUrl, nodes[0].url)
  const html = mapPage(nodes, 'o/r')
  assert.ok(html.includes(`<a class="title" href="${nodes[0].noteUrl}"`), html)
  assert.ok(html.includes('<a href="https://github.com/o/r/pull/12" target="_blank" rel="noopener"><code>012</code></a>'), html)
}

{
  // cycles terminate: mutual depends-on, mutual supersedes, and a spec that
  // names its own number
  const specs = mapSpecs([
    mapNote('a', { deps: '2', supersedes: '2' }),
    mapNote('b', { deps: '1', supersedes: '1' }),
    mapNote('s', { deps: '3' })
  ])
  const state = new Map([
    ['a', { namespace: 'o/r', pr_number: 1 }],
    ['b', { namespace: 'o/r', pr_number: 2 }],
    ['s', { namespace: 'o/r', pr_number: 3 }]
  ])
  const nodes = specGraph(specs, state)
  assert.deepStrictEqual(nodes.map(n => n.retired.length), [1, 1, 0])
  assert.deepStrictEqual(nodes.find(n => n.id === 's').dependsOn, []) // self-edge dropped
}

{
  // the three fields the editor cannot derive on its own
  // 'meta' is not a declared area, so it routes to the first matching tag
  const row = mapNote('a', { area: 'meta', tags: 'workspace', title: 'Project Setup' })
  row.alias = 'project-setup'
  row.id = 'b70af942-7f34-4117-af02-649c57ff91ec' // encodes to twr5Qn80QRevAmScV_-R7A
  const specs = specsFromRows([row]).map(s => applyRoles(s, { areas: ['workspace', 'testing'] }))
  const state = new Map([['a', { namespace: 'o/r', pr_number: 10, pr_state: 'merged', implemented_at: new Date().toISOString() }]])

  const byId = noteRecord('a', specs, state)
  assert.strictEqual(byId.area, 'workspace', 'effective area, not the declared one')
  assert.strictEqual(byId.status, 'implemented', 'implemented_at overlays the note tag')
  assert.strictEqual(byId.pr, 10)
  assert.strictEqual(byId.prState, 'merged')
  assert.strictEqual(byId.namespace, 'o/r')
  assert.deepStrictEqual(byId.approvedBy, [], 'only attested approvals, none here')
  assert.strictEqual(byId.required, 0, 'no approvers declared')
  assert.deepStrictEqual(byId.stale, [], 'no snapshot rows on a fresh spec')
  assert.strictEqual(byId.changesUrl, '/changes/a')
  // the editor sends whatever segment its url carries, which may be the alias
  assert.deepStrictEqual(noteRecord('project-setup', specs, state), byId)
  // and with no alias it is the encoded uuid, which is what opening a note
  // actually redirects to
  assert.deepStrictEqual(noteRecord('twr5Qn80QRevAmScV_-R7A', specs, state), byId)
  assert.strictEqual(noteRecord('nosuchnote', specs, state), null)
  // a note guests cannot read is absent from the public snapshot
  assert.strictEqual(noteRecord('a', [], state), null)
  // without an implements commit the note's own tag stands
  assert.strictEqual(noteRecord('a', specs, new Map([['a', { pr_number: 10 }]])).status, 'approved')
  // an unpublished spec still answers, with the number and pr state absent
  // rather than undefined, which would drop the keys from the json entirely
  const unpublished = noteRecord('a', specs, new Map())
  assert.strictEqual(unpublished.pr, null)
  assert.strictEqual(unpublished.prState, null)
  assert.strictEqual(unpublished.status, 'approved')
  assert.deepStrictEqual(Object.keys(JSON.parse(JSON.stringify(unpublished))).sort(),
    ['approvals', 'approvedBy', 'approvedSubjects', 'approverSubjects', 'area', 'changesUrl', 'discussionBlocksPublication', 'namespace', 'openDiscussions', 'pr', 'prState', 'relationIssues', 'required', 'rolesUnknown', 'stale', 'status'])
}

{
  // a spec reference resolves to the reviewable note when the board tracks it,
  // and to the PR otherwise, so an unpublished spec still goes somewhere
  const specs = mapSpecs([mapNote('a', { title: 'Route policy' })])
  const state = new Map([['a', { namespace: 'o/r', pr_number: 12 }]])
  assert.strictEqual(specRefTarget('o/r', 12, specs, state), specs[0].url)
  assert.strictEqual(specRefTarget('o/r', 99, specs, state), 'https://github.com/o/r/pull/99')
  // a namespace off the allowlist is refused: the caller picks the whole path,
  // so resolving it would redirect anywhere on github.com
  assert.strictEqual(specRefTarget('evil/repo', 1, specs, state), null)
  // a note guests cannot read is not in the public snapshot, so it degrades to
  // the PR instead of leaking the note URL
  assert.strictEqual(specRefTarget('o/r', 12, [], state), 'https://github.com/o/r/pull/12')
}

{
  // the map a spec PR carries includes the spec that PR adds: its number is
  // allocated in the same call, so the poller's state has not caught up
  const specs = mapSpecs([mapNote('a', { title: 'Route policy' })])
  const doc = namespaceMapDoc(specs, new Map(), specs[0], 12)
  assert.ok(doc.includes('012 Route policy'), doc)
  assert.ok(doc.startsWith('# o/r specs'), doc)

  // A revision opens its own PR, but the spec keeps the number everything else
  // cites it by; the revision number must not renumber it in the map.
  const published = new Map([['a', { namespace: 'o/r', pr_number: 12 }]])
  const rev = namespaceMapDoc(specs, published, specs[0], 58)
  assert.ok(rev.includes('012 Route policy'), rev)
  assert.strictEqual(rev.includes('058'), false, rev)
}
assert.strictEqual(specsFromRows([note('---\ntags: [spec]\n---\nx')])[0].supersedes, null)

// recipient email resolves from the OAuth profile (github [{value}], oauth2
// [string]) when the email column is empty; blank/garbage profiles yield ''
assert.strictEqual(profileEmail('{"emails":[{"value":"a@b.co"}]}'), 'a@b.co')
assert.strictEqual(profileEmail('{"emails":["c@d.co"]}'), 'c@d.co')
assert.strictEqual(profileEmail('{"displayName":"x"}'), '')
assert.strictEqual(profileEmail('not json'), '')
assert.strictEqual(profileEmail(JSON.stringify({ emails: [
  { value: 'secondary@example.test', verified: true },
  { value: 'primary@example.test', verified: true, primary: true }
] })), 'primary@example.test')

// PR index merge: an equal number updates state/ref (open -> merged on
// re-fetch), a higher number replaces the slug entry, a lower one is ignored
const prIdx = { byNumber: new Map(), bySlug: new Map() }
mergePr(prIdx, { number: 7, state: 'open', merged_at: null, head: { ref: '007-x' } })
mergePr(prIdx, { number: 7, state: 'closed', merged_at: '2026-01-01T00:00:00Z', head: { ref: '007-x' } })
assert.strictEqual(prIdx.byNumber.get(7), 'merged')
assert.strictEqual(prIdx.bySlug.get('x').state, 'merged')
mergePr(prIdx, { number: 5, state: 'open', merged_at: null, head: { ref: '005-x' } })
assert.strictEqual(prIdx.bySlug.get('x').number, 7)
mergePr(prIdx, { number: 9, state: 'open', merged_at: null, head: { ref: 'cat/009-x' } })
assert.deepStrictEqual(prIdx.bySlug.get('x'), { number: 9, state: 'open', ref: 'cat/009-x' })

// bySlug drives re-linking a spec to a PR, so only branches in the namespace's
// own repo may enter it: anyone can open a fork PR whose head is named
// NNN-<slug> and would otherwise adopt that spec's PR link.
const forkIdx = { byNumber: new Map(), bySlug: new Map() }
mergePr(forkIdx, { number: 11, state: 'open', merged_at: null, head: { ref: '011-y', repo: { full_name: 'attacker/fork' } } }, 'o/r')
assert.strictEqual(forkIdx.bySlug.get('y'), undefined, 'fork PR cannot claim a slug')
assert.strictEqual(forkIdx.byNumber.get(11), 'open') // state still tracked
mergePr(forkIdx, { number: 12, state: 'open', merged_at: null, head: { ref: '012-y', repo: { full_name: 'o/r' } } }, 'o/r')
assert.strictEqual(forkIdx.bySlug.get('y').number, 12)
// a fork PR with a higher number cannot displace the real one either
mergePr(forkIdx, { number: 13, state: 'open', merged_at: null, head: { ref: '013-y', repo: { full_name: 'attacker/fork' } } }, 'o/r')
assert.strictEqual(forkIdx.bySlug.get('y').number, 12)

// signed-cookie session: round-trips, rejects tampered signature and expiry
const sess = signToken({ uid: 'u1', login: 'josie', exp: Date.now() + 10000 })
assert.strictEqual(verifyToken(sess).login, 'josie')
assert.strictEqual(verifyToken(sess + 'x'), null)
assert.strictEqual(verifyToken('x' + sess.slice(1)), null) // tampered payload body, signature no longer covers it
assert.strictEqual(verifyToken(signToken({ exp: Date.now() - 1 })), null)
assert.strictEqual(verifyToken('garbage'), null)

// recipient merge: watchers included, disabled removed, deduped by email,
// profile email used when the column is empty
const mailUser = (id, email) => ({ id, email, profile: JSON.stringify({ provider: 'github', id: '42', emails: [{ value: email, verified: true }] }) })
const recips = resolveRecipients(
  [mailUser('a', 'a@x.co'), mailUser('b', 'b@x.co')],
  [mailUser('c', 'c@x.co'), mailUser('a', 'a@x.co')],
  new Set(['b']))
assert.deepStrictEqual(recips.sort(), ['a@x.co', 'c@x.co'])

// email digest: single spec keys the subject off its title, multiple specs
// summarize by count, and every event line lands in the body
assert.deepStrictEqual(
  renderDigest([{ note_id: 'a', title: 'Spec A', line: 'moved draft -> ready-for-review' }]),
  { subject: 'SpecDoc: Spec A', text: 'Spec A\n- moved draft -> ready-for-review\n\n' })
const digest = renderDigest([
  { note_id: 'a', title: 'Spec A', line: 'l1' },
  { note_id: 'a', title: 'Spec A', line: 'l2' },
  { note_id: 'b', title: 'Spec B', line: 'l3' }
])
assert.strictEqual(digest.subject, 'SpecDoc: activity on 2 specs') // distinct specs, not lines
assert.ok(['l1', 'l2', 'l3'].every(l => digest.text.includes(l)))

// global opt-out (4th arg) drops an address even when it's a participant/watcher
assert.deepStrictEqual(
  resolveRecipients([mailUser('a', 'a@x.co')], [mailUser('c', 'c@x.co')], new Set(), new Set(['a@x.co'])),
  ['c@x.co'])

// digest footer: appended to the body, carries the one-click unsubscribe and
// privacy links so every mail is self-service compliant
const footer = emailFooter('a@x.co', 'https://b/unsub?t=TOK')
assert.ok(/Unsubscribe from all digests: https:\/\/b\/unsub\?t=TOK/.test(footer))
assert.ok(/Privacy:.*\/privacy/.test(footer))
assert.ok(footer.includes('a@x.co')) // identifies the recipient
assert.ok(renderDigest([{ note_id: 'a', title: 'A', line: 'l' }], footer).text.endsWith(footer))

// fenced-code spans: closed fence bounded, unclosed fence runs to the end
// and reports its opening offset
assert.deepStrictEqual(fenceRanges('a\n```\nb\n```\nc'), { ranges: [[2, 11]], open: -1 })
assert.deepStrictEqual(fenceRanges('```\nx'), { ranges: [[0, 5]], open: 0 })

// comment anchors: pinned vector shared with the editor's critic-markup test
// (cross-service lock), ordinal suffixes, resolved/fenced threads skipped
assert.strictEqual(commentAnchorHash('specbot', 'hello world'), '13af00ed')
assert.strictEqual(commentAnchorHash(' a ', 'x\n  y'), commentAnchorHash('a', 'x y'))
const anchored = threadAnchors('a {>>@a: t<<} b {>>@a: t<<}{>>%%resolved%%<<} c {>>@a: t<<} d\n```\n{>>@a: t<<}\n```\n{>>bare<<}')
assert.deepStrictEqual(anchored.map(t => t.id), ['comment-1ebda7e2', 'comment-1ebda7e2-2', 'comment-' + commentAnchorHash('', 'bare')])
assert.strictEqual(anchored[0].author, 'a')
// Same source and expected ids as the editor's "pinned shared anchor
// sequence" test (test/critic-markup.js); the two must stay identical so a
// divergence in ordinal or skip rules fails one side. Keep the fixtures in sync.
const shared = 'x {>>@specbot: hello world<<} y {>>@a: t<<} z {>>@a: t<<}{>>%%resolved%%<<} w {>>@a: t<<}\n```\n{>>@a: t<<}\n```\n'
assert.deepStrictEqual(threadAnchors(shared).map(t => t.id), ['comment-13af00ed', 'comment-1ebda7e2', 'comment-1ebda7e2-2'])

// Same literal-context vector as the editor's duplicate-identity test. A
// quoted example must not shift the notification link for a live thread.
{
  const comment = '{>>@a: t<<}'
  const source = [
    '---', 'example: "' + comment + '"', '---', '',
    '`' + comment + '`', '',
    '````', comment, '```', '````', '',
    '    ' + comment, '',
    '> ~~~', '> ' + comment, '> ~~~', '',
    '<div>', comment, '</div>', '',
    '<span title="' + comment + '">text</span>', '',
    '![' + comment + '](image.png)', '',
    '\\' + comment, '',
    comment + ' ' + comment
  ].join('\n')
  assert.deepStrictEqual(threadAnchors(source), [
    { author: 'a', text: 't', id: 'comment-1ebda7e2' },
    { author: 'a', text: 't', id: 'comment-1ebda7e2-2' }
  ])
  for (const literal of [
    raw => '`' + raw + '`',
    raw => '````\n' + raw + '\n```\n````',
    raw => '    ' + raw,
    raw => '---\nexample: "' + raw + '"\n---',
    raw => '<div>\n' + raw + '\n</div>',
    raw => '<code>' + raw + '</code>',
    raw => '<span title="' + raw + '">text</span>'
  ]) {
    const text = literal(comment) + '\n\n' + comment + '{>>%%resolved%%<<} ' + comment + ' ' + comment
    assert.deepStrictEqual(threadAnchors(text).map(thread => thread.id), ['comment-1ebda7e2', 'comment-1ebda7e2-2'])
  }
  for (const source of [
    '*[AB]: definition ' + comment + '\n\nAB ' + comment,
    '$x ' + comment + '$ ' + comment,
    'text^[foot $x ' + comment + '$] ' + comment,
    '[^1]: ' + comment + '\n\nref[^1]',
    'Term\n: desc\n\n    ' + comment
  ]) {
    assert.deepStrictEqual(threadAnchors(source), [{ author: 'a', text: 't', id: 'comment-1ebda7e2' }], source)
  }
  assert.deepStrictEqual(threadAnchors('[^1]: ' + comment + '\n\nUnused footnote.'), [])
  const definition = 'Term\n: desc\n\n    {>>note\n\n    rest<<}'
  assert.deepStrictEqual(threadAnchors(definition), [{ author: '', text: 'note\n\n    rest', id: 'comment-' + commentAnchorHash('', 'note rest') }])
  const multi = '{>>@a: first\n\nlast<<}'
  const hash = commentAnchorHash('a', 'first\n\nlast')
  assert.deepStrictEqual(threadAnchors(multi + ' ' + multi).map(thread => thread.id), ['comment-' + hash, 'comment-' + hash + '-2'])
  for (const delimiter of ['^', '~']) {
    const spaced = delimiter + '{>>two words<<}' + delimiter + ' {>>two words<<}'
    const spacedHash = commentAnchorHash('', 'two words')
    assert.deepStrictEqual(threadAnchors(spaced).map(thread => thread.id), ['comment-' + spacedHash, 'comment-' + spacedHash + '-2'])
    const compact = delimiter + '{>>word<<}' + delimiter + ' {>>word<<}'
    assert.deepStrictEqual(threadAnchors(compact).map(thread => thread.id), ['comment-' + commentAnchorHash('', 'word')])
  }
  for (const macro of ['{%pdf {>>word<<} %}', '{%pdf https://example.test/{>>word<<} %}']) {
    assert.deepStrictEqual(threadAnchors(macro + ' {>>word<<}'), [{ author: '', text: 'word', id: 'comment-' + commentAnchorHash('', 'word') }])
  }
}

// review bot: injectComments anchors findings as CriticMarkup threads that
// the real counter sees, and reviewHash only moves on prose edits
const inject = (content, findings) => injectComments(content, findings, 'net-gpt')
const specDoc = '---\ntags: [spec, ready-for-review]\n---\n\n# Title\n\nUse exponential backoff for retries.\n\n```\nUse exponential backoff inside fence\n```\n'

const one = inject(specDoc, [{ quote: 'exponential backoff', comment: 'no jitter', severity: 'issue' }])
assert.ok(one.includes('exponential backoff{>>@net-gpt: issue: no jitter<<} for retries'), 'comment lands right after the quote')
assert.strictEqual(countCommentThreads(one), 1)

// a quote whose first occurrence sits in a fence anchors at the later body one
const skip = inject('---\ntags: [spec]\n---\n```\ntarget phrase\n```\ntarget phrase in prose\n', [{ quote: 'target phrase', comment: 'x' }])
assert.ok(skip.includes('target phrase{>>@net-gpt: x<<} in prose'), 'excluded first match skipped, second anchors')
assert.ok(!skip.includes('[no anchor]'))

// a quote only inside a fence is not anchored there; it appends as [no anchor]
const fenced = inject(specDoc, [{ quote: 'backoff inside fence', comment: 'x' }])
assert.ok(fenced.endsWith('{>>@net-gpt: [no anchor] x<<}\n'), 'fenced-only quote falls back to append')
assert.strictEqual(countCommentThreads(fenced), 1) // appended thread is outside the fence

// a quote that also occurs in frontmatter anchors at the first body occurrence
const fmDoc = '---\ntags: [spec]\ntitle: retries\n---\n\nretries are capped.\n'
const fm = inject(fmDoc, [{ quote: 'retries', comment: 'cap value?' }])
assert.ok(fm.includes('retries{>>@net-gpt: cap value?<<} are capped'), 'frontmatter never anchored')

// no newline after the closing ---: no body, so nothing may anchor into the YAML
const bare = inject('---\ntags: [spec, x]\n---', [{ quote: 'spec', comment: 'c' }])
assert.ok(!bare.includes('spec{>>'), 'frontmatter stays intact without a body')
assert.ok(bare.includes('[no anchor]'), 'finding survives as an append')

// a quote at the very end of the content still anchors inline
const atEnd = inject('---\ntags: [spec]\n---\nBody ends here', [{ quote: 'ends here', comment: 'x' }])
assert.ok(atEnd.endsWith('ends here{>>@net-gpt: x<<}'), 'end-of-content anchor')

// two insertions: descending-order apply keeps both offsets valid
const two = inject(specDoc, [
  { quote: '# Title', comment: 'a' },
  { quote: 'for retries.', comment: 'b' }
])
assert.ok(two.includes('# Title{>>@net-gpt: a<<}') && two.includes('for retries.{>>@net-gpt: b<<}'))
assert.strictEqual(countCommentThreads(two), 2)

// model text carrying CriticMarkup delimiters is defused by brace stripping
const hostile = inject(specDoc, [{ quote: 'Use', comment: 'bad <<} and {>> and {--x--} here' }])
assert.strictEqual(countCommentThreads(hostile), 1, 'sanitized payload stays one thread')
assert.strictEqual(resolveCritic(hostile), resolveCritic(specDoc), 'stripping the comment restores the doc')

// multiple unanchored findings append as separate threads, not one merged one
const multi = inject(specDoc, [
  { quote: 'nowhere1', comment: 'a' },
  { quote: 'nowhere2', comment: 'b' }
])
assert.strictEqual(countCommentThreads(multi), 2)

// no anchoring inside an existing comment's braces
const withThread = specDoc.replace('for retries.', 'for retries. {>>@a: exponential backoff is fine<<}')
const nested = inject(withThread, [{ quote: 'backoff is fine', comment: 'x' }])
assert.ok(!/backoff is fine\{>>@net-gpt/.test(nested), 'match inside a comment span skipped')
assert.ok(nested.includes('[no anchor]'), 'falls back to append')

// a quote ending flush against an existing thread's {>> must not insert there:
// the bot's thread would merge into it as a reply
const flushDoc = specDoc.replace('for retries.', 'for retries.{>>@a: t<<}')
const flush = inject(flushDoc, [{ quote: 'for retries.', comment: 'x' }])
assert.ok(!flush.includes('for retries.{>>@net-gpt'), 'no insert at an existing thread boundary')
assert.ok(flush.includes('[no anchor]'), 'falls back to append')

// a note ending inside an unclosed fence: the append lands above the fence,
// where it renders and counts, not inside it
const openFence = '---\ntags: [spec]\n---\ntext\n```\nnever closed\n'
const above = inject(openFence, [{ quote: 'nowhere', comment: 'x' }])
assert.strictEqual(countCommentThreads(above), 1, 'appended thread escapes the open fence')

// replaying the same findings is a no-op, on both the anchored and the
// [no anchor] form (the crash-between-writes replay path)
assert.strictEqual(inject(one, [{ quote: 'exponential backoff', comment: 'no jitter', severity: 'issue' }]), null)
assert.strictEqual(inject(fenced, [{ quote: 'backoff inside fence', comment: 'x' }]), null)
// findings above the cap are dropped; degenerate findings are ignored
const many = Array.from({ length: 12 }, (_, i) => ({ quote: 'nowhere', comment: `c${i}` }))
assert.strictEqual(countCommentThreads(inject(specDoc, many)), 10)
assert.strictEqual(inject(specDoc, []), null)
assert.strictEqual(inject(specDoc, [{ quote: 'q' }]), null) // no comment text, no empty thread
// an unknown severity drops the prefix instead of leaking into the note
assert.ok(inject(specDoc, [{ quote: '# Title', comment: 'x', severity: 'blocker' }]).includes('# Title{>>@net-gpt: x<<}'))

// dedup is per bot: the same finding from a second bot is a new thread with
// its own author, on both the anchored and the [no anchor] form
const finding = [{ quote: 'exponential backoff', comment: 'no jitter', severity: 'issue' }]
// the anchor sits flush against the first bot's thread, so the second bot's
// finding appends instead of merging into that thread as a reply
const secondBot = injectComments(one, finding, 'gpt-9')
assert.ok(secondBot.includes('{>>@gpt-9: [no anchor] issue: no jitter<<}'), 'second bot gets its own thread')
assert.strictEqual(countCommentThreads(secondBot), 2)
assert.strictEqual(injectComments(secondBot, finding, 'gpt-9'), null, 'second bot replay dedups')
const orphan = [{ quote: 'nowhere', comment: 'x' }]
const tailB = injectComments(inject(specDoc, orphan), orphan, 'gpt-9')
assert.ok(tailB.includes('{>>@gpt-9: [no anchor] x<<}'))
assert.strictEqual(injectComments(tailB, orphan, 'gpt-9'), null)

// validateBot: normalizes good input, rejects anything that could break the
// comment container or point at a non-http endpoint
const goodForm = { name: 'my-bot', url: 'https://m.test/', model: 'm1', prompt: ' ', api_key: '', enabled: 'on', 'ns:o/r': 'on', 'ns:evil/x': 'on' }
const vb = validateBot(goodForm, ['o/r', 'o/r2']).bot
assert.strictEqual(vb.url, 'https://m.test') // trailing slash stripped
assert.strictEqual(vb.prompt, null) // blank prompt -> built-in default
assert.deepStrictEqual(vb.namespaces, ['o/r']) // unknown namespace dropped
assert.strictEqual(vb.apiKey, null) // blank key -> keep stored
assert.strictEqual(vb.enabled, true)
assert.strictEqual(vb.responseFormat, 'json_schema')
assert.strictEqual(vb.reasoningEffort, null)
assert.strictEqual(vb.endpointMode, 'base')
assert.strictEqual(vb.temperature, 0.2)
assert.strictEqual(vb.tokenLimitParameter, 'max_tokens')
const fullBot = validateBot({ ...goodForm, url: 'https://m.test/v1beta/openai/chat/completions/', endpoint_mode: 'full',
  temperature: '', token_limit_parameter: 'max_completion_tokens' }, ['o/r']).bot
assert.strictEqual(fullBot.url, 'https://m.test/v1beta/openai/chat/completions/')
assert.strictEqual(fullBot.endpointMode, 'full')
assert.strictEqual(fullBot.temperature, null)
assert.strictEqual(fullBot.tokenLimitParameter, 'max_completion_tokens')
for (const [temperature, value] of [['0', 0], ['.2', 0.2], ['2', 2], ['2e-1', 0.2], ['  ', null]]) {
  assert.strictEqual(validateBot({ ...goodForm, temperature }, ['o/r']).bot.temperature, value)
}
for (const fields of [{ endpoint_mode: 'guessed' }, { token_limit_parameter: 'tokens' },
  ...['NaN', 'Infinity', '-1', '2.1', '0x1', '1_0', '1x', '1e999'].map(temperature => ({ temperature }))]) {
  assert.ok(validateBot({ ...goodForm, ...fields }, ['o/r']).error, JSON.stringify(fields))
}
const jsonBot = validateBot({ ...goodForm, response_format: 'json_object', reasoning_effort: 'none' }, ['o/r']).bot
assert.strictEqual(jsonBot.responseFormat, 'json_object')
assert.strictEqual(jsonBot.reasoningEffort, 'none')
assert.strictEqual(validateBot({ ...goodForm, reasoning_effort: '' }, ['o/r']).bot.reasoningEffort, null)
for (const fields of [{ response_format: 'text' }, { reasoning_effort: 'unbounded' }]) {
  assert.ok(validateBot({ ...goodForm, ...fields }, ['o/r']).error)
}
// unchecked enabled box disables the bot
assert.strictEqual(validateBot({ name: 'x2', url: 'https://m', model: 'm' }, []).bot.enabled, false)
for (const bad of [{}, { name: 'My-Bot' }, { name: 'a b' }, { name: 'a{b' }, { name: 'a'.repeat(32) }]) {
  assert.ok(validateBot({ ...goodForm, ...bad, name: bad.name }, []).error, `rejects name ${JSON.stringify(bad.name)}`)
}
assert.ok(validateBot({ ...goodForm, url: 'ftp://x' }, []).error, 'rejects non-http url')
assert.ok(validateBot({ ...goodForm, model: ' ' }, []).error, 'rejects missing model')
for (const u of ['http://localhost/v1', 'http://127.0.0.1', 'http://169.254.169.254/latest', 'http://10.1.2.3', 'http://foo.svc/v1', 'http://[::1]/x']) {
  assert.ok(validateBot({ ...goodForm, url: u }, []).error, `rejects internal endpoint ${u}`)
}
assert.ok(!validateBot({ ...goodForm, url: 'https://api.openai.com/v1' }, []).error, 'accepts a public endpoint')
// the explicit clear checkbox wins over a typed key
assert.strictEqual(validateBot({ ...goodForm, api_key: 'newkey', clear_key: 'on' }, []).bot.apiKey, null)
// no endpoint and no model is a token-only bot; either alone is an error
{
  const tokenOnly = validateBot({ ...goodForm, url: '', model: '' }, []).bot
  assert.strictEqual(tokenOnly.url, null)
  assert.strictEqual(tokenOnly.model, null)
  assert.ok(validateBot({ ...goodForm, url: '' }, []).error)
}

// hash is blind to any bot's comments, tag edits, and whitespace (including
// the blank lines an above-the-fence append leaves behind); prose edits move it
assert.strictEqual(reviewHash(one), reviewHash(specDoc))
assert.strictEqual(reviewHash(secondBot), reviewHash(specDoc))
assert.strictEqual(reviewHash(specDoc.replace('ready-for-review', 'in-review')), reviewHash(specDoc))
assert.strictEqual(reviewHash(above), reviewHash(openFence))
assert.strictEqual(reviewHash(specDoc.replace('# Title', '#  Title\n\n')), reviewHash(specDoc))
assert.notStrictEqual(reviewHash(specDoc.replace('retries', 'attempts')), reviewHash(specDoc))

// The published body (and so its hash) is what lands in git: CriticMarkup
// resolved, frontmatter gone. Tag edits and resolved threads leave it alone.
{
  const doc = c => ({ content: '---\ntags: [spec, approved]\n---\n' + c })
  assert.strictEqual(publishedBody(doc('a {++new++} b')), 'a new b')
  const base = publishedHash(publishedBody(doc('body text')))
  assert.strictEqual(publishedHash(publishedBody({ content: '---\ntags: [spec, in-review]\n---\nbody text' })), base)
  assert.strictEqual(publishedHash(publishedBody(doc('body {>>@a: nit<<}{>>%%resolved%%<<}text'))), base)
  assert.notStrictEqual(publishedHash(publishedBody(doc('body text, revised'))), base)

  // Revisions only run against a merged spec PR, only for an edit that is not
  // published yet, and reuse an open revision PR instead of stacking a new one.
  const merged = { pr_state: 'merged', published_hash: 'H1', revision: null, revision_pr: null }
  const none = () => 'open'
  assert.strictEqual(revisionPlan(merged, 'H1', none), null) // unchanged
  assert.strictEqual(revisionPlan({ ...merged, pr_state: 'open' }, 'H2', none), null)
  assert.strictEqual(revisionPlan({ ...merged, pr_state: 'closed' }, 'H2', none), null)
  assert.strictEqual(revisionPlan({ ...merged, published_hash: null }, 'H2', none), null) // pre-tracking
  assert.deepStrictEqual(revisionPlan(merged, 'H2', none), { n: 1 })
  const rev1 = { ...merged, revision: 1, revision_pr: 50 }
  assert.deepStrictEqual(revisionPlan(rev1, 'H2', () => 'open'), { n: 1 }) // same PR keeps taking edits
  assert.deepStrictEqual(revisionPlan(rev1, 'H2', () => 'merged'), { n: 2 })
  assert.deepStrictEqual(revisionPlan(rev1, 'H2', () => 'closed'), { n: 2 })
  assert.deepStrictEqual(revisionPlan(rev1, 'H2', () => undefined), { n: 2 }) // PR gone from the index
  assert.strictEqual(revisionPlan({ ...merged, superseded_at: '2026-01-01' }, 'H2', none), null)
  // a revision_pr without its counter (hand-edited state) still names a branch
  assert.deepStrictEqual(revisionPlan({ ...merged, revision_pr: 50 }, 'H2', () => 'open'), { n: 1 })
}

// Approval locks the note and reopening it restores the permission it had, or
// reviewers cannot edit the spec they are being asked to re-approve.
{
  const unlocked = { locked_at: null, prelock_permission: null }
  assert.strictEqual(lockPlan('in-review', true, unlocked, 'freely'), null)
  assert.strictEqual(lockPlan('approved', false, unlocked, 'freely'), null) // quorum/comments not cleared
  const locked = lockPlan('approved', true, unlocked, 'freely')
  assert.strictEqual(locked.permission, 'locked')
  assert.strictEqual(locked.prelockPermission, 'freely')
  assert.ok(locked.lockedAt)
  const held = { locked_at: locked.lockedAt, prelock_permission: 'freely' }
  assert.strictEqual(lockPlan('approved', true, held, 'locked'), null) // one-shot
  assert.deepStrictEqual(lockPlan('in-review', false, held, 'locked'),
    { permission: 'freely', lockedAt: null, prelockPermission: null })
  // locked before the pre-lock permission was recorded
  assert.strictEqual(lockPlan('in-review', false, { ...held, prelock_permission: null }, 'locked').permission, 'editable')
  // the owner already changed it by hand: clear the state, leave the note alone
  assert.deepStrictEqual(lockPlan('draft', false, held, 'editable'),
    { permission: 'editable', lockedAt: null, prelockPermission: null })
}

// The board is unauthenticated and its search matches note bodies, so notes
// HedgeDoc hides from guests never reach the snapshot it serves.
{
  const perm = p => ({ id: p || 'none', permission: p })
  assert.deepStrictEqual(
    publicSpecs(['freely', 'editable', 'locked', 'limited', 'protected', 'private', null, undefined].map(perm)).map(s => s.permission),
    ['freely', 'editable', 'locked', null, undefined])
}

// A review landing in the note moves every atom behind it and splits the one
// it lands in, so the approval span still names the same characters.
{
  const atoms = [['a', 0, 10, 1, 1], ['b', 10, 20, 1, 1], 'junk']
  assert.deepStrictEqual(shiftAuthorship(atoms, [[15, 3]]), [['a', 0, 10, 1, 1], ['b', 10, 15, 1, 1], ['b', 18, 23, 1, 1], 'junk'])
  assert.deepStrictEqual(shiftAuthorship(atoms, [[10, 2]]), [['a', 0, 10, 1, 1], ['b', 12, 22, 1, 1], 'junk'])
  assert.deepStrictEqual(shiftAuthorship(atoms, [[20, 2]]), atoms)
  const edits = []
  const text = 'abc quote def\n'
  const out = injectComments(text, [{ quote: 'quote', comment: 'x' }, { comment: 'y' }], 'bot', edits)
  for (const [pos, len] of edits) assert.strictEqual(out.slice(pos, pos + len).includes('<<}'), true)
  const shifted = shiftAuthorship([['u', 0, text.length, 1, 1]], edits)
  const covered = shifted.map(([, s, e]) => out.slice(s, e)).join('')
  assert.strictEqual(covered.replace(/\n+$/, ''), 'abc quote def', covered)
}

// Commenters are reviewers too, on the same evidence: a thread signature
// their own session wrote. Resolved threads and replies count; the author,
// an already-credited approver, a guest, and a bot do not.
{
  const prof = (displayName, username) => JSON.stringify({ provider: 'github', displayName, username })
  const participants = [
    { id: 'owner', email: 'o@x', profile: prof('Owner O', 'owner') },
    { id: 'u1', email: 'a@x', profile: prof('Alice A', 'alice') },
    { id: 'u3', email: 'c@x', profile: prof('Carol C', 'carol') },
    { id: 'u4', email: null, profile: prof(null, 'dave') },
    { id: 'u5', email: 'e@x', profile: prof('Erin E', 'erin') } // wrote, never commented
  ]
  const content = [
    'body {>>@Owner O: mine<<}{>>@Carol C: reply<<}{>>%%resolved%%<<}',
    '{>>@dave: lowercase login signs<<}',
    '{>>@Ghost G: guest, no row<<} {>>@net-bot: bot, no row<<}',
    '```\n{>>@Erin E: inside a fence<<}\n```'
  ].join('\n')
  // Each signature was typed by the session it names; everything else by
  // the owner.
  // Atoms partition the text: the named spans by their sessions, the rest
  // by the owner.
  const atomsFor = (text, spans) => {
    const out = []
    let pos = 0
    for (const [needle, id] of spans) {
      const at = text.indexOf(needle)
      if (at > pos) out.push(['owner', pos, at, 1, 1])
      out.push([id, at, at + needle.length, 1, 1])
      pos = at + needle.length
    }
    if (pos < text.length) out.push(['owner', pos, text.length, 1, 1])
    return out
  }
  const authorship = atomsFor(content, [['Carol C', 'u3'], ['dave', 'u4']])
  const credited = new Set(['owner', 'u1'])
  assert.deepStrictEqual(commentReviewers(content, participants, credited, authorship),
    [{ name: 'Carol C', login: 'carol', email: 'c@x' }, { name: 'dave', login: 'dave', email: null }])
  assert.deepStrictEqual([...credited].sort(), ['owner', 'u1', 'u3', 'u4'])
  assert.deepStrictEqual(commentReviewers('no threads', participants, new Set(), authorship), [])
  // A signature typed by someone else, or with no authorship behind it,
  // credits nobody.
  assert.deepStrictEqual(commentReviewers(content, participants, new Set(['owner', 'u1']), atomsFor(content, [])), [])
  assert.deepStrictEqual(commentReviewers(content, participants, new Set(['owner', 'u1'])), [])
  const forged = content + '\n{>>@Carol C: typed by the owner<<}'
  assert.deepStrictEqual(commentReviewers(forged, participants, new Set(['owner', 'u1']), atomsFor(forged, [['dave', 'u4']])), [{ name: 'dave', login: 'dave', email: null }])
}

// checkpoints: the tag is the record, so the numbering and the gate are the
// only logic worth pinning.
{
  assert.deepStrictEqual(checkpointTags([]).next, 'specs/v1')
  assert.deepStrictEqual(
    checkpointTags(['refs/tags/specs/v1', 'refs/tags/specs/v2']).next, 'specs/v3')
  // gaps are never refilled: highest + 1, so a deleted tag's number stays dead
  assert.strictEqual(checkpointTags(['refs/tags/specs/v1', 'refs/tags/specs/v4']).next, 'specs/v5')
  // the repo's own release tags share the namespace and must not be counted
  const mixed = checkpointTags([
    { ref: 'refs/tags/v9', object: { sha: 'x' } },
    { ref: 'refs/tags/specs/v2', object: { sha: 'deadbeef' } },
    { ref: 'refs/tags/specs/vnext' }
  ])
  assert.strictEqual(mixed.next, 'specs/v3')
  assert.deepStrictEqual(mixed.latest, { tag: 'specs/v2', n: 2, sha: 'deadbeef' })
  assert.strictEqual(checkpointTags(null).latest, null)
}

{
  // a corpus that is consistent: two live specs, one retired and stamped
  const specs = mapSpecs([
    mapNote('a', { area: 'networking', deps: '7', title: 'Route policy' }),
    mapNote('b', { area: 'networking', title: 'Static routes' }),
    mapNote('c', { area: 'storage', supersedes: '20', title: 'Snapshots v2' }),
    mapNote('old', { area: 'storage', title: 'Snapshots' })
  ])
  const state = new Map([
    ['a', { note_id: 'a', namespace: 'o/r', pr_number: 12, pr_state: 'merged', spec_path: 'specs/networking/012-route-policy.md' }],
    ['b', { note_id: 'b', namespace: 'o/r', pr_number: 7, pr_state: 'merged', spec_path: 'specs/networking/007-static-routes.md' }],
    ['c', { note_id: 'c', namespace: 'o/r', pr_number: 21, pr_state: 'merged', spec_path: 'specs/storage/021-snapshots-v2.md' }],
    ['old', { note_id: 'old', namespace: 'o/r', pr_number: 20, pr_state: 'merged', spec_path: 'specs/storage/020-snapshots.md', superseded_at: '2026-01-01T00:00:00Z' }]
  ])
  const nodes = specGraph(specs, state)
  const paths = new Set([...state.values()].map(s => s.spec_path).concat(['specs/README.md']))
  const banners = new Map([['specs/storage/020-snapshots.md', true]])
  const base = { ns: 'o/r', specsDir: 'specs', nodes, specs, state, paths, banners, committedMap: mermaidMap(nodes, 'o/r') }
  assert.deepStrictEqual(checkpointBlockers(base), [])

  const kinds = o => checkpointBlockers({ ...base, ...o }).map(b => b.kind)
  // the retired spec's file still reads live
  assert.deepStrictEqual(kinds({ banners: new Map() }), ['unstamped-supersede'])
  // a published spec's file left the tree
  const gone = new Set([...paths].filter(p => p !== 'specs/networking/007-static-routes.md'))
  assert.deepStrictEqual(kinds({ paths: gone }), ['missing-file'])
  // a file nothing claims, and the same tree with claims unknown
  const stray = new Set([...paths, 'specs/networking/099-hand-written.md'])
  assert.deepStrictEqual(kinds({ paths: stray }), ['orphan-file'])
  assert.deepStrictEqual(kinds({ paths: stray, orphans: false }), [])
  // the committed index no longer describes the graph
  assert.deepStrictEqual(kinds({ committedMap: '# stale\n' }), ['stale-map'])
  // at the repo apex there is no map and no numbering convention to enforce
  assert.deepStrictEqual(kinds({ specsDir: '', paths: stray, committedMap: null }), [])
  // the dir lands in a RegExp source, so a dot in it must not match any char
  assert.deepStrictEqual(checkpointBlockers({
    ...base,
    specsDir: 'do.cs',
    committedMap: null,
    paths: new Set(['doXcs/001-not-ours.md', 'do.cs/002-legacy/spec.md'])
  }).filter(b => b.kind === 'orphan-file').map(b => b.path), ['do.cs/002-legacy/spec.md'])
}

{
  // the two reference failures, which are what "reconciled" actually means
  const specs = mapSpecs([
    mapNote('a', { deps: '7', title: 'Route policy' }),
    mapNote('b', { title: 'Static routes' }),
    mapNote('c', { supersedes: '999', title: 'Orphan replacement' })
  ])
  const state = new Map([
    ['a', { note_id: 'a', namespace: 'o/r', pr_number: 12, pr_state: 'merged', spec_path: 'specs/012-a.md' }],
    ['b', { note_id: 'b', namespace: 'o/r', pr_number: 7, pr_state: 'merged', spec_path: 'specs/007-b.md', superseded_at: '2026-01-01T00:00:00Z' }],
    ['c', { note_id: 'c', namespace: 'o/r', pr_number: 21, pr_state: 'merged', spec_path: 'specs/021-c.md' }]
  ])
  const nodes = specGraph(specs, state)
  const out = checkpointBlockers({
    ns: 'o/r',
    specsDir: 'specs',
    nodes,
    specs,
    state,
    paths: new Set(['specs/012-a.md', 'specs/021-c.md']),
    banners: new Map([['specs/007-b.md', true]]),
    committedMap: mermaidMap(nodes, 'o/r')
  })
  // a still depends on b, which c retired; c supersedes a number nobody has
  assert.deepStrictEqual(out.map(b => [b.kind, b.n]).sort(),
    [['stale-dep', 12], ['unresolved-ref', 21]])
  // b's file is gone from the tree, but a retired spec is allowed to be deleted
  assert.ok(!out.some(b => b.kind === 'missing-file'))
}

{
  // the two ref forms the number-in-this-namespace tests do not reach: a note
  // shortid, and a number in another namespace
  const blockersFor = (dep, rows) => {
    const specs = mapSpecs([mapNote('a', { deps: dep, title: 'Route policy' })])
    const state = new Map([['a', { note_id: 'a', namespace: 'o/r', pr_number: 12 }], ...rows])
    return checkpointBlockers({
      ns: 'o/r',
      specsDir: '',
      nodes: specGraph(specs, state),
      specs,
      state,
      paths: new Set(),
      banners: new Map(),
      committedMap: null
    }).map(b => [b.kind, b.detail])
  }
  const ghost = { note_id: 'ghost', namespace: 'o/r', pr_number: 5 }
  const far = { note_id: 'x', namespace: 'other/repo', pr_number: 4 }
  const retired = { superseded_at: '2026-01-01T00:00:00Z' }

  // a shortid ref survives its note being deleted: the state row still points
  // at a spec file that merged
  assert.deepStrictEqual(blockersFor('ghost', [['ghost', ghost]]), [])
  assert.deepStrictEqual(blockersFor('ghost', []),
    [['unresolved-ref', 'depends-on ghost, which matches no spec']])

  // the ref index spans namespaces, so retirement over there is caught here
  assert.deepStrictEqual(blockersFor('other/repo#4', [['x', far]]), [])
  assert.deepStrictEqual(blockersFor('other/repo#4', [['x', { ...far, ...retired }]]),
    [['stale-dep', 'depends-on other/repo#4, which has been superseded']])
}

{
  // the tag message is the manifest: git show is the only place a checkpoint
  // says what was in it
  const specs = mapSpecs([mapNote('a', { title: 'Route  policy' }), mapNote('b', { title: 'Static routes' })])
  const nodes = specGraph(specs, new Map([
    ['a', { namespace: 'o/r', pr_number: 12 }],
    ['b', { namespace: 'o/r', pr_number: 7 }]
  ]))
  const msg = checkpointMessage('specs/v3', nodes, 'o/r',
    { findings: [{ a: 12, b: 7, why: 'both define retry policy' }] })
  assert.ok(msg.startsWith('checkpoint specs/v3\n\n2 specs\n'), msg)
  assert.ok(msg.includes('007 Static routes\n012 Route policy\n'), msg)
  assert.ok(!msg.includes('acknowledged'), 'discussion resolution is not copied into the checkpoint manifest')
  assert.strictEqual(checkpointMessage('specs/v1', nodes, 'o/r', null).includes('overlap'), false)

  // the changelog sits between the manifest and the findings, in the same
  // one-line-per-item shape, with the model paragraph attributed
  const changes = {
    from: 'specs/v2',
    truncated: false,
    added: [{ label: '014', title: 'Route  retries', pr: 14, revision: null, revisionPr: null }],
    revised: [{ label: '007', title: 'Static routes', pr: 7, revision: 2, revisionPr: 22 }],
    retired: [{ label: '005', title: 'Old routes', pr: 5, revision: null, revisionPr: null, replacement: { label: '014', title: 'Route retries' } }],
    implemented: [{ label: '009', title: 'Baz', pr: 9, revision: null, revisionPr: null }]
  }
  const withChanges = checkpointMessage('specs/v3', nodes, 'o/r', { findings: [{ a: 12, b: 7, why: 'w' }] }, changes, { bot: 'nit', summary: 'Retries replace static routes.' })
  assert.ok(withChanges.includes('012 Route policy\n\nsince specs/v2: 1 added, 1 revised, 1 retired, 1 implemented\n' +
    '  added 014 Route retries\n  revised 007 Static routes (rev 2, #22)\n  retired 005 Old routes, replaced by 014 Route retries\n  implemented 009 Baz\n\n' +
    'summary from nit, advisory:\nRetries replace static routes.\n'), withChanges)
  const quiet = { from: 'specs/v2', truncated: true, added: [], revised: [], retired: [], implemented: [] }
  assert.ok(checkpointMessage('specs/v3', nodes, 'o/r', null, quiet, null).endsWith('since specs/v2: no spec changes (file list truncated: added and revised omitted)\n'))
  // a top-level spec heads the manifest under its name
  const topNodes = specGraph(mapSpecs([mapNote('p', { kind: 'top-level', title: 'Philosophy' }), mapNote('b', { title: 'Static routes' })]),
    new Map([['p', { namespace: 'o/r', pr_number: 13 }], ['b', { namespace: 'o/r', pr_number: 7 }]]))
  assert.ok(checkpointMessage('specs/v1', topNodes, 'o/r', { findings: [{ a: 7, b: 'philosophy', why: 'contradicts P4' }] })
    .includes('2 specs\nphilosophy Philosophy\n007 Static routes\n'))
}

{
  // what changed since the last cut: added and revised from the file diff,
  // retired and implemented from the board's timestamps
  const cutAt = '2026-08-01T00:00:00Z'
  const before = '2026-07-01T00:00:00Z'
  const later = '2026-08-15T00:00:00Z'
  const specs = mapSpecs([
    mapNote('new', { title: 'Route retries', supersedes: '5' }),
    mapNote('rev', { title: 'Static routes' }),
    mapNote('old', { title: 'Old routes' }),
    mapNote('done', { title: 'Baz' }),
    mapNote('p', { kind: 'top-level', title: 'Philosophy' })
  ])
  const state = new Map([
    ['new', { note_id: 'new', namespace: 'o/r', pr_number: 14, spec_path: 'specs/014-route-retries.md' }],
    ['rev', { note_id: 'rev', namespace: 'o/r', pr_number: 7, spec_path: 'specs/007-static-routes.md', revision: 2, revision_pr: 22 }],
    ['old', { note_id: 'old', namespace: 'o/r', pr_number: 5, spec_path: 'specs/005-old-routes.md', superseded_at: later }],
    ['done', { note_id: 'done', namespace: 'o/r', pr_number: 9, spec_path: 'specs/009-baz.md', implemented_at: later }],
    ['gone', { note_id: 'gone', namespace: 'o/r', pr_number: 3, spec_path: 'specs/003-gone.md', implemented_at: later }],
    ['p', { note_id: 'p', namespace: 'o/r', pr_number: 13, spec_path: 'specs/philosophy.md' }],
    ['earlier', { note_id: 'earlier', namespace: 'o/r', pr_number: 2, spec_path: 'specs/002-earlier.md', implemented_at: before }],
    ['elsewhere', { note_id: 'elsewhere', namespace: 'other/repo', pr_number: 1, spec_path: 'specs/001-x.md', implemented_at: later }]
  ])
  const graph = specGraph(specs, state)
  const files = [
    { status: 'added', filename: 'specs/014-route-retries.md' },
    { status: 'added', filename: 'specs/philosophy.md' },
    { status: 'modified', filename: 'specs/007-static-routes.md' },
    { status: 'modified', filename: 'specs/005-old-routes.md' }, // the superseded banner stamp
    { status: 'modified', filename: 'specs/README.md' },
    { status: 'added', filename: 'specs/099-by-hand.md' } // no row: the orphan blocker's business
  ]
  const ch = checkpointChanges({ files, state, specs, graph, ns: 'o/r', cutAt, from: 'specs/v1' })
  assert.deepStrictEqual(ch.added.map(e => [e.label, e.title]), [['014', 'Route retries'], ['philosophy', 'Philosophy']])
  assert.deepStrictEqual(ch.revised.map(e => [e.label, e.revision, e.revisionPr]), [['007', 2, 22]])
  assert.deepStrictEqual(ch.retired.map(e => [e.label, e.replacement && e.replacement.label]), [['005', '014']])
  // a deleted note keeps its number and falls back to the file name; the
  // earlier window and the other namespace stay out
  assert.deepStrictEqual(ch.implemented.map(e => [e.label, e.title]), [['009', 'Baz'], ['003', '003-gone']])
  assert.strictEqual(ch.truncated, false)
  const capped = checkpointChanges({ files: new Array(300).fill(files[0]), state, specs, graph, ns: 'o/r', cutAt, from: 'specs/v1' })
  assert.deepStrictEqual([capped.truncated, capped.added, capped.retired.length], [true, [], 1])
  assert.strictEqual(checkpointChanges({ files: null, state, specs, graph, ns: 'o/r', cutAt, from: 'specs/v1' }).truncated, true)
  assert.strictEqual(ch.added[0].id, 'new') // the summary pass reads bodies by note id

  // the model paragraph is one line of plain text, braces gone so it can
  // never carry CriticMarkup into a note or a tag
  assert.strictEqual(parseSummary({ summary: '  a {b}\n c ' }), 'a b c')
  assert.strictEqual(parseSummary({ summary: 7 }), '')
  assert.strictEqual(parseSummary(null), '')
  assert.ok(/JSON only/.test(CHANGELOG_SYSTEM))
}

{
  // the admin page: a blocked namespace offers no cut, a clean one with
  // findings cannot be cut without acknowledging them
  const sess = { login: 'octocat' }
  const changes = {
    from: 'specs/v1',
    truncated: false,
    added: [{ label: '014', title: 'Route retries', pr: 14, revision: null, revisionPr: null }],
    revised: [],
    retired: [{ label: '005', title: 'Old routes', pr: 5, revision: null, revisionPr: null, replacement: { label: '014', title: 'Route retries' } }],
    implemented: []
  }
  const clean = { ns: 'o/r', count: 3, head: 'abcdef1234', next: 'specs/v2', latest: { tag: 'specs/v1' }, cutAt: '2026-08-01T00:00:00Z', changes, summary: { bot: 'nit', summary: 'Retries replace static routes.' }, blockers: [], orphans: true, overlap: { ran: true, bot: 'nit', findings: [{ threadId: '1', noteId: 'a' }], skipped: [] } }
  const cleanHtml = checkpointsPage(sess, [clean], 'o/r')
  // the changelog previews before the cut, the model paragraph attributed
  assert.ok(cleanHtml.includes('<h3>Since specs/v1</h3>'), cleanHtml)
  assert.ok(cleanHtml.includes('<li><b>retired</b> 005 Old routes, replaced by 014 Route retries</li>'), cleanHtml)
  assert.ok(cleanHtml.includes('Summary from <b>nit</b>, advisory: Retries replace static routes.'), cleanHtml)
  assert.ok(checkpointsPage(sess, [{ ...clean, summary: { bot: null, error: 'nit 500' } }], 'o/r').includes('Summary failed: nit 500. The checkpoint can still be cut.'))
  assert.ok(checkpointsPage(sess, [{ ...clean, changes: null }], 'o/r').includes('cut 2026-08-01'))
  assert.ok(!checkpointsPage(sess, [{ ...clean, changes: null }], 'o/r').includes('Since specs'))
  assert.ok(cleanHtml.includes('Cut specs/v2</button>'), cleanHtml)
  assert.ok(!cleanHtml.includes('disabled'), cleanHtml)
  assert.ok(!cleanHtml.includes('name="ack"'), cleanHtml)
  assert.ok(cleanHtml.includes('value="review-consistency"'), cleanHtml)
  assert.ok(cleanHtml.includes('cut 2026-08-01'), cleanHtml)
  assert.ok(!cleanHtml.includes('Consistency review incomplete'), cleanHtml)

  const blocked = { ...clean, blockers: [{ kind: 'stale-map', ns: 'o/r', path: 'specs/README.md', detail: 'the committed map no longer matches the graph' }], overlap: { bot: null, findings: [], skipped: [] } }
  const blockedHtml = checkpointsPage(sess, [blocked], 'o/r')
  assert.ok(blockedHtml.includes('value="cut" disabled'), blockedHtml)
  assert.ok(blockedHtml.includes('Open map refresh PR'), blockedHtml)
  assert.ok(!blockedHtml.includes('name="ack"'), blockedHtml)

  // the index never runs the overlap pass, so it never offers a cut
  const index = checkpointsPage(sess, [blocked], '')
  assert.ok(index.includes('1 to reconcile'), index)
  assert.ok(!index.includes('value="cut"'), index)

  // a namespace that could not be read says so instead of rendering half a form
  const broken = checkpointsPage(sess, [{ ns: 'o/r', error: 'Not Found' }], 'o/r')
  assert.ok(broken.includes('Could not read this project: Not Found'), broken)

  // the two silent cases read differently, or a corpus too small to compare
  // looks like a namespace nobody configured a bot for
  const silent = { ran: true, bot: null, findings: [], skipped: [] }
  assert.ok(checkpointsPage(sess, [{ ...clean, count: 1, overlap: silent }], 'o/r')
    .includes('Fewer than two approved specs'))
  assert.ok(checkpointsPage(sess, [{ ...clean, overlap: silent }], 'o/r')
    .includes('No review bot covers this project'))

  // what the budget left out is named whether or not the pass found anything
  const trimmed = { ran: true, bot: 'nit', findings: [], skipped: [31] }
  assert.ok(checkpointsPage(sess, [{ ...clean, overlap: trimmed }], 'o/r')
    .includes('Specs left out of the pass for size: 031.'))

  for (const findings of [[], clean.overlap.findings]) {
    const partial = checkpointsPage(sess, [{ ...clean, overlap: { ...clean.overlap, findings, rejected: 2, failed: 1 } }], 'o/r')
    assert.ok(partial.includes('Consistency review incomplete'), partial)
    assert.ok(partial.includes('2 candidates could not be verified'), partial)
    assert.ok(partial.includes('1 candidate could not be saved'), partial)
    assert.ok(partial.includes('Run Review consistency again before relying on this result'), partial)
    assert.ok(!partial.includes('No supported finding'), partial)
    assert.ok(!partial.includes('value="cut" disabled'), 'an incomplete advisory review is not a publication blocker')
    if (findings.length) assert.ok(partial.includes('1 finding recorded in Discussion'), partial)
  }

  // every value on this page is note-authored or model-authored, so none of it
  // may reach the markup unescaped
  const hostile = checkpointsPage(sess, [{
    ...clean,
    ns: 'o/<img src=x>',
    blockers: [{ kind: 'orphan-file', ns: 'o/r', path: 'specs/<script>.md', detail: 'a "quoted" & <tag>' }],
    overlap: { ran: true, bot: '<b>bot</b>', findings: [{ a: 12, b: 7, why: '</p><script>alert(1)</script>' }], skipped: [] },
    changes: { ...changes, added: [{ label: '014', title: '<script>x</script>', pr: 14 }] },
    summary: { bot: '<img src=x>', summary: '<script>y</script>' }
  }], 'o/r')
  assert.ok(!hostile.includes('<script>'), hostile)
  assert.ok(!hostile.includes('<img src=x>'), hostile)
  assert.ok(!hostile.includes('alert(1)'), 'checkpoint markup does not repeat model finding text')
  assert.ok(hostile.includes('a &quot;quoted&quot; &amp; &lt;tag&gt;'), hostile)
}

{
  const specs = mapSpecs([
    mapNote('a', { deps: '7', title: 'Route policy' }),
    mapNote('b', { title: 'Static routes' })
  ])
  const nodes = specGraph(specs, new Map([
    ['a', { namespace: 'o/r', pr_number: 12 }],
    ['b', { namespace: 'o/r', pr_number: 7 }]
  ]))
  const bodies = new Map([['a', 'A body.'], ['b', 'B body.']])
  const corpus = overlapCorpus(nodes, id => bodies.get(id))
  assert.deepStrictEqual(corpus.skipped, [])
  assert.strictEqual(corpus.text,
    '### spec 007: Static routes\narea: unfiled\n\nB body.\n\n### spec 012: Route policy\narea: unfiled\n\nA body.\n')
  // a spec whose body the board cannot produce still announces itself, so the
  // model is not silently told the corpus is smaller than it is
  assert.ok(overlapCorpus(nodes, () => null).text.includes('### spec 007: Static routes'))
  // the budget is bytes
  const tight = overlapCorpus(nodes, id => bodies.get(id), 40)
  assert.deepStrictEqual(tight.skipped, [12])
  assert.ok(tight.text.startsWith('### spec 007'), tight.text)
  // the first spec is admitted truncated rather than dropped: an empty corpus
  // would have the model report on nothing at all
  const tiny = overlapCorpus(nodes, id => bodies.get(id), 10)
  assert.deepStrictEqual([tiny.text, tiny.skipped], ['### spec 0', [12]])

  assert.equal(tiny.supplied[0].text, '', 'omitted source text cannot be cited')
  assert.deepStrictEqual(corpus.supplied.map(source => source.id), ['b', 'a'])

  // a top-level spec enters the corpus first under its pseudo-area, and a
  // finding against it comes back under its name rather than a number
  const withTop = specGraph(mapSpecs([mapNote('p', { kind: 'top-level', title: 'Philosophy' }), mapNote('b', { title: 'B' })]),
    new Map([['p', { namespace: 'o/r', pr_number: 13 }], ['b', { namespace: 'o/r', pr_number: 7 }]]))
  assert.ok(overlapCorpus(withTop, () => 'x').text.startsWith('### spec 013: Philosophy\narea: top-level\n'))
}

{
  // a review carries the namespace's approved top-level specs, as published:
  // not a draft one, not one from another namespace, not the spec itself
  const specs = mapSpecs([
    mapNote('p', { kind: 'top-level', title: 'Philosophy' }, 'P1 holds. {>>@bot: nit<<}{>>%%resolved%%<<}'),
    mapNote('d', { kind: 'top-level', status: 'draft', title: 'Draft rules' }, 'Not yet.'),
    mapNote('o', { kind: 'top-level', ns: 'other/repo', title: 'Elsewhere' }, 'Other.'),
    mapNote('f', { status: 'in-review', title: 'Feature' })
  ])
  const ctx = reviewContext(specs.find(s => s.id === 'f'), specs, new Map())
  assert.deepStrictEqual(reviewContext(specs.find(s => s.id === 'f'), null, null, reviewLookup(specs, new Map())), ctx,
    'the poller supplies a precomputed lookup without the state argument')
  assert.ok(ctx.text.includes('### spec p: Philosophy') && ctx.text.trimEnd().endsWith('# H\n\nP1 holds.'), ctx.text)
  assert.ok(!ctx.text.includes('nit') && !ctx.text.includes('Not yet') && !ctx.text.includes('Other.'), ctx.text)
  assert.deepStrictEqual(ctx.labels, ['p'])
  assert.strictEqual(reviewContext(specs.find(s => s.id === 'p'), specs, new Map()).text, '')
  assert.strictEqual(reviewContext(specs.find(s => s.id === 'f'), specs.map(s => s.id === 'p' ? { ...s, admitted: false } : s), new Map()).text, '', 'unadmitted authors cannot inject inherited model context')
  assert.strictEqual(reviewContext(specs.find(s => s.id === 'f'), specs, new Map([['p', { superseded_at: 'x' }]])).text, '')
  const replacement = mapSpecs([mapNote('new', { kind: 'top-level', status: 'in-review', supersedes: '9' }),
    mapNote('old', { kind: 'top-level', title: 'Replaced rules' }, 'Old rule text.')])
  assert.strictEqual(reviewContext(replacement[0], replacement, new Map([['old', { namespace: 'o/r', pr_number: 9 }]])).text, '',
    'a top-level replacement is not reviewed against its predecessor')
  for (const permission of ['private', 'limited', 'protected']) {
    assert.strictEqual(reviewContext(specs.find(s => s.id === 'f'), specs.map(s => s.id === 'p' ? { ...s, permission } : s), new Map()).text, '')
  }
}

{
  // a review also carries the approved specs it could contradict: the one it
  // declares, the one declaring it, then its area. Every excluded spec below
  // numbers ahead of the area peer, so the cap proves each exclusion.
  const rows = [
    mapNote('r', { status: 'in-review', area: 'networking', deps: '7, other/repo#3', supersedes: '9', title: 'Route policy' }, 'Retries are capped at 3.'),
    mapNote('dep', { area: 'networking', title: 'Static routes' }, 'Retry forever.'),
    mapNote('rev', { area: 'storage', deps: '12', title: 'Snapshots' }, 'Builds on route policy.'),
    mapNote('area', { area: 'networking', title: 'Neighbour cache' }, 'Shares the area.'),
    mapNote('old', { area: 'networking', title: 'Replaced' }, 'What route policy replaces.'),
    mapNote('draft', { status: 'draft', area: 'networking', title: 'Unapproved' }, 'Not approved.'),
    mapNote('gone', { area: 'networking', title: 'Retired' }, 'Superseded.'),
    mapNote('nopr', { area: 'networking', title: 'Unpublished' }, 'No number yet.'),
    mapNote('other', { ns: 'other/repo', area: 'networking', title: 'Elsewhere' }, 'Another project.')
  ]
  const specs = mapSpecs(rows)
  const state = new Map([
    ['r', { namespace: 'o/r', pr_number: 12 }],
    ['dep', { namespace: 'o/r', pr_number: 7 }],
    ['rev', { namespace: 'o/r', pr_number: 20 }],
    ['area', { namespace: 'o/r', pr_number: 25 }],
    ['old', { namespace: 'o/r', pr_number: 9 }],
    ['draft', { namespace: 'o/r', pr_number: 1 }],
    ['gone', { namespace: 'o/r', pr_number: 2, superseded_at: 'x' }],
    ['nopr', { namespace: 'o/r' }],
    ['other', { namespace: 'other/repo', pr_number: 3 }]
  ])
  const under = specs.find(s => s.id === 'r')
  const lookup = reviewLookup(specs, state)
  assert.deepStrictEqual(reviewPeers(under, lookup).map(p => p.id), ['dep', 'rev', 'area'])
  // the corpus a review may cite at all, independent of which spec is under it:
  // approved, public, numbered, not superseded. 'old' is here and excluded per
  // subject, because it is only the spec that r replaces.
  // ('other' belongs to another project: reviewPeers drops it per subject, not here)
  assert.deepStrictEqual([...lookup.peerById.keys()].sort(), ['area', 'dep', 'old', 'other', 'rev'])
  // a top-level spec rides in its own block and must not also be a peer
  const withTopLevel = mapSpecs([...rows, mapNote('top', { kind: 'top-level', title: 'Philosophy' }, 'P1 holds.')])
  const topState = new Map([...state, ['top', { namespace: 'o/r', pr_number: 40 }]])
  assert.ok(!reviewLookup(withTopLevel, topState).peerById.has('top'))
  // an approved spec under review is not its own peer, and its own area is
  const onDep = reviewPeers(specs.find(s => s.id === 'dep'), lookup)
  assert.deepStrictEqual(onDep.map(p => p.id), ['old', 'area'])
  // peers never cross the project boundary, even where the subject declares the
  // dependency explicitly (r names other/repo#3)
  assert.ok(specs.find(s => s.id === 'r').dependsOn.some(ref => ref.ns === 'other/repo'))
  assert.ok(!reviewPeers(under, lookup).some(p => p.id === 'other'))
  assert.deepStrictEqual(reviewPeers(specs.find(s => s.id === 'other'), lookup).map(p => p.id), [])
  const ctx = reviewContext(under, specs, state)
  assert.ok(ctx.text.includes('### spec 007: Static routes'), ctx.text)
  assert.ok(ctx.text.includes('Retry forever.') && ctx.text.includes('Shares the area.'))
  assert.ok(!ctx.text.includes('Retries are capped at 3.'), 'the spec under review is not its own peer')
  assert.deepStrictEqual(ctx.labels, ['7', '20', '25'])

  // inherited text and peers travel together, each in its own block
  const both = reviewContext(specs.find(s => s.id === 'r'), withTopLevel, topState)
  assert.ok(both.text.indexOf('P1 holds.') < both.text.indexOf('### spec 007'), 'top-level specs lead')
  assert.ok(both.key.includes('# H\n\nP1 holds.') && both.key.endsWith('\u000040,7,20,25'))
  assert.deepStrictEqual(both.ids, ['top', 'dep', 'rev', 'area'])

  // revising a peer must not re-review its neighbours, so its prose is read but
  // never hashed; a peer entering or leaving the set does change the key
  const edited = specs.map(s => s.id === 'dep' ? { ...s, content: s.content.replace('Retry forever.', 'Retry twice.') } : s)
  const after = reviewContext(under, edited, state)
  assert.ok(after.text.includes('Retry twice.') && after.text !== ctx.text)
  assert.strictEqual(after.key, ctx.key)
  const approved = mapSpecs(rows.map(r => r.shortid === 'draft'
    ? mapNote('draft', { area: 'networking', title: 'Unapproved' }, 'Not approved.') : r))
  const grown = reviewContext(approved.find(s => s.id === 'r'), approved, state)
  assert.deepStrictEqual(grown.labels, ['7', '20', '1'])
  assert.notStrictEqual(grown.key, ctx.key)

  // the budget cuts by bytes, and a peer it left out is not a label to cite.
  // a peer too large to fit whole is dropped rather than sent in half, so the
  // two that fit go in its place and its number is never citable
  const bulky = specs.map(s => s.id === 'dep' ? { ...s, content: s.content + '\n' + 'x'.repeat(7000) } : s)
  const cut = reviewContext(under, bulky, state)
  assert.deepStrictEqual(cut.labels, ['20', '25'])
  assert.ok(!cut.text.includes('### spec 007'), 'a peer that cannot fit whole is not sent at all')
  // top-level specs are inherited by everything: at the budget they take it all
  const heavy = mapSpecs([...rows, mapNote('top', { kind: 'top-level', title: 'Philosophy' }, 'P1. ' + 'y'.repeat(13000))])
  assert.deepStrictEqual(reviewContext(heavy.find(s => s.id === 'r'), heavy, state).labels, ['top'])
}

{
  // A shared finding needs both exact quotes and a supplied source label.
  const labels = ['7', '20']
  const finding = cited => ({ quote: 'Retries are capped at 3.', severity: 'issue', comment: 'caps retries at 3', conflictsWith: cited, conflictQuote: 'Retry forever.' })
  const plain = { quote: 'x', severity: 'nit', comment: 'unstated assumption' }
  const out = splitFindings([plain, finding('7'), { ...finding('007'), comment: 'a second report' }], labels)
  assert.deepStrictEqual(out.notes, [plain])
  // Repeated reports about the same quoted pair collapse.
  assert.deepStrictEqual(out.conflicts.map(c => c.n), [7])
  assert.strictEqual(out.conflicts[0].why, 'issue: caps retries at 3')
  assert.strictEqual(out.conflicts[0].quote, 'Retries are capped at 3.')
  assert.deepStrictEqual(splitFindings([finding('#020')], labels).conflicts.map(c => c.n), [20])
  // Unsupplied citations need a valid local quote to remain an inline note.
  for (const uncitable of ['12', '{>>7<<}']) {
    const fell = splitFindings([finding(uncitable)], labels)
    assert.deepStrictEqual(fell.conflicts, [])
    assert.deepStrictEqual(fell.notes, [])
  }
  assert.deepStrictEqual(splitFindings([finding('7')], []).notes, [])
  assert.deepStrictEqual(splitFindings([finding('')], labels).notes, [finding('')])
  assert.deepStrictEqual(splitFindings([plain]).notes, [plain])
  assert.deepStrictEqual(splitFindings(null), { notes: [], conflicts: [] })
  // a malformed element must not reach injectComments, which dereferences it
  assert.deepStrictEqual(splitFindings([null, plain], labels).notes, [plain])
  const malformed = { ...finding('spec 007'), conflictQuote: '' }
  const supplied = 'Retries are capped at 3. Other requirements follow.'
  assert.deepStrictEqual(splitFindings([malformed], labels, supplied), { notes: [malformed], conflicts: [] })
  assert.deepStrictEqual(splitFindings([malformed], labels, supplied + supplied), { notes: [], conflicts: [] })
  const many = Array.from({ length: 20 }, (_, i) => ({ ...finding('7'), quote: `Requirement ${i}` }))
  const capped = splitFindings([plain, ...many], labels)
  assert.strictEqual(capped.notes.length, 1)
  assert.strictEqual(capped.conflicts.length, 9)
}

{
  // the fields the api must not carry are on the spec object itself, so the
  // fixture has to actually populate them or the exclusion proves nothing
  const row = mapNote('a', { area: 'networking', deps: '7, other/repo#3', supersedes: '4', title: 'Route policy' })
  row.alias = 'route-policy'
  row.id = 'b70af942-7f34-4117-af02-649c57ff91ec'
  row.owner_email = 'octocat@private.example'
  row.owner_profile = JSON.stringify({ provider: 'github', username: 'octocat', displayName: 'Octo Cat' })
  const [spec] = specsFromRows([row]).map(x => applyRoles(x, { areas: ['networking'], approvers: ['octocat'] }))
  const state = new Map([['a', { note_id: 'a', namespace: 'o/r', pr_number: 12, pr_state: 'merged', spec_path: 'specs/networking/012-route-policy.md' }]])

  const out = specSummary(spec, state)
  assert.deepStrictEqual(Object.keys(out).sort(), [
    'abstract', 'alias', 'area', 'author', 'changed', 'comments', 'dependsOn', 'id',
    'implementers', 'kind', 'milestone', 'namespace', 'openDiscussions', 'pr', 'prState', 'relationIssues', 'specPath', 'status', 'suggestions', 'superseded',
    'supersedes', 'tags', 'title', 'url', 'urlId'
  ])
  assert.strictEqual(out.milestone, null)
  assert.deepStrictEqual(out.implementers, [])
  const planning = { milestone: { id: '1', title: '<Milestone>', state: 'open', dueDate: '2026-10-01', secret: 'hidden' },
    implementers: [{ id: 'user', login: 'alice', name: 'Alice', email: 'private@example.test' }] }
  const planned = specSummary({ ...spec, ...planning }, state)
  assert.ok(!JSON.stringify(planned).includes('private@example.test'))
  assert.ok(!JSON.stringify(planned).includes('hidden'))
  const board = render(buildBoard([{ ...spec, ...planning }], state), '', 'o/r', { milestones: [planning.milestone], implementers: planning.implementers })
  assert.ok(board.includes('>Implementation plan</a>'))
  assert.ok(board.includes('Implementation: @alice'))
  assert.ok(board.includes('&lt;Milestone&gt;'))
  assert.ok(board.includes('aria-label="Filter by implementer"'))
  assert.ok(board.includes('aria-label="Filter by milestone"'))
  assert.strictEqual(out.kind, 'feature')
  assert.strictEqual(spec.authorEmail, 'octocat@private.example')
  assert.ok(spec.roles && spec.content, 'fixture must carry the fields we exclude')
  for (const leaked of ['content', 'authorEmail', 'roles', 'approvers', 'ownerId', 'ownerToken', 'permission']) {
    assert.ok(!(leaked in out), leaked)
  }
  // a key-set assertion alone would not catch the email arriving under a key
  // that belongs here, so the values of the identity fields are pinned too
  assert.strictEqual(out.author, 'octocat')
  assert.ok(!JSON.stringify(out).includes('private.example'), JSON.stringify(out))
  assert.strictEqual(out.status, 'approved')
  assert.strictEqual(out.area, 'networking')
  assert.strictEqual(out.specPath, 'specs/networking/012-route-policy.md')
  assert.strictEqual(out.urlId, 'twr5Qn80QRevAmScV_-R7A')
  assert.strictEqual(out.abstract, 'Abstract line.')
  // the board hides a retired spec; the api marks it instead
  assert.strictEqual(out.superseded, false)
  assert.strictEqual(specSummary(spec, new Map([['a', { superseded_at: '2026-01-01T00:00:00Z' }]])).superseded, true)
  // refs are the declared ones, which is all a draft ever has
  assert.deepStrictEqual(out.dependsOn, ['o/r#7', 'other/repo#3'])
  assert.strictEqual(out.supersedes, 'o/r#4')

  // implemented_at overlays the note's own tag, the way the board does it
  assert.strictEqual(specSummary(spec, new Map([['a', { implemented_at: new Date().toISOString() }]])).status, 'implemented')
}

{
  // the list filters and orders stably
  const specs = mapSpecs([
    mapNote('a', { title: 'Route policy' }),
    mapNote('b', { status: 'draft', title: 'Static routes' }),
    mapNote('c', { ns: 'other/repo', title: 'Snapshots' })
  ])
  const state = new Map([
    ['a', { namespace: 'o/r', pr_number: 12 }],
    ['c', { namespace: 'other/repo', pr_number: 3 }]
  ])
  const all = specList(specs, state)
  // namespace, then number with the unnumbered last
  assert.deepStrictEqual(all.map(r => [r.namespace, r.pr]), [['o/r', 12], ['o/r', null], ['other/repo', 3]])
  assert.deepStrictEqual(specList(specs, state, { ns: 'other/repo' }).map(r => r.title), ['Snapshots'])
  assert.deepStrictEqual(specList(specs, state, { status: 'draft' }).map(r => r.title), ['Static routes'])
  assert.deepStrictEqual(specList(specs, state, { status: 'nonsense' }), [])
  // a draft carries the abstract setSnapshot computed for it, which the graph
  // would never have given it: specGraph only has approved and implemented specs
  const [draft] = mapSpecs([mapNote('d', { status: 'draft', title: 'D' })])
  draft.abstract = 'Draft abstract.'
  assert.strictEqual(specList([draft], new Map())[0].abstract, 'Draft abstract.')
  assert.deepStrictEqual(specGraph([draft], new Map()), [])
}

{
  // publicSpecs is the only gate, and it runs before the projection: these are
  // the three hedgedoc refuses anonymously, and locked is not one of them
  const rows = ['private', 'limited', 'protected', 'locked', 'editable', null].map((p, i) => {
    const r = mapNote(`n${i}`, { title: p || 'default' })
    r.permission = p
    return r
  })
  const specs = mapSpecs(rows)
  assert.strictEqual(specs.length, 6)
  assert.deepStrictEqual(publicSpecs(specs).map(s => s.title), ['locked', 'editable', 'default'])
}

{
  // the live note is never in HedgeDoc's revision list, so the board puts it
  // there itself: `current` leads and needs no round trip to fetch
  const spec = { changed: '2026-09-04T10:00:00.000Z', content: 'body' }
  const list = revisionList(spec, [
    { time: 1757000000000, length: 900 },
    { time: 1757900000000, length: 1000 }
  ])
  assert.deepStrictEqual(list[0], { time: 'current', at: '2026-09-04T10:00:00.000Z', length: 4 })
  // newest first, and `at` is readable without the caller doing epoch maths
  assert.deepStrictEqual(list.slice(1).map(r => [r.time, r.at, r.length]), [
    [1757900000000, '2025-09-15T01:33:20.000Z', 1000],
    [1757000000000, '2025-09-04T15:33:20.000Z', 900]
  ])
  // an editor that answers with nothing usable still yields a usable series
  assert.deepStrictEqual(revisionList(spec, []).map(r => r.time), ['current'])
  assert.deepStrictEqual(revisionList(spec, null).map(r => r.time), ['current'])
  // null, '' and [] all coerce to 0 and would otherwise emit a 1970 entry
  assert.deepStrictEqual(
    revisionList(spec, [{ length: 1 }, { time: 'x' }, { time: null }, { time: '' }, { time: [] }, { time: -1 }])
      .map(r => r.time), ['current'])
}

{
  // the rate-limit key must be the address a proxy we trust actually observed,
  // never one the caller wrote
  const req = (xff, peer = '10.0.0.1') => ({
    socket: { remoteAddress: peer },
    headers: xff == null ? {} : { 'x-forwarded-for': xff }
  })

  // no proxy: the header is ignored entirely
  assert.strictEqual(clientIp(req('1.2.3.4'), 0), '10.0.0.1')

  // one proxy, honest caller: the router appended the caller's address
  assert.strictEqual(clientIp(req('203.0.113.9'), 1), '203.0.113.9')

  // one proxy, caller forges two hops. The router appends what it saw, so the
  // forged values sit further from the server and are never selected.
  assert.strictEqual(clientIp(req('9.9.9.9, 8.8.8.8, 203.0.113.9'), 1), '203.0.113.9')

  // two proxies: the caller is one further along
  assert.strictEqual(clientIp(req('203.0.113.9, 172.16.0.1'), 2), '203.0.113.9')
  assert.strictEqual(clientIp(req('9.9.9.9, 203.0.113.9, 172.16.0.1'), 2), '203.0.113.9')

  // a caller who strips the header cannot reach past the proxies' own addresses
  assert.strictEqual(clientIp(req(null), 1), '10.0.0.1')
  assert.strictEqual(clientIp(req('203.0.113.9'), 3), '203.0.113.9')

  // the spoof the old first-hop read allowed: one bucket per forged value
  const forged = ['a', 'b', 'c'].map(v => clientIp(req(`${v}, 203.0.113.9`), 1))
  assert.deepStrictEqual(forged, ['203.0.113.9', '203.0.113.9', '203.0.113.9'])

  assert.strictEqual(clientIp({ socket: {}, headers: {} }, 1), 'unknown')
  assert.strictEqual(clientIp(req('  , 203.0.113.9 ,  '), 1), '203.0.113.9')

  // requests one client is refused must not drain the bucket every client shares
  for (let i = 0; i < 30; i++) rateLimited(req(null, '192.0.2.1'), ':isolation', 4)
  assert.strictEqual(rateLimited(req(null, '192.0.2.2'), ':isolation', 4), false)
}

{
  // paging walks the whole corpus exactly once, and the cursor survives the
  // corpus changing underneath it
  const row = (namespace, pr, title) => ({ namespace, pr, title })
  const rows = [
    row('o/r', 7, 'B'), row('o/r', 12, 'A'), row('o/r', null, 'Y'),
    row('o/r', null, 'Z'), row('other/repo', 3, 'C')
  ]
  const walk = (all, limit) => {
    const seen = []
    let cursor = null
    for (let i = 0; i < 20; i++) {
      const p = specPage(all, limit, cursor)
      seen.push(...p.specs.map(r => r.title))
      if (!p.next) return seen
      cursor = JSON.parse(Buffer.from(p.next, 'base64url').toString())
      cursor = { namespace: cursor[0], pr: cursor[1], title: cursor[2], id: cursor[3] }
    }
    throw new Error('did not terminate')
  }
  assert.deepStrictEqual(walk(rows, 2), ['B', 'A', 'Y', 'Z', 'C'])
  assert.deepStrictEqual(walk(rows, 1), ['B', 'A', 'Y', 'Z', 'C'])
  assert.deepStrictEqual(walk(rows, 99), ['B', 'A', 'Y', 'Z', 'C'])
  // a full page that exactly empties the list still reports the end
  assert.strictEqual(specPage(rows, 5, null).next, null)
  assert.strictEqual(specPage([], 10, null).next, null)
  assert.deepStrictEqual(specPage([], 10, null).specs, [])

  // an index would skip 'Y' here; a sort-key cursor does not
  const afterA = { namespace: 'o/r', pr: 12, title: 'A' }
  const grown = [row('o/r', 1, 'New'), ...rows]
  assert.deepStrictEqual(specPage(grown, 2, afterA).specs.map(r => r.title), ['Y', 'Z'])
  // and the row the cursor names disappearing does not strand the pull
  const shrunk = rows.filter(r => r.title !== 'A')
  assert.deepStrictEqual(specPage(shrunk, 9, afterA).specs.map(r => r.title), ['Y', 'Z', 'C'])

  // unnumbered specs sort last within a namespace and never compare NaN
  assert.deepStrictEqual(specPage(rows, 9, null).specs.map(r => [r.namespace, r.pr]),
    [['o/r', 7], ['o/r', 12], ['o/r', null], ['o/r', null], ['other/repo', 3]])
  assert.strictEqual(encodeCursor(row('o/r', null, 'Z')), Buffer.from('["o/r",null,"Z",""]').toString('base64url'))
  const duplicates = ['a', 'b', 'c'].map(id => ({ ...row('o/r', null, 'Untitled spec'), id }))
  assert.deepStrictEqual(walk(duplicates, 1), ['Untitled spec', 'Untitled spec', 'Untitled spec'])
}

// End-to-end of the supersede PR path: drive the real openSpecPr against a
// mocked GitHub API and assert it opens the replacement PR with a Supersedes
// line and stamps the "Superseded by" banner into the replaced spec.md.
;(async () => {
  {
    // the fan-out cap: results stay in input order and no more than GH_BATCH
    // run at once, while one slow item does not stall the slots behind it
    let live = 0
    let peak = 0
    const run = async n => {
      live++
      peak = Math.max(peak, live)
      await new Promise(r => setTimeout(r, n % 10 === 0 ? 40 : 1))
      live--
      return n * 2
    }
    assert.deepStrictEqual(await inBatches([], run), [])
    const started = Date.now()
    assert.deepStrictEqual(await inBatches([...Array(25).keys()], run),
      [...Array(25).keys()].map(n => n * 2))
    assert.ok(peak <= 10, `peak ${peak}`)
    // one slow item per GH_BATCH-sized span. Waves would serialise them into
    // three 40ms waits; a pool overlaps all three.
    assert.ok(Date.now() - started < 90, `took ${Date.now() - started}ms`)
  }

  const ok = obj => ({ ok: true, status: 200, headers: new Headers(), json: async () => obj, text: async () => JSON.stringify(obj) })
  const notFound = () => ({ ok: false, status: 404, headers: new Headers(), json: async () => ({}), text: async () => 'not found' })
  await require('./publication-remote-test').run()

  {
    const notifications = []
    global.fetch = async (url, opts) => {
      notifications.push({ url, method: opts.method, body: JSON.parse(opts.body) })
      return ok({})
    }
    const failing = { name: 'feedback-reviewer' }
    const first = await botFailed(failing, new Error('model unavailable'))
    assert.strictEqual(first.failures, 1)
    assert.strictEqual(first.retryTick, 2)
    const since = first.failingSince
    const second = await botFailed(failing, new Error('still unavailable'))
    assert.strictEqual(second.failures, 2)
    assert.strictEqual(second.retryTick, 4)
    assert.strictEqual(second.failingSince, since)
    assert.strictEqual(second.lastError, 'still unavailable')
    assert.strictEqual(notifications.length, 1, 'one outage alert across feedback and ordinary review failures')
    assert.strictEqual(notifications[0].url, 'https://webhook.test')
    assert.strictEqual(notifications[0].method, 'POST')
    assert.deepStrictEqual(Object.keys(notifications[0].body), ['text', 'allowed_mentions'])
    assert.deepStrictEqual(notifications[0].body.allowed_mentions, { parse: [] })
    for (let n = 0; n < 5; n++) await botFailed(failing, new Error('still unavailable'))
    assert.strictEqual(second.retryTick, 60)
    assert.strictEqual(notifications.length, 1, 'continued failures do not send duplicate alerts')
  }

  {
    // the four api handlers, driven directly: the router resolves the spec, so
    // they take one and never reach for the snapshot
    // Modelled on http.ServerResponse in the one way that matters here: a
    // second writeHead throws, which is how a post-header throw escapes an
    // async handler and takes the process with it.
    const res = () => {
      const r = { status: 0, headers: {}, body: '', sent: false }
      r.writeHead = (st, h) => {
        if (r.sent) throw Object.assign(new Error('headers already sent'), { code: 'ERR_HTTP_HEADERS_SENT' })
        r.sent = true
        r.status = st
        Object.assign(r.headers, h || {})
        return r
      }
      r.end = b => { r.body = b === undefined ? '' : b; return r }
      return r
    }
    const spec = {
      id: 'shortid123',
      alias: 'pwn?x',
      urlId: 'u',
      title: 'Route policy',
      url: 'http://editor:3000/pwn?x',
      changed: '2026-09-04T10:00:00.000Z',
      content: '---\ntitle: T\n---\n# H\n\nBody {>>thread<<}.\n',
      statusIdx: 3,
      category: 'networking',
      namespace: 'o/r',
      tags: ['spec'],
      authorLogin: 'octocat',
      comments: 0,
      suggestions: 0,
      dependsOn: [],
      supersedes: null,
      abstract: 'Body.'
    }
    const state = new Map()
    const fetched = []
    const stub = impl => { global.fetch = async (url, opts) => { fetched.push(url); return impl(url, opts) } }
    const ok = obj => new Response(JSON.stringify(obj))

    // the alias holds `?`, which would move /revision into the query string.
    // The proxy must address the editor by shortid, which no request supplies.
    fetched.length = 0
    stub(() => ok({ content: 'past text' }))
    let r = res()
    await revisionGet(r, spec, '1757000000000')
    // built from the configured editor base and the shortid, never from
    // spec.url, which carries the alias
    assert.deepStrictEqual(fetched, ['http://localhost:3000/shortid123/revision/1757000000000'])
    assert.ok(!fetched[0].includes('pwn'), fetched[0])
    assert.ok(!fetched[0].includes('editor:3000'), fetched[0])
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.body, 'past text')

    // an editor answering 200 with something that is not json must not reach
    // the handler's catch after headers are sent: that killed the process
    fetched.length = 0
    stub(() => new Response('<invalid'))
    r = res()
    await revisionGet(r, spec, '1757000000001')
    assert.strictEqual(r.status, 502, 'must not have written 200 before parsing')
    assert.deepStrictEqual(JSON.parse(r.body), { error: 'editor unreachable' })

    // the editor refusing a note, or having no revision at that time, is this
    // api's 404 rather than its 502
    stub(() => ({ ok: false, status: 403, headers: new Headers(), json: async () => ({}) }))
    r = res()
    await revisionGet(r, spec, '1757000000002')
    assert.strictEqual(r.status, 404)
    assert.deepStrictEqual(JSON.parse(r.body), { error: 'unknown spec' })

    // an editor that is down
    stub(() => { throw new Error('ECONNREFUSED') })
    r = res()
    await revisionGet(r, spec, '1757000000003')
    assert.strictEqual(r.status, 502)

    // A vote can change the saved header before the board's next poll.
    fetched.length = 0
    r = res()
    const saved = spec.content.replace('title: T', 'title: T\napproved-by: [alice]')
    await revisionGet(r, spec, 'current', async id => {
      assert.strictEqual(id, spec.id)
      return { content: saved }
    })
    assert.deepStrictEqual(fetched, [])
    assert.strictEqual(r.body, saved)
    assert.match(r.headers['Content-Type'], /^text\/markdown/)
    r = res()
    await revisionGet(r, spec, 'current', async () => null)
    assert.strictEqual(r.status, 404)

    // the series still answers when the editor does not
    stub(() => { throw new Error('down') })
    r = res()
    await revisionsGet(r, spec)
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual(JSON.parse(r.body).revisions.map(x => x.time), ['current'])

    stub(() => ok({ revision: [{ time: 1757000000000, length: 9 }] }))
    r = res()
    await revisionsGet(r, spec)
    assert.deepStrictEqual(JSON.parse(r.body).revisions.map(x => x.time), ['current', 1757000000000])

    // one spec: json by default, markdown on request, published form in both
    r = res()
    specGet({ headers: {} }, r, spec, state)
    let doc = JSON.parse(r.body)
    assert.strictEqual(doc.body, '# H\n\nBody .\n')
    assert.strictEqual(doc.title, 'Route policy')
    assert.ok(!('content' in doc), 'raw note must not ride along')

    r = res()
    specGet({ headers: { accept: 'text/markdown' } }, r, spec, state)
    assert.strictEqual(r.body, '# H\n\nBody .\n')
    assert.match(r.headers['Content-Type'], /^text\/markdown/)

    // the list envelope reports the snapshot it was handed, not a global
    r = res()
    specsGet(r, new URL('http://x/api/specs'), { at: 1757000000000, specs: [spec], state })
    doc = JSON.parse(r.body)
    assert.strictEqual(doc.at, '2025-09-04T15:33:20.000Z')
    assert.strictEqual(doc.stale, true)
    assert.deepStrictEqual(doc.specs.map(x => x.id), ['shortid123'])
    assert.strictEqual(r.headers['Cache-Control'], 'no-store')
    assert.strictEqual(r.headers['Access-Control-Allow-Origin'], '*')

    r = res()
    specsGet(r, new URL('http://x/api/specs?status=draft'), { at: Date.now(), specs: [spec], state })
    assert.deepStrictEqual(JSON.parse(r.body).specs, [])
    assert.strictEqual(JSON.parse(r.body).stale, false)

    const pathSnapshot = {
      at: Date.now(),
      specs: [
        { ...spec, id: 'earlier', title: 'Earlier' },
        { ...spec, id: 'target', title: 'Target' },
        { ...spec, id: 'prefix', title: 'Prefix' },
        { ...spec, id: 'foreign', namespace: 'other/repo', title: 'Foreign' },
        { ...spec, id: 'hidden', title: 'Hidden', permission: 'private' }
      ],
      state: new Map([
        ['earlier', { pr_number: 1, spec_path: 'core/001-earlier.md' }],
        ['target', { pr_number: 83, spec_path: 'core/201-lease.md' }],
        ['prefix', { pr_number: 84, spec_path: 'core/201-lease-extra.md' }],
        ['foreign', { pr_number: 83, spec_path: 'core/201-lease.md' }],
        ['hidden', { pr_number: 85, spec_path: 'core/201-lease.md' }]
      ])
    }
    pathSnapshot.specs = publicSpecs(pathSnapshot.specs)
    for (const path of ['core/201-lease', 'core/201-lease.md']) {
      r = res()
      specsGet(r, new URL(`http://x/api/specs?ns=${spec.namespace}&path=${path}&limit=1`), pathSnapshot)
      doc = JSON.parse(r.body)
      assert.strictEqual(r.status, 200)
      assert.deepStrictEqual(doc.specs.map(x => x.id), ['target'], 'path filtering precedes pagination and uses only the visible snapshot')
      assert.strictEqual(doc.next, null)
    }
    pathSnapshot.specs.push({ ...spec, id: 'duplicate', title: 'Duplicate' })
    pathSnapshot.state.set('duplicate', { pr_number: 86, spec_path: 'core/201-lease' })
    r = res()
    specsGet(r, new URL(`http://x/api/specs?ns=${spec.namespace}&path=core/201-lease&limit=2`), pathSnapshot)
    assert.deepStrictEqual(JSON.parse(r.body).specs.map(x => x.id), ['target', 'duplicate'], 'ambiguous path mappings remain visible')
    for (const query of [
      'path=core/201-lease', 'ns=owner&path=core/201-lease', 'ns=o/r/extra&path=core/201-lease',
      'ns=./r&path=core/201-lease', 'ns=o/..&path=core/201-lease', 'ns=o/r%0A&path=core/201-lease',
      'ns=o/r&path=', 'ns=o/r&path=../outside', 'ns=o/r&path=.', 'ns=o/r&path=core/..',
      'ns=o/r&path=core/201-lease%0A', `ns=${'o'.repeat(255)}/r&path=core/201-lease`, `ns=o/r&path=${'a'.repeat(4097)}`
    ]) {
      r = res()
      specsGet(r, new URL(`http://x/api/specs?${query}`), pathSnapshot)
      assert.strictEqual(r.status, 400, query)
    }
    r = res()
    specsGet(r, new URL(`http://x/api/specs?ns=${spec.namespace}&path=Core/201-lease`), pathSnapshot)
    assert.deepStrictEqual(JSON.parse(r.body).specs, [], 'path matching remains case-sensitive')

    const suffixSnapshot = {
      at: Date.now(),
      specs: ['short', 'long', 'dot', 'root-dot'].map(id => ({ ...spec, id, title: id })),
      state: new Map([
        ['short', { pr_number: 1, spec_path: 'core/lease.md' }],
        ['long', { pr_number: 2, spec_path: 'core/lease.md.md' }],
        ['dot', { pr_number: 3, spec_path: 'core/.md.md' }],
        ['root-dot', { pr_number: 4, spec_path: '.md.md' }]
      ])
    }
    for (const [path, ids] of [
      ['core/lease', ['short']], ['core/lease.md', ['short', 'long']],
      ['core/lease.md.md', ['long']], ['core/.md', ['dot']], ['.md', ['root-dot']]
    ]) {
      r = res()
      specsGet(r, new URL(`http://x/api/specs?ns=${spec.namespace}&path=${path}&limit=2`), suffixSnapshot)
      doc = JSON.parse(r.body)
      assert.strictEqual(r.status, 200, path)
      assert.deepStrictEqual(doc.specs.map(x => x.id), ids, path)
      assert.strictEqual(doc.next, null, path)
    }
    r = res()
    specsGet(r, new URL(`http://x/api/specs?ns=${spec.namespace}&path=core/lease.md&limit=1`), suffixSnapshot)
    assert.ok(JSON.parse(r.body).next, 'a matching filename must not hide a second canonical interpretation')
    r = res()
    specsGet(r, new URL(`http://x/api/specs?ns=${spec.namespace}&path=core/lease.md`), {
      ...suffixSnapshot, specs: suffixSnapshot.specs.filter(s => s.id === 'long')
    })
    assert.deepStrictEqual(JSON.parse(r.body).specs.map(x => x.id), ['long'], 'a sole canonical path ending in .md resolves')

    // paging over the handler: two specs, one at a time, and `next` closes
    const two = { at: Date.now(), specs: [spec, { ...spec, id: 'other', title: 'Zulu' }], state }
    r = res()
    specsGet(r, new URL('http://x/api/specs?limit=1'), two)
    doc = JSON.parse(r.body)
    assert.deepStrictEqual(doc.specs.map(x => x.title), ['Route policy'])
    assert.ok(doc.next, 'a short page must offer a cursor')

    r = res()
    specsGet(r, new URL(`http://x/api/specs?limit=1&cursor=${encodeURIComponent(doc.next)}`), two)
    doc = JSON.parse(r.body)
    assert.deepStrictEqual(doc.specs.map(x => x.title), ['Zulu'])
    assert.strictEqual(doc.next, null)

    // a cursor the client did not get from us is a request error, not an
    // empty page that reads like the end of the corpus
    for (const bad of ['zzz', Buffer.from('{}').toString('base64url'), Buffer.from('[1,2,3]').toString('base64url')]) {
      r = res()
      specsGet(r, new URL(`http://x/api/specs?cursor=${encodeURIComponent(bad)}`), two)
      assert.strictEqual(r.status, 400, bad)
      assert.deepStrictEqual(JSON.parse(r.body), { error: 'bad cursor' })
    }

    // limit is clamped, not trusted: a caller cannot ask for the whole corpus
    // in one response, and neither can a caller who asks for nothing sensible
    const many = {
      at: Date.now(),
      state,
      specs: Array.from({ length: 600 }, (_, i) =>
        ({ ...spec, id: `s${i}`, title: `Spec ${String(i).padStart(4, '0')}` }))
    }
    for (const q of ['limit=99999', 'limit=notanumber', 'limit=-1', 'limit=0', '']) {
      r = res()
      specsGet(r, new URL(`http://x/api/specs?${q}`), many)
      doc = JSON.parse(r.body)
      assert.strictEqual(doc.specs.length, 500, q)
      assert.ok(doc.next, q)
    }
    // and a caller asking for less than the cap gets what they asked for
    r = res()
    specsGet(r, new URL('http://x/api/specs?limit=3'), many)
    assert.strictEqual(JSON.parse(r.body).specs.length, 3)
  }

  {
    const { roadmapCheckpoint } = require('./server')
    const originalFetch = global.fetch
    const calls = []
    try {
      global.fetch = async url => {
        calls.push(url)
        return new Response(JSON.stringify({ object: url.includes('/git/ref/')
          ? { type: 'tag', sha: 'b'.repeat(40) } : { type: 'commit', sha: 'a'.repeat(40) } }), { status: 200 })
      }
      assert.deepStrictEqual(await roadmapCheckpoint('o/r', 'specs/v1'), { commit: 'a'.repeat(40) })
      assert.deepStrictEqual(calls, ['https://api.github.com/repos/o/r/git/ref/tags/specs/v1', 'https://api.github.com/repos/o/r/git/tags/' + 'b'.repeat(40)])
      global.fetch = async () => new Response('{}', { status: 404 })
      await assert.rejects(roadmapCheckpoint('o/r', 'specs/v2'), e => e.status === 400)
      global.fetch = async () => new Response(JSON.stringify({ object: { type: 'commit', sha: 'a'.repeat(40) } }), { status: 200 })
      await assert.rejects(roadmapCheckpoint('o/r', 'specs/v2'), /annotated/)
      global.fetch = async () => { throw new Error('offline') }
      await assert.rejects(roadmapCheckpoint('o/r', 'specs/v2'), e => e.status === 503)
    } finally { global.fetch = originalFetch }
  }
  {
    const fs = require('fs')
    const path = require('path')
    const Module = require('module')
    const { Readable } = require('stream')
    const file = path.join(__dirname, 'server.js')
    const fixture = new Module(file + '.checkpoint-bot-test', module)
    fixture.filename = file
    fixture.paths = Module._nodeModulePaths(__dirname)
    const realRequire = fixture.require.bind(fixture)
    fixture.require = id => id === './moderation'
      ? { ...realRequire(id), assertAutomationContext: async () => {} } : realRequire(id)
    const previousAdmins = process.env.BOARD_ADMIN_IDS
    process.env.BOARD_ADMIN_IDS = '42'
    try {
      fixture._compile(fs.readFileSync(file, 'utf8') + `
        snapshot = { specs: [], state: new Map(), graph: [], at: Date.now() };
        serviceTokenFor = async () => 'fixture-token';
        gh = async (_, path) => path.includes('/git/ref/') ? { object: { sha: 'head' } } : { default_branch: 'main' };
        ghOrNull = async path => path.includes('/git/trees/') ? { tree: [] } : [];
        nsSpecsDir = async () => '';
        visibleSnapshot = async () => snapshot;
        pool.query = async sql => {
          if (!sql.includes('array_agg(n.note_id')) throw new Error('Unexpected checkpoint query');
          return { rows: [] };
        };
        reviewCurrentSource = async id => ({ id, namespace: 'o/r' });
        listBotsForForm = async () => [];
        const cacheBots = new Map([['my-bot', { name: 'my-bot', url: 'https://m.test', model: 'm1',
          namespaces: ['o/r'], enabled: true, api_key: null, prompt: null, response_format: 'json_schema',
          reasoning_effort: null, endpoint_mode: 'base', temperature: 0.2, token_limit_parameter: 'max_tokens' }]]);
        loadBots = async () => [...cacheBots.values()].filter(bot => bot.enabled && bot.url)
          .map(bot => ({ ...bot, namespaces: [...bot.namespaces] }));
        withTx = async fn => fn({ query: async (sql, values) => {
          if (sql.startsWith('INSERT INTO spec_board_bots')) {
            cacheBots.set(values[0], { name: values[0], url: values[1], api_key: values[2], model: values[3],
              prompt: values[4], namespaces: values[5].split(',').filter(Boolean), enabled: values[6],
              response_format: values[8], reasoning_effort: values[9], endpoint_mode: values[10],
              temperature: values[11], token_limit_parameter: values[12] });
            return { rows: [{ has_key: values[2] !== null }], rowCount: 1 };
          }
          if (sql.startsWith('DELETE FROM spec_board_bots')) cacheBots.delete(values[0]);
          else if (!sql.startsWith('INSERT INTO spec_board_governance_events')) throw new Error('Unexpected fixture query');
          return { rows: [], rowCount: 1 };
        } });
        const originalFindOverlap = findOverlap, originalSummarizeChanges = summarizeChanges;
        Object.assign(module.exports, { checkpointState, botsPost, csrfToken,
          setBot: changes => { cacheBots.set('my-bot', { ...cacheBots.get('my-bot'), ...changes }); },
          setModels: (overlap, summary) => { findOverlap = overlap; summarizeChanges = summary; },
          originalFindOverlap, originalSummarizeChanges,
          setModelCall: call => { callBotJson = call; } });
      `, file)
    } finally {
      if (previousAdmins === undefined) delete process.env.BOARD_ADMIN_IDS
      else process.env.BOARD_ADMIN_IDS = previousAdmins
    }
    const f = fixture.exports
    const who = { purpose: 'board-session', provider: 'github', subject: '42', login: 'admin',
      authenticatedAt: Date.now(), exp: Date.now() + 60000 }
    const post = async (action, fields = {}) => {
      const req = Readable.from([new URLSearchParams({ ...goodForm, action, ...fields, csrf: f.csrfToken(who) }).toString()])
      req.headers = { cookie: 'sb_session=' + f.signToken(who) }
      const res = { writeHead (status) { this.status = status; return this }, end (body) { this.body = body } }
      await f.botsPost(req, res)
      assert.strictEqual(res.status, fields.model === '' ? 400 : 302)
      return res
    }
    const invalid = await post('save', { model: '', endpoint_mode: 'full', url: 'https://m.test/custom/',
      temperature: '0', token_limit_parameter: 'max_completion_tokens', api_key: 'unreturned-secret' })
    assert.match(invalid.body, /name="url" value="https:\/\/m\.test\/custom\/"/)
    assert.match(invalid.body, /value="full" selected/)
    assert.match(invalid.body, /name="temperature"[^>]*value="0"/)
    assert.match(invalid.body, /value="max_completion_tokens" selected/)
    assert.ok(!invalid.body.includes('unreturned-secret'))
    const checkpoint = () => f.checkpointState('o/r', { review: true })
    const readCheckpoint = () => f.checkpointState('o/r')
    const overlap = { bot: 'my-bot', findings: [], skipped: [] }
    let summaryCalls = 0
    f.setModels(async () => overlap, async () => {
      summaryCalls++
      if (summaryCalls === 1) throw new Error('old settings failed')
      return { bot: 'my-bot', summary: 'Current settings.' }
    })
    assert.strictEqual((await readCheckpoint()).summary, null)
    assert.strictEqual(summaryCalls, 0, 'reading a checkpoint never requests a model review')
    assert.strictEqual((await checkpoint()).summary.error, 'old settings failed')
    assert.strictEqual((await readCheckpoint()).summary.error, 'old settings failed')
    assert.strictEqual(summaryCalls, 1, 'page reads preserve the last failed review without rerunning it')
    assert.strictEqual((await checkpoint()).summary.summary, 'Current settings.', 'an explicit review retries a previous failure')
    await post('save')
    assert.strictEqual((await readCheckpoint()).summary, null, 'saving a bot clears a cached result without requesting a review')
    assert.strictEqual((await checkpoint()).summary.summary, 'Current settings.', 'saving a bot clears a cached failure')
    await post('delete')
    assert.strictEqual((await readCheckpoint()).summary, null, 'deleting a bot clears checkpoint summaries too')
    assert.strictEqual(summaryCalls, 3, 'configuration edits and page reads never run models')
    await post('save')
    const beforeExternalEdit = { ...overlap, skipped: ['before external edit'] }
    f.setModels(async () => beforeExternalEdit, async () => { throw new Error('before an external edit') })
    assert.strictEqual((await checkpoint()).summary.error, 'before an external edit')
    f.setBot({ temperature: null })
    f.setModels(async () => overlap, async () => ({ bot: 'my-bot', summary: 'External settings.' }))
    const invalidated = await readCheckpoint()
    assert.strictEqual(invalidated.summary, null, 'external database changes invalidate cached failures on reads')
    assert.strictEqual(invalidated.overlap, null, 'external database changes invalidate cached findings on reads')
    const externallyUpdated = await checkpoint()
    assert.strictEqual(externallyUpdated.summary.summary, 'External settings.', 'database changes invalidate cached failures on other replicas')
    assert.deepStrictEqual(externallyUpdated.overlap, { ...overlap, ran: true }, 'database changes invalidate cached overlap findings on other replicas')
    for (const [phase, external] of [['overlap', false], ['summary', false], ['overlap', true], ['summary', true]]) {
      await post('save')
      let release, started
      const ready = new Promise(resolve => { started = resolve })
      const waiting = new Promise(resolve => { release = resolve })
      const staleOverlap = { ...overlap, skipped: ['stale ' + phase] }
      f.setModels(async () => { if (phase === 'overlap') { started(); await waiting } return staleOverlap },
        async () => { if (phase === 'summary') { started(); await waiting } return { bot: 'my-bot', summary: 'Obsolete.' } })
      const stale = checkpoint()
      await ready
      if (external) f.setBot({ api_key: 'changed-' + phase })
      else await post('save', { temperature: '' })
      let replacementSummaryCalls = 0
      f.setModels(async () => overlap, async () => {
        replacementSummaryCalls++
        return { bot: 'my-bot', summary: 'Replacement.' }
      })
      release()
      await assert.rejects(stale, /configuration changed/i, `discard an in-flight ${phase} after a bot edit`)
      assert.strictEqual(replacementSummaryCalls, 0, 'a stale overlap must not run the replacement summary')
      const replacement = await checkpoint()
      assert.deepStrictEqual(replacement.overlap, { ...overlap, ran: true }, 'a stale request must not repopulate the overlap cache')
      assert.strictEqual(replacement.summary.summary, 'Replacement.')
      assert.strictEqual(replacementSummaryCalls, 1)
    }

    await post('save')
    const specs = ['first', 'second'].map(id => ({ id, title: id, namespace: 'o/r', content: id + ' spec',
      permission: 'editable', admitted: true }))
    const nodes = specs.map((spec, i) => ({ id: spec.id, title: spec.title, ns: 'o/r', n: i + 1 }))
    const changes = { from: 'v1', added: [{ id: 'first', label: '1', title: 'first' }], revised: [], retired: [], implemented: [] }
    const modelCalls = []
    f.setModelCall(async (bot, _system, _user, name) => {
      modelCalls.push({ name, temperature: bot.temperature })
      return name === 'overlap' ? { overlaps: [] } : { summary: bot.temperature === 0.2 ? 'Captured settings.' : 'Intermediate settings.' }
    })
    let overlapBot, summaryBot
    f.setModels(async (ns, _nodes, _specs, bot) => {
      overlapBot = bot
      f.setBot({ temperature: null })
      try { return await f.originalFindOverlap(ns, nodes, specs, bot) }
      finally { f.setBot({ temperature: 0.2 }) }
    }, async (ns, _changes, _nodes, _specs, bot) => {
      summaryBot = bot
      f.setBot({ temperature: null })
      try { return await f.originalSummarizeChanges(ns, changes, nodes, specs, bot) }
      finally { f.setBot({ temperature: 0.2 }) }
    })
    const captured = await checkpoint()
    assert.strictEqual(captured.summary.summary, 'Captured settings.', 'an A-to-B-to-A edit must not cache a B response under A')
    assert.deepStrictEqual(modelCalls, [{ name: 'overlap', temperature: 0.2 }, { name: 'changelog', temperature: 0.2 }])
    assert.strictEqual(overlapBot, summaryBot, 'both producers use the same captured bot')
    assert.strictEqual(overlapBot.temperature, 0.2)
    modelCalls.length = 0
    assert.deepStrictEqual(await f.originalFindOverlap('o/r', nodes, specs, null), { findings: [], bot: null, skipped: [] })
    assert.strictEqual(await f.originalSummarizeChanges('o/r', changes, nodes, specs, null), null)
    assert.deepStrictEqual(modelCalls, [], 'an explicitly absent bot must not be replaced by a later database row')

    for (const phase of ['overlap', 'summary']) {
      await post('save')
      let release, started
      const ready = new Promise(resolve => { started = resolve })
      const waiting = new Promise(resolve => { release = resolve })
      f.setModels(async () => { if (phase === 'overlap') { started(); await waiting } return overlap },
        async () => { if (phase === 'summary') { started(); await waiting } return { bot: 'my-bot', summary: 'Unchanged settings.' } })
      const current = checkpoint()
      await ready
      await post('save', { name: 'unrelated-bot', 'ns:o/r': '' })
      release()
      const result = await current
      assert.deepStrictEqual(result.overlap, { ...overlap, ran: true })
      assert.strictEqual(result.summary.summary, 'Unchanged settings.', 'editing an unrelated bot cannot interrupt this checkpoint')
    }
  }
  console.log('ok')
})().catch(e => { console.error(e); process.exit(1) })

{
  const { basicPage } = require('./server')
  const nav = basicPage('T', '', { page: 'board', who: { login: 'x' }, counts: { board: 2, feedback: 3 } })
  assert.ok(nav.includes('<a class="pill" href="/?chips=review" aria-label="2 specs waiting for your approval" title="2 specs are waiting for your approval">2</a>'))
  assert.ok(!basicPage('T', '', { page: 'board', who: { login: 'x' }, counts: {} }).includes('class="pill"'))
  assert.ok(!basicPage('T', '', { page: 'board' }).includes('class="pill"'))
}

// safeNext is the only guard between /login?next= and an arbitrary redirect
// target. It is module-private, so the guard is read out of the source and run
// on its own.
{
  const src = require('fs').readFileSync(require('path').join(__dirname, 'server.js'), 'utf8')
  const from = src.indexOf('const NEXT_PATH')
  const to = src.indexOf('\n}\n', src.indexOf('function safeNext', from))
  assert.ok(from > 0 && to > from, 'safeNext moved: update this extraction')
  const safeNext = require('vm').runInNewContext(src.slice(from, to + 2) + '\nsafeNext')
  for (const path of ['/', '/map', '/roadmap', '/bots', '/checkpoints', '/settings', '/privacy', '/unsub', '/changes/ab-1']) {
    assert.strictEqual(safeNext(path), path)
  }
  assert.strictEqual(safeNext('/map?ns=o%2Fr'), '/map?ns=o%2Fr') // the query survives
  assert.strictEqual(safeNext('/specs/source123/unlock'), '/specs/source123/unlock')
  assert.strictEqual(safeNext('/specs/source123/unlock/other'), '/settings')
  assert.strictEqual(safeNext('/unsub?t=abc'), '/unsub?t=abc') // the unsubscribe page needs its signed token back
  assert.strictEqual(safeNext('/map#frag'), '/map') // the fragment does not
  // anything that could leave the board falls back to the settings page
  for (const hostile of ['https://evil.test', '//evil.test', '/\\evil.test', '/\\/evil.test',
    'javascript:alert(1)', '/mapx', '/logout', '/changes/' + 'a'.repeat(129), '/map?\r\nX: y',
    '', null, undefined, 42]) {
    assert.strictEqual(safeNext(hostile), '/settings', String(hostile))
  }
  // both places a next value enters the round trip go through it
  assert.match(src, /startLogin\(req, res, safeNext\(/)
  assert.match(src, /redirect\(res, safeNext\(oauth\.next\)\)/)
}

// The sign-in control and the account menu exist only when OAuth is
// configured, which this process is not.
{
  const child = require('child_process').spawnSync(process.execPath, ['-e', `
    const assert = require('assert')
    const { basicPage, mapPage } = require('./server')
    assert.ok(basicPage('x', '', {}).includes('data-signin'))
    assert.ok(!basicPage('x', '', { who: { login: 'alice' } }).includes('data-signin'))
    const account = { provider: 'github', subject: '42', login: 'alice' }
    const library = mapPage([], '', new Map(), account)
    assert.ok(library.includes('src="https://avatars.githubusercontent.com/u/42?s=48"'), library)
    assert.ok(library.includes('aria-label="Account and settings for @alice"'), library)
    for (const who of [null, { ...account, provider: 'other' }, { ...account, subject: 'missing' }]) {
      assert.ok(!basicPage('x', '', { who }).includes('avatars.githubusercontent.com/u/'))
    }
    assert.ok(library.includes('<span class="account-name">@alice</span>'), library)
    assert.ok(!library.includes('data-signin'), library)
    assert.ok(mapPage([], '', new Map()).includes('data-signin'))
  `], {
    cwd: __dirname,
    env: { ...process.env, BOARD_OAUTH_CLIENT_ID: 'id', BOARD_OAUTH_CLIENT_SECRET: 'secret', SPEC_BOARD_BASE_URL: 'https://board.test' },
    timeout: 20000,
    encoding: 'utf8'
  })
  assert.ok(!child.error, String(child.error))
  assert.strictEqual(child.status, 0, child.stderr)
}


{
  const { placeProposals, retagInReview } = require('./server')
  const note = '---\ntags: [spec, approved]\n---\n# Recovery\n\nRecover state after a restart.\n\n```\nRecover state after a restart.\n```\n'
  const proposals = [
    { id: '1', quote: 'Recover state after a restart.', amendment: 'Recover the journal before accepting writes.', rationale: 'Ordering was {unspecified}.', anchor: 'Recovery', job: { repo: 'o/app', number: 9 } },
    { id: '2', quote: 'Recover state after a restart.', amendment: 'Second claim on the same sentence.', rationale: 'Dup.', anchor: 'Recovery', job: { repo: 'o/app', number: 9 } },
    { id: '3', quote: 'Wording the note lost.', amendment: 'Replacement.', rationale: 'Gone.', anchor: 'Recovery', job: { repo: 'o/app', number: 10 } }
  ]
  const edits = []
  const placed = placeProposals(note, proposals, 'reviewer', edits)
  assert.deepStrictEqual(placed.placed, ['1'])
  assert.deepStrictEqual(placed.commented, ['2', '3'])
  assert.ok(placed.content.includes('# Recovery\n\n{~~Recover state after a restart.~>Recover the journal before accepting writes.~~}{>>@reviewer: Ordering was unspecified. (from o/app#9)<<}\n'))
  assert.ok(placed.content.includes('```\nRecover state after a restart.\n```'), 'fenced text is never a suggestion anchor')
  assert.ok(placed.content.includes('{>>@reviewer: [no anchor] Proposed for "Recovery": Replacement. Gone. (from o/app#10)<<}'))
  assert.strictEqual(countSuggestions(placed.content), 1)
  assert.strictEqual(edits.length, 3)
  const again = placeProposals(placed.content, proposals, 'reviewer')
  assert.strictEqual(again.changed, false, 'a replayed placement writes nothing')
  assert.deepStrictEqual(again.placed, ['1'])
  const retagged = retagInReview(placed.content)
  assert.ok(retagged.startsWith('---\ntags: [spec, in-review]\n---\n'))
  assert.strictEqual(retagInReview('---\ntags: [spec, draft]\n---\nbody'), '---\ntags: [spec, draft]\n---\nbody')
  assert.strictEqual(retagInReview('---\ntitle: approved things\n---\nbody'), '---\ntitle: approved things\n---\nbody', 'only the tags line is touched')
  assert.strictEqual(retagInReview('no frontmatter'), 'no frontmatter')
}

{
  const { appendReply, botEdit, placeProposals } = require('./server')
  const hash = 'a'.repeat(64)
  const note = '---\ntags: [spec, in-review]\n---\n# T\n\nThe daemon starts first.{>>@alice: why first?<<}\n\nOther text.\n'
  const [thread] = threadAnchors(note)
  const edits = []
  const replied = appendReply(note, thread.id, 'local', 'ordering of the socket', edits)
  assert.ok(replied.includes('{>>@alice: why first?<<}{>>@local: ordering of the socket<<}\n'))
  assert.strictEqual(threadAnchors(replied).length, 1, 'a reply joins the thread')
  assert.deepStrictEqual(edits, [[note.indexOf('\n\nOther'), '{>>@local: ordering of the socket<<}'.length]])
  assert.strictEqual(appendReply(note, 'comment-00000000', 'local', 'x'), null)

  assert.ok(botEdit('comments', { comments: [{ text: 'x' }] }, 'local').error, 'expectedHash is required')
  assert.ok(botEdit('comments', { expectedHash: hash, comments: [] }, 'local').error)
  assert.ok(botEdit('comments', { expectedHash: hash, comments: [{ text: 'x'.repeat(501) }] }, 'local').error)
  assert.ok(botEdit('suggestions', { expectedHash: hash, suggestions: [{ quote: 'a', replacement: 'b' }] }, 'local').error, 'a suggestion needs a rationale')
  assert.ok(botEdit('replies', { expectedHash: hash, text: 'x' }, 'local').error)
  assert.ok(botEdit('delete', { expectedHash: hash }, 'local').error)

  const commented = botEdit('comments', { expectedHash: hash, comments: [{ quote: 'Other text.', text: 'which {daemon}?' }] }, 'local').build(note, [])
  assert.ok(commented.content.includes('Other text.{>>@local: which daemon?<<}'))
  assert.strictEqual(botEdit('comments', { expectedHash: hash, comments: [{ quote: 'Other text.', text: 'which {daemon}?' }] }, 'local').build(commented.content, []).content, commented.content, 'a repeated comment writes nothing')

  const retagged = []
  const suggested = botEdit('suggestions', { expectedHash: hash, suggestions: [{ quote: 'Other text.', replacement: 'Better text.', rationale: 'clearer' }, { quote: 'gone', replacement: 'y', rationale: 'z' }] }, 'local',
    (content, e) => { retagged.push(e.length); return content }).build(note, [])
  assert.ok(suggested.content.includes('{~~Other text.~>Better text.~~}{>>@local: clearer<<}'), 'no source ref, no "(from ...)" suffix')
  assert.strictEqual(suggested.placed, 1)
  assert.strictEqual(suggested.unanchored, 1)
  assert.strictEqual(retagged.length, 1)

  const missing = botEdit('replies', { expectedHash: hash, thread: 'comment-00000000', text: 'x' }, 'local').build(note, [])
  assert.strictEqual(missing.missing, true)
  assert.strictEqual(missing.content, note)
  assert.ok(placeProposals(note, [{ id: '1', quote: 'Other text.', amendment: 'x', rationale: 'r', job: { repo: 'o/a', number: 2 } }], 'b').content.includes('(from o/a#2)'))
}
