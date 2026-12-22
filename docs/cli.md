# specdoc cli

`specdoc` reads specs, edits complete markdown notes, contributes bot reviews,
and retrieves code context. it runs on node 22 or newer. mcp uses the same
clients and context implementation for hosts that need a tool adapter.

## install and sign in

build an installable package from this checkout:

```sh
cd cli
npm ci
npm pack
npm install --global ./specdoc-cli-0.1.0.tgz
```

browser login requires device authorization support on the editor. installing
this package only installs the client. login checks
`https://YOUR_EDITOR/.well-known/specdoc` for device authorization support;
an html 404 means the route is unavailable. deploy the updated editor before
retrying login. durable bot receipts also need board support.

authorize the terminal with your instance urls:

```sh
specdoc auth login \
  --editor-url https://md.example.com \
  --board-url https://specs.example.com
```

the terminal prints a verification link and a short code. open the link,
sign in to specdoc, check the account, code and requested access, and approve.
the waiting terminal saves its credential automatically. this also works
over ssh: the browser can run on a different machine. `--open-browser` asks
the cli to open the link for you.

browser login grants read and write access to notes for 30 days by default.
use `--read-only` for read access or `--expires-in-days 7` for a week of access.
sign in again when the token expires.

with write access, add `--discussions` to [resolve or reopen threads](#discussion-threads)
or `--approvals` to [approve specs](#approving-a-spec). each successful login
replaces the token for that profile. request both flags together if you need
both permissions. a denied or interrupted login leaves the saved token in place.

the default credential store is the os keyring. linux requires a running,
unlocked Secret Service. use `--storage file` explicitly on machines without
a keyring; credentials then use private directories and `0600` files. there is
no silent file fallback. native keyring and code-indexing dependencies are
optional: installing with `--omit=optional` still supports remote commands
and file-based credential storage.

```sh
specdoc auth status --format json
specdoc auth status --offline --format json
specdoc auth logout
```

normal status checks the credential with the editor. offline status reports
local presence without claiming the server accepts it. logout attempts server
revocation and removes the active stored credential, reporting the two outcomes
separately. if stdin or the environment supplies the active credential, logout
revokes that credential and retains any separate saved login. `--local-only`
skips server revocation. environment variables remain in the calling shell
until you unset them.

## generate commit trailers

use the published path and its spec repository to obtain a `Spec:` trailer.
add `--complete` only when the work finishes the feature:

```sh
specdoc spec trailers core/201-lease --namespace owner/specs
specdoc spec trailers core/201-lease --namespace owner/specs --complete
specdoc spec trailers core/201-lease --namespace owner/specs --check-ref owner/specs#83
```

completion prints `Spec: core/201-lease` and `Implements: owner/specs#83` when
83 is that path's original merged publication pr. filename digits and later
revision prs do not supply the number. `--check-ref` implies completion and
rejects a reference that disagrees with the board. top-level specs and
[code traits](spec-lifecycle.md#code-traits) support `Spec:` output only.

a path can be canonical or include the published filename's final `.md`.
if both interpretations identify different specs, the command refuses the
lookup. a supplied pr reference does not choose between ambiguous paths.

the command requires an explicit namespace and reads one public metadata page.
it refuses missing, stale, ambiguous or incomplete results without printing a
partial block. if the server cannot filter by path, update the board before
retrying. json output includes the selected identity and observation time.
this checks the board's current mapping; it does not independently inspect the
publication pr or establish that the implementation satisfies the spec.

## read and edit

```sh
specdoc spec list --namespace owner/repo --limit 20 \
  --fields id,title,url,status --format json
specdoc spec get NOTE_ID --format markdown
specdoc note checkout https://md.example.com/NOTE_ID --output spec.md
```

`spec get` reads the board's publication-ready representation. for code
traits this includes the trait yaml. use the raw note for edits so the
board can still identify the project, kind and status.
`note checkout` reads complete raw source, including yaml frontmatter and
review markup. it writes `spec.md` and `spec.md.specdoc.json`, refusing to
overwrite either. the state file contains the original source and exact
editor ETag; treat it as private note content.

edit the markdown, then preview and submit:

```sh
specdoc note diff --state spec.md.specdoc.json --body-file spec.md
specdoc note update --state spec.md.specdoc.json --body-file spec.md --format json
specdoc note create --body-file new-spec.md --format json
```

update keeps the original guard. a changed note requires a fresh checkout
and reconciliation; the cli does not overwrite concurrent edits. connected
viewers can keep the note open when its live text has been saved. unsaved
edits, a connection or permission transition, and other saves temporarily
block writes. retry after they finish; a stale guard still requires a fresh
checkout and reconciliation. a successful update is synchronized to connected
editors without resetting their pending edits.
line endings are normalized to LF, matching the editor api. a missing final
newline is preserved. after a successful update, obtain a fresh checkout
before making another edit.

author updates retain the editor's permission and lifecycle rules. publishing
a changed approved spec follows the [revision workflow](spec-lifecycle.md#revising-a-merged-spec),
including fresh approval when the project requires it.

## discussion threads

`spec list` can show how many discussions are open on each note.
`discussion get` reads public threads from the board without signing in.
use a note id or copy a thread link from the editor's **Discussion** panel.

```sh
specdoc spec list --fields id,title,openDiscussions --format json
specdoc discussion get NOTE_ID --format json
specdoc discussion get NOTE_ID --thread 17 --format json
specdoc discussion get 'https://md.example.com/NOTE_ID#discussion-17' --format json
```

pass `data.nextCursor` as `--after ID` to see the next page of threads. for a
single thread, use its `nextMessageCursor` with `--message-after ID` to
continue reading replies. `--after` cannot be combined with a thread selection.

resolving or reopening a thread requires `discussions:write`. existing
`notes:write` tokens keep their original permissions. once the editor
advertises `capabilities.discussionActions`, sign in again on your
configured profile and confirm the additional scope in the browser.
include `--approvals` in the same login to keep approval access.

```sh
specdoc auth login --discussions
specdoc auth status --format json
```

check that `data.token.scopes` includes `discussions:write`. for a personal
access token, choose discussion access when creating it on the editor's
`/me/tokens` page. the board checks your github account's
[permissions](spec-lifecycle.md#review) on every affected spec. resolving a
shared thread closes it on both specs. resolving a revision request dismisses
it without changing the note.

pass the selected thread's `data.threads[].version` to `--version`. this
guards against changes to the discussion. if a reply says the author fixed
the spec, check the current wording separately. for example, resolving
thread 17 at version 2 advances that thread to version 3.

```sh
specdoc discussion resolve NOTE_ID --thread 17 --version 2
```

to reopen it later, check the latest version first. the link supplies the
thread id in place of `--thread`.

```sh
specdoc discussion reopen 'https://md.example.com/NOTE_ID#discussion-17' --version 3
```

the cli generates a UUID unless you supply `--request-id ID` with 16 to
128 letters, digits, underscores or hyphens. if the reply is lost, retry
with the same account, action, note, thread, version and request id.
`OUTCOME_UNKNOWN` includes the id in the recovery instructions. a replay
returns the original result, which can differ from the thread's current
state. if the board rejects a stale version, read the thread again before
submitting a new action with a fresh id.

these commands leave inline comments and approvals unchanged. administrator
recovery of restricted threads still requires a browser.

## approving a spec

your github account must be an approver in the project's `.specs/roles.yml`
and have permission to edit the note. request `specs:approve` when you sign
in. include `--discussions` in the same login to keep discussion access.

```sh
specdoc auth login --approvals
```

review the raw note, including frontmatter, suggestions and inline comments.
save the response, then use `jq` to read the text.

```sh
specdoc spec get NOTE_ID --revision current --format json > review.json
jq -r '.data.content' review.json | less
```

approving resolves every open inline comment in that version. it can trigger
publication if your vote meets quorum. suggestions and general discussions
still require separate decisions. when you're ready, use the hash you saved.

```sh
specdoc spec approve NOTE_ID --expected-hash "$(jq -r '.data.contentHash' review.json)"
```

the result shows your github login and the vote count. another reviewer's
vote can change the hash by adding a name to `approved-by`. if the hash
changed, review the new text before approving. never fetch a replacement
hash automatically. `--revision current` reads the latest saved text.
older boards can show the previous version until their next poll.

if you see `REVIEW_BUSY`, retry shortly with the same hash. if you see
`APPROVAL_RECORDED` or `OUTCOME_UNKNOWN`, open the approvals menu in the
editor's navbar before retrying. the board can finish recording a pending
vote on its next poll. **You approved** means your vote counts. if you see
**Finish approval**, check the text and use that button to add your name
and, at quorum, set the `approved` tag. publication waits for that tag.
**Unapprove** retracts your vote.

once quorum is met, close editor tabs so the board can
[lock the note for publication](spec-lifecycle.md#what-approval-triggers).

## admin edits

board administrators can correct public locked specs with `note admin-edit`.
use a raw checkout and choose one UUID for the operation. keep that UUID, the
checkout state and the proposed file unchanged when retrying:

```sh
specdoc note admin-edit NOTE_ID --namespace owner/specs \
  --state spec.md.specdoc.json --body-file spec.md \
  --reason 'correct the supersedes reference' \
  --operation-key OPERATION_UUID --open-browser --format json
```

the cli displays the diff and an authorization code. check the changes, open
the printed board link, compare the code and authorize this edit with your
board administrator account. `--open-browser` opens that link for you. the
board requires a sign-in within the last hour. your editor token does not
grant admin access and is not sent to the board.

authorization covers only the submitted note, original version, proposed
content, reason and operation id. it expires after ten minutes, or when the
board sign-in reaches one hour, whichever comes first. the cli keeps a private
local recovery record. rerun the same command after an interrupted or uncertain
save; if authorization expired, authorize that same operation again. do not
change the operation id merely because a response was lost. `--non-interactive`
can resume an already authorized operation but cannot start browser consent.

the board checks the original saved version and records the edit under your
linked editor account. ownership and permissions are preserved. admin editing
does not renew approvals or publish a revision. `note update` continues to use
ordinary author permissions.

## bot reviews

bot tokens belong to the board, independently of the editor login. set both
`SPECDOC_BOT_TOKEN` and its matching `SPECDOC_BOARD_URL` in your automation
environment. the cli never sends an editor personal access token to the board.

```sh
specdoc review get NOTE_ID --format json
specdoc review suggest NOTE_ID --expected-hash HASH_FROM_REVIEW_GET \
  --body-file suggestions.json --format json
specdoc review reply NOTE_ID --expected-hash HASH_FROM_REVIEW_GET \
  --thread THREAD_ID --body-file reply.txt --format json
```

suggestion files contain an array of `{quote, replacement, rationale}` objects;
comment files contain `{quote?, text}` objects. replies take plain text.
On drafts and specs in review, the server may leave an unmatched suggestion
as an inline comment. Inspect the returned `placed` and `unanchored` counts.
On approved or implemented specs, `revisionRequests` and
`revisionRequestIds` identify proposals recorded in the editor's
**Discussion** panel. They leave the note's text and hash unchanged.
Suggested text is not automatically accepted.

## recovery and automation

[discussion threads](#discussion-threads) use request ids.
[spec approvals](#approving-a-spec) are recorded in the board's review history.
[admin edits](#admin-edits) have their own authorization and recovery flow.

note creation, note updates and bot writes record an operation key before
each request. on servers advertising durable receipts, bounded retries
reuse that key, payload and original guard.
a lost response may leave an unknown result:

```sh
specdoc operation get OPERATION_KEY --identity author --format json
specdoc operation get OPERATION_KEY --identity bot --format json
```

recover that operation before issuing another write. a new key is a new
operation. receipts retain results for seven days; their non-content key
records remain afterward so an expired key cannot execute again. recovery
still requires current authorization. bot receipts belong to the issuing bot
credential, so rotation prevents recovery with its replacement token.

for agents and scripts:

- use `--format json` for a versioned result on stdout. structured errors go
  to stderr. exit codes are `0` success, `2` usage, `1` operational failure,
  and `130` interruption.
- use `--body-file -` to read stdin explicitly. `--token-stdin` supplies a
  credential without placing it in argv; it cannot share stdin with a body.
- commands and flags use exact spellings. ordinary commands never open an
  editor/browser, prompt for input, or start a pager.
- `auth login --non-interactive` requires `--token-stdin`; it fails before
  starting browser authorization if no token is supplied.
- lists default to 20 items and return continuation/completeness metadata.
  pass `--cursor` to fetch another page; `--fields` does not discard that
  metadata.
- help and schemas work offline: `specdoc note update --help` and
  `specdoc schema note.update --format json`.

configuration lives under `$SPECDOC_CONFIG_DIR`, or
`$XDG_CONFIG_HOME/specdoc` (default `~/.config/specdoc`). use `--profile`
to select an instance. explicit url flags override `SPECDOC_EDITOR_URL` and
`SPECDOC_BOARD_URL`, which override the saved profile. profiles keep both
service urls; subdomains are never guessed.

automation can use `SPECDOC_TOKEN` together with its matching
`SPECDOC_EDITOR_URL`, or a bot token with its matching board url. stdin
credentials override environment credentials, which override stored credentials.
document urls must belong to the configured services. display titles such as
`SPEC-006` are not identifiers; `owner/repo#N` refers to a board pr number.

## code context

```sh
specdoc context query 'implement route reconciliation' \
  --repo /path/to/checkout --namespace owner/repo
specdoc context trace spec:owner/repo#7 --repo /path/to/checkout
specdoc context brief --repo /path/to/checkout
```

without `--manifest`, `query`, `get`, `search`, `neighbors`, `trace` and `brief`
need a configured board url. with a manifest they read pinned local git sources
and need no board connection. they index the checkout with the optional tree-sitter dependencies
and fail with `CONTEXT_UNAVAILABLE` when those are not installed. `pin`,
`preview` and `build` need neither. budgets, provenance and receipts work as
described in [context graph](context-graph.md). ordinary remote commands do not
index a checkout.

for implementation work, `context pin` records a requirements selection from
local git repositories in a manifest, and `--manifest` makes the commands above
read that baseline instead of the board. see
[pinned task context](context-graph.md#pinned-task-context).

[specification change previews](change-preview.md) inspect an offline change
bundle and its requirement handoffs before publication.
[build and test context](build-context.md) returns bounded local cargo, npm,
make, shell-test and ci declarations with exact source evidence:

```sh
specdoc context preview --config change.json --format json
specdoc context build --repo /path/to/checkout --format json
```

the [api reference](api.md) describes write guards, device authorization and
receipt protocols. older deployments can still support existing pat-based
commands; browser login and automatic write retries require the corresponding
server capabilities.
