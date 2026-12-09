/** Every failure in the engine is a GitError carrying real git stderr text.
 *  execute() catches it, discards the mutated draft, and returns the original
 *  world — so a command is atomic even when a handler fails halfway through. */
export class GitError extends Error {
  constructor(
    public lines: string[],
    public exitCode: number = 1,
    /** Rendered in git's dim hint style, and a hook for tutorial explainers. */
    public hint: string[] = [],
    public id: string = 'generic',
  ) {
    super(lines[0] ?? 'error');
    this.name = 'GitError';
  }
}

const e = (id: string, lines: string[], hint: string[] = [], code = 128) =>
  new GitError(lines, code, hint, id);

export const E = {
  notARepo: () =>
    e('not-a-repo', ['fatal: not a git repository (or any of the parent directories): .git']),

  pathspecNotMatch: (p: string) =>
    e('pathspec', [`fatal: pathspec '${p}' did not match any files`]),

  noCommitsYet: () => e('no-commits', ["fatal: your current branch 'main' does not have any commits yet"]),

  unknownRevision: (r: string) =>
    e('unknown-revision', [
      `fatal: ambiguous argument '${r}': unknown revision or path not in the working tree.`,
      "Use '--' to separate paths from revisions, like this:",
      "'git <command> [<revision>...] -- [<file>...]'",
    ]),

  ambiguousOid: (p: string) => e('ambiguous', [`fatal: ambiguous argument '${p}': multiple objects match`]),

  nothingToCommit: (branch: string, unborn: boolean) =>
    new GitError(
      [
        `On branch ${branch}`,
        ...(unborn ? ['', 'No commits yet'] : []),
        '',
        'nothing to commit, working tree clean',
      ],
      1,
      [],
      'nothing-to-commit',
    ),

  emptyCommitMessage: () =>
    new GitError(['Aborting commit due to empty commit message.'], 1, [], 'empty-message'),

  identityUnknown: () =>
    new GitError(
      [
        'Author identity unknown',
        '',
        '*** Please tell me who you are.',
        '',
        'Run',
        '',
        '  git config --global user.email "you@example.com"',
        '  git config --global user.name "Your Name"',
        '',
        'to set your account\'s default identity.',
      ],
      128,
      [],
      'identity-unknown',
    ),

  unmergedFiles: () =>
    new GitError(
      [
        'error: Committing is not possible because you have unmerged files.',
        'fatal: Exiting because of an unresolved conflict.',
      ],
      1,
      [
        "hint: Fix them up in the work tree, and then use 'git add/rm <file>'",
        'hint: as appropriate to mark resolution and make a commit.',
      ],
      'unmerged',
    ),

  branchExists: (b: string) => e('branch-exists', [`fatal: a branch named '${b}' already exists`]),

  branchNotFound: (b: string) => e('branch-not-found', [`error: branch '${b}' not found.`]),

  invalidRefName: (b: string) => e('invalid-ref', [`fatal: '${b}' is not a valid branch name`]),

  // IMP-202: real-git wordings for the other ref-creating surfaces.
  invalidTagName: (t: string) => e('invalid-tag', [`fatal: '${t}' is not a valid tag name.`]),

  badRefName: (r: string) =>
    e('invalid-ref', [`fatal: update_ref failed for ref '${r}': refusing to update ref with bad name '${r}'`]),

  invalidRefspec: (s: string) => e('invalid-refspec', [`fatal: invalid refspec '${s}'`]),

  invalidSymbolicRef: (r: string) =>
    e('invalid-symref', [`fatal: Refusing to set 'HEAD' to invalid ref '${r}'`]),

  cannotDeleteCurrent: (b: string) =>
    e('delete-current', [
      `error: Cannot delete branch '${b}' checked out at '/project'`,
    ]),

  notFullyMerged: (b: string) =>
    new GitError(
      [`error: the branch '${b}' is not fully merged.`],
      1,
      [
        `hint: If you are sure you want to delete it, run 'git branch -D ${b}'.`,
      ],
      'not-merged',
    ),

  localChangesOverwritten: (paths: string[], verb = 'checkout') =>
    new GitError(
      [
        'error: Your local changes to the following files would be overwritten by ' + verb + ':',
        ...paths.map((p) => `\t${p}`),
        'Please commit your changes or stash them before you switch branches.',
        'Aborting',
      ],
      1,
      [],
      'local-changes',
    ),

  mergeInProgress: (cmd: string) =>
    e('merge-in-progress', [
      `fatal: You have not concluded your merge (MERGE_HEAD exists).`,
      `Please, commit your changes before you ${cmd}.`,
    ]),

  noMergeInProgress: () =>
    e('no-merge', ['fatal: There is no merge to abort (MERGE_HEAD missing).']),

  noRebaseInProgress: () =>
    e('no-rebase', ['fatal: No rebase in progress?']),

  rebaseInProgress: () =>
    e('rebase-in-progress', [
      'fatal: It seems that there is already a rebase directory.',
      'Use "git rebase --continue" or "git rebase --abort".',
    ]),

  cannotCommitDuringRebase: () =>
    e('commit-during-rebase', [
      'fatal: cannot commit during a rebase; use `git rebase --continue`',
    ]),

  noRemote: (name: string) => e('no-remote', [`fatal: '${name}' does not appear to be a git repository`]),

  remoteExists: (name: string) => e('remote-exists', [`error: remote ${name} already exists.`]),

  noUpstream: (branch: string) =>
    new GitError(
      ['fatal: The current branch ' + branch + ' has no upstream branch.'],
      1,
      [
        'hint: To push the current branch and set the remote as upstream, use',
        'hint:',
        `hint:     git push --set-upstream origin ${branch}`,
      ],
      'no-upstream',
    ),

  nonFastForward: (branch: string, url: string) =>
    new GitError(
      [
        `To ${url}`,
        ` ! [rejected]        ${branch} -> ${branch} (fetch first)`,
        `error: failed to push some refs to '${url}'`,
      ],
      1,
      [
        'hint: Updates were rejected because the remote contains work that you do not',
        'hint: have locally. This is usually caused by another repository pushing to',
        'hint: the same ref. If you want to integrate the remote changes, use',
        "hint: 'git pull' before pushing again.",
      ],
      'non-fast-forward',
    ),

  staleInfo: (branch: string, url: string) =>
    new GitError(
      [
        `To ${url}`,
        ` ! [rejected]        ${branch} -> ${branch} (stale info)`,
        `error: failed to push some refs to '${url}'`,
      ],
      1,
      [
        'hint: Updates were rejected because the remote ref moved since your last',
        'hint: fetch. --force-with-lease refused to overwrite a commit you have',
        'hint: not seen — run `git fetch`, inspect the new work, then try again.',
      ],
      'stale-info',
    ),

  // IMP-171: `clone --branch <missing>` — real git exits 128 and creates nothing.
  cloneBranchNotFound: (b: string) =>
    e('clone-branch-not-found', [`fatal: Remote branch ${b} not found in upstream origin`]),

  // IMP-171: deleting the remote's HEAD branch (`receive.denyDeleteCurrent`).
  remoteHeadDelete: (branch: string, url: string) =>
    new GitError(
      [
        `remote: error: refusing to delete the current branch: refs/heads/${branch}`,
        `To ${url}`,
        ` ! [remote rejected]        ${branch} (deletion of the current branch prohibited)`,
        `error: failed to push some refs to '${url}'`,
      ],
      1,
      [
        'hint: This is the remote\'s default (HEAD) branch — a clone would have nothing checked out. Delete a different branch, or change the remote\'s default branch first.',
      ],
      'remote-head-delete',
    ),

  // IMP-173: `fetch --all <repo>` — real git exits 128.
  fetchAllArg: () => e('fetch-all-arg', ['fatal: fetch --all does not take a repository argument']),

  // IMP-171: `fetch origin main:main` while main is checked out — real git exits 128.
  fetchIntoCurrent: (dstRef: string) =>
    new GitError(
      [`fatal: refusing to fetch into branch '${dstRef}' checked out at '/project'`],
      128,
      [
        "hint: Plain `git fetch` only moves the remote-tracking ref. Use `git pull` to integrate the branch you are on, or fetch into a different branch.",
      ],
      'fetch-into-current',
    ),

  ffOnlyImpossible: () =>
    new GitError(
      ['fatal: Not possible to fast-forward, aborting.'],
      128,
      [
        'hint: Your branch and the remote have diverged, so --ff-only cannot apply.',
        "hint: Run 'git pull' to merge, or 'git pull --rebase' to replay your commits.",
      ],
      'ff-only',
    ),

  divergedNoStrategy: () =>
    new GitError(
      ['fatal: Need to specify how to reconcile divergent branches.'],
      1,
      [
        'hint: You have divergent branches and need to specify how to reconcile them.',
        "hint: Run 'git pull --rebase' or 'git pull --no-rebase'.",
      ],
      'diverged',
    ),

  noStash: () => new GitError(['No stash entries found.'], 1, [], 'no-stash'),

  // IMP-178: real git refuses a merge cherry-pick/revert with no -m, exit 128.
  mergeNoMainline: (oid: string, cmd: string) => new GitError(
    [`error: commit ${oid} is a merge but no -m option was given.`, `fatal: ${cmd} failed`],
    128, [], 'merge-no-mainline',
  ),

  stashDirtyConflict: () =>
    new GitError(['error: could not restore untracked files from stash'], 1, [], 'stash-conflict'),

  notSomethingWeCanMerge: (r: string) =>
    e('not-mergeable', [`merge: ${r} - not something we can merge`]),

  alreadyExistsTag: (t: string) => e('tag-exists', [`fatal: tag '${t}' already exists`]),

  unknownCommand: (c: string) =>
    new GitError(
      [`git: '${c}' is not a git command. See 'git help'.`],
      1,
      [],
      'unknown-command',
    ),

  unknownFlag: (cmd: string, f: string) =>
    e('unknown-flag', [`error: unknown option \`${f}'`, `usage: git ${cmd} ...`]),

  missingArg: (f: string) => e('missing-arg', [`error: option \`${f}' requires a value`]),

  shell: (msg: string) => new GitError([msg], 1, [], 'shell'),
};
