import type { Lesson } from '../types';
import * as c from '../checks';

export const TOOLKIT_LESSONS: Lesson[] = [
  {
    id: 'stash',
    module: 'toolkit',
    title: 'Stash: parking unfinished work',
    idea: 'Stash saves your uncommitted changes and gives you a clean tree.',
    intro: `You're halfway through something when an urgent fix lands on your plate.
Your work isn't ready to commit, but Git won't let you switch branches while it
would overwrite those changes.

\`git stash\` takes everything uncommitted, saves it aside, and resets your
working tree to the last commit. \`git stash pop\` puts it back.

Under the hood a stash entry is an ordinary commit that just isn't on any branch,
which is why restoring it can conflict like any other merge.`,
    scenario: 'dirty-history',
    concepts: ['stash', 'three-trees'],
    steps: [
      {
        id: 'see',
        goal: 'Confirm you have uncommitted work with `git status`.',
        suggested: ['git status'],
        hints: ['`git status`'],
        check: c.ranCommand(/git status/),
      },
      {
        id: 'stash',
        goal: 'Stash it.',
        detail: 'Your working tree is clean now, and the edit is safe.',
        suggested: ['git stash'],
        hints: ['`git stash`'],
        check: c.all(c.stashCount(1), c.isClean()),
      },
      {
        id: 'list',
        goal: 'Check what is stashed with `git stash list`.',
        suggested: ['git stash list'],
        hints: ['`git stash list`'],
        check: c.ranCommand(/git stash list/),
      },
      {
        id: 'pop',
        goal: 'Bring the work back with `git stash pop`.',
        suggested: ['git stash pop'],
        hints: ['`git stash pop`'],
        check: c.all(c.stashCount(0), c.not(c.isClean())),
      },
    ],
  },
  {
    id: 'tags',
    module: 'toolkit',
    title: 'Tags: permanent names for commits',
    idea: 'A tag is a label that does not move — usually marking a release.',
    intro: `Branches move as you commit. Tags do not. That's the whole difference, and
it makes tags the right tool for "this exact commit is version 1.0".

There are two kinds:

- **Lightweight** — just a ref pointing at a commit, like a branch that never moves.
- **Annotated** (\`-a\`) — a real object in the database with its own id, a
  tagger, a date and a message. This is what you want for releases, because it
  records *who* tagged it and *why*.`,
    scenario: 'small-history',
    concepts: ['tag', 'annotated-tag', 'ref'],
    steps: [
      {
        id: 'lightweight',
        goal: 'Create a lightweight tag called v0.1.',
        suggested: ['git tag v0.1'],
        hints: ['`git tag v0.1`'],
        check: c.tagExists('v0.1'),
      },
      {
        id: 'annotated',
        goal: 'Create an annotated tag v1.0 with a message.',
        detail: 'This one creates a real object, not just a ref.',
        suggested: ['git tag -a v1.0 -m "First stable release"'],
        hints: ['`git tag -a v1.0 -m "First stable release"`'],
        check: c.tagExists('v1.0'),
      },
      {
        id: 'inspect',
        goal: 'Inspect the annotated tag with `git cat-file -p v1.0`.',
        detail:
          'Compare with `git cat-file -p v0.1`: the lightweight one resolves straight to a commit; the annotated one is its own object that *points* at a commit.',
        suggested: ['git cat-file -p v1.0'],
        hints: ['`git cat-file -p v1.0`'],
        check: c.ranCommand(/git cat-file/),
      },
    ],
  },
  {
    id: 'interactive-rebase',
    module: 'toolkit',
    title: 'Tidying a branch before review',
    idea: 'Interactive rebase lets you squash, reword and drop commits before anyone sees them.',
    intro: `Working commits are messy: "wip", "fix", "actually fix", "typo". That's fine
while you work, and unhelpful for whoever reviews it.

\`git rebase -i <base>\` replays your commits but lets you edit the plan first:

- **pick** — keep it
- **squash** — fold it into the previous commit
- **reword** — keep the change, change the message
- **drop** — discard it entirely

It is the same replay machinery as an ordinary rebase, so the same rule applies:
only do this to commits you have not shared.`,
    scenario: 'small-history',
    concepts: ['interactive-rebase', 'rebase-rewrites-history', 'shared-history'],
    steps: [
      {
        id: 'messy',
        goal: 'Make two scrappy commits on a new branch.',
        suggested: [
          'git switch -c tidy-me',
          'echo "attempt one" > work.txt',
          'git add work.txt',
          'git commit -m "wip"',
          'echo "attempt two" > work.txt',
          'git commit -am "fix"',
        ],
        hints: ['Branch first, then make two quick commits.'],
        check: c.all(c.onBranch('tidy-me'), c.commitCountAtLeast(5)),
      },
      {
        id: 'squash',
        goal: 'Squash them into one with `git rebase -i HEAD~2`.',
        detail:
          'In this simulator the two commits are folded together automatically. On a real machine an editor opens for you to mark which is which.',
        suggested: ['git rebase -i HEAD~2'],
        hints: ['`git rebase -i HEAD~2`'],
        check: c.ranCommand(/git rebase -i/),
      },
      {
        id: 'check',
        goal: 'Look at the result with `git log --oneline`.',
        suggested: ['git log --oneline'],
        hints: ['`git log --oneline`'],
        check: c.ranCommand(/git log/),
      },
    ],
  },
  {
    id: 'fixup-and-autosquash',
    module: 'toolkit',
    title: 'Fixing an old commit without rewriting by hand',
    idea: '`commit --fixup` marks a change for an earlier commit; `rebase --autosquash` moves it there.',
    intro: `You are reviewing your branch before opening a pull request and you spot a
typo in the second commit. The obvious fix — a new "fix typo" commit — is noise
in the history and will be asked about in review.

\`git commit --fixup <commit>\` makes a commit whose message is
\`fixup! <subject of that commit>\`. Then, at rebase time,
\`--autosquash\` reorders the todo list so the fixup sits directly after its
target and folds in — discarding the fixup message and folding the change into
the original commit.

The result is as if the typo was never there.`,
    scenario: 'fixup-history',
    concepts: ['interactive-rebase', 'commit-message', 'rebase-rewrites-history'],
    steps: [
      {
        id: 'patch',
        goal: 'Patch app.js and stage the change.',
        detail: 'This is the fix that really belongs in the "Add app.js" commit.',
        suggested: ['echo "console.log(1) // patched" > app.js', 'git add app.js'],
        hints: ['Edit app.js, then `git add app.js`.'],
        check: c.staged('app.js'),
      },
      {
        id: 'fixup',
        goal: 'Record it as a fixup for the second commit.',
        detail: 'HEAD~1 is "Add app.js". Note the message Git writes for you.',
        suggested: ['git commit --fixup HEAD~1'],
        hints: ['`git commit --fixup HEAD~1`.'],
        check: c.headMessageMatches(/^fixup! Add app\.js/),
      },
      {
        id: 'look',
        goal: 'See the fixup commit sitting on the tip.',
        suggested: ['git log --oneline -n 4'],
        hints: ['`git log --oneline -n 4`.'],
        check: c.ranCommand(/^git log --oneline -n 4/),
      },
      {
        id: 'autosquash',
        goal: 'Autosquash it into place.',
        detail: '`HEAD~3` is the base the replay starts from. Afterwards there should be three commits and no `fixup!`.',
        suggested: ['git rebase -i --autosquash HEAD~3'],
        hints: ['`git rebase -i --autosquash HEAD~3`.'],
        check: c.all(c.noFixupCommits(), c.commitCount(3), c.fileContains('app.js', 'patched')),
      },
    ],
    outro: 'A clean branch is a kindness to your reviewer — and to whoever runs `git blame` later.',
  },
  {
    id: 'rename-and-remove',
    module: 'toolkit',
    title: 'Renaming and removing files properly',
    idea: '`git mv` and `git rm` stage the deletion as well as doing it — the index stays honest.',
    intro: `Deleting a file with plain \`rm\` works, but Git only finds out later, when it
notices the file is gone. Renaming with plain \`mv\` looks like a deletion plus a
new file.

Two commands do the whole job in one move:

- \`git mv old new\` — moves the file *and* stages both sides of the rename.
- \`git rm file\` — deletes the file *and* stages the deletion. It refuses when
  the file has uncommitted changes you have not staged (use \`-f\` to override).
- \`git rm --cached file\` — the gentle version: stop tracking the file, but
  leave it on disk. This is the fix when a file was committed by accident —
  untrack it, commit the untracking, and add it to \`.gitignore\`.`,
    scenario: 'two-branches',
    concepts: ['index', 'three-trees', 'working-directory', 'untracked'],
    steps: [
      {
        id: 'rename',
        goal: 'Rename app.js to main.js with `git mv`.',
        detail: 'Both the deletion of app.js and the addition of main.js are already staged.',
        suggested: ['git mv app.js main.js'],
        hints: ['`git mv app.js main.js`'],
        check: c.all(c.staged('main.js'), c.not(c.staged('app.js')), c.fileAbsent('app.js'), c.fileExists('main.js')),
      },
      {
        id: 'commit-rename',
        goal: 'Commit the rename.',
        suggested: ['git commit -m "Rename app.js to main.js"'],
        hints: ['`git commit -m "Rename app.js to main.js"`.'],
        check: c.all(c.fileInHead('main.js'), c.fileNotInHead('app.js')),
      },
      {
        id: 'add-junk',
        goal: 'Create and commit a junk.txt you are about to remove properly.',
        suggested: ['echo "delete me" > junk.txt', 'git add junk.txt', 'git commit -m "Add junk.txt"'],
        hints: ['Create it, add it, commit it — then remove it the Git way.'],
        check: c.fileInHead('junk.txt'),
      },
      {
        id: 'remove',
        goal: 'Remove junk.txt with `git rm` and commit the removal.',
        detail: 'Plain `rm` would have left the deletion unstaged. `git rm` stages it for you.',
        suggested: ['git rm junk.txt', 'git commit -m "Remove junk.txt"'],
        hints: ['`git rm junk.txt`, then commit.'],
        check: c.all(c.fileAbsent('junk.txt'), c.fileNotInHead('junk.txt')),
        pitfalls: [
          {
            // IMP-209: the premise is an UNSTAGED deletion (plain `rm`):
            // file gone from disk but still in the index. `git rm` stages
            // the deletion, so it must not warn.
            when: c.all(c.fileAbsent('junk.txt'), c.staged('junk.txt')),
            message: 'That is the file gone — but if the deletion is not staged yet, `git status` will show it as "deleted: junk.txt" waiting for `git add`. `git rm` would have staged it in one step.',
          },
        ],
      },
      {
        id: 'add-keep',
        goal: 'Create keep.txt and commit it — you want it on disk, but untracked.',
        suggested: ['echo "local only" > keep.txt', 'git add keep.txt', 'git commit -m "Add keep.txt"'],
        hints: ['Create, add and commit keep.txt first.'],
        check: c.fileInHead('keep.txt'),
      },
      {
        id: 'uncache',
        goal: 'Untrack keep.txt without deleting it, using `git rm --cached`.',
        detail: 'Committing this stages the untracking. In real life you would also add keep.txt to .gitignore first, so it stays untracked.',
        suggested: ['git rm --cached keep.txt'],
        hints: ['`git rm --cached keep.txt` — note the file still exists afterwards.'],
        check: c.all(c.not(c.staged('keep.txt')), c.fileExists('keep.txt'), c.hasUntracked('keep.txt')),
      },
    ],
    outro: 'Renames and removals are index operations as much as filesystem ones — `git mv`/`git rm` keep all three trees in step.',
  },
  {
    id: 'partial-staging',
    module: 'toolkit',
    title: 'Partial staging: `git add -p`',
    idea: 'Stage one hunk now, the rest later — the index is a draft you compose, not all-or-nothing.',
    intro: `Sometimes a file contains two unrelated changes: a typo fix, and half of a
feature you are not ready to commit. \`git add file\` stages both or neither.

\`git add -p <file>\` walks the diff hunk by hunk and stages only the hunks
you accept. In a real terminal it prompts after every hunk; this simulator
stages the **first hunk** and leaves the rest unstaged, saying so out loud —
then a plain \`git add <file>\` stages the remainder.

That makes the index what it always was: a *draft* of the next commit, which
you can compose deliberately, one hunk at a time.`,
    scenario: 'one-commit',
    concepts: ['staging', 'index', 'diff', 'three-trees'],
    steps: [
      {
        id: 'create',
        goal: 'Create a nine-line story.txt and commit it.',
        suggested: [
          'echo "one" > story.txt',
          'echo "two" >> story.txt',
          'echo "three" >> story.txt',
          'echo "four" >> story.txt',
          'echo "five" >> story.txt',
          'echo "six" >> story.txt',
          'echo "seven" >> story.txt',
          'echo "eight" >> story.txt',
          'echo "nine" >> story.txt',
          'git add story.txt',
          'git commit -m "Add story"',
        ],
        hints: ['Build the file line by line with `>` then `>>`, add and commit it.'],
        check: c.fileInHead('story.txt'),
      },
      {
        id: 'edit-both-ends',
        goal: 'Change the first line and the last line, leaving the middle untouched.',
        suggested: [
          'echo "ONE (edited)" > story.txt',
          'echo "two" >> story.txt',
          'echo "three" >> story.txt',
          'echo "four" >> story.txt',
          'echo "five" >> story.txt',
          'echo "six" >> story.txt',
          'echo "seven" >> story.txt',
          'echo "eight" >> story.txt',
          'echo "NINE (edited)" >> story.txt',
        ],
        hints: ['Rewrite the file with the first and last lines changed.'],
        check: c.all(c.fileContains('story.txt', 'ONE (edited)'), c.fileContains('story.txt', 'NINE (edited)')),
      },
      {
        id: 'patch-stage',
        goal: 'Stage only the first hunk with `git add -p`.',
        detail: 'Check the Index column of the three trees: the first line is the new one, the last is still the old one.',
        suggested: ['git add -p story.txt'],
        hints: ['`git add -p story.txt` stages the first hunk here.'],
        check: c.all(c.indexFileContains('story.txt', 'ONE (edited)'), c.indexFileLacks('story.txt', 'NINE (edited)')),
      },
      {
        id: 'stage-rest',
        goal: 'Stage the rest and commit both changes.',
        suggested: ['git add story.txt', 'git commit -m "Edit story opening and ending"'],
        hints: ['`git add story.txt`, then commit.'],
        check: c.all(c.headFileContains('story.txt', 'ONE (edited)'), c.headFileContains('story.txt', 'NINE (edited)')),
      },
    ],
    outro: 'Hunk by hunk, the index becomes exactly the commit you meant to write — nothing more sneaks in.',
  },
  {
    id: 'plumbing-tour-2',
    module: 'toolkit',
    title: 'Plumbing tour, part 2: the commands under the commands',
    idea: '`write-tree`, `rev-list`, `merge-base`, `update-ref` — the verbs every porcelain is built from.',
    intro: `Porcelain commands are friendly (status, commit, merge). Plumbing is
what they call underneath: small, composable, exact-output commands meant
for scripts.

Four worth knowing by name:

- \`git write-tree\` — turn the index into a tree object (what commit does).
- \`git rev-list --count\` — count commits in a range.
- \`git merge-base a b\` — print the best common ancestor.
- \`git update-ref\` — move a ref directly, with an optional old-value guard.`,
    scenario: 'one-commit',
    concepts: ['object-database', 'tree', 'ref', 'merge-base', 'history'],
    steps: [
      { id: 'write-tree', goal: 'Write the index as a tree.',
        suggested: ['git write-tree'],
        hints: ['`git write-tree` prints the tree id.'],
        check: c.ranCommand(/^git write-tree/) },
      { id: 'rev-list', goal: 'Count commits reachable from HEAD.',
        suggested: ['git rev-list --count HEAD'],
        hints: ['`git rev-list --count HEAD`.'],
        check: c.ranCommand(/rev-list --count/) },
      { id: 'merge-base', goal: 'Ask for the merge base of HEAD with itself.',
        suggested: ['git merge-base HEAD HEAD'],
        hints: ['`git merge-base HEAD HEAD` prints HEAD.'],
        check: c.ranCommand(/merge-base/) },
      { id: 'update-ref', goal: 'Create a `copy` pointer with update-ref, then count objects.',
        suggested: ['git update-ref refs/heads/copy HEAD', 'git count-objects -v'],
        hints: ['`git update-ref refs/heads/copy HEAD`, then `git count-objects -v`.'],
        check: c.all(c.branchExists('copy'), c.ranCommand(/count-objects/)) },
    ],
    outro: 'When a porcelain surprises you, drop to plumbing and watch the objects and refs move directly.',
  },
];
