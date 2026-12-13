# specification change preview

a change bundle describes a proposed handoff between specification documents.
the preview reads the bundle's local sources, shows their diffs and checks the
declared obligation transfers, capabilities, relations and rules. it changes no
files, approvals, publication or retirement state; those follow the
[specification change process](spec-change-process.md).

```sh
specdoc context preview --config change.json --format json
specdoc context preview --config change.json --require-valid --max-tokens 20000
specdoc schema context.preview --format json
```

the preview works offline, without the optional native symbol-index
dependencies, and runs no check commands or project scripts. the mcp `preview`
tool takes the same `config`, `require_valid` and `max_tokens` inputs and skips
the board and index refresh. it reads only inside the configured repository and
`SPECDOC_ALLOWED_ROOTS` ([configuration](configuration.md#specdoc-mcp)) and
refuses git repositories that configure filters, config includes or object
alternates.

any `error` diagnostic makes `structurallyValid` false. a normal preview still
returns the packet; `--require-valid` fails with `INVALID_CHANGE` instead and
keeps the packet in the error. structural checks cover only the declared
inputs. they cannot show that a transfer preserves behavior (ip conversion can
move to a validation rule that never defines conversion), that the change is
approved or that code conforms. the packet always reports `readOnly: true`,
`publicationAttempted: false`, `semanticPreservationVerified: false` and
`authorityVerified: false`.

## sources

the bundle names its sources and the obligations the change affects. paths
resolve relative to the bundle file. replace the placeholders with full git
commit ids and SHA-256 values.

```json
{
  "schemaVersion": 1,
  "title": "Separate representation and decoding",
  "inventory": {
    "reviewed": false,
    "notes": "Review stories, defaults and exclusions as well as labeled rules."
  },
  "sources": [
    {
      "id": "original",
      "reference": "example/specs#15",
      "base": {
        "repository": "../requirements",
        "revision": "FULL_COMMIT_ID",
        "path": "specs/model.md"
      },
      "candidate": null
    },
    {
      "id": "model",
      "base": null,
      "candidate": {
        "file": "drafts/model.md",
        "sha256": "SHA256_OF_CANDIDATE"
      }
    }
  ],
  "obligations": [
    {
      "id": "original-model",
      "from": {"source": "original", "selector": {"label": "FR-001"}},
      "disposition": "moved",
      "to": [{"source": "model", "selector": {"label": "FR-001"}}]
    }
  ],
  "provides": [],
  "requires": [{"capability": "document.decode", "consumer": "model"}],
  "relations": [{"type": "supersedes", "from": "model", "to": "original"}]
}
```

whatever the sources contain, this bundle reports at least two errors:
`INVENTORY_NOT_REVIEWED`, because `inventory.reviewed` is false, and
`MISSING_CAPABILITY`, because nothing provides `document.decode`.

every source sets both `base` and `candidate`, and at least one must be
non-null: `base: null` is an addition, `candidate: null` a proposed removal.
either side can be a git snapshot: a local repository, a full commit id and a
repository-relative file path. a candidate can instead be a local regular file
with its expected `sha256`. uncommitted edits in a checkout never replace a git
snapshot's bytes.

the packet records each git source's commit, blob, path and SHA-256. a git
source must be a regular file in its commit, not a symlink, directory or
submodule. a local file must be a regular file with no symlink in its path; it
is read once and must match its `sha256`. a source that is missing or fails
these checks stops the preview with `INVALID_CHANGE_SOURCE`. git replacement
refs are ignored, and `GIT_NO_LAZY_FETCH` disables fetching objects missing
from a partial clone. git honors that variable from 2.45, and from 2.39.4,
2.40.2, 2.41.1, 2.42.2, 2.43.4 and 2.44.1 on their maintenance lines; earlier
releases can still fetch.

a git snapshot may name a local `currentRef`. if that ref no longer points at
the pinned commit, the preview reports a `BASE_REF_MOVED` error. separately, a
checkout whose `HEAD` differs from the pinned commit gets a `HEAD_DIFFERS`
warning. the preview reads the pinned commit in both cases and never fetches or
rebases a ref.

an optional `reference` records a source's publication identity, `owner/repo#N`
or a name starting with a letter, and is never derived from a filename.
selectors, capabilities and relations accept a source's `id` or `reference`; a
name that matches several sources is `AMBIGUOUS_REFERENCE`. labels are scoped
to their source, so `FR-001` can appear in two documents but not twice in one
(`DUPLICATE_LABEL`).

## obligations

a selector picks one `FR-` or `SC-` label or an exact line range:

```json
{"source": "original", "selector": {"startLine": 19, "endLine": 21}}
```

`from` selectors resolve against the base and `to` selectors against the
candidate; the packet returns each selected excerpt with its source identity.
labels come from top-level list items that begin with `FR-` or `SC-` and a
number, at most 512 per source. a base label is affected when the candidate
drops or repeats it, or changes its list item or the text of the sections
containing it. each affected label needs exactly one disposition
(`UNASSIGNED_OBLIGATION` if missing), and one line range may cover at most one
affected label. removing a source affects all of its labels.

`retained`, `moved` and `amended` need at least one destination in `to`, and
`split` needs two or more. `deferred` and `withdrawn` take none. a deferral
needs `owner` and `rationale` and is always a `DEFERRED_OBLIGATION` error, as
the obligation stays unresolved. a withdrawal needs `rationale` and reports a
`WITHDRAWAL_NEEDS_REVIEW` warning.

obligations in stories, scope paragraphs, defaults or exclusions carry no label;
add line-range dispositions for them. set `inventory.reviewed: true` once
someone has checked the documents for such obligations; until then the preview
reports `INVENTORY_NOT_REVIEWED`. `reviewedBy` is free text.

## capabilities and relations

a provider declares a capability with a selector into its candidate:

```json
{
  "provides": [
    {"capability": "document.decode", "source": "decoder", "selector": {"label": "FR-001"}}
  ],
  "requires": [
    {"capability": "document.decode", "consumer": "model", "provider": "decoder"}
  ]
}
```

a requirement is met only by a `provides` entry for its capability; an existing
document without one leaves it `MISSING_CAPABILITY`. providers and consumers
need a candidate, so a proposed removal can be neither. with several providers,
set `provider`, or the preview reports `AMBIGUOUS_CAPABILITY`.

a relation has a `type`, a `from` source with a candidate and a `to` source.
malformed, unresolved and repeated relations are errors (`INVALID_RELATION`,
`UNRESOLVED_RELATION`, `DUPLICATE_RELATION`).

| type | `to` can be a proposed removal | cycle | in `consistencyReview` |
|---|---|---|---|
| `normative` | yes | warning | yes |
| `implementation` | no | error | yes |
| `publication` | no | error | no |
| `supersedes` | yes | error | yes |

publication cycles need a separately reviewed coordination design.
`consistencyReview` lists related pairs whose requirements a reviewer should
compare.

Each `depends-on` entry in candidate frontmatter adds an `implementation`
relation. The field accepts a single reference, a comma-separated string or a
YAML list, with up to 512 entries. `supersedes` accepts one reference. Both
fields accept a selected source's ID or reference. For a publication number
such as `12` or `"#12"`, the preview uses the declaring candidate's
`namespace` or the project in its source `reference`. When both identify a
project, they must agree. The resulting reference, such as `owner/repo#12`,
must identify exactly one selected source. In the bundle's `relations`
array, use string IDs or references for `from` and `to`.

Declare each relation once. Repeating it in frontmatter and in the bundle
produces `DUPLICATE_RELATION`. If one listed prerequisite already depends
on another, remove the inherited entry. The preview reports it as
`REDUNDANT_DEPENDENCY` when it can trace the path through `implementation`
relations among the selected candidates.

## rules and exceptions

a `forbid-relation` rule reports `FORBIDDEN_RELATION` for each relation of its
`relation` type from a `from` source to a `to` source, including relations from
frontmatter; it does not read code or cargo manifests. `governing` selects the
candidate excerpt that states the rule. `governing`, `from` and `to` name
candidate sources by `id`. an empty `from` or `to` fails the rule unless it
sets `required: false`. the preview has no built-in rules; `model-boundary`
below is an example.

```json
{
  "stage": "foundation",
  "asOf": "2026-10-23",
  "rules": [
    {
      "id": "model-boundary",
      "governing": {"source": "constitution", "selector": {"startLine": 3, "endLine": 5}},
      "type": "forbid-relation",
      "relation": "implementation",
      "from": ["model"],
      "to": ["decoder"],
      "required": true
    }
  ],
  "exceptions": [
    {
      "rule": "model-boundary",
      "version": "VERSION_FROM_RULE_CHECKS",
      "scope": ["model"],
      "stage": "foundation",
      "owner": "model maintainers",
      "rationale": "Decoding moves out of the model in the next stage.",
      "decision": "example/specs#16",
      "expires": "2026-12-31"
    }
  ]
}
```

an exception records an accepted violation; the violation stays an error. the
fields shown are required, except that `revisit` can replace `expires`
(`YYYY-MM-DD`) or accompany it. copy `version` from the rule's
`ruleChecks[].version` after a first preview. it hashes the rule and its
governing source, so editing either invalidates the exception. `scope` is a
nonempty subset of the rule's `from` and `to`, `stage` must match the bundle's
`stage`, and `expires` needs the bundle's `asOf` and must not be earlier.
mismatches and expired exceptions are errors, and even a valid exception
reports an `EXCEPTION_AUTHORITY_UNVERIFIED` warning.

## output and limits

cli json returns the packet under `data`. mcp returns the text summary in
`content` and the packet, minus its `text` field, in `structuredContent`. an
`INVALID_CHANGE` error keeps the packet in cli `error.details.packet` or in mcp
`structuredContent` with `isError: true`. the packet holds source identities,
full diffs, selected excerpts, obligation, capability and relation results,
rule checks and diagnostics; the text summary lists only the changes,
dispositions and diagnostics.

`max_tokens` defaults to 6,000 and accepts 500 to 32,000. the estimate counts
the compact json packet, including the cli envelope, at four characters per
token; mcp transport framing is not counted. the preview returns the whole
packet or fails with `BUDGET_TOO_SMALL` and the required budget. it never clips
a diff, excerpt or diagnostic; narrow the bundle or raise the budget instead.

a bundle holds at most 32 sources, 512 dispositions, 256 provisions, 256
capability requirements, 512 relations, 64 rules and 64 exceptions. the bundle
file can be up to 512 KiB and each source up to 256 KiB. a whole-file addition
or removal puts the entire file in its diff, so at the 32,000-token maximum it
fits only up to about 118 KiB of typical markdown; larger sources fit when the
diff is small.

the packet `id` hashes only the normalized bundle declaration
(`identityScope: normalized-bundle-declaration`), not the observed source state
or the results.
