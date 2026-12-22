# changelog

## unreleased

### changes

- `specdoc spec approve` checks the reviewed version with `--expected-hash`
  and resolves its inline comments. update the editor and request approval
  access with `specdoc auth login --approvals`. if the editor cannot reach
  the board's public url, set `CMD_SPEC_BOARD_INTERNAL_URL` on the editor.
- the editor's approval menu flags names with no current vote, including
  names left over from a previous review round.
- `specdoc spec get --revision current` returns the latest saved text
  without waiting for the next board poll.
- Projects can enable **Unlock spec** for members of the repository's GitHub
  organization with `SPEC_UNLOCK_ORGS`. Unlocking a spec the board locked
  on approval lets all signed-in users edit it. Owner locks stay in place.
- Read public Discussion threads with `specdoc discussion get`. To resolve
  or reopen threads with an updated editor, run `specdoc auth login --discussions`
  or choose discussion access when creating a token. Existing tokens keep
  their permissions.
- choose **New spec** then **Code trait** to review one recurring code
  pattern in ensured's trait format. a person merges the resulting
  `traits/<slug>.md` pull request even when automatic publication is enabled.
- Review reminders skip the spec owner and stop when a spec leaves review.
  Digests still explain when an earlier approval no longer counts.
- Each board lane shows its five most recently edited specs. Expand older
  specs in any lane or search across the board.
- Switching the project's `feedback-bot` preserves votes on the same spec.
  After an upgrade, the board counts a stale vote again if it can verify
  that only the bot changed, using the previous bot name if one was set.
  If that restores quorum, the board can open the publication PR and merge
  it when configured auto-merge checks pass. Changes to other settings in
  `roles.yml`, including approvers and quorum, still need fresh approval.
- Spec maps show direct prerequisites. Before publication, the board flags
  a `depends-on` entry already covered by another listed prerequisite.
- Opening a Discussion thread on a ready spec moves it to **In review**, just
  like an inline comment. Closing the last thread returns it to **Ready for
  review** unless someone selected **Start review**.
- The editor keeps the **Implemented** status when you open Discussion on a
  spec whose implementation has merged.
- Closing a reviewed comment in the first heading keeps the vote when the
  spec takes its title from that heading.
- Submitting a revision on a ready spec with an open Discussion now marks it
  **In review**, or **Approved** when the project requires no votes.
- **Approve** now resolves the open inline comments in the version you reviewed.
  You can still read their replies under **Show resolved**. Suggestions need a
  separate **Accept** or **Reject**.
- Closing an inline thread that was open at approval keeps the reviewer's vote.
  New replies, comments and wording edits still need review.
- the board can filter to published feature specs **Waiting to be implemented**
  or narrow the list to work that is **Ready to implement**.
- request revisions on approved or implemented specs without unlocking them
  or making approvals stale. the owner can preview and submit the change for
  review, or dismiss the request without editing the spec.

- code-review amendments open discussions on their target specs as soon as
  a review finishes. open amendments appear on board cards and block
  publication and checkpoints containing the spec. the editor links to the
  source pull request while available.
- the spec library has a browsable relationship graph. select a spec to see
  what it depends on, what needs it and what it supersedes.
- administrators can find **Review bots** from the account menu and settings
  throughout their session, with sign-in returning to the selected project.
- the board's approval count and **To review** show specs in the selected project
  that still need approval from your account.
- board administrators can submit locked-spec corrections from the cli with
  authorization for the exact edit and recovery after an interrupted save.
- board administrators can edit locked specs with a recorded reason. the edit
  preserves ownership and permissions, refuses conflicting changes, and keeps
  an audit record of the administrator and the saved versions.
- invalid spec references appear as a short warning on board cards. expand it
  to see the affected line, correction guidance and a link to the spec.
- the board account menu shows the signed-in user's GitHub profile picture.
- the editor can display GitHub profile pictures with its default privacy
  settings. it shows a local letter when the picture is unavailable.
