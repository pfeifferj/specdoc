# security and moderation

specdoc treats public note authors, remote model endpoints and mcp callers as
untrusted. a project must admit an author's immutable github identity before
that author's notes can consume automation or publish through the project
credential. the board can display an unadmitted public note without granting
it those capabilities.

the inherited editor has open dependency advisories; see
[dependency advisories](dependency-security.md) for affected configurations,
deployment controls and remaining work.

## deployment requirements

use separate database roles for the editor, board migrations and board runtime.
keep migration credentials out of both runtime services. the board's search
path must list its own schema before the editor schema.
the editor also needs the board schema on its search path for moderation reads.
board startup checks the schema version and refuses excessive runtime privileges.
[bootstrap](bootstrap.md) covers role creation and database migrations.

when model-provider keys are stored, supply the same `SPECDOC_SECRET_KEY` to
the migration job and board runtime.

project roles, `BOARD_ADMIN_IDS` and `BOARD_MODERATOR_IDS` use numeric github
account ids. login labels grant no authority. see [onboarding](onboarding.md)
for the protected `roles.yml` format.

## publication authority

the approved candidate includes the note id, owner account id, title,
namespace, area, kind, dependencies, supersession relation, public
visibility, review body and policy hash. workflow tag transitions preserve
the approval. to check a later thread closure, the board removes only the
resolution markers added at recorded open thread ends and compares the
result with the original candidate hash. new messages, edits to a thread
and policy changes require fresh approval. the policy hash excludes only the
top-level `feedback-bot` setting in the project's `roles.yml`.

missing or malformed governance, hidden or non-public notes, unadmitted
authors, suspended accounts, blockers and stale approvals prevent
publication.

approvals need the approver's account id and the reviewed candidate and policy
hashes. the board counts an older vote that included `feedback-bot` in its
policy hash only if it can verify the original candidate and policy and
confirm that the other settings still match.

the final database transaction locks and rereads current state, then records
the authorized document, the approving subjects and a random submission id.
authorization is fixed when that transaction commits; remote writes and
retries reuse the recorded bytes. same-title notes cannot adopt each other's
prs. a merged pr alone cannot retire another document: the merged file,
destination, pr identity and metadata must match the recorded intent.
cross-project supersession is refused.

an admin can reverse a retirement by posting a reason and their current csrf
token to `/admin/specs/NOTE_ID/unretire`. the reversal is audited, and the
submission that retired the note cannot retire it again.

privileged actions require sign-in within the last hour; ordinary sessions
last eight hours.

## unlocking a public spec

