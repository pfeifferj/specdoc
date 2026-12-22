# specdoc cli

read specs, edit raw markdown notes, contribute bot reviews, and retrieve code
context from a terminal or coding agent. requires node 22 or newer.

build an installable package from the specdoc repository:

```sh
cd cli
npm ci
npm pack
npm install --global ./specdoc-cli-0.1.0.tgz
```

browser login requires device authorization support on the editor; installing
this package does not update the server. sign in by opening the
link printed in your terminal:

```sh
specdoc auth login \
  --editor-url https://md.example.com \
  --board-url https://specs.example.com
specdoc auth status --format json
specdoc spec list --limit 20 --format json
```

generate trailers from a published path and its spec repository:

```sh
specdoc spec trailers core/201-lease --namespace owner/specs
specdoc spec trailers core/201-lease --namespace owner/specs --complete
```

the first prints `Spec:`. completion also prints `Implements:` using the
original merged publication pr. `--check-ref owner/specs#83` checks a supplied
completion reference against that mapping. the lookup refuses stale, missing
or ambiguous data. the lookup never guesses from filename digits.
published traits such as `traits/lease-clock.md` accept a `Spec:` reference.
only feature specs support completion.

`spec list --fields title,kind,abstract,when,traitError` shows each trait's
description, activity and any format error. `context search` matches the
activity too. `context query` keeps each trait together as one section and
selects it by task terms or reference. use `context pin` with a merged
`traits/<slug>.md` file to keep the reviewed version for a task.

login stores an expiring author token in the os keyring. linux uses secret
service. choose `--storage file` explicitly when no keyring is available.
installing with `--omit=optional` supports remote operations and file storage.

```sh
specdoc note checkout NOTE_ID --output spec.md
# Edit spec.md, keeping its .specdoc.json state file.
specdoc note diff --state spec.md.specdoc.json --body-file spec.md
specdoc note update --state spec.md.specdoc.json --body-file spec.md --format json
```

updates preserve the original ETag. if the server reports a conflict,
reconcile the change before submitting a new operation. if a response is lost,
use the reported operation key to recover the result:

```sh
specdoc operation get OPERATION_KEY --identity author --format json
```

board administrators can use `note admin-edit` for a locked spec. it displays
the diff and requests browser authorization for that exact correction,
with a required reason and operation UUID. see the [admin edit workflow](../docs/cli.md#admin-edits)
for its checkout, authorization and retry instructions.

read a public **Discussion** thread without signing in. an editor link
ending in `#discussion-17` also selects thread 17.

```sh
specdoc discussion get NOTE_ID --thread 17 --format json
```

to resolve or reopen a thread, sign in with `--discussions` on an updated
editor. this adds `discussions:write` to the default note permissions.
existing tokens keep their original scopes. use the version you reviewed.

```sh
specdoc auth login --discussions
specdoc discussion resolve NOTE_ID --thread 17 --version 2
```

`discussion resolve` and `discussion reopen` follow board permissions.
see [discussion threads](../docs/cli.md#discussion-threads) for pagination,
version conflicts and retries.

project approvers can request `specs:approve` at login. add `--discussions`
to keep discussion access.

```sh
specdoc auth login --approvals
specdoc spec get NOTE_ID --revision current --format json
```

read `data.content` and use `data.contentHash` from the same response as
`REVIEWED_HASH`. approval resolves inline comments and can trigger publication.

```sh
specdoc spec approve NOTE_ID --expected-hash REVIEWED_HASH
```

see [approving a spec](../docs/cli.md#approving-a-spec) for a worked example
and how to check whether a vote counted.

commands and flags use exact spellings. json results go to stdout; structured
errors go to stderr. exit codes are 0 (success), 2 (usage), 1 (failure), and
130 (interruption). stdin is explicit with `--body-file -` or `--token-stdin`.
help and command schemas work offline:

```sh
specdoc --help
specdoc schema note.update --format json
```

the repository's `docs/cli.md` covers configuration, bot identities, recovery,
and context commands. server-side login and receipt support require the
corresponding editor and board updates.
