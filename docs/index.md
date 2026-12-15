# specdoc

specdoc adds inline review and approval to collaborative markdown notes.
it uses [hedgedoc](https://hedgedoc.org) for editing and a board to track
review and publication. authors can edit together while reviewers comment
and suggest changes. approved specs become pull requests in their target repo.

![spec board with draft, review, and approved lanes](board.png)

![editor with criticmarkup suggestions and margin comments](editor.png)

## the short version

a note becomes a spec via frontmatter `tags: [spec, <status>]` with statuses
`draft`, `ready-for-review`, `in-review`, `approved`, `implemented`. reviewers
and quorum come from `.specs/roles.yml` in the branch-protected target repo. a
comment thread starts the review. once quorum is met and every thread is
resolved, the board locks the note and opens a pr. a commit containing
`Implements: owner/spec-repo#N` marks a feature implemented.
[top-level specs](spec-lifecycle.md#top-level-specs) and
[code traits](spec-lifecycle.md#code-traits) have no implementation stage.

## where to go next

- finding a spec and seeing what moved: [reading the board](board.md)
- reviewing or writing a spec: [spec lifecycle](spec-lifecycle.md)
- putting your repo on the board: [onboarding a repo](onboarding.md)
- running a deployment: [architecture](architecture.md),
  [bootstrap](bootstrap.md), [configuration](configuration.md),
  [operations](operations.md), [security and moderation](security.md),
  [dependency advisories](dependency-security.md)
- changing it: [contributing](contributing.md),
  [local development](local-dev.md), [releases](release.md)

## license

AGPL-3.0 (see [LICENSE](https://github.com/pfeifferj/specdoc/blob/master/LICENSE)).
the editor is a hedgedoc derivative and keeps its license;
`editor/critic.bundle` holds the fork's commits over the upstream base tag
recorded in `editor/UPSTREAM`, which together are its corresponding source.
