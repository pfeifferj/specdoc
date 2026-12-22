# operations

what breaks and what to check. commands run against the database and the board's
own endpoints, so they hold wherever you deploy it; `<sql>` is a psql session on
the shared database.

the poller ticks every `POLL_SECONDS` (default 60) under a postgres advisory
lock. [architecture](architecture.md) has the rest;
[security and moderation](security.md) covers moderation, quotas and history
redaction.

## endpoints

| path | meaning |
| --- | --- |
| `/healthz` | process alive, always 200. point liveness probes here |
| `/statusz` | external monitoring: 503 for a stale poller or failing mail delivery, implementation scan, pr intake or feedback task. anonymous replies carry only `ok`; a board admin session or a `MONITORING_TOKEN` bearer also gets per-subsystem failure times and counts, mail queue size and age, scan backlog, github quota and backoff, failing bots and projects failing preflight. no recipient addresses |
| `/api/specs` | the corpus as json for external tools ([reading specs elsewhere](api.md)). public, current-permission checked |
| `/api/namespaces` | per-project preflight (`repo`, `push`, `roles` should be `pass`; `protection` may stay `unknown`) plus `poller.stale` |
| `/bots` | admin login. a failing review bot shows its failure count and last error, in memory, reset by a restart |
| `/checkpoints` | admin login. per-project [checkpoint](spec-checkpoints.md) state and what still blocks a cut |

## poller stale

`/statusz` returns 503, or the board shows the stale banner.

1. read the board's log for `poll:` errors. the tick is serial, so one slow
   dependency stalls everything.
2. check the database is reachable: `<sql> -c 'select 1'`. every board query
   carries a 15s statement timeout, so a dead database shows as repeated
   timeouts rather than a hang.
3. github problems appear as `gh:`, `scan:` or `app token:` lines. installation
   tokens refresh themselves; a lone 401 at the expiry boundary heals next tick.
4. restart only if the process itself is wedged. it drains the running tick
   first.

for pr intake failures, inspect `subsystems.prIntake.failures` and its http
status when present. check app credentials and installation permissions for
401/403 responses; wait for github recovery or rate-limit reset for 5xx/429.
`intake.*` codes identify a credential, identity or token-scope mismatch.
`pr_intake_budget` means the scan ran out of time and will retry. if comment or
page limits persist, inspect the affected repository and handle those prs
manually. other board work continues while intake is degraded.

## correct a spec pr

correct the note or project policy and obtain approval for the new candidate.
if the initial pr has not merged, the board closes its recorded submission and
opens a replacement. an unexpected edit to an open publication branch stops
replacement; close that pr without merging it before retrying the corrected
candidate.

after publication, changes use revision prs and keep the original spec number
and path. preserve the state row and submission records; clearing their
identities prevents reliable recovery. if an unchanged pr was closed by
mistake, restore its branch and reopen that same pr in github.

## review bot failing

failures back off exponentially, up to 60 ticks between attempts, so a quiet log
does not mean recovered. check `/bots`.

| symptom | cause | action |
| --- | --- | --- |
| `401` | endpoint rejected the api key | verify the key against the endpoint by hand, paste the working one into `/bots` |
| `5xx` | model origin down or overloaded | the backoff covers bursts; act only if it persists |
| `did not complete` | output was interrupted or exhausted its token limit | reduce reasoning effort; select **None** if the endpoint supports disabling thinking |
| `does not match the requested schema` | the endpoint returned an invalid result | check its json-format support and the selected response format |
| healthy but never reviews | nothing is eligible | see below |

a review fires only for a spec in `ready-for-review` or `in-review`, idle for
`REVIEW_IDLE_MINUTES`, whose review fingerprint differs from `spec_board_reviews`.
the fingerprint includes prose, effective prompt, model, endpoint, request settings and inherited
context; changing any of those can schedule another review within the existing
per-tick budget. bot comments wait until editor tabs close. force one:

```sql
DELETE FROM spec_board_reviews WHERE note_id = '<shortid>' AND bot_name = '<bot>';
```

if the symptoms contradict the stored config, suspect the code path rather than
the data.

