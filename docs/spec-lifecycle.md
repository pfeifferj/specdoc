# spec lifecycle

a note is a spec when its frontmatter tags include `spec` plus a status tag.
the most advanced status tag wins; no status tag means draft.

```yaml
---
title: Realtime presence cursors
tags: [spec, draft]
owner: octocat
namespace: owner/repo
---
```

`namespace:` is the key an author types; the board's pages call the thing it
names a project.

## creating a spec

select **New spec** on the board. choose **Feature spec** for one capability,
[**Top-level spec**](#top-level-specs) for shared constraints or
[**Code trait**](#code-traits) for a recurring code pattern. the editor sets
the `spec` and `draft` tags, fills in `owner` with your github login and uses
the selected project or the default for `namespace`.

## code traits

write one note per pattern using [ensured's trait format 2](https://github.com/ensured/traits/blob/86767a6c84390cf13b022fac14ca57af8fb5d6e9/plugins/traits/skills/index/SPEC.md).
set `title` to a short, stable lowercase filename without `.md`, separating
words with hyphens. the names `readme`, `spec` and `audit` are reserved.
describe what the code does in `description` and the activity that calls for
it in `when`. put each value in double quotes on its own line.

````markdown
---
title: escape-spec-titles
tags: [spec, draft]
owner: octocat
namespace: owner/repo
kind: trait
description: "the board escapes spec titles with esc before inserting them into html."
when: "displaying a spec title in a server-rendered page"
---

## Pattern

```html
<h1>${esc(spec.title)}</h1>
```
````

the body is optional. use only the parts that help, in order. start with
a short paragraph if needed. include `## Why` only when a person has
confirmed the reason. show a minimal excerpt from real code under
`## Pattern`. record permitted departures under `## Exceptions`.

optional `paths` globs help readers find examples. under `check`, provide
both `test` and `covers` to identify a test and what it checks. add
`existing: aligned` only once all earlier code follows the pattern.

leave out `depends-on` and `supersedes`. the usual review and quorum
apply to the body and trait fields. the board
opens a pr for `traits/escape-spec-titles.md` at the root of `owner/repo`,
regardless of `specs-dir`. the file keeps the trait fields and omits the
board fields. a yaml comment identifies the reviewed submission.

a person must merge the pr for the trait to take effect. traits have no
implementation stage and are never inherited as top-level rules. specdoc
leaves index generation and any changes in other repos to the project.

## statuses

| status | meaning | how it's reached |
|---|---|---|
| `draft` | being written | default for any spec note |
| `ready-for-review` | author considers it reviewable | "mark ready for review" in the editor navbar, or edit the tag |
| `in-review` | review underway | A ready spec moves here while it has an open inline comment or Discussion thread. Select **Start review** to keep it here after the last thread closes. |
| `approved` | approval quorum met; publication checks still apply | the approval that meets quorum sets the tag |
| `implemented` | implementing commit merged | an `implements` commit is detected; the card leaves the board |

cards in the review columns get a stale marker after `STALE_DAYS` (default
14) without changes.

![board lanes with project chips, approval counts, pr links, and a stale marker](board.png)

## review

reviewers work inside the note with criticmarkup; the toolbar covers all of
it, nobody needs to learn the syntax:

![editor with suggestion markup in the pane and margin comment bubbles in the preview](editor.png)

- comments: `{>>@name: text<<}`, shown as margin bubbles and inline pills.
  adjacent comments form a thread; the reply box appends to it.
  opened cards can overlap the editor in split view, keeping their reply and
  resolve controls reachable.
- the comment and suggestion tools refuse positions in the yaml header,
  including before its opening `---`; place reviews in the body below it.
  an editor upgrade also repairs existing specs with comments before the
  opening delimiter, moving those comments below the header with their
  attribution intact.
  the board also recognizes these specs before the stored note is repaired;
  their open comments still block publication.
- suggestions: insert, delete, and replace spans with accept/reject buttons.
  a pending one blocks publication because the pr uses its accepted wording.
  accept or reject the edit before publishing; removing the markup clears the
  gate. highlights are not edits and never block.
- resolving a thread means accepting or deleting its markup, or the bubble's
  resolve button. unresolved threads show on the card and block publication.
  resolved ones stay in the note and read back through "show resolved" in the
  toc menu; reopening one means deleting its `{>>%%resolved%%<<}` marker in
  the editor pane.
- each thread has a deep link: the bubble's copy-link button yields
  `<note-url>#comment-<hash>`, which on load scrolls to and highlights that
  thread. the hash is derived from the first message's author and text, so a
  link survives edits elsewhere in the note but breaks if that message's text
  changes. bot review notifications link straight to the thread the bot added.

the editor's **Discussion** panel holds conversations about the whole spec outside
its markdown. signed-in github users can start threads on editable specs and
reply to open threads. once a spec is locked or approved, only its owner,
project approvers and board admins can add or reopen threads. those accounts
can also resolve threads on that spec. a thread starter can resolve their own thread and,
while the spec remains editable, reopen it if they were the one who resolved it.
an open general discussion blocks publication. reviewers can record approvals
while discussions remain open; resolve them before publishing.

![discussion with a resolved thread and approval activity](editor-discussion.png)

approvers from the project's `.specs/roles.yml` get an approvals dropdown
in the navbar: the full roster with each approver's state. approve shows
while the spec is `ready-for-review` or `in-review`. **Approve** resolves the
open inline comment threads in the version the reviewer saw and records approval
of the resulting text. the messages and replies remain under **Show resolved**.
if someone edits the note before the editor can save the resolutions, review the
new version and approve again. suggested edits still need **Accept** or **Reject**,
and general discussions have their own **Resolve discussion** action.
once the board confirms, the editor adds the name to the note's
`approved-by` list. the roster reads the board's record, so a name typed into the list
by hand shows as pending and is not counted until its owner approves from the
navbar. retract works the same way in reverse.

a [review bot](configuration.md#settings-page-and-review-bots) reads the
project's approved [top-level specs](#top-level-specs) alongside the spec it
reviews and flags a contradiction by principle id. it also reads up to three
approved specs the spec under review depends on, that depend on it, or that
share its area, and flags a statement that cannot hold at the same time as one
of them. supported cross-spec findings become one shared thread in both specs'
**Discussion** panels. each cites exact passages and frozen source text. resolving
it once resolves it on both specs; repeated model findings do not reopen it.
resolving or reopening a shared thread requires permission on both specs;
owning one spec alone is not enough.
an unresolved thread blocks publication of either spec. a contradiction inside
one spec remains an inline review comment.

admins can also run **Review consistency** from **Account → Review bots**.
it compares all active specs in the selected project, including drafts and
implemented specs, and puts supported findings in the same shared discussions.
draft requirements remain proposals; the review does not approve them.

a changed source is marked beside its saved evidence. if either source becomes
unavailable, the thread's content is hidden on both specs and its publication
block remains. a board admin can use **Administrator recovery** to resolve that
block without viewing the unavailable content.

declaring a relation does not suppress a conflict finding. read the cited text
to decide whether the change is intentional and whether the replacement leaves
any requirements uncovered.

A malformed, commented-out, self-referencing or repeated relation, or a
`supersedes` in another project, appears on the board card and in
`/api/specs` under `relationIssues`. The board also flags a `depends-on`
entry when it can trace that prerequisite through another listed
prerequisite. Remove the inherited entry before publication. [Dependency examples](#the-map)

Relation errors block publication until corrected. Blank template fields,
lists, comma-separated references and numbers are valid. When frontmatter
exceeds 8 KiB or fails to parse as YAML, the board cannot read the `spec`
tag and the note drops off the board.

## what changed

open **History** in the editor to browse saved revisions. select a revision to
see its source markdown and the changes since the preceding revision.

![saved revisions and a diff in the editor](editor-history.png)

for a comparison tied to an approval, status change or publication, use the
board's `/changes/<note>` page. it shows word changes and changes to requirement
ids. the snapshots retain trait fields, omit board fields and resolve inline
review markup. the page's `from` and `to` parameters accept a snapshot id,
`approval:<login>`, `status:<phase>`, `published:rN` or `current`.

in **Discussion**, **Generate summary** creates a short explanation
from the current text, confirmed publication baseline and discussion. a reason
appears only when it is recorded in those sources. the summary refreshes when
you request it; changing the text or discussion makes the cached version stale.

generated summaries can miss or misread a change. check the diff and discussion
before acting on one. they do not approve a spec or resolve a thread.

discussion and summary permissions use cached project policy. new access can
take up to five minutes to appear. approval and publication reload the policy
before accepting a decision.

closing an inline thread that was open when a reviewer approved keeps their
vote. adding a reply or a new thread requires fresh approval, even if you close
it afterward. status tags and general discussion resolutions also keep the vote.

approval covers the spec text and review markup, title, owner, project, area,
kind, relations, visibility and the settings in the project's `roles.yml`
apart from `feedback-bot`. switching that bot preserves the vote. changes to
the reviewed text, approver roster, quorum or publication routing require
fresh approval. the card and editor roster show whose approval is stale.
the board notifies each affected reviewer once per changed version with a
link to their diff. this notice does not reopen review. reviewers can approve
from the navbar when the spec is **Ready for review** or **In review**.

a spec that leaves `approved` or `implemented` for an earlier status (by hand,
or because a bot suggestion or feedback proposal landed) loses the approvals
from that round on the next poll, so it needs quorum again before it
publishes. the snapshot taken when it was approved stays as the diff baseline.

## what approval triggers

once the `approved` tag is set, quorum is met, and no inline or general thread
or suggestion remains open,
the board starts this work on its next poll:

- locks the note once per approval round. Everyone can read it and only the
  owner can edit it. If the owner or an [organization member](#unlocking-a-spec)
  unlocks it, the board leaves it unlocked for the rest of that round.
  Automatic locking and unlocking wait until everyone closes the editor.
- opens the pr with its own service token. a feature goes to
  `<specs-dir>/NNN-slug.md` or `<specs-dir>/<area>/NNN-slug.md` when filed
  under an area. a top-level spec goes to `<specs-dir>/<slug>.md` and a
  [code trait](#code-traits) to `traits/<slug>.md`. the board resolves
  criticmarkup and removes board fields from the published text.
- the pr number becomes the spec's reference number.

if the approved text or project policy changes before that pr merges, the new
candidate needs fresh approval. specdoc then closes the verified pending pr
and opens a replacement, keeping both submissions in its history. if the old
pr merges during that handoff, its number remains the spec's identity and the
new text follows the revision process below.

the spec commit carries gerrit-style trailers, so `git log` records the
review in the target repo:

```
spec: add 013 New approach

Spec-Id: rBk2DfsJR52onFFi8X5u-A
Spec-Submission: <submission id>
Spec-Candidate: <candidate hash>
Reviewed-on: https://<editor-host>/rBk2DfsJR52onFFi8X5u-A
Reviewed-by: Alice A <alice@example.org>
Reviewed-by: Bob B <bob@example.org>
Reviewed-by: Carol C <carol@example.org>
```

`Spec-Id` is the note's stable id, `Spec-Submission` and `Spec-Candidate` name
the authorized submission and its candidate, `Reviewed-on` links back to the
note, and `Reviewed-by` is emitted per approver who signed off, then per person
who commented on the note. a `Supersedes:` trailer is added when the spec
replaces another.

reviewer credits use the display name and commit-author email selected in
settings, falling back to the account's primary verified email. notification
delivery addresses are separate. github sign-in requests `user:email` and
saves verified addresses even when the public profile email is private.
publication waits if an author or credited reviewer has no email. older
accounts can refresh their address by signing in again through the editor
or board; the board reports the missing name and the sign-in link in its
publication error.

an approval is a record on the board, made when an approver presses the
navbar button. the editor signs the github identity, note, action and exact
saved-text hash (with the secret the two services share,
[configuration](configuration.md)). the board checks the github account id
against `roles.yml` and records the snapshot only if the saved text still
matches. an edit during the request asks the reviewer to retry. nothing in the
note itself counts: `approved-by` is written by the editor after the board has
answered, and a name put there by any other means is shown as pending and never
earns quorum or a trailer.

just before opening the pr, the board locks the note, rechecks quorum, threads,
relations, admission and visibility, and records an immutable submission of the
exact text. an edit or retraction after that cannot change what the pr carries.

a commenter is credited on the same evidence: at least one `{>>@name: ...<<}`
signature carrying their display name was written by their own session,
replies and resolved threads included. the spec author is never their own reviewer,
and a guest or a review bot has no account to credit.

an `approved` tag without quorum, with open threads, or with pending
suggestions gets the pr withheld (logged by the poller, and the card says
which). so does a missing or invalid `roles.yml`, a note that is not public, an
owner not listed in `roles.yml`, an invalid relation, or moderation (a hidden
note or a suspended owner). the tag alone never publishes.

## unlocking a spec

If your repository [allows organization members to unlock specs](configuration.md#unlocking-specs),
sign in to the board with GitHub and choose **Unlock spec** from the card menu.
The action applies only to public specs the board locked on approval. Locks
set by the owner stay in place.

Confirm only if **everyone signed in to the editor** should be able to edit
the spec, including people outside your organization. Guests can still only
read it. Have everyone close the spec in all editor tabs before you confirm.
The board requires a sign-in within the last hour and checks your organization
membership when you open the confirmation page and again when you confirm.

Unlocking changes the permission from `locked` to `editable`. It preserves the
owner, text, status tags and approvals. To change the reviewed text, follow the
usual [revision process](#revising-a-merged-spec).

## implemented

the spec completes when a commit referencing it merges to the default branch
of one of the project's implementation repos:

```
feat: presence cursors

Spec: core/201-presence-cursors
Implements: owner/spec-repo#12
```

generate the pair with `specdoc spec trailers core/201-presence-cursors
--namespace owner/spec-repo --complete`. the number comes from the spec's
original merged publication pr, independently of its filename. use
`--check-ref owner/spec-repo#12` to check an existing completion reference.
the command rejects ambiguous mappings and completion requests for top-level
specs and code traits.

a bare `#12` resolves against the repo being scanned, so qualify the reference
with the spec repository. the board marks
the spec implemented, sends a notification, and drops the card while keeping
its state. the board ignores completion references to top-level specs and
code traits. new messages should use the colon so git recognizes the line as a
trailer. readers retain the legacy `implements owner/spec-repo#12` syntax for
existing history. the grammar upgrade preserves scan progress and existing
implemented state; it does not force a rescan of old commit prose.

## revising a merged spec


Use **Request revision** in Discussion when a published spec needs a change.
A request is visible on the board and blocks another publication, but it does
not unlock the note or change the reviewed text. **Start discussion** is still
available for ordinary questions.

The owner chooses **Preview revision** from the request, edits the draft body
if needed, then submits the exact diff. If the text or request changes before
submission, refresh the comparison. Until submission, the draft is not the
spec. Submitting changed text starts a new review round. Projects that require
zero approvals can publish after the owner submits and the other publication
checks pass. The previous merge remains authoritative until the revision merges.

Choose **Dismiss without changes** to close a request that should not be
applied. Dismissal does not change the note or its approvals. If another request
remains open, the board still shows that a decision is needed.

For a correction that keeps the spec's identity, edit it in place. The owner
can make the edit or unlock the note. On configured projects, an organization
member can also [unlock the spec](#unlocking-a-spec). A board administrator
can use **Edit as administrator** in the locked spec's board menu.

- sign in within the last hour and give a reason for the correction.
- edit the source, preview the change and choose **Save admin edit**.
- the editor checks the original saved version and refuses stale or unsaved
  changes. connected idle editors receive the committed edit normally.

the same correction can be submitted with [`note admin-edit`](cli.md#admin-edits).
the cli displays the diff and requests board authorization for that exact
operation. ordinary `note update` does not override an owner lock.

the administrator must have a linked github account in the editor. the action
preserves the note's owner and permission and records the administrator,
reason and before/after hashes. the audit does not contain a copy of the spec.
admin editing does not renew approvals or publish the change. review the new
candidate through the normal revision process:

1. drop the `approved` tag back to `in-review` (the automatic bump only fires
   from `ready-for-review`, so an approved note stays put until the tag moves).
2. review and adapt as usual; the `approved-by` list and the threads work the
   same way.
3. approve again. quorum and open threads are re-checked from scratch.

the board then opens a revision pr against the same spec file, on a branch
identified by the revision and authorized submission, with the
commit `<prefix>update NNN Title` and fresh `Reviewed-by` trailers. the card
links it as `rev #<pr>` next to the original.

the tag round trip is required: an edit stops every approval counting, and
approving needs a review status. only a project with `approvals-required: 0`
skips it; there any edit with no open threads or suggestions publishes a
revision. projects can enable [automatic publication](onboarding.md#automatic-publication)
after their required checks pass; otherwise the repository's merge process applies.
when the board holds the previous published text (every publish since it
started keeping them), the revision pr opens with the requirement ids that
changed since it and a link to the board's diff of the two, so a reviewer
decides from the first line whether to open the file diff.

the original pr number stays the spec's number: `Implements:` and `supersedes`
refs keep pointing at it, and a title edit never re-paths the file. further
approved edits create a new submission; they do not overwrite the text that an
earlier submission authorized. the next edit after a revision merges or closes
starts the next revision. re-approving without
touching the content publishes nothing, and neither does editing the
`namespace` frontmatter, which stays pinned to the repo the spec published to.

when the board lacks a publication baseline, it recovers the published file
from the original or revision pr's merge commit. an unavailable or ambiguous
file leaves publication pending; the current note does not become the baseline.

## learning from implementation review

a project can select a feedback bot in its protected review configuration
([onboarding](onboarding.md)). when a linked implementation pr merges, the
board collects its review discussion and relevant final code changes and asks
the bot which lessons belong in the spec. the pr description must contain
`Implements: owner/spec-repo#12`; a bare `Implements: #12` refers to the
implementation repo itself. followup prs can reference an already implemented
spec. generated spec prs are excluded.

each amendment opens a thread in the spec's **Discussion** as soon as the
review finishes, even if someone has the note open. the board card links to
the discussion. the thread shows the current wording, proposed change and
reason, with a link to the source PR while its evidence is available.
reply there to discuss the change. resolve the thread when the decision is
settled. the open thread blocks publication and any checkpoint that includes
the spec.

On an approved or implemented spec, the amendment remains in Discussion
until the owner previews and submits a change. Suggestions already placed
inline can still be accepted or rejected there. On editable drafts, the board
can still place amendments inline after the note has been quiet and is closed.
Resolving the Discussion first cancels pending inline placement.

A code mistake that violates a clear requirement needs no amendment. A lesson
that applies across features can propose a change to an existing top-level
spec for future reviews.

under **settings → spec amendments from code review**, a project approver
or board admin can toggle **automatic spec amendment proposals** off for that
project. this pauses collection, generation and placement; suggestions
already in notes stay where they are. turning automation back on resumes the
rolling discovery window.

## superseding a spec

when a spec needs replacing rather than editing, start a replacement: any
card with a pr carries a `replace` link (`show implemented` reveals shipped
specs so those are replaceable too). it opens a new spec in the same
project with `supersedes` prefilled:

```yaml
supersedes: 12          # a spec number in this project
# supersedes: "#12"    # equivalent same-project reference
```

use a bare number or a quoted `"#12"`: yaml reads an unquoted leading `#` as a
comment, so `supersedes: #12` declares nothing, and the board reports it as a
relation error. `supersedes` must name a spec in the same project; an
`owner/repo#12` naming another project is also a relation error, and either
error blocks publication. the note id of a spec in another project publishes
but retires nothing.

the replacement is an ordinary spec and goes through its own review. the old
spec stays the implementation baseline until the replacement's pr merges, so
closing that pr changes nothing. when `supersedes` is a same-repo number and
the old spec's file exists, the pr also adds a "Superseded by" banner to that
file. after the merge, once the board has verified the merged file, path and pr
against its submission, the old spec leaves the board and the map; its record
is kept. retirement uses the relation in that submission, never the note's live
frontmatter.

an admin can reverse a retirement with a recorded reason
([spec change process](spec-change-process.md#when-a-replacement-takes-effect));
that submission never retires the spec again.

a spec left depending on one that has been superseded is not caught here; it
surfaces when a [checkpoint](spec-checkpoints.md) is cut.

## top-level specs

some documents are not features but constraints every feature inherits: a
design philosophy, a testing approach, naming conventions. frontmatter
`kind: top-level` marks one:

```yaml
---
title: Philosophy
tags: [spec, draft]
kind: top-level
owner: octocat
namespace: owner/repo
---
```

it goes through the same review and approval as a feature spec, with these
differences:

- no number and no area: it publishes at `<specs-dir>/<slug>.md`, the slug
  taken from the title (`Philosophy` becomes `philosophy.md`). the path is
  pinned when the pr opens, so a later title edit does not move the file.
- cited by name and by the ids it defines (`P4`), never by number. a feature
  spec does not need to declare `depends-on` a top-level spec: inheritance is
  implicit, and declaring it hides no contradiction finding.
- a spec that contradicts one of its principles has to say so in prose and
  argue the case. the review bot reads the project's approved top-level specs
  with every review and flags a contradiction by id; the checkpoint overlap
  pass does the same across the corpus. a top-level spec is never sent as a
  peer, so it is never in the corpus twice.
- its lifecycle ends at `approved`. changes ride the revision flow like any
  merged spec. retire a principle by saying so under its id rather than
  deleting it, so citations keep resolving.
- the map lists top-level specs first, in their own section.

## the map

`depends-on` lists only the spec's direct prerequisites. Suppose #12 needs #7.
A new spec that needs #12 lists only #12, since #12 already brings in #7.
If the new spec needs only #7, list only #7 even though #12 also uses it.

```yaml
depends-on: [12]              # spec number in this project
# depends-on: [owner/repo#12] # or in another project
```

List multiple specs when each supplies a separate prerequisite. Use a bare
number for a published spec in the same project, or the note ID for a spec
awaiting publication.

The map omits a link when another prerequisite already leads to the same
spec. It keeps the declared link when the path cannot be verified and marks
untracked targets as unknown.

from `depends-on`, `supersedes` and the area each spec declares, the board
derives a map of the approved and implemented specs. it appears in two places.

- the board's **Spec library** shows a relationship graph above the list.
  select a spec to see its dependencies, the specs that need it, and any
  verified replacement. follow a connected spec to explore its neighbors or
  copy the address to share that view. the list below groups specs by project
  and area, with top-level specs first.
- `README.md` in the project's specs dir, as a mermaid diagram plus a table.
  github renders it when anyone browses the directory. it lists only specs
  that have a number, since those are the ones with a file in the repo. a project
  that publishes at the repo apex gets no `README.md`: that file is the
  project's own, so `specs-dir: .` in `roles.yml` opts out.

with auto-merge configured, spec prs omit the shared `README.md` so independent
publications do not conflict over it. administrators update the repository map
with **Open map refresh PR** on the project's checkpoint page. the board's map
continues to update on each poll.

without auto-merge, feature and top-level prs refresh the repository map.
trait prs contain only the trait file. changes to traits and implementation
status appear in the next map refresh. the board leaves `traits/README.md`
to the trait index generator even if `specs-dir` is set to `traits`.

cutting a [checkpoint](spec-checkpoints.md) refuses on a stale copy, and offers
a pull request that regenerates it.

## the rendered view

hedgedoc hides frontmatter from the rendered half, so the editor renders a
header above the document: title, phase, spec number, owner, the `namespace`
and `area` values, and the `supersedes` / `depends-on` targets as links. the
frontmatter carries it until the board answers, which is what supplies the
number, the phase once an `implements` commit has moved it, and the area the
spec actually files under. a declared area the project does not route to is
struck through: that spec publishes with no area subdir.

references to other specs in the prose are linked too, in the two spellings the
board already parses:

```
see #12 for the routing model          a spec in this note's project
see team/specs#12 for the details      a spec in another one
```

a link goes to `<spec board>/spec/<owner>/<repo>/<n>`, which redirects to the
reviewable note when the board tracks that spec and to its pull request
otherwise. this needs `CMD_SPEC_BOARD_URL` set on the editor; without it
references stay plain text.

what is not linked: anything in code spans or fenced code, since a number in a
command is not a reference; anything inside a heading, because
heading ids are derived from their rendered html and linking there would move
every anchor; and `#12ab34` or `##12`, which are not references.

the published `/s/` view carries the prose links but no header: the server
strips the frontmatter before that page renders.

## notifications

with a webhook configured, the board posts on: status moves, new comments
during review, approvals, the post-approval lock, pr opened, revision pr
opened, supersede, and implementation.

email digests group activity by spec. review starts, discussion updates and
changes since your approval appear in the subject; changes since your approval
come first in the body with a link to the comparison. each spec explains whether
you received it because you participate, watch the project, or approved earlier
text. times are when the board recorded an update, in utc.

discussion updates include short comment or reply excerpts and links to the
thread. a name is attributed only when the editor's character ownership covers
the whole message and matches the account profile; otherwise the digest says
**Signed @name**. status changes have no invented actor. thread links depend on
the first message's text, so the digest also keeps an ordinary spec link.

general discussion notifications name the signed-in account that performed the
action and link to the thread. the board stores these messages and their activity
separately from the note. email is queued after the discussion is saved; if
queueing fails, the discussion remains available in the editor but no email is
sent for that update.

for inline comments, the board compares message fingerprints between polls,
including resolved threads. moving, resolving or reopening unchanged text does
not repeat its notification. replies and edits are described as **Discussion
updated** because inline messages have no permanent ids; activity created and
removed between polls is not recoverable. the first poll after an upgrade seeds
existing discussions without replaying them. previews are capped at 20 per spec per poll and 280
characters each, and the digest body is bounded with an omitted-activity count.

the board sends review reminders only for specs in **Ready for review** or
**In review** that still need votes. it skips the spec owner even when
they are a project approver. a published spec becomes eligible again when
a revision enters review. the board checks these conditions again before
delivery and drops reminders that no longer apply.

`REVIEW_REMINDER_HOURS` sets the delay in hours. the default is 24. set it
to `0` to disable reminders. the wait starts when the board first sees a
version with no unresolved inline comments, suggestions or general discussions.
it queues one reminder per eligible reviewer and version. a change to the
text or review policy starts a new wait. blockers defer
delivery while the queued reminder remains within the mail retention window.
reminder records are removed when their note is deleted or their review version
has not been observed for 90 days. the current version retains its reminder
record so it does not repeatedly notify the same reviewer.

reminders honor **Disabled** notifications, global opt-out and notification address
preferences. before delivery, the board checks that the note is still public,
the review still needs that person's approval, and their preferences still allow
the message. if the review policy is unavailable, the reminder waits for a
retry while unrelated mail can continue. policy checks retry hourly without
using up mail delivery attempts. queued mail expires after seven days or nine
configured digest intervals, whichever is longer, or after 20 failed sends.
an expired reminder is not queued again for the same review version.

polled activity and its queued mail commit in one database transaction. failed sends
are retried; a crash after smtp accepts a message can still cause a duplicate.
only public notes are queued, and visibility is checked again before sending.
private, limited, protected and deleted notes are omitted, including legacy
queued lines. unsubscribe, notification settings and privacy links remain in
every digest.

## planning implementation

a spec's card menu on the board holds a **Milestone** select and **Set
milestone**, so the milestone is set without leaving the board. the card's
**Implementation plan** link opens the spec's planning panel, where one or
more implementers are chosen. assignment is separate from authorship and
review; it does not grant permissions or mark work implemented. the [planning
page](roadmap.md) covers every spec stage and shows due dates, progress, and
each spec's dependencies and blockers.
