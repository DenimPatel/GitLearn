import { describe, expect, it } from 'vitest';
import { exec, fileLines, graph, run } from './helpers';
import { headOid } from '../refs';
import { indexFlat, unmergedPaths } from '../gitIndex';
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

  // IMP-178: revert ranges/multiples + merge mainline rule (128).
  const subjects = (w: World): string[] => graph(w).map((l) => l.replace(/^\w+ (\([^)]*\) )?/, ''));
  const mergedHistory = (): { w: World; merge: string; mainwork: string } => {
    const w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add f.txt', 'git commit -m "feat"',
      'git switch main', 'echo "main" > m.txt', 'git add m.txt', 'git commit -m "main work"',
      'git merge feature -m "Merge feature"',
    ]);
    const merge = headOid(w.local)!;
    return { w, merge, mainwork: (w.local.objects[merge] as { parents: string[] }).parents[0] };
  };

  it('revert of a merge without -m is refused with exit 128 and applies nothing', () => {
    const { w, merge } = mergedHistory();
    const r = exec(w, `git revert --no-edit ${merge}`);
    expect(r.exitCode).toBe(128);
    expect(r.stderr.join('\n')).toContain('is a merge but no -m option was given');
    expect(r.stderr.join('\n')).toContain('fatal: revert failed');
    expect(headOid(r.world.local)).toBe(merge);
    expect(r.world.local.operation.kind).toBe('none');
    expect(fileLines(r.world, 'f.txt')).toEqual(['feat']); expect(fileLines(r.world, 'm.txt')).toEqual(['main']);
  });

  it('revert -m 1/-m 2 of a merge undoes the change against that parent only', () => {
    const { w, merge } = mergedHistory();
    const r1 = exec(w, `git revert --no-edit -m 1 ${merge}`);
    expect(r1.exitCode).toBe(0);
    expect(r1.world.local.worktree.files['f.txt']).toBeUndefined();
    expect(fileLines(r1.world, 'm.txt')).toEqual(['main']);
    expect(subjects(r1.world)[0]).toBe('Revert "Merge feature"');
    const r2 = exec(w, `git revert --no-edit -m 2 ${merge}`);
    expect(r2.exitCode).toBe(0);
    expect(r2.world.local.worktree.files['m.txt']).toBeUndefined();
    expect(fileLines(r2.world, 'f.txt')).toEqual(['feat']);
    expect(subjects(r2.world)[0]).toBe('Revert "Merge feature"');
  });

  it('revert of a range containing a merge without -m refuses the whole command', () => {
    const { w, mainwork } = mergedHistory();
    const withTweak = run(['echo "tweak" >> a.txt', 'git commit -am "tweak"'], w);
    const headBefore = headOid(withTweak.local)!;
    const r = exec(withTweak, `git revert --no-edit ${mainwork}..HEAD`);
    expect(r.exitCode).toBe(128);
    expect(r.stderr.join('\n')).toContain('is a merge but no -m option was given');
    expect(headOid(r.world.local)).toBe(headBefore);
    expect(fileLines(r.world, 'a.txt')).toEqual(['base', 'tweak']);
  });

  it('revert honours several commits in the order listed', () => {
    const w = run([
      'git init', 'echo "base" > base.txt', 'git add .', 'git commit -m "base"',
      'echo "a" > a.txt', 'git add .', 'git commit -m "add a"',
      'echo "b" > b.txt', 'git add .', 'git commit -m "add b"',
      'echo "c" > c.txt', 'git add .', 'git commit -m "add c"',
    ]);
    const bySubject = (s: string) => Object.values(w.local.objects)
      .find((o) => o.type === 'commit' && o.message.startsWith(s))!.oid;
    const r = exec(w, `git revert --no-edit ${bySubject('add a')} ${bySubject('add b')}`);
    expect(r.exitCode).toBe(0);
    expect(r.world.local.worktree.files['a.txt']).toBeUndefined();
    expect(r.world.local.worktree.files['b.txt']).toBeUndefined();
    expect(fileLines(r.world, 'c.txt')).toEqual(['c']);
    expect(subjects(r.world).slice(0, 2)).toEqual(['Revert "add b"', 'Revert "add a"']);
  });

  it('revert A..B reverts the whole range newest-first', () => {
    const w = run([
      'git init', 'echo "l0" > f.txt', 'git add .', 'git commit -m "l0"',
      'echo "l1" >> f.txt', 'git commit -am "l1"', 'echo "l2" >> f.txt', 'git commit -am "l2"',
      'echo "l3" >> f.txt', 'git commit -am "l3"',
    ]);
    const r = exec(w, 'git revert --no-edit HEAD~3..HEAD');
    expect(r.exitCode).toBe(0);
    expect(fileLines(r.world, 'f.txt')).toEqual(['l0']);
    expect(subjects(r.world)).toEqual(['Revert "l1"', 'Revert "l2"', 'Revert "l3"', 'l3', 'l2', 'l1', 'l0']);
  });

  it('a conflict mid-revert stops, and --continue resumes the remaining commits', () => {
    const w = run(['git init', 'echo "v0" > f.txt', 'git add .', 'git commit -m "v0"',
      'echo "v1" > f.txt', 'git commit -am "v1"', 'echo "v2" > f.txt', 'git commit -am "v2"']);
    const v2Oid = headOid(w.local)!;
    const v1Oid = (w.local.objects[v2Oid] as { parents: string[] }).parents[0];
    const r = exec(w, `git revert --no-edit ${v1Oid} ${v2Oid}`);
    expect(r.exitCode).toBe(1);
    expect(r.world.local.operation.kind).toBe('revert');
    expect(unmergedPaths(r.world.local.index)).toEqual(['f.txt']);
    const r2 = exec(run(['echo "resolved" > f.txt', 'git add f.txt'], r.world), 'git revert --continue');
    expect(r2.exitCode).toBe(1);
    expect(r2.world.local.operation.kind).toBe('revert');
    expect(subjects(r2.world)[0]).toBe('Revert "v1"');
    const done = run(['echo "final" > f.txt', 'git add f.txt', 'git revert --continue'], r2.world);
    expect(done.local.operation.kind).toBe('none');
    expect(fileLines(done, 'f.txt')).toEqual(['final']);
    expect(subjects(done).slice(0, 2)).toEqual(['Revert "v2"', 'Revert "v1"']);
  });
});