once a model responds, the board saves its findings and editor operation before
delivering them. temporary save failures retry that response with per-spec
backoff, without calling the model again. shared findings finish before inline
comments are written so the comments do not invalidate their source hashes.
failed saves stop after eight attempts. an open editor delays comment delivery
until it closes; pending text expires after 24 hours. comment-only and frontmatter
edits preserve the saved review, which is reapplied only while the reviewed text
(ignoring whitespace) and permission remain unchanged. for a truncated review,
this comparison covers the excerpt sent to the model.
denied, unavailable or changed evidence is not retried. `/statusz` reports pending
and failed deliveries separately from model health. after correcting a delivery
failure, delete that spec's review row using the command above to request a fresh
review.

## rate limiting

the board allows 120 requests per 10 seconds per caller, and answers `429` with
`Retry-After: 10`. `/healthz` and static assets are exempt, and `/statusz` has
its own limit of 30 per 10 seconds. all dynamic traffic shares a ceiling of
600 requests per 10 seconds and 32 concurrent handlers. per 10 seconds, diff
routes allow 4 requests per caller and 6 uncached calculations in total;
revision routes allow 8 and 20. a full cache evicts its oldest entry instead
of clearing.

who counts as one caller depends on `TRUSTED_PROXIES`
([configuration](configuration.md)). the default `0` uses the socket peer.
raise it only behind an edge that strips incoming forwarding headers and
blocks direct access to the board. a wrong count breaks the limiter either
way: too high and a caller picks its own bucket by sending the header; too low
and every request behind the proxy shares one bucket, so ordinary traffic trips
the limit.

## checkpoint will not cut

the button is disabled while the project has blockers, and each one names the
spec or file and how to clear it ([checkpoints](spec-checkpoints.md) has the
table). a `post` sent anyway is refused with `N unresolved`. what else stops a
cut:

- `the board snapshot is stale, wait for the next poll`. every check compares
  the repo tree against the poller's view, and a replica that has not polled
  has none. one poll clears it; `/statusz` says whether the poller is healthy.
- open discussions on the checkpoint's specs. follow the **Discussion** links and
  resolve the threads. if a linked source is unavailable, a board admin can use
  **Administrator recovery** in the editor to resolve that block.
- a github error from the tag write. tags are not branch-protected, but a tag
  ruleset can still refuse `refs/tags/specs/*`, and the app installation needs
  `contents: write`. `/api/namespaces` shows whether preflight passes.

the map refresh button reports `the map is already current` when nothing has
drifted, and `no spec map at the repo apex` for a project with `specs-dir: .`.
projects with auto-merge enabled use this action to update their repository
map; spec publication prs leave the shared `README.md` alone.

## approval not counted

