# checkpoints

specs accumulate. spec 12 says one thing, spec 31 later says something that
partly replaces it, and both sit approved in the same repo. a reader pointed at
`specs/` on the default branch gets a corpus that contradicts itself.

a checkpoint is a git tag on the project's repo, `specs/v1`, `specs/v2` and
so on, recording the published tree after its checkpoint checks and review.
the checks cover declared relations and recorded publication state; they do
not prove that every requirement agrees. pin a reader to a checkpoint instead
of the moving default branch:

```sh
git checkout specs/v3
cat specs/README.md     # the map, frozen at that cut
git show specs/v3       # the manifest, and what changed since v2
```

the tag prefix keeps these clear of the repo's own release tags, and of
[releases and rebases](release.md), which covers the specdoc images, not spec
content.

a checkpoint describes the published tree. a spec still in review, or an edit
ahead of its published revision, waits for a later checkpoint. an unresolved
discussion shared with a spec already in the tree does block a cut.
an open code-review amendment on a published spec also blocks the cut,
including while its editor copy is back in review. resolve the thread in
that spec's **Discussion** to clear the block.

## what blocks a cut

`/checkpoints` on the board lists every project and what it still owes; each
name links to the page you cut from. the blockers check the relations authors
declare with `supersedes` and `depends-on`, and the repo tree against the
board's record.

| blocker | what it means | how to clear it |
|---|---|---|
| `invalid-relation` | the live note of an approved or implemented spec has a malformed, commented-out, duplicate or self-referencing reference, or a cross-project `supersedes` | correct the relation in the note |
| `unresolved-ref` | a spec's `supersedes` or `depends-on` names a number no spec has | fix the reference in the note and publish the revision |
| `stale-dep` | a spec depends on one that has since been superseded | re-point the dependency at the replacement, or drop it |
| `unstamped-supersede` | a retired spec's file carries no "superseded by" banner | add it, or replace the spec in the same repo so the next publish stamps it |
| `missing-file` | a published spec's file is not in the tree | restore it, or retire the spec with a replacement |
| `orphan-file` | an `NNN-slug.md` no spec note claims (a top-level spec's `<slug>.md` is never one) | take it through the board, or delete it |
| `stale-map` | the committed `README.md` no longer matches the graph | open the map refresh pr from the same page and merge it |

`stale-dep` is the check nothing else in the board performs: b was replaced by
c, and a still assumes b.

a project publishing at the repo apex (`specs-dir: .`) has no generated
`README.md` and no numbering convention to enforce, so `stale-map` and
`orphan-file` do not apply there. if any published spec has no recorded file
path, the orphan check is skipped instead of guessing, and the page says so.

## consistency review

for a review that also includes drafts and specs still under review, use
**Account → Review bots → Review consistency**. that admin action compares
all active specs in the selected project, independently of checkpoints.

**Review consistency** on a project's checkpoint page compares its approved
specs through the configured [review bot](configuration.md#settings-page-and-review-bots).
opening the page does not run a model. top-level rules go first; the remaining
specs follow within `OVERLAP_MAX_BYTES`. the page names specs omitted for size.

a supported conflict or duplicated responsibility becomes one shared discussion
on both affected specs, with exact quotes and saved source text. the same clause
pair found during an individual review reuses that thread. repeated findings,
changed wording in the model's explanation, and an unsuccessful review do not
reopen or resolve it.

the page counts candidates whose evidence could not be verified and findings
that could not be saved. rerun an incomplete review before relying on its result.

read the cited requirements, correct any conflict, and resolve the discussion.
a model finding can be wrong; resolving it records the human decision. open
discussions on specs in the checkpoint block the cut. resolving a discussion
does not clear a structural blocker such as a missing file or stale dependency.

review results shown on the checkpoint page apply to its included specs.
a change to one of those sources or the repository head clears the preview;
saved discussions and their evidence remain available in the editor.

## what changed since the last checkpoint

the tag message and the checkpoint page both carry a changelog against the
previous checkpoint:

- added and revised specs come from the file diff between the two commits. a
  revised spec names its revision number and pr and, where the board holds
  its two newest published texts, the requirement ids added, removed or
  changed between them.
- retired and implemented specs come from the board's own timestamps, so they
  are listed even when github caps the diff (over 300 files) and the added and
  revised lists have to be left out. a retired spec names its replacement.
- a spec revised and implemented in the same window appears in both lists.
  a retirement is recorded when a poll verifies the replacement's merged pr,
  so a cut taken before that lists the replacement's add one checkpoint
  before the retirement.

after **Review consistency**, one paragraph from the project's review bot describes what
the corpus now says that it did not, from the bodies of the added specs and,
for each revised spec the board holds both texts of, its changed requirement
ids and a diff excerpt rather than the whole text. it is attributed and
marked advisory; a bot that fails or is not configured leaves the lists
standing, and never blocks the cut. the first
checkpoint has no changelog, since the manifest already lists everything.

## cutting one

an account in `BOARD_ADMIN_IDS` that signed in within the last hour cuts a
checkpoint from `/checkpoints?ns=owner/repo`, once nothing is left to
reconcile. the board creates an annotated tag on the default branch head; tags
are not branch-protected, so this needs no pull request. the message is the
manifest and the changelog.

there is nothing to roll back: a checkpoint is a tag on a commit that was
already there. delete the tag if one was cut in error, and the next cut reuses
the number only if the deleted one was the highest.

## milestones

a [planning milestone](roadmap.md) can link to an existing checkpoint in the same
project. the association records the checkpoint's commit and provides context
for planned work. checkpoints still cover the entire project, and neither
linking nor cutting one closes a milestone or marks its specs implemented.
