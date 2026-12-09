import { describe, expect, it } from 'vitest';
import { exec, fileLines, run } from './helpers';
import { headOid } from '../refs';
import { indexFlat } from '../gitIndex';
import { flatTreeOfCommit } from '../trees';
import { status } from '../status';
import type { World } from '../types';

/** main with three commits, each adding a line to file.txt. */
const threeCommits = (): World => run([
  'git init',
  'echo "one" > file.txt', 'git add .', 'git commit -m "one"',
  'echo "two" > file.txt', 'git commit -am "two"',
  'echo "three" > file.txt', 'git commit -am "three"',
]);

describe('restore', () => {
  it('discards a working-directory change', () => {
    let w = threeCommits();
    w = run(['echo "oops" > file.txt'], w);
    w = run(['git restore file.txt'], w);
    expect(fileLines(w, 'file.txt')).toEqual(['three']);
  });

  it('--staged unstages without touching your file', () => {
    let w = threeCommits();
    w = run(['echo "wip" > file.txt', 'git add file.txt'], w);
    expect(status(w.local).staged).toHaveLength(1);

    w = run(['git restore --staged file.txt'], w);
    expect(status(w.local).staged).toHaveLength(0);
    expect(status(w.local).unstaged).toHaveLength(1);
    expect(fileLines(w, 'file.txt')).toEqual(['wip']); // the edit is still there
  });
});

describe('reset: the three-tree matrix', () => {
  // Each mode moves HEAD, then optionally drags the index and working tree.
  const cases: [string, { head: string; index: string; worktree: string }][] = [
    ['--soft',  { head: 'two', index: 'three', worktree: 'three' }],
    ['--mixed', { head: 'two', index: 'two',   worktree: 'three' }],
    ['--hard',  { head: 'two', index: 'two',   worktree: 'two' }],
  ];

  for (const [mode, expected] of cases) {
    it(`${mode} moves exactly the right trees`, () => {
      const w = run([`git reset ${mode} HEAD~1`], threeCommits());
      const repo = w.local;
      const headContent = (repo.objects[flatTreeOfCommit(repo, headOid(repo))['file.txt']] as { content: string }).content;
      const indexContent = (repo.objects[indexFlat(repo.index)['file.txt']] as { content: string }).content;
      expect(headContent.trim()).toBe(expected.head);
      expect(indexContent.trim()).toBe(expected.index);
      expect(repo.worktree.files['file.txt'].trim()).toBe(expected.worktree);
    });
  }

  it('leaves the old commit reachable through the reflog', () => {
    const before = threeCommits();
    const lost = headOid(before.local)!;

    const after = run(['git reset --hard HEAD~2'], before);
    expect(headOid(after.local)).not.toBe(lost);
    expect(fileLines(after, 'file.txt')).toEqual(['one']);

    // Nothing is deleted — only unreferenced. The reflog is how you get back.
    const log = exec(after, 'git reflog');
    expect(log.stdout.join('\n')).toContain(lost.slice(0, 7));

    const recovered = run([`git reset --hard ${lost}`], after);
    expect(headOid(recovered.local)).toBe(lost);
    expect(fileLines(recovered, 'file.txt')).toEqual(['three']);
  });
});

describe('revert', () => {
  it('undoes a commit by adding a new one', () => {
    let w = threeCommits();
    const before = headOid(w.local)!;
    w = run(['git revert HEAD --no-edit'], w);

    expect(fileLines(w, 'file.txt')).toEqual(['two']);
    // History grew; it was not rewritten.
    const head = headOid(w.local)!;
    expect(head).not.toBe(before);
    expect((w.local.objects[head] as { parents: string[] }).parents).toEqual([before]);
  });
});

describe('amend', () => {
  it('replaces the tip commit rather than editing it', () => {
    let w = threeCommits();
    const before = headOid(w.local)!;
    const beforeParents = (w.local.objects[before] as { parents: string[] }).parents;

    w = run(['git commit --amend -m "three, reworded"'], w);
    const after = headOid(w.local)!;

    expect(after).not.toBe(before);
    expect((w.local.objects[after] as { parents: string[] }).parents).toEqual(beforeParents);
    expect(w.local.objects[before]).toBeDefined(); // the old one still exists, just unreferenced
  });
});

