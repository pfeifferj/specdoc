# reading specs elsewhere

the board serves its corpus as json so tools other than a browser can read it.
the board routes are public, unauthenticated, and subject to the same per-ip
rate limit as the rest of the board (120 requests per 10 seconds). the editor's
[personal access token api](#personal-access-tokens) also reads private notes
and creates or updates notes, within the token owner's permissions.

notes the board hides from guests are absent from every response: hedgedoc's
`limited`, `protected` and `private` permissions are filtered out when the
poller builds its snapshot and checked again on each public request. the board,
search, library, planning and apis withhold cached content when the note is
private or deleted, and fail closed if that check fails. derived graphs and
milestone progress use the same visible set. content responses use `no-store`;
the guarantee applies when the request is authorized, not to copies already
downloaded. revision routes additionally check permission in the editor.

## routes

| route | returns |
|---|---|
| `GET /api/specs` | one page of specs as metadata, retired ones included. `?ns=owner/repo`, `?status=draft` and `?path=core/201-lease` filter, `?limit=` and `?cursor=` page |
| `GET /api/specs/<id>` | one spec, metadata plus `body`. `Accept: text/markdown` returns the body alone |
| `GET /api/specs/<id>/revisions` | that note's revision series, newest first |
| `GET /api/specs/<id>/revisions/<time>` | the raw markdown at `time`, or at `current` |
| `GET /api/specs/<id>/changes` | what changed between two snapshots: `?from=` and `?to=` take a snapshot id, `approval:<login>`, `status:<phase>`, `published:rN` or `current`; returns both anchors, the list of snapshots, the requirement ids added, removed and changed, and a word-level diff as `[op, text]` pairs |

`<id>` is the note's alias, its shortid, or the encoded uuid its url carries
when it has no alias.

`path` requires an explicit `ns` and matches the exact published spec path,
with or without its final `.md`. filtering happens before pagination and
retains the public visibility checks. an invalid path or missing namespace
returns `400`. no match returns an empty page, not a guessed publication.
if an input could identify both a canonical path and another spec's full
filename, both matches are returned. clients must reject that ambiguity
rather than choosing a publication number.

## paging

`/api/specs` returns at most 500 specs and a `next` cursor, or `next: null` on
the last page. pass it back as `?cursor=` to continue. `?limit=` lowers the page
size but cannot raise it past 500.

the cursor is the position of the last spec you were given, not an offset, so a
spec published or retired mid-pull cannot shift the ones you have not reached:
you will not repeat a spec or skip one that was already ahead of you. a spec
that appears *behind* the cursor is not included in that pull. `at` may change
between pages for the same reason; the cursor stays valid. a cursor you did not get from
`next` is a `400`, so a typo reads as an error rather than as the end of the
corpus.

`/api/specs` carries `at`, the iso time the snapshot was built, and `stale`,
set once that snapshot is older than three poll intervals. the content behind it
is older still: the poller reads the notes at the start of a tick and stamps
`at` at the end, and a tick that overruns skips the next interval. treat `at` as
a floor, not a guarantee.

per spec: `id`, `urlId`, `alias`, `title`, `url`, `status`, `area`, `kind`,
`namespace`, `tags`, `author`, `changed`, `comments`, `openDiscussions`, `suggestions`, `pr`,
`prState`, `specPath`, `superseded`, `abstract`, `dependsOn`, `supersedes`,
`relationIssues`.

`relationIssues` reports invalid `depends-on` and `supersedes` values. It
also flags a prerequisite when the board can confirm that another listed
prerequisite already depends on it. Each diagnostic has `code`, `severity`,
`field` and `message`, and may include `index` and `line`. Errors block
publication. Approvals are counted as usual. Authors still need to check that
each target exists and provides the required behavior. [Spec review](spec-lifecycle.md#review)

`pr`, `prState` and `specPath` identify the original publication, even after
a separate revision pr changes the same file. a consumer generating completion
trailers should require one exact namespace/path match, `kind: feature`, a
positive original `pr`, `prState: merged`, `stale: false` and `next: null`.
snapshot freshness describes the board's observation, not independent proof
that the publication pr added the file.

`kind` is `feature`, `top-level` or `trait`. every feature inherits the project's
[top-level specs](spec-lifecycle.md#top-level-specs). for a
[code trait](spec-lifecycle.md#code-traits), `abstract` holds its description
and `when` names the activity it applies to. an invalid trait also has a
`traitError` string explaining what to fix before publication.

`superseded` matters if you are feeding this to an agent: the board hides a
retired spec, the api serves it. filter on it unless you want history.

`dependsOn` lists direct prerequisites from the current notes, as
`owner/repo#12` or a note ID. The board omits an entry only when it can
confirm a dependency path through another listed prerequisite. The raw
note source retains the author's list. `supersedes` names the declared
replacement target. The spec library draws its graph from published
relations. [Spec map](spec-lifecycle.md#the-map)

## published body against raw note

`body` on `/api/specs/<id>` omits board frontmatter and resolves criticmarkup.
for a valid trait, it starts with the trait yaml, including `description`,
`when` and any optional trait fields. use this form when a reader or model
needs the text without raw `{>>...<<}` review threads.

the revision endpoints serve the raw note instead, frontmatter and criticmarkup
included, so a diff across the series is not swamped by the difference between
the two forms.

## history

for a spec that has landed, git is the better source. the spec is a file in the
project's repo, its revisions are pull requests against that file, and
[checkpoints](spec-checkpoints.md) tag reconciled states:

```sh
git log -p --color-words specs/networking/012-route-policy.md
git diff specs/v2..specs/v3
```

`specPath` and `namespace` in the api response say where to look.

use the `/changes` endpoint to compare snapshots from status changes,
approvals and publications. the word-level diff includes trait fields and
omits board fields and comment threads. open `/changes/<id>` on the board
to see the same comparison in a browser.

the revision endpoints also cover specs that have not landed yet:

- hedgedoc saves numbered revisions on a five-minute timer when the note is
  idle. `GET /api/specs/<id>/revisions/current` reads the latest saved text
  directly from the database, including frontmatter and review markup.
- only the newest revision holds full text. older ones are patches that hedgedoc
  reconstructs on request, so asking for many is not cheap.
- if the editor cannot be reached, the series still returns with `current`
  alone. a request for a numbered revision returns `502`.

## pulling the corpus

```sh
board=https://specs.example.com
cursor=
while :; do
  page=$(curl -sf "$board/api/specs?ns=owner/repo&cursor=$cursor") || break
  jq -r '.specs[] | select(.superseded | not) | .id' <<<"$page" |
    while read -r id; do
      curl -sf -H 'Accept: text/markdown' "$board/api/specs/$id" > "$id.md" || echo "$id failed" >&2
      sleep 0.1
    done
  cursor=$(jq -r '.next // empty' <<<"$page")
  [ -n "$cursor" ] || break
done
```

`-sf` prevents an error response, such as a `429`, from being saved as spec
text. the `next` loop retrieves every page. the sleep spaces requests to stay
within the rate limit.

for most questions the list alone is enough. it carries every title, area,
status and declared reference, which is the shape of the corpus without its
text.

## the editor's route

`GET /api/note/<id>` is what the editor's navbar reads: `status`, `area`,
`namespace`, `pr`, `prState`, `approvedBy` (the approvals on record),
`approvals`, `required`, `approverSubjects`, `approvedSubjects`, `relationIssues`,
`rolesUnknown`, `openDiscussions`, `discussionBlocksPublication`, `stale`
(approvers the text moved past) and `changesUrl`. `openAmendments` counts
unresolved code-review amendments within `openDiscussions`. `firstAmendment`
identifies the first such thread. older records can omit both fields.

the editor uses `POST /api/note/<id>/approvals` with `{ token, action }`
to record browser and cli approvals and browser retractions. here `token`
is the version-1 assertion the editor signs after saving the note. it binds
`purpose: spec-approval`, github provider and subject, username, canonical note
shortid, action, content hash and expiry. an approval resolves the open inline
comments in the asserted version. its response includes `approvedContentHash`,
the hash of the source after those resolutions and before the editor updates the
approval metadata. closing a thread that was open at approval keeps the
reviewer in `approvedSubjects`. a new comment, reply or wording edit moves
the reviewer to `stale`. approval fails with `409` if the text changed before
the board records it. unversioned assertions are refused.
both routes allow only the editor origin in their cors header. clients with
personal access tokens should use the [editor approval api](#spec-approvals).

### review discussions

`GET /api/note/<id>/review` returns the editor's general threads, messages,
approval activity and cached proposed-change summary. it starts no model work.
the response includes `sourceHash`, `openDiscussions`, the current review
`version`, an `approvals` record and pagination cursors.

a code-review amendment thread has an `amendment` object. its `repo` and
`number` identify the source pull request while its evidence is available.
the two fields are omitted when the source is unavailable. the unresolved
amendment count and first thread ID also accompany the live review response.

pass `after` for the next thread page or `threadId` to read one thread.
`messageAfter` continues that thread's messages and requires `threadId`;
`activityAfter` continues the activity history. pages contain up to 20 threads,
20 messages per thread and 50 activity events. use `nextCursor`, each thread's
`nextMessageCursor`, and `nextActivityCursor` to continue. discussion messages
and approval/retraction events have stored actors and times; the api does not
invent events for approvals made before this history was deployed.
messages from suspended accounts return `hidden: true` and a notice in place
of their text.

shared findings have the same thread id, messages and resolution on both specs.
their `associations` identify each note, title, namespace and current content
hash. `evidence` contains the saved hash, quote and anchor for each source;
`evidenceStale` reports whether a source has since changed. `occurrenceKinds`
names the producers that recorded the finding (`spec-review` or `checkpoint`).
frozen source bodies are served separately.

if either linked source is unavailable or moves to another project, the thread
returns `restricted: true`, its id, version and resolution state, with empty
messages, associations and evidence. its activity is omitted. send
`visibleThreads` as up to 100 comma-separated cached thread ids on subsequent
reads. `restrictedThreadIds` identifies cached threads that must be hidden,
including those outside the current page.
`visibleThreadStates` returns `{ id, version, resolved, restricted }` for each
requested thread associated with the current note. it lets clients update an
off-page thread's status or reload its messages when access returns. unknown
or unrelated ids have no state record and remain in `restrictedThreadIds`.

`GET /discussion/<threadId>/source/<sourceNoteId>?note=<id>` displays frozen
evidence while both sources remain available. `<id>` accepts a note short id,
alias or encoded uuid. an unavailable linked source returns `409`.
`GET /discussion/<threadId>/recover?note=<id>` shows an administrator recovery
form for an unresolved restricted thread. its POST requires recent admin
authentication, csrf, the displayed `version` and a new `requestId`. it resolves
the shared block without revealing the hidden text. `recover` is not accepted
through the editor review api.

`POST /api/note/<id>/review` accepts `{ token, action, payload }`:

| action | payload |
| --- | --- |
| `thread` | `body`, `requestId`, optional `kind: "revision-request"` |
| `reply` | `threadId`, `version`, `body`, `requestId` |
| `resolve`, `reopen` | `threadId`, `version`, `requestId` |
| `summarize` | `sourceHash`, `requestId` |

the editor signs a version-1 `spec-review` assertion expiring within five
minutes. it binds the github provider and subject, username, canonical note shortid, action,
`requestId`, expiry and `payloadHash`. the hash is SHA-256 of
`JSON.stringify(payload)` exactly as sent. a summary assertion also binds
`sourceHash` to the saved raw note. approval assertions cannot authorize these
actions. the board allows up to 30 seconds of clock skew when checking the
maximum lifetime; expired assertions are still refused.

request ids contain 16 to 128 letters, digits, underscores or hyphens. discussion
messages contain 1 to 8000 characters. reply and state changes require the
current thread version; a stale version returns `409`. repeating a discussion
request with its original id returns the recorded result; using that id for a
different payload returns `409`. discussion writes share a limit of 30 per
minute per github account across board replicas. discussion and summary
requests also share a limit of 60 attempts per minute, including rejected
requests and retries, before remote permission checks run.

error replies include a `code` when clients need to distinguish a conflict.
keep the original request id and payload after `review-busy` or http `429`.
for `review-version`, reload the thread and submit the updated version with a
new request id.
`review-sealed` explains that only the owner, project approvers and board admins
can add or reopen threads on a locked or approved spec. review reads include
`discussionRestricted` for this state; it does not identify the current caller's
role.

Omitting `kind` starts an ordinary discussion. When
`permissions.canRequestRevision` is true, the owner, a project approver, or
a board administrator can request a revision. Review reads expose
`openRevisionRequests`, `firstRevisionRequest`, and the request's kind and
disposition. Dismissing a request uses the versioned `resolve` action and
leaves the note unchanged. The owner can preview and confirm a change in the
board at `/revision/<noteId>/<threadId>`.

only the spec owner, project approvers and board admins can generate summaries.
generation checks the current source and permissions again before accepting a
result. a ready summary includes `change`, nullable `reason`, exact
`changeQuotes` and `reasonQuotes`, the merged `before` identity (or `null` for
an addition), `afterHash`, `sourceHash`, model identity and `generatedAt`.
other summary states are `pending`, `failed`, `unavailable` and `unchanged`;
`unchanged` means the candidate matches the merged text and needs no model call.
an uncached comparison returns `null`. see
[generation limits](configuration.md#settings-page-and-review-bots).

these routes allow the editor origin through cors. they keep general discussion
and generated summaries outside the note's markdown. open general threads block
publication while reviewers can still record approvals.

## context for agents

the [cli](cli.md) reads this api directly and joins specs with code in a
checkout. `mcp/` exposes the shared operations to mcp hosts:
[context graph for agents](context-graph.md).

## bot writes

a bot token from `/bots` (see [configuration](configuration.md#settings-page-and-review-bots))
authorizes `/api/bot/notes/<id>` for the public notes in that bot's projects,
sent as `Authorization: Bearer <token>`. there are no cors headers, so it is
not meant for use from a browser.

| route | body | answers |
|---|---|---|
| `GET /api/bot/notes/<id>` | | `id`, `title`, `namespace`, `status`, raw `content`, its `hash`, and `threads` (`id`, `author`, `text` of each open thread) |
| `POST .../comments` | `expectedHash`, `comments: [{ quote?, text }]` | `written`, `hash` |
| `POST .../suggestions` | `expectedHash`, `suggestions: [{ quote, replacement, rationale }]` | `written`, `placed`, `unanchored`, `hash`, and for sealed notes `revisionRequests`, `revisionRequestIds` |
| `POST .../replies` | `expectedHash`, `thread`, `text` | `written`, `hash` |

each write takes 1 to 10 items. text and rationale are limited to 500
characters, a replacement to 2000, and the request body to 64KB. a
suggestion on an editable draft or review whose quote is no longer present
is added as an inline comment and counts as `unanchored`. suggestions on
approved or implemented specs instead open threads in **Discussion** when
board sign-in and editor integration are configured. Otherwise those specs
keep the inline suggestion workflow. The
response counts them in `revisionRequests` and returns their thread IDs in
`revisionRequestIds`. Both inline counts are zero and the note hash stays
unchanged. The suggestion is not accepted until the owner submits changed
wording. The inline reply endpoint only accepts CriticMarkup thread IDs.

An unkeyed repeat returns `written: false` without another thread. Replaying
a keyed operation returns its original receipt.
A stale `expectedHash` or busy editor returns 409. Recover a lost response
using its original key and payload as described under
[durable mutation receipts](#durable-mutation-receipts). Comments and inline
replies on approved or implemented specs also return 409. Other errors
include 401 for a missing, revoked or disabled token, 404 for a note outside
the bot's projects or a thread that is not open, and 429 above 20 writes per
10 seconds from one address.

## personal access tokens

sign in to the editor, open the account menu on its home page, and choose
**Personal access tokens** (`/me/tokens`). give the token a name, choose
permissions and set an expiry. the default lifetime is 30 days and the
maximum is 365 days. copy the secret when it appears. it is shown once.
the same page lists tokens and revokes them. creation and revocation are
limited to ten attempts per account in five minutes.

choose read-only or read and write access to notes. with note editing you can
also grant discussion access (`discussions:write`), approval access
(`specs:approve`) or both. existing tokens keep their scopes after an editor update.

send personal access tokens only to the editor's `/api/v1` routes in the
`Authorization: Bearer <token>` header.
query-string tokens and browser cookies do not authenticate these routes.
creating another token requires a browser login. revocation and expiry are
checked on every request.

| route | scope | result |
| --- | --- | --- |
| `GET /api/v1/notes/<id>` | `notes:read` | raw note content and its current ETag |
| `POST /api/v1/notes` | `notes:write` | creates a note owned by the token owner; `201` with its url and ETag |
| `PUT /api/v1/notes/<id>` | `notes:write` | replaces content if `If-Match` matches and any connected editor has the same saved text |
| `POST /api/v1/notes/<id>/discussion-assertion` | `discussions:write` | [signs one discussion action](#discussion-assertions) for the board |
| `POST /api/v1/notes/<shortid>/approval` | `specs:approve` | [approves the exact reviewed source](#spec-approvals) |
| `GET /api/v1/auth` | any valid pat | current user and safe token metadata |
| `DELETE /api/v1/auth/token` | any valid pat | revokes the calling token |
| `GET /api/v1/operations/<key>` | `notes:write` | recovers an operation belonging to this user |

write tokens also have read access. `<id>` accepts the note's alias, shortid,
encoded uuid from its url, or uuid. reads never create a missing note.
note responses contain `id`, `url`, `title`, `content`, `permission`, and `updatedAt`.
`content` includes frontmatter and review comments, unlike the board's published
body. reads return the saved database text; an open editor may have newer edits.

note creation and replacement take json with exactly one field, `content`,
containing the complete markdown. creation needs nonempty content and follows
the editor's configured default permission. updates may empty a note.
both enforce the configured document length limit, normalize line endings,
and reject NUL characters.
ownership and permissions cannot be changed through these endpoints.

the existing note permissions apply: a token may read its owner's private
notes and notes available to signed-in users. locked, protected and private
notes can only be edited by their owner. editing a note preserves attribution
for unchanged text and attributes new text to the token owner. api edits enter
the editor's normal revision history, including its idle saving delay.

board administrators have a separate, explicit edit action for public locked
specs at `/admin/specs/<shortid>/edit`. it requires a recent board sign-in,
csrf token, reason and exact saved version. this does not grant personal access
tokens an owner-lock override. the board sends a signed `admin-edit` operation
to the editor; ownership, note permissions and approval requirements remain
unchanged. see [revising a merged spec](spec-lifecycle.md#revising-a-merged-spec).

### spec approvals

check for `capabilities.specApprovals: true` in the editor's
`GET /.well-known/specdoc` response. the token needs `specs:approve`.
its owner must be able to edit the note and approve specs in the project.

send `POST /api/v1/notes/<shortid>/approval` to the editor. use the canonical
`noteId` from the board's `GET /api/note/<id>/review`. the json body takes
one field, `expectedHash`. use the lowercase hex SHA-256 digest of the raw
UTF-8 bytes you reviewed, including frontmatter, review markup and any final
newline. the [cli](cli.md#approving-a-spec) returns this digest alongside
the raw source.

the editor sends the board a signed assertion for the saved version. only
the editor receives your personal access token. the board checks the github
account and source, resolves open inline comments and records the vote.
the editor updates `approved-by` and sets the `approved` tag at quorum.

the response identifies the vote by `noteId` and `login`. `counted` confirms
this vote, `approvals` gives the count and `required` gives the threshold.
`approved` means the threshold was met. [publication](spec-lifecycle.md#what-approval-triggers)
can still be pending. `expectedHash` identifies the reviewed text.
`contentHash` covers the saved note after the editor's changes.

to check a vote, read `approvals` in the [review response](#review-discussions).
if quorum is met but the note lacks the `approved` tag, publication waits
for the reviewer to [finish approval](cli.md#approving-a-spec).

| status | what to check |
| --- | --- |
| `403` | check the token scope, note permissions and project roles. if the board rejected the editor's signature, check the [shared secret](operations.md#approval-not-counted) |
| `409` with `REVIEW_BUSY` | retry shortly with the same reviewed hash |
| `409` with `APPROVAL_RECORDED` | the vote counted but the editor could not confirm the header update. check the approvals menu before retrying |
| other `409` | check the current text, review phase and approval record |
| `412` | review the changed source before approving again |
| `413` | the note would exceed the editor's length limit |
| `422` | check the status tag, header size and line endings. use LF and a list such as `approved-by: [alice, bob]` |
| `503` with `APPROVAL_UNAVAILABLE` | the board refused the vote. check the shared secret and project roles |
| other `503` or a lost response | check the approval record before retrying |

### discussion assertions

[the cli](cli.md#discussion-threads) reads public discussions directly from
the board at `GET /api/note/<id>/review`. to resolve or reopen a thread,
check the editor's `GET /.well-known/specdoc` response first. it must
advertise `capabilities.discussionActions: true` and the configured
`editorOrigin` and `boardOrigin`. older editors need an update to sign
these actions.

send a personal access token with `discussions:write` only to the editor.
`notes:write` alone is insufficient. use the `id` and `version` of a thread
in the board's `threads` array to build the request body for
`POST /api/v1/notes/<id>/discussion-assertion` on the editor.

```json
{
  "action": "resolve",
  "payload": {
    "threadId": "17",
    "version": 2,
    "requestId": "4cae2631-824a-4297-9f3e-bb61d35bb446"
  }
}
```

`action` accepts only `resolve` or `reopen`. `threadId` is a decimal string
and `version` is an integer from 1 through 2147483646. the editor returns
`{ token, boardOrigin }`. the token is a short-lived `spec-review`
assertion bound to this account, note, action and payload. issuing it
leaves the thread unchanged.

check that `boardOrigin` matches the configured board origin before sending
the assertion as `token` with the same `action` and unchanged `payload` to
`POST /api/note/<id>/review` on that board. preserve the payload's property
order for the signature check. the board enforces discussion permissions,
checks the thread version and records the result. see
[review discussions](#review-discussions) for request id limits and retries.
if an assertion expires during a retry, obtain another for the same action
and payload, including the original request id.

this route cannot authorize approvals, inline edits or administrator recovery.

### cli admin edits

the board advertises `capabilities.adminEdits` at `/.well-known/specdoc` when
board sign-in is configured. `note admin-edit` uses a separate authorization
for one exact edit. ordinary editor and bot tokens cannot authorize it.

`POST /api/admin/edits/authorize` accepts `noteId`, `operationId`, `namespace`,
`expectedHash`, `expectedETag`, `contentHash` and `reason`. the note id is the
board short id. `expectedHash` hashes the original raw source; `contentHash`
hashes the LF-normalized replacement. both use sha-256. the operation id is a UUID and the reason must contain 1 to 2,000 characters after trimming.
the response supplies a private `device_code`, a displayed `user_code`,
`verification_uri_complete`, `expires_in` and polling `interval` in seconds.
the proposed source stays on the client during authorization.

the administrator confirms the code, target and reason in the browser after
checking the terminal diff. consent requires a recent board session and csrf
protection. the device code is a bearer credential, scoped to that exact edit;
send it only to the configured board in the `Authorization` header.

| endpoint | method | result |
| --- | --- | --- |
| `/api/admin/edits/status` | POST | pending, approved, denied or expired authorization |
| `/api/admin/edits/cancel` | POST | stops later admissions; does not undo an edit already in progress |
| `/api/admin/specs/<shortid>/edit` | POST | saves or recovers the matching admin edit receipt |

the edit body contains `operationId`, `namespace`, `expectedHash`,
`expectedETag`, `content` and `reason`. the board rejects any difference from
the authorized proposal, rechecks authority while holding the publication
lock, and delegates the edit to the editor. the response contains the saved
hash and audit receipt. retry an uncertain save with the same operation id,
source guards and proposal. expired authorization requires fresh consent for
that same operation, not a replacement write.

### create and update a note

with `SPECDOC_TOKEN` set to your token, create a note from a markdown file:

```sh
jq -Rs '{content: .}' < spec.md > /tmp/spec-payload.json
curl --fail-with-body \
  -H "Authorization: Bearer $SPECDOC_TOKEN" \
  --json @/tmp/spec-payload.json \
  https://md.example.com/api/v1/notes
```

to edit an existing note, read it first and retain the `ETag` response header:

```sh
curl --fail-with-body -D /tmp/spec-headers \
  -H "Authorization: Bearer $SPECDOC_TOKEN" \
  https://md.example.com/api/v1/notes/NOTE_ID > /tmp/spec-note.json
```

prepare the replacement markdown, then send the exact quoted ETag from that
response as `If-Match`, keeping the surrounding quotes as shown:

```sh
jq -Rs '{content: .}' < spec.md > /tmp/spec-payload.json
curl --fail-with-body -X PUT \
  -H "Authorization: Bearer $SPECDOC_TOKEN" \
  -H 'If-Match: "ETAG_FROM_GET"' \
  --json @/tmp/spec-payload.json \
  https://md.example.com/api/v1/notes/NOTE_ID
```

a `412` means the note changed: read it again and reconcile your edit before
retrying. a `409` means there are unsaved edits, a connection or permission
transition, or another save in progress. wait for it to finish before retrying.
connected viewers can keep the note open when the live text agrees with the
saved version. the author update reaches their editors through the normal
collaboration stream after its database transaction commits. browser edits
that arrive during the save remain unacknowledged until they can be applied
against the committed change.

with connected editors, the change must also fit the collaboration stream's
operation limits. an update that exceeds those limits returns `413` before
saving; split it into smaller changes and obtain a fresh guard after each one.

if a transaction's outcome cannot be established, the editor keeps that note's
pending edits queued while recovering its saved state. it does not resume
saving an older live copy over an uncertain database result. recover a keyed
request through its original operation key before submitting another write.

### errors and limits

errors are json with an `error` message. for votes, see [spec approvals](#spec-approvals).
for note edits, `401` means a missing, invalid, expired
or revoked token; `403` means insufficient scope or note permission, or disabled
note creation; `404` means an unknown or unreadable note; `428` means missing
`If-Match`; `412` means a stale precondition; `409` means a busy note. invalid
bodies return `400`, excessive content `413`, and unsupported content types
`415`. receipt expiry returns `410`; a key reused for different input returns
`409`. `503` means the editor is starting or shutting down. creation may also
return `409` during a revision save. `If-Match: *` cannot replace the exact ETag.

the api limits each ip to 120 requests per minute and applies the configured
new-note limit per token owner. a `429` includes `Retry-After`. api and token
management responses use `Cache-Control: no-store`.

## browser login for the cli

`specdoc auth login` uses device authorization on local and remote terminals.
the terminal prints a link and short code; the browser signs in through the
editor's existing provider, shows the account, code, scope and lifetime, and
requires an explicit approval. the waiting terminal receives an expiring pat.
there is no refresh token or loopback listener.

all protocol posts below take json. the public client id is `specdoc-cli`.

| browser login | requested `scope` |
| --- | --- |
| `specdoc auth login --read-only` | `notes:read` |
| `specdoc auth login` | `notes:read notes:write` |
| `specdoc auth login --discussions` | `notes:read notes:write discussions:write` |
| `specdoc auth login --approvals` | `notes:read notes:write specs:approve` |
| `specdoc auth login --discussions --approvals` | `notes:read notes:write discussions:write specs:approve` |

`--discussions` requires an editor advertising `capabilities.discussionActions`.
`--approvals` requires `capabilities.specApprovals`. neither can be combined
with `--read-only`. the board checks each action against project permissions.

| route | input and behavior |
| --- | --- |
| `POST /oauth/device/code` | `client_id`, optional `scope` from the table above, `name`, `expires_in_days` (1 to 365, default 30). returns `device_code`, `user_code`, verification urls, `expires_in: 600` and `interval: 5` |
| `GET /cli/authorize?user_code=...` | browser session login and consent page |
| `POST /cli/authorize` | browser form with session-bound `_csrf`, `user_code`, and `decision: approve` or `deny` |
| `POST /oauth/token` | `client_id`, `device_code`, and `grant_type: urn:ietf:params:oauth:grant-type:device_code`. returns a bearer `access_token`, lifetime, scope and safe user/token metadata once |
| `POST /oauth/device/cancel` | `client_id`, `device_code`. cancels the grant and revokes any pat it issued; cancellation remains available for 24 hours after grant expiry |

poll no faster than the returned interval. `authorization_pending` means keep
waiting; `slow_down` increases the interval by five seconds. denial, expiry and
consumed grants return oauth error codes. the server hashes both codes at rest
and serializes redemption, so concurrent polls cannot issue multiple tokens.
consent is bound to the browser account and individual grant.

after a lost token-exchange response, the cli cancels the grant instead of
repeating issuance. cancellation failure is reported as unconfirmed cleanup;
the user can revoke the token from `/me/tokens`. login and consent routes are
rate limited and use `no-store`.

## durable mutation receipts

both services advertise capabilities at `GET /.well-known/specdoc`, including
`protocolVersion: 1`, their role and `capabilities.publicReceipts`. the editor
also advertises `deviceAuthorization`. clients must check receipt support
before automatically retrying a mutation against an older deployment.

send a uuid in `Idempotency-Key` for note creation, note replacement, or a bot
comment, suggestion or reply. keyed bot writes also require
`Prefer: return=minimal`. retain the same method, target, complete payload
and original `If-Match`/`expectedHash` on retries. reusing a key with different
input returns `409`. author keys belong to the editor user; bot keys belong to
the particular bot credential. rotating a bot token changes its receipt identity.

author writes with a key return compact results: `id`, `url`, `title`, `etag`,
`contentHash` and `written`. unkeyed writes retain their existing representation,
or return compact metadata when sent `Prefer: return=minimal`.
recover with `GET /api/v1/operations/<key>` on the editor or
`GET /api/bot/operations/<key>` on the board. recovery rechecks current token,
scope, note permissions and, for bots, project access and visibility.

the editor commits the note and receipt in one transaction. the board records
the prepared editor request and its internal operation id before sending it;
retries reuse that exact request across process restarts. a board receipt can
be `pending`, `completed` or `failed`; retrying a pending write with its
original key and input resumes it. an author receipt is `completed`.
notification delivery remains best effort and is not an exactly-once guarantee.

results are retained for seven days. expired results return `410`, while
non-content key records remain to prevent the same key executing again.
the board clears prepared source on completion, deletion or expiry.
deleted or newly inaccessible notes cannot be recovered. a `404` alone does
not prove an earlier write failed: authorization or deletion can hide it.

## roadmap

spec summaries also include `milestone` (null or `{id, title, dueDate, state}`)
and `implementers` (an array of `{id, login, name}` public user identities).
implementation assignees are distinct from the spec author.

- `GET /api/milestones`: milestone metadata and implementation progress.
- `GET /api/milestones/<id>`: one milestone and its visible spec dependency nodes.
- `GET /api/roadmap`: visible specs with dependencies, implementation readiness,
  dependency step (`wave`, zero-based), blockers, milestone and implementers.

filters: `ns=owner/repo`, `state=open|closed`, `milestone=<id>|none`, and
`implementer=<user-id>|none|me` for spec nodes. `me` requires a board session. results use
100-item pages selected by `page=0`, with `nextPage` null at the end. the
milestone list paginates milestones; detail and roadmap endpoints paginate nodes.
the roadmap includes up to 100 milestone summaries; use `/api/milestones` to
page through the complete list.

responses include the spec snapshot time (`at`) and `stale` flag. planning
changes are read directly from storage, while implementation state follows the
normal poll interval. json spec summaries and roadmap responses use `no-store`
so assignment changes are immediately visible. hidden specs never appear in nodes; milestone progress
is marked `incomplete` if some assigned work cannot be shown. dependencies
outside a filtered selection retain public links. unknown or hidden targets
have no resolved id or title.

these endpoints are read-only. assignment and milestone changes use the signed-in
roadmap forms and require a project approver or board admin.
