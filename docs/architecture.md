# architecture

two services share one postgres database.

```mermaid
flowchart LR
  user([reviewer]) --> editor
  user --> board
  editor[editor<br/>hedgedoc 1.x fork] --> pg[(postgres)]
  board[spec board<br/>node poller + web] --> pg
  board -->|signed mutations| editor
  board --> gh[(github)]
  board -.-> smtp[(smtp)]
  board -.-> bots[(review bot endpoints)]
```

## editor

hedgedoc 1.x plus criticmarkup review: inline comment threads, suggestions with
accept/reject, approvals in the navbar, a `/new/spec` template, deep links to
threads. image builds apply the branding overlay separately from the fork's
source changes ([releases](release.md)).

| property | value | why it is fixed |
| --- | --- | --- |
| replicas | 1 | hedgedoc 1.x holds note state in process; a second replica diverges |
| rollout | replace, never parallel | same reason |
| uploads | filesystem volume, rwo | `CMD_IMAGE_UPLOAD_TYPE=filesystem` |
| login | github oauth, no `repo` scope; personal tokens for the note api | tokens inherit note permissions and do not grant browser or approval access |

sign-in reads the provider profile and discards the oauth tokens. the one
exception is gitlab with `CMD_OAUTH_TOKEN_KEY` set: its access token is kept,
AES-256-GCM encrypted and bound to the account, for snippet import and export.
personal access tokens are separate: only their SHA-256 hashes and management
metadata are stored. users create and revoke them from a session-authenticated
page with csrf protection. the bearer-only note api runs before browser-session
middleware, so an api request neither creates a session nor gains its privileges.
the cli's device flow uses the same browser identity and pat model. grants store
hashed codes, expire after ten minutes, and issue a pat once under a database
lock. a separate cancellation capability can revoke that pat after a lost
exchange response.

author api updates require the note's current ETag. a per-note reservation
allows connected viewers when the live text has been saved, but refuses pending
edits, connections, permission changes and other saves. it queues incoming
browser edits until the conditional database write and receipt transaction
finish, then synchronizes the committed change. this relies on the
single-editor-process deployment above.
unchanged text keeps its authorship; api edits enter the normal revision saver.
the save coordinator retains one active snapshot and one latest pending snapshot,
merging participant history. approvals wait for an exact saved-text acknowledgement.
external account keys include the provider; legacy accounts are adopted only when
their stored provider and subject match the login.
keyed author writes commit a compact receipt in the same transaction as the
note. replay checks the current user's permissions before returning a result.

## spec board

one node process: a poll loop and a small web ui. it owns the `spec_board_*`
tables and reads hedgedoc's tables. the editor owns all note mutations.

- finds specs by frontmatter (`tags: [spec, <status>]`), resolves approvers from
  `.specs/roles.yml` in the target repo, opens the spec pr once quorum is met
  and every comment thread is resolved. a spec re-reviewed after that pr merged
  republishes as a revision pr on the same file, keeping its number.
- asks the editor's signed mutation api to lock notes or append bot comments.
  active notes refuse mutations until their editors close. durable permission
  intents and editor receipts recover a lost response without overwriting an
  owner override; the editor preserves human authorship around generated text.
- recovers published text from the pr's merge commit. a per-spec generation
  guards publication state, snapshots and queued events, so a delayed response
  from a previous poller cannot overwrite a newer publication.
- keeps its own copy of a spec's published text at each status change,
  approval and publish (`spec_board_snapshots`); `/changes` diffs those rows
  and they tell an approver the text moved past them. the text is
  already public through `/api/specs`; the rows add only who approved what.
- github access is per project: an app installation token where the app is
  installed, otherwise the service pat.
- derives a map of the approved and implemented specs from their `depends-on`,
  `supersedes` and area declarations, and publishes it on `/map` and as a
  generated `README.md`. projects with automatic publication update that file
  through map refresh prs; other projects include it in spec prs. a note marked
  `kind: top-level` is a spec every other spec inherits: unnumbered, listed
  first, and fed to the review bot and the checkpoint overlap pass as context.
  a review also carries the spec's declared and same-area neighbours, so a
  contradiction between two feature specs surfaces while both are still cheap
  to change.
- tags a reconciled spec corpus as `specs/vN` on the project's repo when a
  board admin cuts a [checkpoint](spec-checkpoints.md). the annotated tag
  carries the manifest and changelog. the board also retains an audit event
  with the authorized manifest, source identities and repository head.
- serves the corpus as json at `/api/specs` for tools outside the browser
  ([reading specs elsewhere](api.md)), including a `current` revision hedgedoc's
  own revision list cannot offer.
- resolves a spec reference at `/spec/<owner>/<repo>/<n>`, redirecting to the
  note or, failing that, the pull request. it is the only side that maps a spec
  number to a note, so the editor links through it. the project must be on
  the allowlist, or the route is an open redirector.
- optional: smtp digests, webhook notifications, review bots backed by an
  openai-compatible endpoint.
- implementation feedback runs in the same bounded poll loop. separate
  modules collect github evidence, validate model proposals and queue them;
  the poller writes each one into its note as a suggestion through the same
  editor mutation path the review bots use, and tags an approved spec back
  into review. source hashes and canonical repo blobs identify each analysis.
  shared project toggles pause automation independently of personal settings.
