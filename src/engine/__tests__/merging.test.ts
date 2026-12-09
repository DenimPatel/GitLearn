import { describe, expect, it } from 'vitest';
import { exec, oneCommit, run } from './helpers';
import { headOid, resolveRefToOid, branchRef } from '../refs';
import { unmergedPaths } from '../gitIndex';
import { status } from '../status';

describe('merging', () => {
  it('fast-forward slides the branch and brings files with it', () => {
    let w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add .', 'git commit -m "feat"',
      'git switch main',
    ]);
    w = run(['git merge feature'], w);
    expect(w.local.worktree.files['f.txt']).toBeDefined();
    expect(resolveRefToOid(w.local, branchRef('main'))).toBe(resolveRefToOid(w.local, branchRef('feature')));
    const tip = headOid(w.local)!;
    expect(w.local.objects[tip]?.type).toBe('commit');
  });

  it('--ff-only refuses a diverged merge with an accurate error', () => {
    let w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add .', 'git commit -m "feat"',
      'git switch main', 'echo "main work" > m.txt', 'git add .', 'git commit -m "main work"',
    ]);
    const r = exec(w, 'git merge --ff-only feature');
    expect(r.exitCode).toBe(128);
    expect(r.stderr.join('\n')).toContain('Not possible to fast-forward');
  });

  it('a merge that deletes a file deletes it from the working tree (no ghosts)', () => {
    let w = run([
      'git init', 'echo "keep" > keep.txt', 'echo "gone" > gone.txt', 'git add .', 'git commit -m "base"',
      'git switch -c cleanup', 'git rm gone.txt', 'git commit -m "Remove gone.txt"',
      'git switch main',
    ]);
    expect(w.local.worktree.files['gone.txt']).toBeDefined();
    w = run(['git merge cleanup'], w);
    expect(w.local.worktree.files['gone.txt']).toBeUndefined();
    expect(status(w.local).untracked).toEqual([]);
    expect(status(w.local).clean).toBe(true);
  });

  it('squash merge stages the combined change without moving HEAD', () => {
    let w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add .', 'git commit -m "feat"',
      'git switch main',
    ]);
    const before = headOid(w.local);
    w = run(['git merge --squash feature'], w);
    expect(headOid(w.local)).toBe(before);
    expect(status(w.local).staged.map((s) => s.path)).toContain('f.txt');
  });

  it('conflict --abort restores HEAD exactly; --continue concludes the merge', () => {
    let w = run([
      'git init', 'echo "colour = blue" > config.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "colour = green" > config.txt', 'git commit -am "green"',
      'git switch main', 'echo "colour = red" > config.txt', 'git commit -am "red"',
    ]);
    w = exec(w, 'git merge feature').world;
    expect(unmergedPaths(w.local.index)).toEqual(['config.txt']);
    w = run(['git merge --abort'], w);
    expect(unmergedPaths(w.local.index)).toEqual([]);
    expect(w.local.worktree.files['config.txt']).toContain('red');

    w = exec(w, 'git merge feature').world;
    w = run(['echo "colour = purple" > config.txt', 'git add config.txt', 'git merge --continue'], w);
    const tip = w.local.objects[headOid(w.local)!];
    expect(tip?.type).toBe('commit');
    if (tip?.type === 'commit') expect(tip.parents.length).toBe(2);
    expect(w.local.worktree.files['config.txt']).toContain('purple');
  });

  it('already-up-to-date merge is a no-op success', () => {
    const w = oneCommit();
    const r = exec(w, 'git merge main');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain('Already up to date');
  });

  it('IMP-167: merge help does not list -e/--edit and using it errors honestly', () => {
    const w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add .', 'git commit -m "feat"',
      'git switch main',
    ]);
    for (const cmd of ['git merge -h', 'git help merge']) {
      const help = exec(w, cmd).stdout.join('\n');
      expect(help).toContain('usage:');
      expect(help).not.toContain('--edit');
      expect(help).not.toMatch(/(^|[\s,])-e([\s]|$)/);
    }
    const before = headOid(w.local);
    for (const cmd of ['git merge -e feature', 'git merge --edit feature']) {
      const r = exec(w, cmd);
      expect(r.exitCode).not.toBe(0);
      expect(r.stderr.join('\n')).toContain('unknown option');
      expect(headOid(r.world.local)).toBe(before);
    }
  });
});