- approved publication prs refresh from the current base branch before merging,
  even when github's pr metadata still names an older base commit.
- generate commit trailers from a published spec path with `spec trailers`,
  and check a supplied completion reference against its original publication.
  board, feedback and history readers recognize `Implements:` trailers while
  retaining legacy completion references.
- authors can update a saved note from the cli while viewers keep it open.
  connected editors receive the change without losing pending edits; unsaved
  changes and stale checkout versions still prevent an overwrite.
- approved publications can merge through a service credential's configured
  github ruleset exemption after their required checks pass. credentials with
  broader bypass grants can also bypass additional github requirements.
- milestone links to the board retain the project and include implemented specs.
- sidebar and in-document contents links keep the spec when copied or opened
  in a new tab.
- editor toolbar actions and the markdown input have accessible names, and
  toolbar actions can be reached and activated with the keyboard.
- the **Discussion** panel's sign-in prompt links directly to github sign-in,
  including prompts beside unsent drafts. sign-in opens a separate tab while
  a draft has text so it remains available to copy before refreshing the note.
- admins can run a consistency review from **Review bots** for all active specs in
  a project, including drafts and implemented work. findings appear in shared
  discussions; repeated findings preserve their resolution.
- model requests stopped before dispatch and connection failures before tcp
  connects return their token reservation. daily attempt limits and cooldowns
  still apply.
- bots can configure json format, reasoning effort, temperature, the token-limit
  parameter and a full completion url. existing request defaults are preserved.
  malformed or incomplete model output fails without creating findings.
  changing a bot's endpoint url or url type clears its saved api key unless a
  replacement is supplied.
- checkpoint overlap checks and summaries refresh after bot configuration changes.
  analyses that select one bot now choose consistently by name.
- implementation feedback can review large merged prs across multiple polls.
  it splits the final patch by file, hunk or line range and proposes amendments
  after checking the complete review. PR label changes preserve progress,
  and placing one amendment keeps its siblings queued. retry a review
  from the board container. upgrading refreshes active analyses and unplaced
  proposals. reviews with older saved batches restart once.
- documentation follow-ups resume large assessments at the next unfinished
  batch. changes that exceed collection limits stop with `docs-evidence-limit`.
  complete files and patches count toward the source limit. json escaping
  counts toward the combined input limit.
  migrate the board database to schema 15 before starting the new worker.
- projects can enable documentation follow-ups for merged implementation prs.
  specdoc proposes updates to selected markdown files and links the docs pr
  from the source pr for the author's review.
- feedback retention works with restricted database roles. `/statusz` returns
  503 while a feedback task is failing.
- privileged database functions ignore caller-created temporary types.
- optional pr intake posts a specdoc proposal link and closes outside prs.
  active organization members and the configured app bot are exempt.
  intake repositories require app authentication for publication.
- projects can enable automatic merging of specdoc publication prs after their
  configured checks pass. the board verifies the approved document and current
  review state before merging. a newly approved change can replace its initial
  pr while that pr is still unmerged.
- the editor's **Discussion** panel supports general threads, replies, resolution
  and approval history. open threads block publication.
- cross-spec conflicts and overlaps share one **Discussion** thread on both specs,
  with quoted requirements and saved source text. open threads block publication
  of either spec and checkpoints that include it. resolving one clears both
  blocks; repeated model findings preserve that decision.
- failed review saves retry the original response without extra model calls or
  duplicate comments. delivery progress survives restarts.
- **History** shows saved revisions and their diffs inside the editor. unsaved
  discussion drafts survive panel switches and failed requests.
- contributors can generate a proposed-change summary from the diff and
  discussion. summaries remain advisory and use only recorded reasons.
- deployments can use a dedicated model for short proposed-change summaries
  on specs without discussion.
- pending approvers receive a reminder after 24 hours, once per review version.
  `REVIEW_REMINDER_HOURS=0` disables reminders.
