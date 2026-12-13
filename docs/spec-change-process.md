# spec change process

current requirements live in merged markdown specs. review a short change
proposal next to the exact spec diff, and archive the proposal after merge.
publish related specs in one change when publishing them separately would leave
a requirement without an owner.

the board enforces the single-note publication rules on this page. the
multi-document `contract-v1` format and partial replacement are
[proposals](#multi-document-changes-proposed).

## status

| mechanism | state |
| --- | --- |
| offline preview of sources, diffs, requirement transfers, capabilities and rules | implemented: [change preview](change-preview.md) |
| relation diagnostics and consistency review of related specs | implemented. an invalid relation, including an explicitly cross-project `supersedes`, blocks publication. cross-project note-id references cannot retire a spec. |
| numeric github identities and project admission | implemented |
| candidate-bound approval and submission receipts, publication metadata, retirement after a verified merge | implemented for single-note publications |
| multi-document capability transfers and partial replacement | proposed |

## project admission

a project publishes only while its `.specs/roles.yml` (or root `roles.yml`) is
present, valid and readable. the file lists approvers and authors by numeric
github account id ([onboarding](onboarding.md#rolesyml-semantics)). a note
publishes, gets model review or sends notifications only when its owner's
account is in one of those lists. the note's own `owner` and `approved-by`
fields confer nothing.

`approvals-required: 0` removes the approval count but still requires an
admitted owner, a public note, valid relations and no open review markup. the
board never publishes private, protected or limited notes. board administrators
are the accounts in `BOARD_ADMIN_IDS` that signed in within the last hour.

## candidates and approvals

a note's candidate is a SHA-256 over its note id, project, title, owner
account, area, kind, relations, visibility, body with review markup, and a
hash of the settings in the project's `roles.yml` except `feedback-bot`.
moving a note from `in-review` to `approved` keeps every vote because
the status tags and `approved-by` list are outside the candidate.

a reviewer keeps their vote if the only edits close inline threads that were
open when they approved. adding or editing a message, changing a relation
or changing a covered project setting requires fresh approval. older votes
stay on record. the board counts only votes bound to a candidate, policy and
reviewer account.

the editor signs the approver's github account id and the hash of the saved
note. the board checks that hash under lock. if approval closes inline
threads, the board binds the vote to the resulting candidate once the editor
confirms the save.

## submission and merge

just before publishing, the board locks the note, its publication state and its
approval rows, in that order. it rechecks policy, visibility, moderation,
admission and quorum, then commits an immutable submission holding the exact
document. that commit is the authorization cutoff: an edit or retraction
committed before it stops the submission, and one committed after it cannot
change the submitted bytes and needs a new candidate. the `locked` note
permission set after approval is a collaboration aid, not the authorization
boundary; the owner can still edit a locked note.

each published file starts with a `<!-- specdoc-publication:... -->` comment
whose base64url json holds the submission id, note id, project, candidate hash,
body hash and reviewed relations. snapshot hashes cover the markdown bytes each
snapshot holds and are separate from candidate hashes. the random submission id
also appears in the pr branch name and in a marker in the pr description, so a
shared title or a familiar branch name cannot take over another note's
publication.

| receipt | records |
| --- | --- |
| approval: what the approver saw | github account id and login, candidate hash, policy hash, published-text hash, positions of open thread ends, decision and time |
| submission: what the board sent | submission id, note, project, candidate and policy hashes, credited approvals, exact document and its hash, relations, path, branch, base commit, revision and pr number |
| merge: what was accepted | submission id, candidate hash, pr number, merged commit, and the relations, title, area and kind it published |

the original pr number stays the spec's reference across revisions. each
revision gets its own submission and merge receipt, so an original merged pr
cannot authorize later edits. the board writes a merge receipt only when the
file at the submitted path, in the recorded repository, base branch and pr,
matches the submitted document hash, metadata and relations. a matching pr
number or title is not enough. other files in the pr, such as the spec map and
the "Superseded by" banner, are not verified. squash and rebase merges can
change the commit, but the file bytes and relations must still match. a
submission with an uncertain outcome is recovered through its submission id
instead of a new pr.

## checkpoints and maps

checkpoint tags have the same kind of cutoff. before tagging, the board locks
the source notes, rechecks their content, visibility, admission and moderation,
and commits an audit event with the exact manifest, repository head and
administrator identity; github receives that recorded manifest. hiding or
changing a source before the commit stops the cut, and later edits go into the
next checkpoint. overlap findings and changelog summaries are cached against
the repository head and each source's id, title, owner and candidate.

spec maps pass the same source checks, include only admitted, public notes, and
keep the exact document and destination in their audit event. a map refresh
uses a new random branch, so it cannot reset an unrelated branch or adopt an
unrelated pr.

## when a replacement takes effect

only a verified merge receipt retires a spec or, under the
[proposal](#multi-document-changes-proposed), moves a requirement to another
spec. a pending replacement stays visible next to the spec it replaces, and
closing or abandoning it leaves the current requirements in force. retirement
reads the relations saved in the merge receipt, never the live note: if an
author later edits a merged spec's `supersedes` to name another predecessor,
nothing retires until a revision with that relation merges. cross-project
retirement is refused, including through note ids.

a retirement record keeps the replacement's submission id and merged commit. a
board administrator reverses one with `POST /admin/specs/:noteId/unretire`,
sending the session's csrf value and a `reason` form field. the reversal is
audited, and that submission never retires the spec again; a later merged
revision of the replacement that still declares `supersedes` is a new
submission and can.

deleting a published note keeps its submission, approval and publication
records, including publication identity and approval hashes. removing sensitive
text from them takes the audited offline redaction command
([security](security.md)).

## multi-document changes (proposed)

nothing in this section is implemented. the single-note candidate and quorum
rules above apply to it unchanged.

a spec keeps its document identity and published path; a rename or replacement
leaves a historical stub at the old path. each spec carries one versioned
metadata block, written by the publisher, with its identity, provided and
required capabilities, and typed relations. editor status, approval lists and
review state stay out of it:

```text
<!-- specdoc-contract-v1
{"id":"document-a","provides":["state.model"],"requires":[],
 "relations":[{"type":"supersedes","target":"document-old",
 "scope":{"kind":"partial","obligations":["document-old:FR-001"]}}],
 "change":"separate-model-and-decoding"}
-->
```

relation types are those of the [change preview](change-preview.md):
`normative`, `implementation`, `publication` and `supersedes`. references
resolve by document identity, never by filename digits. a `partial` replacement
names each source document and requirement it takes over and leaves the rest
active. a `full` replacement needs review of the old spec's whole inventory,
with a decision for every displaced requirement and consumer. the graph checks
that destinations exist; reviewers decide whether transfers preserve meaning.

a change proposal records its `changeId`, exact base identities, hashes of the
proposed files, decisions for changed requirements, capabilities, relations and
exceptions. it links to unchanged specs instead of copying their prose. after
merge it is archived unchanged, and later edits need a new proposal. current
requirements and relations come from the merged specs: the publisher generates
metadata from the selected proposal and checks the output bytes, and the graph
comes from that metadata rather than a hand-kept index.

the `changeId` stays fixed across content hashes and pr numbers. a
`candidateId` names one exact version: the SHA-256 of a versioned canonical
encoding of the base identities, proposed file hashes and semantic metadata,
excluding its own digest, receipt data, local checkout paths and display text.

when every affected spec is in one repository, their edits, historical stubs
and metadata publish in one reviewed pr. changes across repositories need
pinned versions of each participant and a separate protocol for when they take
effect, since git cannot merge repositories atomically. accepting part of a
proposal needs a valid smaller change, and opening one participant's pr does
not retire the others.

migration keeps the current relation checks and reference forms, existing
published bodies and hashes, and every historical export's format and hash.
`publication-format: contract-v1` needs its own structural validator and an
opt-in migration. adopting it for a spec takes a reviewed change, and old
approval and publication snapshots are never recalculated under the new format.

## acceptance cases

rows marked proposed depend on the multi-document format.

| case | required behavior |
| --- | --- |
| invalid relation | show a diagnostic and withhold publication; drafting continues. |
| unknown identity or empty required selection (proposed) | same as an invalid relation. |
| related specs disagree | keep the pair in consistency review; a dependency does not establish agreement. |
| close a thread that was open at approval | keep the vote and the existing submission. |
| add a comment or reply, edit spec text or change semantic metadata | require fresh approval. |
| revision requested or dismissed without edits | leave the earlier approval round in place. |
| changed revision submitted for review | start a new review round for the changed text. |
| deliberate reopen from `approved` | end the earlier approval round. |
| edit or retraction during a publication tick | reread under the final locks and reject the stale candidate before authorization commits. |
| edit after authorization commits | publish only the submitted bytes; the edit needs a new candidate. |
| replacement open or abandoned | the predecessor stays in force, with no retirement event. |
| verified or recovered merge | apply the exact published relations once; reprocessing is idempotent. |
| live relation changes after the original pr merged | keep the graph from the relevant merge receipt. |
| wrong target or mismatched document hash | fail merge verification and activate nothing. |
| extra changed spec in the pr (proposed) | fail verification without partial activation. |
| format support enabled on an existing project (proposed) | no mass publication, hash rewrites or invented historical reviews. |
| github login renamed or reused | authority follows the account id; a new account gets none of the old account's roles. |

reviewers decide whether the inventory is complete, transfers preserve meaning,
withdrawals are justified and a rule drawn from a top-level spec is worth
enforcing. project configuration supplies rules, namespaces and branding;
specdoc's own defaults stay generic.
