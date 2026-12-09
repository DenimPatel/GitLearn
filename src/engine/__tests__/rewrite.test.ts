import { describe, expect, it } from 'vitest';
import { exec, fileLines, graph, run } from './helpers';
import { headOid } from '../refs';
import { firstLine, readBlob, readCommit } from '../objects';
import { indexFlat, unmergedPaths } from '../gitIndex';
import { status } from '../status';
import type { World } from '../types';

/** main: base -> main work.  feature: base -> f1 -> f2, touching another file. */
const diverged = (): World => run([
  'git init',
  'echo "base" > base.txt', 'git add .', 'git commit -m "base"',
  'git switch -c feature',
  'echo "f1" > feature.txt', 'git add .', 'git commit -m "f1"',
  'echo "f2" > feature.txt', 'git commit -am "f2"',
  'git switch main',
  'echo "m1" > main.txt', 'git add .', 'git commit -m "m1"',
]);

describe('rebase', () => {
  it('replays commits onto a new base with new hashes', () => {
    const before = diverged();
    const featureCommits = ['f1', 'f2'].map((m) =>
      Object.values(before.local.objects).find(
        (o) => o.type === 'commit' && firstLine(o.message) === m) as { oid: string });

    const w = run(['git switch feature', 'git rebase main'], before);

    // Linear history: main's commit is now an ancestor of feature's.
    expect(graph(w).map((l) => l.replace(/^\w+ (\([^)]*\) )?/, ''))).toEqual(['f2', 'f1', 'm1', 'base']);

    // Same changes, different commits — the point of the lesson.
    const replayed = graph(w).map((l) => l.split(' ')[0]);
    for (const c of featureCommits) expect(replayed).not.toContain(c.oid.slice(0, 7));
    expect(fileLines(w, 'main.txt')).toEqual(['m1']);
    expect(fileLines(w, 'feature.txt')).toEqual(['f2']);
  });

  it('preserves the original author while giving the commit a new id', () => {
    const before = run(['git switch feature'], diverged());
    const original = readCommit(before.local, headOid(before.local)!);
    const after = run(['git rebase main'], before);
    const replayed = readCommit(after.local, headOid(after.local)!);
    expect(replayed.author).toEqual(original.author);
    expect(replayed.oid).not.toBe(original.oid);
  });

  it('stops on conflict, then continues', () => {
    let w = run([
      'git init',
      'echo "start" > f.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feature" > f.txt', 'git commit -am "feature edit"',
      'git switch main', 'echo "main" > f.txt', 'git commit -am "main edit"',
      'git switch feature',
    ]);

    const r = exec(w, 'git rebase main');
    expect(r.exitCode).toBe(1);
    expect(r.stdout.join('\n')).toContain('CONFLICT');
    expect(r.world.local.operation.kind).toBe('rebase');
    expect(unmergedPaths(r.world.local.index)).toEqual(['f.txt']);

    w = run(['echo "resolved" > f.txt', 'git add f.txt', 'git rebase --continue'], r.world);
    expect(w.local.operation.kind).toBe('none');
    expect(fileLines(w, 'f.txt')).toEqual(['resolved']);
    expect(graph(w).map((l) => l.replace(/^\w+ (\([^)]*\) )?/, ''))).toEqual(['feature edit', 'main edit', 'base']);
  });

  it('--abort puts everything back exactly as it was', () => {
    const before = run(['git switch feature'], run([
      'git init',
      'echo "start" > f.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feature" > f.txt', 'git commit -am "feature edit"',
      'git switch main', 'echo "main" > f.txt', 'git commit -am "main edit"',
    ]));

    const conflicted = exec(before, 'git rebase main').world;
    const aborted = run(['git rebase --abort'], conflicted);

    expect(aborted.local.operation.kind).toBe('none');
    expect(headOid(aborted.local)).toBe(headOid(before.local));
    expect(aborted.local.worktree).toEqual(before.local.worktree);
    expect(aborted.local.refs).toEqual(before.local.refs);
  });
});