- upgrade the editor and board together, and run the board database migration
  before starting the new board. migration and startup require
  `SPECDOC_SECRET_KEY` when model credentials are stored.
- an approval stops counting when the note's text, title, project, area, kind,
  `depends-on` or `supersedes` changes, or when the project's `roles.yml`
  changes. approvals given before the upgrade no longer count.
- only notes whose owner's github account is listed under `authors` or
  `approvers` in `roles.yml` can be approved, published, reviewed by bots or
  trigger mail. notes that guests cannot read (`limited`, `protected`,
  `private`) are never approved or published.
- a `supersedes` retires the old spec only once the replacement's pr has
  merged. specs retired before the upgrade show on the board again, because
  their retirement has no verified merge record. admins can reverse a
  retirement by posting a reason to `/admin/specs/NOTE_ID/unretire`.
- invalid `depends-on` and `supersedes` values, such as an unquoted `#N`,
  duplicates, self-references or a `supersedes` naming a spec in another
  project, show on cards, in the read apis and as checkpoint blockers, and
  block publication until fixed.
- checkpoint overlap findings include specs linked by `depends-on` or
  `supersedes`; a declared relation no longer hides a conflict.
- existing board sessions end on upgrade. sessions last 8 hours instead of 30
  days, admin and moderator actions need a sign-in within the last hour, and
  sign-in requires `SPEC_BOARD_BASE_URL` and refuses requests for other hosts.
  existing editor sessions need a new sign-in before using administrator
  overrides in discussions.
- signed-in readers can report a card. admins and the accounts listed in
  `BOARD_MODERATOR_IDS` handle reports at `/moderation`, where they can hide
  notes, suspend accounts and block uploaded files; the editor enforces these
  decisions.
- the editor refuses edits that put a private key, github token or aws access
  key into a public note, and the board neither publishes such text nor sends
  it to review bots.
- review bots call only https endpoints that resolve to public addresses.
  model calls, failed ones included, are capped per day at 100 in total and 25
  per project (`MODEL_DAILY_CALLS`, `MODEL_PROJECT_DAILY_CALLS`) and at
  2,000,000 and 500,000 tokens (`MODEL_DAILY_TOKENS`,
  `MODEL_PROJECT_DAILY_TOKENS`). `MODEL_AUTOMATION_DISABLED=true` stops them.
- digests go only to email addresses verified on the recipient's github
  account. digests queued before the upgrade are dropped, and unsubscribe links
  in earlier mail return 400. `NOTIFICATIONS_PAUSED=true` stops queueing and
  sending. webhook posts no longer trigger @mentions and are capped at 20 a
  minute.
- daily and weekly digests retain queued events long enough to become due,
  including during continued activity. expired events are never sent.
- `/healthz` and anonymous `/statusz` return only `ok`; `/statusz` details need
  an admin session or a `MONITORING_TOKEN` bearer token of at least 32
  characters. board responses deny framing and, with an https
  `SPEC_BOARD_BASE_URL`, set hsts for a year.
- add `node maintenance.js redact-history`, which erases a note's earlier text
  from editor revisions and the board's stored copies while both services are
  stopped. it keeps hashes and audit records, makes the note private and
  hidden, and only previews without `--apply`.
- a bot token alone no longer enables the mcp bot tools (`read_note`,
  `comment`, `suggest_edit`, `reply`): they also need
  `SPECDOC_ALLOW_WRITES=true` and the note ids in `SPECDOC_WRITE_NOTES`, and act
  only on those notes. mcp reads stay inside the configured repository and the
  directories in `SPECDOC_ALLOWED_ROOTS`, and refuse symlinked paths, object
  alternates and git config with includes or filters. `--out` writes only new
  files inside those directories.
- node 24.22.1 replaces node 20 in the board and editor images; the `specdoc`
  cli needs node 22 or newer. editor advisories that remain open, and the
  optional integrations they affect, are listed in
  [dependency advisories](docs/dependency-security.md).