[`SPEC_UNLOCK_ORGS`](configuration.md#unlocking-specs) lets active members and
administrators of the repository's GitHub organization release a lock placed
by the board. The board verifies the GitHub IDs and logins of both the user
and the organization. If GitHub cannot confirm membership, the spec stays
locked. Pending invitations and billing manager access do not qualify.

An unlocked spec accepts edits from any signed-in user, including people
outside the organization. Membership grants no approval or board administrator
rights. Changes to the reviewed text still require the project's usual review.

## moderation and spam

signed-in readers can report a board card with **Report content**, giving a
category and reason. repeat reports of one note by one account are combined.
reports are capped at five per account per day, 200 per day across the
deployment and 1,000 open. reports never hide content automatically, so mass
reporting cannot take a note down.

admins and configured moderators use `/moderation` to hide or restore a note,
suspend or restore a github account, block or restore a local attachment, and
close reports. every decision requires a reason and records the moderator's
immutable identity, the target and its previous state. a suspension blocks
writes and automation. its general discussion messages are replaced with a
notice in public reads and model context, and queued message excerpts are not
delivered. restoring the account makes those retained messages visible again.
hiding removes public access to the note. the
editor rechecks these restrictions on requests, on saves and in live sessions.
closed report details expire after 90 days; decisions, including restorations,
stay in the history for appeals and accountability.

attachments have their own urls and no link to a note, so hiding a note leaves
them readable. to withdraw a local attachment, choose `block-upload` and enter
the filename from the end of its `/uploads/` url. the editor refuses later
reads without deleting the file; `restore-upload` reverses the block. neither
action reaches copies outside the deployment: git history, delivered mail and
webhooks, model providers, external storage providers, backups, and downloaded
or cached files need separate takedown.

the editor limits note creation per account, address and day, and refuses
repeated content. notes from unadmitted authors cannot open prs, spend review
budget or mail subscribers, whatever project they name. upload, socket, ot
history and storage caps bound the work one note or client can cause; the
[editor security limits](https://github.com/pfeifferj/specdoc/blob/master/editor/README.md#security-limits)
list them. deployments without guest authors should require verified login and
set `CMD_ALLOW_ANONYMOUS=false`.

the board adds global and per-caller request budgets, concurrency limits,
bounded caches and a 200-card page limit. notification queues coalesce hourly
duplicates and cap the backlog per recipient, note, project and deployment. a
recipient gets at most 200 queued events per day, and the deployment at most
20,000. delivery drops rows after 20 failed attempts or the longer of seven
days and nine digest intervals, allowing long digest intervals to become due.
`NOTIFICATIONS_PAUSED=true` pauses enqueue and delivery. webhooks neutralize
mention syntax and post at most 20 times per minute.

rate limits do not replace edge protection. keep edge connection and body
limits, volume quotas and disk alerts enabled, and set `TRUSTED_PROXIES` as
described in [rate limiting](operations.md#rate-limiting). the editor keeps
collaboration state in one process, so adding replicas does not substitute for
these controls.

## model boundaries and secrets

`MODEL_ALLOWED_ORIGINS` lists exact https origins for board-configured bots. each connection checks every
dns answer and rejects private, loopback, multicast and special-use addresses;
tls verifies the original hostname. redirects, url credentials, queries and
fragments are refused. responses must be uncompressed json of at most 1 MiB.
`MODEL_ALLOW_LOOPBACK=true` admits allowlisted numeric loopback origins, for
development only. put hosted services behind an outbound network policy as an
independent boundary.

an optional deployment-managed model handles short proposed-change summaries.
the board sends its credential and request to a fixed hostname through a
loopback HTTP proxy. the proxy must reach that hostname over an encrypted
private connection with access restricted to the provider's address and port.
only the deployment can set the destination, proxy port and credential. project
permissions, moderation checks, model budgets and response limits apply to
these summaries. see [configuration](configuration.md#settings-page-and-review-bots).

all model consumers reserve durable daily call and conservative token budgets
before dispatch. attempts always count toward the call limit and cooldown.
work stopped before dispatch and failures to establish a tcp connection return
the token reservation. http errors, failures after connection and invalid
responses keep
it, since the provider may have processed the request. these are conservative
reservations rather than measured usage; set spending limits with the provider
as well.
`MODEL_AUTOMATION_DISABLED=true` stops all model use. each poll makes at most
four review calls, one per project, and rotates which projects and bots go
first. corpus text is passed as data, and model output never authorizes
publication or moderation.

on-demand project consistency reviews require a board admin session and csrf
protection. they can include public drafts without changing their approval
state. admission, visibility and moderation checks still apply, as do the model
budgets and cooldowns. opening the settings page makes no model request.

store a random 32-byte base64 `SPECDOC_SECRET_KEY` outside postgresql and keep
it in your secret backup. provider keys are encrypted with authenticated
encryption bound to the bot identity. changing the key without re-encrypting
stored credentials makes them unreadable. rotating a provider key through
`/bots` replaces the encrypted value. bot configuration changes, token issuance
and revocation, and deletion are audited without storing credential values.

the editor discards provider tokens after sign-in. the optional gitlab snippet
integration keeps an encrypted access token only when a separate external
`CMD_OAUTH_TOKEN_KEY` is set ([configuration](configuration.md#editor));
encryption is bound to the provider, provider subject and local account id.
gitlab sign-in works without the key.

high-confidence private-key, github-token and aws-access-key patterns are
blocked before publication or external review. this is not a complete secret
detector; rotate any exposed credential immediately.

`maintenance.js redact-history` removes retained local bodies but keeps receipt
hashes and decision provenance. set `MAINTENANCE_DATABASE_URL` to a
maintenance-only connection whose role owns both the editor and board tables or
inherits from their owners, with search path `board_schema,editor_schema`.
preview the targets:

```sh
node maintenance.js redact-history --note NOTE_ID
```

correct the current text, stop both services, and review the preview's shared
snapshot references and current content hashes before applying:

```sh
node maintenance.js redact-history --note NOTE_ID --apply --offline \
  --actor NUMERIC_GITHUB_ID --reason 'Remove exposed credential history' \
  --expected-hash NOTE_ID=SHA256_FROM_PREVIEW
```

repeat the note and hash pairs when a shared snapshot requires several targets.
the command makes affected notes private and hidden and scrubs retained local
text, including general discussion messages, complete map documents and
checkpoint messages whose recorded sources include an affected note. those shared artifact receipts keep their
hashes, source candidate ids, destinations and authorization timestamps, plus a
redaction marker. discussion messages keep their identities and timestamps,
with a notice in place of the removed text. unrelated receipts are untouched.
the command leaves the corrected current text in place and does not reach uploads, logs or the
external copies listed under [moderation](#moderation-and-spam).

## mcp and monitoring

mcp reads stay inside the configured repository and the roots listed in
`SPECDOC_ALLOWED_ROOTS`. nested manifests, bundle files and git metadata are
checked against those roots before reading. git configuration includes, filters
and object alternates are refused, so serve mcp from a self-contained checkout.
writes also require `SPECDOC_ALLOW_WRITES=true`, a bot token and exact
`SPECDOC_WRITE_NOTES` grants. give each agent process only the roots and note
ids it needs.

anonymous health replies contain only `ok`. detailed `/statusz` requires an
admin session or a `MONITORING_TOKEN` bearer of at least 32 characters. monitor
quota refusals, moderation backlog, provider failures, storage pressure and
notification drops. ci audits dependencies, builds the board image on its
pinned node release, and runs regression tests for authorization races and
security boundaries.