- `mcp/` is a separate, optional process that runs on a developer's or an
  agent's machine, not in the deployment. it adapts the shared `cli/` clients
  and context implementation to the model context protocol within a token budget
  ([context graph for agents](context-graph.md)). its `context` tool selects
  complete spec sections for a task. optional laya ranking runs through a
  configured loopback service; the graph and source text remain deterministic.
- `cli/` provides direct commands for spec reads, author edits, bot reviews
  and code context. http commands load no checkout index. context commands
  index the selected checkout with optional tree-sitter dependencies.
- public bot receipts bind a client key to the exact prepared editor mutation,
  including a persistent internal operation id. retries after a restart reuse
  that mutation instead of rebuilding it from newer text. prepared source is
  cleared after completion, deletion or expiry; seven-day result retention
  leaves non-content tombstones so expired keys cannot execute again.

| property | value | why it is fixed |
| --- | --- | --- |
| replicas | 1 | two pollers can double-open a pr; an advisory lock guards concurrency, not atomicity |
| rollout | replace, never parallel | same reason |
| schema | forward-only ddl in a separate `node server.js --migrate` job; startup checks the schema version | the network-facing process holds no ddl rights, so it cannot repair a schema it was not built for |
| shutdown | stops admission, cancels reads/models, drains recorded effects; 25s hard exit | remote writes need reconciliation when their result is uncertain |

## trust boundaries

- anyone who can edit a note can change spec text, by design. approval works the
  other way: approvers and quorum come only from the branch-protected target
  repo, never from the note.
- the `/api/specs` routes are unauthenticated and provide paginated metadata,
  per-note bodies and raw revisions. each request checks current permissions,
  so the api exposes no note hedgedoc would refuse a guest. it makes the corpus
  available for automated collection.
- the board page is unauthenticated and its search matches note bodies, so it
  only ever lists notes hedgedoc itself shows a guest. a spec note set
  `limited`, `protected` or `private`, or hidden by a moderator, is dropped
  from the board and cannot publish. both are checked against the database on
  every request, not taken from the poll snapshot.
- an approval is the board's own record, not the note's `approved-by` list:
  the editor's button sends a signed github identity, note, action and
  saved-text hash. the board checks the approver's numeric github id against
  `roles.yml` and compares the current candidate (the text and its publication
  metadata) under the same row lock that records its approval snapshot. quorum
  and the `Reviewed-by` trailer both rest on that record, so a name typed into
  the note by anyone neither opens a pr nor earns a trailer. a commenter is
  credited from hedgedoc's per-character authorship, a thread signature their
  own session wrote. branch protection on the target repo still decides what
  merges.
- the board publishes with the project's installation token or its service
  token; its database role cannot read editor oauth tokens. before any github
  write, one transaction records the candidate, policy, approving ids and a
  submission id, and retries replay that record. an edit after that point
  starts a new candidate. a spec retires the one it supersedes only after the
  board verifies that the merged file and its metadata, in the same project,
  match the record.
- review bot api keys sit in `spec_board_bots` encrypted with AES-256-GCM
  under `SPECDOC_SECRET_KEY`, which lives outside postgres, and bound to the
  bot's name. model requests go only to `MODEL_ALLOWED_ORIGINS` over https,
  check every dns answer at connect time, cap the reply size and draw on daily
  call and token budgets kept in postgres.
- published `/s/` views strip every criticmarkup comment, resolved or not.
- the mcp server holds no credential and sends nothing to the board beyond
  the unauthenticated `GET`s above, unless it has a bot token,
  `SPECDOC_ALLOW_WRITES=true` and note ids in `SPECDOC_WRITE_NOTES`. with all
  three it can also write comments and suggestions to those notes in that
  bot's projects, and nothing else
  ([writing as a bot](context-graph.md#writing-as-a-bot)). the board keeps
  only the token's hash. what it reads from the checkout it hands to whichever
  agent runs it, so it belongs on the machine that already has the checkout,
  not on a shared host. its local reads, nested manifests and git metadata
  included, stay inside the checkout and `SPECDOC_ALLOWED_ROOTS`, and paths
  through symlinks are refused.
- reports go to a moderator queue and never hide content on their own.
  moderators (`BOARD_MODERATOR_IDS` and the admins) hide notes, suspend
  accounts and block uploads with a recorded reason; every decision can be
  reversed and stays in an append-only audit log. the editor enforces them on
  reads, writes, uploads and open sockets.
- with `SPECDOC_LAYA_URL` set, the mcp process sends task text and candidate
  spec excerpts to that loopback service for ranking. the service's operator
  controls its logging and retention. the board does not receive these tasks
  or scores, and the mcp server does not persist them. receipts are supplied
  per call by the agent and suppress only text that the caller still has;
  they do not establish spec status, approval or conformance.

## what a deployment has to provide

- postgres 13+, one database shared by both services, with separate roles for
  the editor, the board's migration job and the board runtime
- two hostnames with tls, one per service
- a read-write-once volume for uploads
- credentials per service ([bootstrap](bootstrap.md))

specdoc does not require kubernetes. keep platform-specific manifests and
storage choices in your deployment repository, and store backups separately
from the running database. see [operations](operations.md).