describe('cherry-pick', () => {
  it('copies one commit onto another branch as a new commit', () => {
    const w = run(['git switch main', 'git cherry-pick feature~1'], diverged());
    expect(fileLines(w, 'feature.txt')).toEqual(['f1']);
    expect(graph(w).map((l) => l.replace(/^\w+ (\([^)]*\) )?/, '')).slice(0, 2)).toEqual(['f1', 'm1']);
    // main.txt is untouched: only the one commit's change came across.
    expect(fileLines(w, 'main.txt')).toEqual(['m1']);
  });

  // IMP-166: `-n`/`--no-commit` must stage the pick without committing it.
  it('cherry-pick -n stages the change with no new commit and no sequencer state', () => {
    const before = diverged();
    const headBefore = headOid(before.local)!;
    const r = exec(before, 'git cherry-pick -n feature~1');
    const w = r.world;
    expect(r.exitCode).toBe(0);
    expect(headOid(w.local)).toBe(headBefore);
    expect(r.events.some((e) => e.type === 'commit-created')).toBe(false);
    expect(r.stdout.join('\n')).not.toMatch(/\[[^\]]+ [0-9a-f]+\] f1/);
    expect(w.local.operation.kind).toBe('none');
    expect(fileLines(w, 'feature.txt')).toEqual(['f1']);
    expect(indexFlat(w.local.index)['feature.txt']).toBeDefined();
    expect(status(w.local).staged).toContainEqual({ path: 'feature.txt', state: 'staged-new' });
    expect(exec(w, 'git ls-files').stdout).toContain('feature.txt');
    expect(exec(w, 'git status').stdout.join('\n')).toContain('feature.txt');
  });

  it('cherry-pick --no-commit staged change can be committed by hand as one commit', () => {
    const before = run(['git switch main'], diverged());
    const headBefore = headOid(before.local)!;
    const w = run(['git cherry-pick --no-commit feature~1', 'git commit -m "pick f1 by hand"'], before);
    const head = readCommit(w.local, headOid(w.local)!);
    expect(head.parents).toEqual([headBefore]);
    expect(firstLine(head.message)).toBe('pick f1 by hand');
    expect(fileLines(w, 'feature.txt')).toEqual(['f1']);
    expect(status(w.local).clean).toBe(true);
  });

  it('cherry-pick -n of a range stages every pick cumulatively, still with no commit', () => {
    const before = diverged();
    const headBefore = headOid(before.local)!;
    // f1 and f2 both rewrite feature.txt: the second pick must build on the
    // first pick's staged content, not on HEAD again (which would conflict).
    const r = exec(before, 'git cherry-pick -n main..feature');
    const w = r.world;
    expect(r.exitCode).toBe(0);
    expect(headOid(w.local)).toBe(headBefore);
    expect(w.local.operation.kind).toBe('none');
    expect(fileLines(w, 'feature.txt')).toEqual(['f2']);
    const stagedOid = indexFlat(w.local.index)['feature.txt']!;
    expect(readBlob(w.local, stagedOid).content).toBe('f2\n');
    expect(status(w.local).staged).toContainEqual({ path: 'feature.txt', state: 'staged-new' });
  });

  it('cherry-pick -n of several commits stages distinct files from each pick', () => {
    let w = run([
      'git init',
      'echo "base" > base.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature',
      'echo "a" > a.txt', 'git add .', 'git commit -m "add a"',
      'echo "b" > b.txt', 'git add .', 'git commit -m "add b"',
      'git switch main',
      'echo "m1" > main.txt', 'git add .', 'git commit -m "m1"',
    ]);
    const headBefore = headOid(w.local)!;
    w = run(['git cherry-pick -n feature~1 feature'], w);
    expect(headOid(w.local)).toBe(headBefore);
    expect(w.local.operation.kind).toBe('none');
    expect(indexFlat(w.local.index)['a.txt']).toBeDefined();
    expect(indexFlat(w.local.index)['b.txt']).toBeDefined();
    expect(status(w.local).staged.map((s) => s.path)).toEqual(['a.txt', 'b.txt']);
  });

  it('cherry-pick -n preserves previously staged unrelated work', () => {
    let w = run(['git switch main', 'echo "mine" > mine.txt', 'git add mine.txt'], diverged());
    const headBefore = headOid(w.local)!;
    w = run(['git cherry-pick -n feature~1'], w);
    expect(headOid(w.local)).toBe(headBefore);
    expect(indexFlat(w.local.index)['mine.txt']).toBeDefined();
    expect(indexFlat(w.local.index)['feature.txt']).toBeDefined();
  });

  it('cherry-pick -n -m stages a merge commit diff without committing', () => {
    let w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add f.txt', 'git commit -m "feat"',
      'git switch main', 'echo "main" > m.txt', 'git add m.txt', 'git commit -m "main work"',
      'git merge feature -m "Merge feature"',
      'git switch -c picked HEAD~1',
    ]);
    const mergeCommit = Object.values(w.local.objects).find(
      (o) => o.type === 'commit' && o.parents.length === 2)!.oid;
    const headBefore = headOid(w.local)!;
    w = run([`git cherry-pick -n -m 1 ${mergeCommit}`], w);
    expect(headOid(w.local)).toBe(headBefore);
    expect(w.local.operation.kind).toBe('none');
    expect(indexFlat(w.local.index)['f.txt']).toBeDefined();
  });

  it('cherry-pick -n stops on conflict, and --continue still creates no commit', () => {
    let w = run([
      'git init',
      'echo "start" > f.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feature" > f.txt', 'git commit -am "feature edit"',
      'git switch main', 'echo "main" > f.txt', 'git commit -am "main edit"',
    ]);
    const headBefore = headOid(w.local)!;
    const r = exec(w, 'git cherry-pick -n feature');
    expect(r.exitCode).toBe(1);
    expect(r.stdout.join('\n')).toContain('CONFLICT');
    expect(headOid(r.world.local)).toBe(headBefore);
    expect(r.world.local.operation.kind).toBe('cherry-pick');
    expect(unmergedPaths(r.world.local.index)).toEqual(['f.txt']);

    w = run(['echo "resolved" > f.txt', 'git add f.txt', 'git cherry-pick --continue'], r.world);
    expect(w.local.operation.kind).toBe('none');
    expect(headOid(w.local)).toBe(headBefore);
    expect(fileLines(w, 'f.txt')).toEqual(['resolved']);
    expect(readBlob(w.local, indexFlat(w.local.index)['f.txt']!).content).toBe('resolved\n');
    expect(status(w.local).staged).toContainEqual({ path: 'f.txt', state: 'staged-modified' });
  });

  // IMP-178: merge without -m refused (128), atomically; -n and lists too.
  const mergedWorld = (): { w: World; merge: string } => {
    const w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add f.txt', 'git commit -m "feat"',
      'git switch main', 'echo "main" > m.txt', 'git add m.txt', 'git commit -m "main work"',
      'git merge feature -m "Merge feature"', 'git switch -c picked HEAD~1',
    ]);
    const merge = Object.values(w.local.objects).find((o) => o.type === 'commit' && o.parents.length === 2)!.oid;
    return { w, merge };
  };

  it('cherry-pick of a merge without -m is refused with exit 128 and applies nothing', () => {
    const { w, merge } = mergedWorld();
    const headBefore = headOid(w.local)!;
    const r = exec(w, `git cherry-pick ${merge}`);
    expect(r.exitCode).toBe(128);
    expect(r.stderr.join('\n')).toContain('is a merge but no -m option was given');
    expect(r.stderr.join('\n')).toContain('fatal: cherry-pick failed');
    expect(headOid(r.world.local)).toBe(headBefore);
    expect(r.world.local.operation.kind).toBe('none');
    expect(r.world.local.worktree.files['f.txt']).toBeUndefined();
    // `-n` refused before anything is staged.
    const rn = exec(w, `git cherry-pick -n ${merge}`);
    expect(rn.exitCode).toBe(128);
    expect(rn.stderr.join('\n')).toContain('is a merge but no -m option was given');
    expect(headOid(rn.world.local)).toBe(headBefore);
    expect(indexFlat(rn.world.local.index)['f.txt']).toBeUndefined();
    // A merge anywhere in the list refuses everything, even earlier picks.
    const feat = Object.values(w.local.objects).find((o) => o.type === 'commit' && firstLine(o.message) === 'feat')!.oid;
    const rl = exec(w, `git cherry-pick ${feat} ${merge}`);
    expect(rl.exitCode).toBe(128);
    expect(rl.stderr.join('\n')).toContain('is a merge but no -m option was given');
    expect(headOid(rl.world.local)).toBe(headBefore);
    expect(rl.world.local.worktree.files['f.txt']).toBeUndefined();
  });

  it('cherry-pick -m 2 of a merge diffs against the second parent', () => {
    const { w, merge } = mergedWorld();
    const r = exec(run(['git switch feature'], w), `git cherry-pick -m 2 ${merge}`);
    expect(r.exitCode).toBe(0);
    expect(fileLines(r.world, 'm.txt')).toEqual(['main']);
    expect(fileLines(r.world, 'f.txt')).toEqual(['feat']);
    expect(firstLine(readCommit(r.world.local, headOid(r.world.local)!).message)).toBe('Merge feature');
  });

  it('cherry-pick --continue after a conflicted -m pick needs no repeated -m', () => {
    let w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > g.txt', 'git add g.txt', 'git commit -m "feat"',
      'git switch main', 'echo "main" > m.txt', 'git add m.txt', 'git commit -m "main work"',
      'git merge feature -m "Merge feature"', 'git switch -c dest HEAD~2', 'echo "dest" > g.txt',
      'git add g.txt', 'git commit -m "dest g"',
    ]);
    const merge = Object.values(w.local.objects).find((o) => o.type === 'commit' && o.parents.length === 2)!.oid;
    const r = exec(w, `git cherry-pick -m 1 ${merge}`);
    expect(r.exitCode).toBe(1);
    expect(r.world.local.operation.kind).toBe('cherry-pick');
    expect(unmergedPaths(r.world.local.index)).toEqual(['g.txt']);
    w = run(['echo "resolved" > g.txt', 'git add g.txt', 'git cherry-pick --continue'], r.world);
    expect(w.local.operation.kind).toBe('none');
    expect(fileLines(w, 'g.txt')).toEqual(['resolved']);
    expect(firstLine(readCommit(w.local, headOid(w.local)!).message)).toBe('Merge feature');
  });
});