check the approval history in **Discussion**. moving a spec from `approved`
or `implemented` to an earlier phase ends the approval round. a name can
remain in `approved-by` after that vote stops counting. typing a name
there grants no approval. review the text and approve it in the navbar or
[from the cli](cli.md#approving-a-spec).

if the vote fails, check that the board has polled the spec, the spec is
under review, the approver's numeric github id is in `roles.yml` and the
note owner's stored github identity is admitted. editing the `owner` label
cannot change the owner's account. the board's `EDITOR_SECRET` must match
`CMD_SPEC_BOARD_SECRET` on the editor. a `409` can also mean the note
changed between saving and voting. check the current text before retrying.

for cli approvals, check the token for `specs:approve`. if the editor
cannot reach the public board url, set `CMD_SPEC_BOARD_INTERNAL_URL` to
the board address reachable from the editor.

if the vote counted but the note update failed, publication waits for
the `approved` tag. review the current text and choose **Finish approval**
in the editor's approvals menu. if the text changed, approve it again
after review.

## stale-approval mail missing

the mail goes to the approver's delivery address (`/settings`, else the
account's), through the same mute and opt-out as every other line, and only
after the note has sat idle for `REVIEW_IDLE_MINUTES`. it is sent once per new
text: `notified_hash` on the approval row in `spec_board_snapshots` records
which. a link in it to a snapshot that has since been replaced (the approver
retracted and re-approved) lands on the default comparison with a notice.

## email

- digests become due after `EMAIL_DEBOUNCE_MINUTES` of quiet or eight times
  that age. each poll attempts at most eight recipients and 200 rows per
  recipient, with a five-second admission budget; an active smtp attempt may
  finish after it. older recipients rotate fairly across polls. the board
  snapshot is published before delivery starts. rows reaching 20 failed sends
  are dropped and `/statusz` records `DeliveryExhausted` and a dropped count.
- opt-outs are one-way hashes in `spec_board_optout`. re-enabling from the
  settings page clears them for all of a user's verified addresses.
- attempted recipients wait one debounce window before their next batch.
  new activity does not reset that retry clock. restricted or deleted notes
  are removed from the outgoing digest after a current visibility check.

## missing snapshot text

`snapshot <id> has no stored text` means an older snapshot reference has no
body. new references are protected by a foreign key, and snapshot writes hold
their bodies through commit. the constraint initially leaves existing rows
unvalidated so an old orphan does not prevent startup. inspect them with:

```sql
SELECT s.id, s.note_id, s.kind, s.label, s.hash
FROM spec_board_snapshots s
LEFT JOIN spec_board_snapshot_bodies b ON b.hash = s.hash
WHERE b.hash IS NULL;
```

recover missing text from database backups before validating the constraint:

```sql
ALTER TABLE spec_board_snapshots VALIDATE CONSTRAINT spec_board_snapshot_body_fk;
```

## implements scan lag

the scan compares immutable default-branch shas, so an old side-branch commit
newly reached by a merge is included. each repository processes at most two
pages per poll and persists its pending target and next page with the detected
implementation events. it never advances past an unprocessed page.

`/statusz` reports pending repositories, oldest pending time and failures under
`subsystems.implementationScan`. a first scan, missing old commit or rewritten
branch performs resumable full reconciliation. cursor json lives in
`spec_board_meta` at `implementation_scan:v1:<repo>`; deleting that key requests
a full reconciliation.

## editor and board recovery

deploy the editor before the board, with the same `CMD_SPEC_BOARD_SECRET` and
`EDITOR_SECRET`. then, before the new board starts, run its migration job as
the migration role: `node server.js --migrate`. the board refuses a schema
version other than its own. `HEDGEDOC_INTERNAL_URL` can point board mutations
at an internal editor address; it defaults to `HEDGEDOC_BASE_URL`. the v1 route
signs the exact request body. restart the editor with replacement rollout,
never parallel replicas.

`permission_intent` preserves an unfinished lock operation and its original
permission; leave it intact while recovering the editor. `409` means an open or
busy note; `412` discards an unapplied stale intent and replans next poll. editor
receipts are committed with mutations, so a lost response can be retried safely.
receipts and permission ownership records are deleted with their note. preserve
the editor's generated canonical short ids; do not reuse one for a different note.

admin editing requires the editor migration that creates `SpecBoardAdminEdits`
and board schema version 9 or later. deploy and migrate the editor first,
then run the board migration and deploy the board. the runtime receives read access
to the audit table, with no write or delete permission.

cli admin edits also use `spec_board_admin_cli_grants` in the board schema.
it holds hashed authorization codes, proposal identifiers and hashes, the
reason, consent identity and expiry. it holds no source text. pending grants
expire after ten minutes; approved grants expire at the earlier of ten
minutes after consent or one hour after sign-in. later authorization
requests clean up expired grants. the durable editor audit is separate
and must be retained for retry recovery.

the editor commits an admin edit and its audit together. the audit records the
operation id, administrator's github and editor identities, reason, note
identity and before/after hashes. it retains no document bodies and survives
note deletion. recent admins can inspect the latest records on the note's admin
edit page while the note remains visible. keep audit records when recovering
the editor: they distinguish a completed edit from a response lost in transit.
an uncertain save must be retried with the same operation id and unchanged
proposal; it must not be submitted as a new edit merely because the response
was lost.

publication recovery reads the file at the original or revision pr's immutable
merge commit. an unavailable or
ambiguous file leaves publishing pending. never set `published_hash` from the
current note to clear that condition.
`publication_generation` increases when a poller claims publication work. delayed
completions only update state, snapshots and queued events while they still own
that generation. leave this counter intact during recovery.

## publication identity guard

the board refuses to start while the unique partial index
`spec_board_state_ns_pr` is missing, invalid or defined differently; its
`startup:` log line asks to repair that index. the migration job creates the
index, and when that fails it logs `publication identity guard:` but still
exits successfully, so check its log. duplicate `(namespace, pr_number)` rows
block the index: resolve those claims from the actual pr history, rerun the
migration job, then start the board. a timeout during the check counts as a
failure.

on shutdown, new work stops and read/model requests are cancelled. acknowledged
remote writes can finish their local state transactions before the pool closes.
a separate 25-second deadline exits even if a connection never drains; the next
process reconciles uncertain editor mutations and github publications.

## rotating credentials

| credential | how | cost |
| --- | --- | --- |
| `SESSION_SECRET` | replace, restart the board | logs everyone out, dead-links every unsubscribe url already sent. no dual-key path, so rotate only on suspected compromise |
| `GITHUB_TOKEN`, app private key | replace, restart the board | none |
| bot `api_key` | `/bots`, paste the new key | none, leave blank to keep the current one |

## backup and restore

back up the shared database with `pg_dump -Fc`. custom format means restore is
`pg_restore`, not `psql`:

```sh
# stop both services first so nothing writes mid-restore
pg_restore -U <user> -d <db> --clean --if-exists <dump>
```

the editor's uploads live on a filesystem volume. whatever covers the database
does not cover them.

keep a database and uploads backup with the previous image before deploying.
restoring an image does not restore the database.

## implementation feedback

`/statusz` includes aggregate feedback counts for proposals waiting to be
placed, large reviews in progress (`batching`), due jobs, discovery failures
and paused projects. task failures appear under `subsystems.feedback` and
return 503 until a tick succeeds. a proposal waits while its note is open or
was edited within `REVIEW_IDLE_MINUTES`, and stays parked while its source
is unavailable or private.

if proposals do not appear, check the project's `feedback-bot` selection,
the bot's enabled state and project assignment, and the automatic-proposals
toggle in settings. the service credential needs issues and pull requests
read access in each implementation repo, and contents read access in the
canonical spec repo. large reviews also require contents read access in the
implementation repo to check the merged file tree. the board checks that
access before initial discovery and each daily reconciliation. the pr must
have merged and its description must name a tracked spec with `implements`.

discovery saves partial sweeps and retries failed github requests. if a
stable pr exceeds the collection or batch limits, the worker records the
reason in `spec_board_feedback_jobs.error`. pending proposals for that source
become stale. a newer github update can wake the job within the 30-day
review window. automatic work with no usable evidence expires without an
analysis. to request a fresh collection, run this command in the board
container with its runtime database role. supply the configured spec project,
the implementation repository and its pull request number.

```sh
node server.js --retry-feedback example/specs example/app 42
```

run the board migration for schema version 10 before deploying the worker.
it wakes reviews still within their automatic window that the previous byte
limit had parked. when an active review first reads its source under the new
format, it replaces the previous analysis and marks its unplaced proposals
stale. suggestions already delivered stay in the note. retired jobs keep
their existing schedule.

on upgrade to feedback batch format 3, the worker restarts active reviews
that have saved batches in the previous format when it next processes them.

large reviews checkpoint their claims and observations in
`spec_board_feedback_batches`. a worker resumes at the next unfinished batch,
or retries an interrupted step after its ten-minute lease expires. each review
can use up to 32 patch batches. there can be at most 32 discussion groups
and 32 questions. the board also needs one call to identify the questions
and one to reconcile the evidence. saved questions and observations have a
combined limit of 128,000 UTF-8 bytes. the final request must also fit with
the complete discussion and target specs. partial results create no suggestions.

the board verifies the merge tree over at most 32 rounds. two consecutive
rounds without progress stop verification. symlinks and submodule pointers
are checked by object ID. the board does not follow them. if GitHub cannot
supply a complete text patch, or its file list disagrees with the merged
tree, review the changes manually until the evidence is available. an
oversized canonical spec retries with backoff, so reducing its size can
unblock the source PR without changing that PR.

if discovery used requests that a review needs, the worker gives it a fresh
poll. a saved batch that needs more model budget waits for the database's
next daily reset, or the end of its per-PR cooldown. the worker checks the
next reservation before rereading GitHub. budget refusals and failures
in the checks before dispatch do not count against feedback bot health.
an update to PR labels alone preserves verified batch progress. edits to
the target note restart an active review. after it finishes, placing an
amendment in the note leaves the completed review and its other proposals
intact.

disabling feedback for a project clears its saved batch progress. removing
the board's GitHub or settings integration also clears that progress. an
explicit historical review has up to 30 days to finish its batches.

board schema 11 links amendments to native spec discussions. run the board
migration and deploy the matching editor. eligible proposals still waiting
for placement gain discussions when the worker picks them up. previously
delivered suggestions keep their existing decision history.

Board schema 12 adds pending revision requests and submission receipts. Deploy
the matching editor before starting the new board worker. Stop the old
publication and feedback leader before migrating and starting the new one, so
it cannot insert an inline proposal while the new board handles it in
Discussion. Existing inline suggestions are not rewritten. The board needs
sign-in and its editor integration configured for the new submission action.

the proposal payload expires 90 days after its decision. the Discussion and
its replies retain the normal discussion history. resolving it clears its
publication block and cancels a pending inline suggestion. authors can still
act on suggestions already in the note. the ordinary database backup covers
both the feedback and discussion tables.

board schema 14 records which inline threads were open at approval. the
migration uses saved versions that match the original approval hash. if it
cannot recover the reviewed version, that approval still requires an exact
candidate match.

run the migration and deploy the matching editor before enabling the new
board. the board resumes interrupted approvals on its next poll using the
editor's saved operation receipt.

## documentation follow-ups

board schema 15 adds a checkpoint for large documentation assessments.
run the board migration before starting the new worker. existing stopped
jobs stay stopped until explicitly retried.

monitor `documentation.assessmentFailed` and `documentation.evidenceLimit`
in the authenticated `/statusz` response. these counts include stopped jobs
even when the latest poll succeeded. check `reason` and `error_code` in
`spec_board_docs_jobs` for the affected source and pull request.

- `docs-assessment-failed` means a batch or the final assessment ran out of
  attempts. `error_code` records a short diagnostic when available. older
  records may have none. `docs-model-incomplete` means generation stopped
  early. `docs-model-schema` and `docs-model-invalid` indicate a response
  that did not satisfy the requested format or the documentation checks.
  `docs-batch-coverage` and `docs-batch-quote` identify missing observations
  or quotes that could not be verified. `docs-hunk-mismatch` means an edit
  did not identify a unique passage. `docs-proposal-evidence` means an
  edit lacked a verifiable source citation.
  `docs-assessment-interrupted` means the worker lost the last attempt
  before recording an outcome.
- for `docs-evidence-limit`, check the [collection and assessment limits](configuration.md#documentation-follow-ups).
  even small files spread across many directories can exhaust the github
  request allowance while the worker reads the merge tree. review any
  change that still exceeds a limit manually.

a restarted worker resumes the next unfinished batch. it discards saved
observations if the model, selected paths or guide contents change. when
the documentation branch advances during a batched assessment, the worker
can keep the observations after verifying that the branch and every selected
file are unchanged.

after correcting the cause, run this command in the board container with
its runtime database role. the last argument is the configured documentation
repository.

```sh
node server.js --retry-documentation example/specs example/app 42 example/docs
```

the command checks the source and target configuration. it can reopen a
stopped assessment that has a retryable reason and no active lease or
publication intent. an explicit retry discards batch progress, reads fresh
evidence and can open a documentation pr.

## deploying a change

build the editor and board from the same release. before upgrading, back up the
database and uploads, and retain the encryption key separately. stop the services
while applying database migrations with the migration role, then start the new
images with their runtime credentials. see [release](release.md) for the image
build and migration commands.

keep deployment-specific image references, backup schedules and rollback commands
in the repository that manages your installation. restoring an older image alone
does not undo a database migration.
