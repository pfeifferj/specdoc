# specdoc

<img src="docs/mascot.png" alt="specdoc mascot" width="140" align="right">

specdoc adds inline review and approval to collaborative markdown notes.
it uses [hedgedoc](https://hedgedoc.org) for editing and a board to track
review and publication. authors can edit together while reviewers comment
and suggest changes. approved specs become pull requests in their target repo.

![spec board with draft, review, and approved lanes](docs/board.png)

![editor with criticmarkup suggestions and margin comments](docs/editor.png)

## workflow

a note becomes a spec via frontmatter `tags: [spec, <status>]` with statuses
`draft`, `ready-for-review`, `in-review`, `approved`, `implemented`.
reviewers and quorum come from `.specs/roles.yml` in the branch-protected
target repo. a comment thread starts the review. once quorum is met and every
thread is resolved, the board locks the note and opens
`specs/NNN-slug.md` as a pr. a commit containing `Implements: owner/spec-repo#N` closes
the loop using the original publication pr number.

full walkthrough: [spec lifecycle](docs/spec-lifecycle.md). adding a repo:
[onboarding a project](docs/onboarding.md). the
[cli](docs/cli.md) in `cli/` lets people and coding agents read and edit specs,
sign in through a browser, and inspect implementing code. the optional
[mcp server](docs/context-graph.md) in `mcp/` shares its clients and context engine.

## license

AGPL-3.0 (see [LICENSE](LICENSE)); the editor is a hedgedoc derivative and
keeps its license. `editor/critic.bundle` holds the fork's commits over the
upstream base tag. bundled Source Sans Pro fonts are SIL OFL 1.1
([spec-board/fonts/LICENSE](spec-board/fonts/LICENSE)).