describe('reflog <ref> and --all (IMP-170)', () => {
  const branched = (): World => run([
    'git init',
    'echo "one" > file.txt', 'git add .', 'git commit -m "one"',
    'git switch -c feature',
    'echo "two" > feature.txt', 'git add .', 'git commit -m "two"',
    'git switch main',
    'echo "three" > main.txt', 'git add .', 'git commit -m "three"',
  ]);

  it('git reflog main shows main entries only, labelled main@{n}', () => {
    const w = branched();
    const mainEntries = w.local.reflogs['refs/heads/main'] ?? [];
    expect(mainEntries.length).toBeGreaterThan(0);

    const r = exec(w, 'git reflog main');
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toEqual(mainEntries.map((e, i) => `${e.after.slice(0, 7)} main@{${i}}: ${e.message}`));
    // HEAD-only checkout entries must not leak into a branch reflog.
    expect(r.stdout.join('\n')).not.toContain('checkout: moving from');
    expect(r.stdout.join('\n')).not.toContain('feature@{');

    const featEntries = w.local.reflogs['refs/heads/feature'] ?? [];
    const feat = exec(w, 'git reflog feature');
    expect(feat.stdout).toEqual(featEntries.map((e, i) => `${e.after.slice(0, 7)} feature@{${i}}: ${e.message}`));

    // Plain reflog (HEAD) and the `show` spelling behave as before / alike.
    const head = exec(w, 'git reflog');
    expect(head.stdout.join('\n')).toContain('checkout: moving from feature to main');
    expect(exec(w, 'git reflog HEAD').stdout).toEqual(head.stdout);
    expect(exec(w, 'git reflog show main').stdout).toEqual(r.stdout);
  });

  it('git reflog --all lists every ref reflog, newest first, full-ref labels', () => {
    const w = branched();
    const r = exec(w, 'git reflog --all');
    expect(r.exitCode).toBe(0);

    const expected = new Set<string>();
    for (const [ref, entries] of Object.entries(w.local.reflogs)) {
      entries.forEach((e, i) => expected.add(`${e.after.slice(0, 7)} ${ref}@{${i}}: ${e.message}`));
    }
    expect(new Set(r.stdout)).toEqual(expected);

    const stamps = r.stdout.map((line) => {
      const m = line.match(/^\w+ (\S+)@\{(\d+)\}: /)!;
      return w.local.reflogs[m[1]][Number(m[2])].who.timestamp;
    });
    expect(stamps).toEqual([...stamps].sort((a, b) => b - a));

    const joined = r.stdout.join('\n');
    expect(joined).toContain('refs/heads/main@{0}:');
    expect(joined).toContain('refs/heads/feature@{0}:');
    expect(joined).toContain('HEAD@{0}:');
  });

  it('git reflog <unknown> refuses', () => {
    const r = exec(branched(), 'git reflog nope');
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.join('\n')).toContain("no reflog for 'nope'");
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