- the editor's default csp loads images, media and frames only from the editor
  itself, so remote images, github avatars and youtube, vimeo and gist embeds no
  longer show. pdf embeds are off, and other sites can frame the editor only
  with `CMD_CSP_ALLOW_FRAMING=true`. notes lose `<style>`, `style` attributes
  and `<iframe>`. katex replaces mathjax, and the reveal speaker view is gone.
- uploads to the editor need sign-in unless `CMD_ENABLE_UPLOADS=all`, refuse
  svg and take one image of up to 5 MiB (`CMD_UPLOAD_MAX_BYTES`). the
  filesystem store stops accepting files at 512 MiB (`CMD_UPLOAD_QUOTA_BYTES`)
  or 10,000 files, counting existing ones. the editor accepts 256 live
  connections, 32 per network address (clients behind one reverse proxy share
  one) and 32 per note; see [security limits](editor/README.md#security-limits).
- yaml frontmatter larger than 8 KiB is ignored by the editor and the board.
- the editor no longer keeps sign-in oauth tokens and deletes stored ones on
  upgrade; gitlab snippets need `CMD_OAUTH_TOKEN_KEY` and a new gitlab sign-in.
- add `specdoc context preview` and the mcp `preview` tool, which show the
  diffs in a local spec change bundle and check its declared requirement
  transfers and relations without contacting the board.
- add `specdoc context build` and the mcp `build` tool, which list the build,
  test and ci targets declared in cargo, npm, make, shell test and github
  workflow files, with source lines, without running them.
- context commands show commits with a `Spec: <path>` trailer as work toward a
  spec, separately from `implements` commits, which mark it complete; trailer
  paths that match no spec are listed as unresolved.
- add `specdoc context pin` to record a task's requirements at fixed git
  revisions. with `--manifest`, context commands and mcp tools read those
  revisions instead of the board, so resumed sessions and other agents see the
  same text. pinned cli context commands need no board url.
- context reports use `null` for an unknown dirty state and list uninspected
  submodules as coverage gaps, instead of reporting their checkout as clean.
- `context query` and the mcp `context` tool report where each section came
  from, when the board was read and what was omitted or missing;
  `--require-complete` fails when a pinned manifest's required context is
  incomplete.
- style cli browser authorization, confirmation and error pages consistently
  with specdoc, with optional deployment themes through `CMD_THEME_DIR`.
- add the installable `specdoc` cli for public specs, guarded author edits,
  bot reviews, and code context, with offline help and structured output.
- add browser device login that authenticates local or remote terminals,
  expiring tokens, os-keyring or explicit private-file storage, and token status
  and revocation.
- check deployed browser-login support before touching credential storage;
  explain missing server routes and preserve http errors from html responses.
- add durable public operation receipts and bounded retries, preserving
  original edit guards and preventing duplicate writes after lost responses.
- share clients and context implementations between the cli and mcp while
  keeping remote cli commands independent of repository indexing.

- support deployment-owned themes, display names and old-host redirects.
- default the mcp client to localhost; configure `SPECDOC_URL` for a hosted board.

- collect and save verified github emails at sign-in, prefer the primary address,
  and wait for missing commit emails before publishing author and reviewer credits.
- honor commenters' commit-author email preferences separately from notification
  delivery settings and keep display names separate from github logins.
- keep comment and suggestion cards above the editor in split view, with their
  controls reachable while scrolling or resizing the preview.
- include the frontmatter repair helper in the board image and build that image
  in ci so missing runtime files fail before deployment.
- prevent the comment and suggestion tools from inserting review markup in yaml
  headers or before their opening delimiter, which could hide specs from the board.
- automatically repair existing specs with comments before the yaml header during
  an editor upgrade, preserving comment text, attribution and note permissions.
- keep affected specs visible on the board before the editor repair runs, while
  continuing to count their open review comments as publication blockers.
