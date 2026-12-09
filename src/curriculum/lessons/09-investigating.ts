import type { Lesson } from '../types';
import * as c from '../checks';

export const INVESTIGATING_LESSONS: Lesson[] = [
  {
    id: 'reading-log',
    module: 'investigating',
    title: 'Reading git log properly',
    idea: '`git log` is a graph viewer once you give it flags — not a scroll of text.',
    intro: `The default \`git log\` is noisy. The flags are where the model becomes
visible: \`--oneline\` collapses each commit to one line, \`--graph\` draws the
branching, and \`--all\` shows every branch instead of just the one you are on.

This repository has two branches that have diverged: \`main\` added docs, and
\`feature\` added the feature. You are on \`main\`.`,
    scenario: 'diverged-branches',
    concepts: ['log-reading', 'history', 'dag'],
    steps: [
      {
        id: 'oneline',
        goal: 'Show the history in one line per commit.',
        suggested: ['git log --oneline'],
        hints: ['Add `--oneline`.'],
        check: c.ranCommand(/^git log --oneline/),
      },
      {
        id: 'all',
        goal: 'See both branches at once, as a graph.',
        detail: 'Without `--all` you only see commits reachable from HEAD.',
        suggested: ['git log --oneline --graph --all'],
        hints: ['`--graph` draws the lines; `--all` includes every branch.'],
        check: c.ranCommand(/--graph.*--all|--all.*--graph/),
      },
      {
        id: 'range',
        goal: 'Ask only what feature has that main does not.',
        detail: '`main..feature` means "reachable from feature but not from main".',
        suggested: ['git log --oneline main..feature'],
        hints: ['The range notation is `base..tip`.'],
        check: c.ranCommand(/^git log --oneline main\.\.feature/),
      },
      {
        id: 'stat',
        goal: 'See which files each of the last two commits touched.',
        suggested: ['git log -n 2 --stat'],
        hints: ['`-n 2` limits the count; `--stat` adds the file summary.'],
        check: c.ranCommand(/^git log -n 2 --stat/),
      },
      {
        id: 'show',
        goal: 'Inspect one commit in full.',
        detail: '`HEAD~1` walks one parent back from where you are.',
        suggested: ['git show HEAD~1'],
        hints: ['`git show` prints the commit and the patch it introduced.'],
        check: c.ranCommand(/^git show HEAD~1/),
      },
    ],
    outro: 'History is a graph, and these flags are how you make it legible.',
  },
  {
    id: 'reviewing-a-branch',
    module: 'investigating',
    title: 'Reviewing a branch before you merge it',
    idea: 'Read what a branch actually contains before it lands on main.',
    intro: `A reviewer's first job is not to run the tests — it is to answer two
questions: *what changed on this branch*, and *what does the tree look like*.

The range \`main..feature\` answers the first. \`git ls-tree -r HEAD\` answers the
second by listing every blob the commit's tree contains, which is exactly what
git would check out.`,
    scenario: 'diverged-branches',
    concepts: ['code-archaeology', 'log-reading', 'tree'],
    steps: [
      {
        id: 'what',
        goal: 'List just the commits this branch adds.',
        suggested: ['git log --oneline main..feature'],
        hints: ['Compare the branch against main with the `..` range.'],
        check: c.ranCommand(/main\.\.feature/),
      },
      {
        id: 'switch',
        goal: 'Check the branch out so you can inspect it directly.',
        suggested: ['git switch feature'],
        hints: ['`git switch feature`.'],
        check: c.onBranch('feature'),
      },
      {
        id: 'show',
        goal: 'Read the tip commit and its patch.',
        suggested: ['git show HEAD'],
        hints: ['`git show HEAD`.'],
        check: c.ranCommand(/^git show HEAD/),
      },
      {
        id: 'tree',
        goal: 'List every file in the branch’s snapshot.',
        detail: 'This is the whole tree of the commit, not a diff.',
        suggested: ['git ls-tree -r HEAD'],
        hints: ['`-r` recurses into subdirectories.'],
        check: c.ranCommand(/^git ls-tree -r HEAD/),
      },
    ],
    outro: 'A branch is a label on a commit; inspecting it is inspecting that snapshot.',
  },
  {
    id: 'blame-and-pickaxe',
    module: 'investigating',
    title: 'Who wrote this line, and why',
    idea: '`blame` answers "who", the pickaxe answers "when did this string appear".',
    intro: `\`git blame\` attributes every line of a file to the commit that last
changed it. It is not about fault — it is about *context*: the commit id it
prints is a door into the reasoning behind the line.

The pickaxe (\`git log -S\`) is the other direction: given a string, find the
commits whose change added or removed it. Together they turn "what is this
code?" into "where did it come from?".`,
    scenario: 'blame-history',
    concepts: ['code-archaeology', 'log-reading', 'diff'],
    steps: [
      {
        id: 'blame',
        goal: 'Attribute each line of story.txt to a commit.',
        suggested: ['git blame story.txt'],
        hints: ['`git blame <file>`.'],
        check: c.ranCommand(/^git blame story\.txt/),
      },
      {
        id: 'pickaxe',
        goal: 'Find the commit that introduced Sam’s line.',
        detail: 'The pickaxe searches commit *diffs*, not the current file.',
        suggested: ['git log -S "by Sam" --oneline'],
        hints: ['Use `git log -S "<string>"`.'],
        check: c.ranCommand(/git log -S/),
      },
      {
        id: 'author',
        goal: 'List only the commits Sam authored.',
        suggested: ['git log --author=Sam --oneline'],
        hints: ['`--author` matches the name or email.'],
        check: c.ranCommand(/--author/),
      },
      {
        id: 'range',
        goal: 'Blame only lines 2–3 of story.txt.',
        detail: 'On a 500-line file, -L keeps the annotation focused on the lines you care about.',
        suggested: ['git blame -L 2,3 story.txt'],
        hints: ['`git blame -L 2,3 story.txt`.'],
        check: c.ranCommand(/blame -L 2,3/),
      },
    ],
    outro: 'Every line has a commit; every commit has a reason. These commands find it.',
  },
  {
    id: 'describe-and-shortlog',
    module: 'investigating',
    title: 'Which release is this commit in?',
    idea: '`describe` names a commit relative to the nearest tag; `shortlog` counts by author.',
    intro: `Telling someone "it's fixed in \`v1.0-2-g1a2b3c4\`" is far more useful
than reciting a raw hash. \`git describe\` finds the closest reachable tag and
counts how many commits past it you are.

\`git shortlog -sn\` is the other summary tool: who has been committing, and how
much. It is how you write a release note.`,
    scenario: 'release-tagged',
    concepts: ['code-archaeology', 'annotated-tag', 'history'],
    steps: [
      {
        id: 'describe',
        goal: 'Name HEAD relative to the nearest tag.',
        suggested: ['git describe'],
        hints: ['`git describe` uses annotated tags by default.'],
        check: c.ranCommand(/^git describe/),
      },
      {
        id: 'since',
        goal: 'List the commits that landed since v1.0.',
        suggested: ['git log --oneline v1.0..HEAD'],
        hints: ['The range is `v1.0..HEAD`.'],
        check: c.ranCommand(/v1\.0\.\.HEAD/),
      },
      {
        id: 'shortlog',
        goal: 'Summarise the history by author.',
        detail: '`-s` is summary, `-n` sorts by count.',
        suggested: ['git shortlog -sn'],
        hints: ['`git shortlog -sn`.'],
        check: c.ranCommand(/^git shortlog -sn/),
      },
      {
        id: 'tags',
        goal: 'List the tags you have.',
        suggested: ['git tag -l'],
        hints: ['`git tag -l` lists tags.'],
        check: c.ranCommand(/^git tag -l/),
      },
    ],
    outro: 'Tags turn raw hashes into a language humans can use.',
  },
  {
    id: 'finding-with-bisect',
    module: 'investigating',
    title: 'Finding the commit that broke it',
    idea: 'Bisect binary-searches history: O(log n) tests instead of reading every commit.',
    intro: `Eight commits ago the app worked. Now it does not. Reading every diff
would take seven guesses; \`git bisect\` needs about three.

You tell git a *known good* commit and a *known bad* one, and it checks out the
midpoint. You test it, mark it good or bad, and it halves the range again.
Here, "testing" is simply \`cat app.txt\` — a good commit says \`OK\`, the bad one
says \`BROKEN\`, and once broken it stays broken.`,
    scenario: 'bisect-bug',
    concepts: ['code-archaeology', 'dag', 'recovery'],
    steps: [
      {
        id: 'start',
        goal: 'Start bisect, mark HEAD bad, and the very first commit good.',
        detail: '`HEAD~7` is the root commit here — seven parents back from the tip.',
        suggested: ['git bisect start', 'git bisect bad', 'git bisect good HEAD~7'],
        hints: [
          '`git bisect start`, then `git bisect bad` (HEAD is broken).',
          'Mark the root as good: `git bisect good HEAD~7`.',
        ],
        check: c.bisectStarted(),
      },
      {
        id: 'first-test',
        goal: 'Test the midpoint git checked out and mark it bad.',
        detail: 'The working tree has moved to the midpoint commit, so `cat` shows you that version.',
        suggested: ['cat app.txt', 'git bisect bad'],
        hints: ['`cat app.txt`, then `git bisect bad` if it says BROKEN.'],
        check: c.fileContains('app.txt', 'OK'),
      },
      {
        id: 'second-test',
        goal: 'Test the next midpoint and mark it good.',
        suggested: ['cat app.txt', 'git bisect good'],
        hints: ['`cat app.txt`, then `git bisect good` if it says OK.'],
        check: c.fileContains('app.txt', 'OK'),
      },
      {
        id: 'found',
        goal: 'Give the final answer and let bisect name the culprit.',
        suggested: ['cat app.txt', 'git bisect good'],
        hints: ['One more `git bisect good` — bisect will announce the first bad commit.'],
        check: c.bisectFound(),
      },
      {
        id: 'reset',
        goal: 'Return to your branch and normal working tree.',
        suggested: ['git bisect reset'],
        hints: ['`git bisect reset`.'],
        check: c.all(c.onBranch('main'), c.isClean()),
      },
      {
        id: 'start-explicit',
        goal: 'Start again, naming both ends up front.',
        detail: '`git bisect start <bad> <good>` jumps straight to a midpoint — here between HEAD (broken) and the root (good).',
        suggested: ['git bisect start HEAD HEAD~7', 'cat app.txt'],
        hints: ['`git bisect start HEAD HEAD~7` — bad first, then good.'],
        check: c.all(c.ranCommand(/bisect start HEAD HEAD~7/), c.fileContains('app.txt', 'BROKEN')),
      },
      {
        id: 'skip-one',
        goal: 'Skip the midpoint — pretend this commit cannot be tested.',
        suggested: ['git bisect skip'],
        hints: ['`git bisect skip` moves to another candidate without judging this one.'],
        check: c.ranCommand(/bisect skip/),
      },
      {
        id: 'reset-again',
        goal: 'Abandon this second bisect and go home.',
        suggested: ['git bisect reset'],
        hints: ['`git bisect reset` returns to main.'],
        check: c.all(c.onBranch('main'), c.isClean()),
      },
    ],
    outro: 'Bisect is just binary search — and it is the fastest way to a bug’s origin.',
  },
  {
    id: 'rev-path',
    module: 'investigating',
    title: 'Getting an old version of a file: `rev:path`',
    idea: '`HEAD~1:file` names a file inside an old snapshot — read it, or restore it, without moving.',
    intro: `You rarely want to check out an old commit just to see one file as it was.
Revision syntax lets you name the file *inside* that snapshot directly:

- \`git show HEAD~1:app.js\` — print app.js as of one commit ago.
- \`git rev-parse HEAD^2\` — resolve revision expressions (\`~\` walks first
  parents, \`^\` picks a specific parent; \`^0\` is the commit itself).
- \`git restore --source HEAD~1 app.js\` — copy that old version back into
  your working tree, unstaged, ready to edit or commit as a revert-by-hand.

Paths and revisions are different namespaces, which is why \`show\` uses the
\`:\` separator: left of it a revision, right of it a path inside its tree.`,
    scenario: 'small-history',
    concepts: ['log-reading', 'code-archaeology', 'history', 'parent', 'undo'],
    steps: [
      {
        id: 'show-old',
        goal: 'Print app.js as it was one commit ago.',
        detail: 'small-history changed app.js in the last commit, so HEAD~1 holds `console.log(1)`.',
        suggested: ['git show HEAD~1:app.js'],
        hints: ['`git show HEAD~1:app.js` — revision, colon, path.'],
        check: c.ranCommand(/^git show HEAD~1:app\.js/),
      },
      {
        id: 'revparse',
        goal: 'Resolve HEAD~1 and HEAD^ to full ids with `git rev-parse`.',
        suggested: ['git rev-parse HEAD~1', 'git rev-parse HEAD^'],
        hints: ['`git rev-parse HEAD~1` then `git rev-parse HEAD^` — same commit, two spellings.'],
        check: c.all(c.ranCommand(/^git rev-parse HEAD~1/), c.ranCommand(/rev-parse HEAD\^/)),
      },
      {
        id: 'restore-old',
        goal: 'Bring the old app.js back into your working tree with `git restore --source`.',
        detail: 'This does not move HEAD or the index — the old version lands as an unstaged edit you can inspect, keep, or discard.',
        suggested: ['git restore --source HEAD~1 app.js'],
        hints: ['`git restore --source HEAD~1 app.js`, then `cat app.js`.'],
        check: c.all(c.fileContains('app.js', 'console.log(1)'), c.ranCommand(/git restore --source HEAD~1 app\.js/)),
      },
      {
        id: 'discard',
        goal: 'Discard that borrowed version again, back to HEAD’s.',
        suggested: ['git restore app.js'],
        hints: ['Plain `git restore app.js` takes the index (here: HEAD) version.'],
        check: c.fileContains('app.js', 'console.log(2)'),
      },
    ],
    outro: 'Revision-plus-path is how you answer "what did this file say then?" without leaving where you are.',
  },
  {
    id: 'reading-patches',
    module: 'investigating',
    title: 'Reading a patch: `log -p` and `show --stat`',
    idea: 'A commit is a snapshot, but humans review the diff it introduced — these two views show it.',
    intro: `\`git log\` tells you *that* a commit happened. \`git log -p\` shows the patch
each commit introduced against its first parent — the lines added and removed,
with three lines of context.

For a quick shape of a change, \`git show --stat <commit>\` prints the file
list with insertion/deletion counts instead of the full patch. Reviewers read
stat first, then open the hunks that matter.`,
    scenario: 'small-history',
    concepts: ['log-reading', 'diff', 'history'],
    steps: [
      { id: 'patch', goal: 'See the latest commit as a patch.',
        detail: 'The newest commit changed app.js from `console.log(1)` to `console.log(2)` — look for the `-`/`+` pair.',
        suggested: ['git log -p -n 1'],
        hints: ['`git log -p -n 1` limits to the newest commit.'],
        check: c.ranCommand(/^git log -p/) },
      { id: 'stat', goal: 'See the same commit as a stat summary instead.',
        suggested: ['git show --stat HEAD'],
        hints: ['`git show --stat HEAD` — files changed, insertions, deletions.'],
        check: c.ranCommand(/^git show --stat/) },
      { id: 'graph', goal: 'Put the whole graph on one line per commit.',
        suggested: ['git log --oneline --graph --all'],
        hints: ['`--oneline --graph --all` shows every ref’s commits as a graph.'],
        check: c.ranCommand(/--graph --all/) },
    ],
    outro: 'Patches answer "what changed?", stats answer "how big was it?", the graph answers "where does it sit?".',
  },
  {
    id: 'describe-version',
    module: 'investigating',
    title: 'Naming a commit: `git describe`',
    idea: 'describe turns "some commit" into `v1.0-2-gabc1234` — the nearest tag, the distance, and HEAD’s id.',
    intro: `Releases need names a human can say. \`git describe\` finds the most recent
tag reachable from HEAD and reports:

- the tag,
- how many commits sit between it and HEAD (\`tag..HEAD\`),
- \`-g\` plus HEAD's abbreviated id.

By default only **annotated** tags count — real releases are annotated, with a
message and a tagger. \`--tags\` admits lightweight tags too, which is the
difference that matters here: this history has an annotated \`v1.0\` two commits
back and a lightweight \`v1.1\` one commit back.`,
    scenario: 'tagged-history',
    concepts: ['tag', 'annotated-tag', 'code-archaeology', 'ref'],
    steps: [
      { id: 'plain', goal: 'Describe HEAD (annotated tags only).',
        suggested: ['git describe'],
        hints: ['Just `git describe` — nearest annotated tag is v1.0, two commits back.'],
        check: c.ranCommand(/^git describe$/) },
      { id: 'with-tags', goal: 'Include lightweight tags.',
        detail: 'Now v1.1 (one commit back) wins over v1.0.',
        suggested: ['git describe --tags'],
        hints: ['`git describe --tags` admits lightweight tags.'],
        check: c.ranCommand(/^git describe --tags/) },
      { id: 'abbrev0', goal: 'Get just the tag name.',
        suggested: ['git describe --abbrev=0'],
        hints: ['`--abbrev=0` drops the distance and hash suffix.'],
        check: c.ranCommand(/--abbrev=0/) },
      { id: 'tag-head', goal: 'Tag HEAD v1.2 and describe again.',
        suggested: ['git tag v1.2', 'git describe --tags'],
        hints: ['Tag HEAD, then describe — distance zero.'],
        check: c.all(c.tagExists('v1.2'), c.ranCommand(/describe --tags/)) },
    ],
    outro: 'describe is how build systems stamp versions: nearest tag, distance, commit — no guessing from log output.',
  },
  {
    id: 'fsck-practice',
    module: 'investigating',
    title: 'fsck and the dangling commit',
    idea: 'A reset-away commit is unreachable from every ref — fsck finds it, the reflog rescues it.',
    intro: `\`git reset --hard HEAD~1\` moved the branch back, but the abandoned commit
still sits in the object database, reachable only through the reflog.

\`git fsck\` reports exactly this: **dangling** objects no ref can reach. In
real git, reflog entries protect those objects from \`gc\` for about 90 days —
long enough to change your mind. That is the whole "nothing is truly lost"
story, and here you can run it end to end.`,
    scenario: 'dangling-commit',
    concepts: ['nothing-is-lost', 'recovery', 'reflog', 'object-database'],
    steps: [
      { id: 'fsck', goal: 'Find the dangling commit.',
        suggested: ['git fsck'],
        hints: ['`git fsck` lists dangling objects — one commit should appear.'],
        check: c.ranCommand(/^git fsck/) },
      { id: 'reflog', goal: 'Find the lost commit in the reflog.',
        suggested: ['git reflog'],
        hints: ['`git reflog` — the reset entry remembers where HEAD was.'],
        check: c.ranCommand(/^git reflog/) },
      { id: 'rescue', goal: 'Reset back to the lost commit.',
        detail: '`HEAD@{1}` is where HEAD was before the reset — the “Second commit”.',
        suggested: ['git reset --hard HEAD@{1}'],
        hints: ['`git reset --hard HEAD@{1}` restores the abandoned tree.'],
        check: c.fileContains('a.txt', 'two') },
      { id: 'clean-fsck', goal: 'Confirm nothing dangles now.',
        suggested: ['git fsck'],
        hints: ['Run `git fsck` again — the commit is reachable from main again.'],
        check: c.all(c.ranCommand(/^git fsck/), c.fileInHead('a.txt'), c.headFileContains('a.txt', 'two')) },
    ],
    outro: 'fsck is the coroner and the reflog is the witness: between them, “lost” commits are rarely lost for long.',
  },
  {
    id: 'comparing-ranges',
    module: 'investigating',
    title: 'Comparing ranges: `HEAD`, `A..B`, and diffs between commits',
    idea: 'Revision ranges are how you ask precise questions: what changed since X, what is in Y..Z.',
    intro: `\`A..B\` means “reachable from B, not from A” — the commits B added since A.
\`git diff A B\` compares the two trees directly. \`git diff HEAD\` compares
HEAD against your working tree — the single most useful “what have I done?”
question in daily work.

This history has three commits. The questions below are the ones you will ask
of real histories hundreds of commits long.`,
    scenario: 'small-history',
    concepts: ['log-reading', 'history', 'diff', 'three-trees'],
    steps: [
      { id: 'range-log', goal: 'List only the commits after HEAD~2.',
        suggested: ['git log --oneline HEAD~2..HEAD'],
        hints: ['`git log --oneline HEAD~2..HEAD` — two commits.'],
        check: c.ranCommand(/HEAD~2\.\.HEAD/) },
      { id: 'range-diff', goal: 'Diff the last two commits against each other.',
        suggested: ['git diff HEAD~1 HEAD'],
        hints: ['`git diff HEAD~1 HEAD` compares those two trees.'],
        check: c.ranCommand(/^git diff HEAD~1 HEAD/) },
      { id: 'diff-head', goal: 'Make an uncommitted edit and diff against HEAD.',
        suggested: ['echo "wip" >> app.js', 'git diff HEAD'],
        hints: ['Append a line, then `git diff HEAD` sees worktree vs HEAD.'],
        check: c.all(c.fileContains('app.js', 'wip'), c.ranCommand(/git diff HEAD/)) },
      { id: 'discard', goal: 'Discard the edit again.',
        suggested: ['git restore app.js'],
        hints: ['`git restore app.js` drops the uncommitted line.'],
        check: c.fileContains('app.js', 'console.log(2)') },
    ],
    outro: 'Ranges turn history into questions with exact answers — sets of commits, pairs of trees.',
  },
];