describe('stash', () => {
  it('parks work, cleans the tree, and gives it back', () => {
    let w = threeCommits();
    w = run(['echo "in progress" > file.txt'], w);

    w = run(['git stash'], w);
    expect(fileLines(w, 'file.txt')).toEqual(['three']);
    expect(w.local.stash).toHaveLength(1);
    expect(status(w.local).clean).toBe(true);

    w = run(['git stash pop'], w);
    expect(fileLines(w, 'file.txt')).toEqual(['in progress']);
    expect(w.local.stash).toHaveLength(0);
  });

  it('says so when there is nothing to stash', () => {
    const r = exec(threeCommits(), 'git stash');
    expect(r.stdout.join('\n')).toContain('No local changes to save');
  });

  // IMP-164: `stash -a` used to delete untracked files it never stored, so
  // pop could not bring them back. Real git: push removes untracked AND
  // ignored files; pop restores the deleted tracked file as deleted, the
  // modification, and the untracked file as untracked, byte-identical.
  it('stash -a round-trip restores untracked, ignored and the tracked deletion', () => {
    let w = run([
      'git init',
      'echo "a1" > a.txt', 'echo "b1" > b.txt', 'echo "*.log" > .gitignore',
      'git add .', 'git commit -m "init"',
      'echo "b2" > b.txt',
      'rm a.txt',
      'echo "scratch-content" > scratch.txt',
      'echo "log-content" > debug.log',
    ]);
    const scratchBefore = w.local.worktree.files['scratch.txt'];
    const logBefore = w.local.worktree.files['debug.log'];

    w = run(['git stash push -a'], w);
    expect(w.local.stash).toHaveLength(1);
    expect(fileLines(w, 'a.txt')).toEqual(['a1']); // deleted file restored to HEAD while parked
    expect(fileLines(w, 'b.txt')).toEqual(['b1']);
    expect(w.local.worktree.files['scratch.txt']).toBeUndefined();
    expect(w.local.worktree.files['debug.log']).toBeUndefined(); // -a takes ignored files too

    w = run(['git stash pop'], w);
    expect(w.local.stash).toHaveLength(0);
    expect(w.local.worktree.files['a.txt']).toBeUndefined(); // tracked deletion restored
    expect(indexFlat(w.local.index)['a.txt']).toBeUndefined();
    expect(fileLines(w, 'b.txt')).toEqual(['b2']);
    expect(w.local.worktree.files['scratch.txt']).toBe(scratchBefore); // byte-identical, not lost
    expect(w.local.worktree.files['debug.log']).toBe(logBefore);
    expect(status(w.local).untracked).toContain('scratch.txt');
    expect(status(w.local).untracked).not.toContain('debug.log'); // still ignored, not tracked
    expect(indexFlat(w.local.index)['scratch.txt']).toBeUndefined();
    expect(indexFlat(w.local.index)['debug.log']).toBeUndefined();
  });

  it('stash -a round-trips a staged deletion plus an untracked file', () => {
    let w = run([
      'git init',
      'echo "a1" > a.txt', 'echo "b1" > b.txt',
      'git add .', 'git commit -m "init"',
      'git rm a.txt',
      'echo "only-untracked" > scratch.txt',
    ]);
    const scratchBefore = w.local.worktree.files['scratch.txt'];

    w = run(['git stash push -a'], w);
    expect(fileLines(w, 'a.txt')).toEqual(['a1']);
    expect(w.local.worktree.files['scratch.txt']).toBeUndefined();

    w = run(['git stash pop'], w);
    expect(w.local.worktree.files['a.txt']).toBeUndefined();
    expect(indexFlat(w.local.index)['a.txt']).toBeUndefined();
    expect(w.local.worktree.files['scratch.txt']).toBe(scratchBefore);
    expect(status(w.local).untracked).toContain('scratch.txt');
  });

  // IMP-164: `--keep-index` used to resurrect staged deletions (it rebuilt
  // the index as {...head, ...staged}, and a missing key means deleted).
  // Real git leaves the staged deletion in the index and the file absent,
  // and pop keeps it staged-deleted while restoring the unstaged edit.
  it('stash --keep-index preserves a staged deletion in the index, and pop round-trips it', () => {
    let w = run([
      'git init',
      'echo "a1" > a.txt', 'echo "b1" > b.txt',
      'git add .', 'git commit -m "init"',
      'git rm a.txt',
      'echo "b2" > b.txt',
    ]);

    w = run(['git stash push --keep-index'], w);
    expect(status(w.local).staged).toEqual([{ path: 'a.txt', state: 'staged-deleted' }]);
    expect(indexFlat(w.local.index)['a.txt']).toBeUndefined();
    expect(w.local.worktree.files['a.txt']).toBeUndefined();
    expect(fileLines(w, 'b.txt')).toEqual(['b1']); // unstaged edit parked

    w = run(['git stash pop'], w);
    expect(status(w.local).staged).toContainEqual({ path: 'a.txt', state: 'staged-deleted' });
    expect(w.local.worktree.files['a.txt']).toBeUndefined();
    expect(fileLines(w, 'b.txt')).toEqual(['b2']); // unstaged edit restored
  });
});
