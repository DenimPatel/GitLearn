import { describe, expect, it } from 'vitest';
import { exec, fileLines, graph, oneCommit, run } from './helpers';
import { branchRef, currentBranchName, headOid, isDetached, tagRef } from '../refs';
import { mergeBase, isAncestor, mergeBases } from '../merge/mergeBase';
import { unmergedPaths } from '../gitIndex';
import { emptyRepo } from '../world';
import { writeObject } from '../objects';
import type { Oid } from '../types';

describe('branches and the working directory', () => {
  it('switching branches actually changes your files', () => {
    // The single most important thing a branch does, and the thing the old
    // engine did not model at all.
    let w = oneCommit();
    w = run([
      'git switch -c feature',
      'echo "feature work" > feature.txt',
      'git add feature.txt',
      'git commit -m "add feature file"',
    ], w);
    expect(w.local.worktree.files['feature.txt']).toBeDefined();

    w = run(['git switch main'], w);
    expect(w.local.worktree.files['feature.txt']).toBeUndefined();

    w = run(['git switch feature'], w);
    expect(w.local.worktree.files['feature.txt']).toBeDefined();
  });

  it('refuses to switch when it would overwrite local changes', () => {
    let w = oneCommit();
    w = run(['git switch -c feature', 'echo "v2" > README.md', 'git commit -am "change readme"',
             'git switch main', 'echo "uncommitted" > README.md'], w);
    const r = exec(w, 'git switch feature');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('\n')).toContain('Your local changes to the following files would be overwritten');
    expect(r.world.local.worktree.files['README.md']).toBe('uncommitted\n');
  });

  it('detaches HEAD when you check out a commit', () => {
    let w = oneCommit();
    w = run(['echo "second" > b.txt', 'git add .', 'git commit -m "second"'], w);
    const first = w.local.reflogs['HEAD'].at(-1)!.after;

    w = run([`git checkout ${first.slice(0, 7)}`], w);
    expect(isDetached(w.local)).toBe(true);
    expect(currentBranchName(w.local)).toBeNull();
    expect(headOid(w.local)).toBe(first);

    w = run(['git switch main'], w);
    expect(isDetached(w.local)).toBe(false);
  });

  it('will not delete an unmerged branch without -D', () => {
    let w = oneCommit();
    w = run(['git switch -c feature', 'echo x > x.txt', 'git add .', 'git commit -m "wip"',
             'git switch main'], w);
    expect(exec(w, 'git branch -d feature').exitCode).toBe(1);
    expect(exec(w, 'git branch -D feature').exitCode).toBe(0);
  });
});

// IMP-202: real git refuses names with empty components, a leading dot in any
// component, a trailing dot, a `.lock` component, or `..` — at every surface
// that creates a new ref name, atomically (the original world comes back).
describe('invalid branch and tag names (IMP-202)', () => {
  const invalid = ['a//b', 'foo.', 'foo.lock', '.foo', 'foo..bar', 'a/.foo', 'a/b.lock', 'foo.lock/bar'];

  it('refuses invalid branch names, creating nothing', () => {
    for (const name of invalid) {
      const w = oneCommit();
      const r = exec(w, `git branch ${name}`);
      expect(r.exitCode, name).toBe(128);
      expect(r.stderr.join('\n'), name).toContain(`'${name}' is not a valid branch name`);
      expect(r.world).toBe(w);
      expect(r.world.local.refs[branchRef(name)]).toBeUndefined();
    }
  });

  it('refuses invalid tag names (lightweight and annotated), creating nothing', () => {
    for (const name of invalid) {
      const w = oneCommit();
      const r = exec(w, `git tag ${name}`);
      expect(r.exitCode, name).toBe(128);
      expect(r.stderr.join('\n'), name).toContain(`'${name}' is not a valid tag name.`);
      expect(r.world).toBe(w);
      expect(r.world.local.refs[tagRef(name)]).toBeUndefined();
    }
    const w = oneCommit();
    const annotated = exec(w, 'git tag -a a//b -m "nope"');
    expect(annotated.exitCode).toBe(128);
    expect(annotated.world).toBe(w);
  });

  it('refuses invalid names via switch -c / checkout -b and branch -m, keeping HEAD and the old branch', () => {
    for (const name of ['a//b', 'foo.', 'foo.lock', '.foo', 'foo..bar']) {
      for (const cmd of [`git switch -c ${name}`, `git checkout -b ${name}`]) {
        const w = oneCommit();
        const r = exec(w, cmd);
        expect(r.exitCode, cmd).toBe(128);
        expect(r.stderr.join('\n'), cmd).toContain('is not a valid branch name');
        expect(r.world).toBe(w);
        expect(currentBranchName(r.world.local)).toBe('main');
      }
    }
    const w = run(['git branch old'], oneCommit());
    const renamed = exec(w, 'git branch -m old a//b');
    expect(renamed.exitCode).toBe(128);
    expect(renamed.world).toBe(w);
    expect(renamed.world.local.refs[branchRef('old')]).toBeDefined();
    const renamedCurrent = exec(w, 'git branch -m foo.lock');
    expect(renamedCurrent.exitCode).toBe(128);
    expect(currentBranchName(renamedCurrent.world.local)).toBe('main');
  });

  it('still accepts valid slashed/dashed/dotted names, as real git does', () => {
    for (const name of ['feature/foo-bar', 'release/1.0', 'fix-typo', 'a.b', 'foo./bar']) {
      const w = oneCommit();
      const r = exec(w, `git branch ${name}`);
      expect(r.exitCode, name).toBe(0);
      expect(r.world.local.refs[branchRef(name)]).toBeDefined();
    }
    const w = run(['git switch -c feature/room-42', 'git tag v1.2.3'], oneCommit());
    expect(currentBranchName(w.local)).toBe('feature/room-42');
    expect(w.local.refs[tagRef('v1.2.3')]).toBeDefined();
  });

  it('refuses invalid names at the other ref-creating surfaces: update-ref, symbolic-ref, push/fetch refspecs, teammate, gh pr checkout', () => {
    const w = oneCommit();
    const upd = exec(w, 'git update-ref refs/heads/a//b HEAD');
    expect(upd.exitCode).toBe(128);
    expect(upd.stderr.join('\n')).toContain("refusing to update ref with bad name 'refs/heads/a//b'");
    expect(upd.world).toBe(w);
    expect(exec(w, 'git update-ref refs/heads/foo.lock HEAD').exitCode).toBe(128);
    expect(exec(w, 'git update-ref refs/heads/copy HEAD').exitCode).toBe(0);

    const sym = exec(w, 'git symbolic-ref HEAD refs/heads/a//b');
    expect(sym.exitCode).toBe(128);
    expect(sym.stderr.join('\n')).toContain("Refusing to set 'HEAD' to invalid ref 'refs/heads/a//b'");
    expect(sym.world).toBe(w);

    const published = run([
      'git init', 'echo "hello" > README.md', 'git add .', 'git commit -m "initial"',
      'git remote add origin https://github.com/you/project.git', 'git push -u origin main',
    ]);
    const pushed = exec(published, 'git push origin main:a//b');
    expect(pushed.exitCode).toBe(128);
    expect(pushed.stderr.join('\n')).toContain("fatal: invalid refspec 'main:a//b'");
    expect(pushed.world).toBe(published);
    expect(pushed.world.origin!.refs[branchRef('a//b')]).toBeUndefined();

    const fetched = exec(published, 'git fetch origin main:foo.lock');
    expect(fetched.exitCode).toBe(128);
    expect(fetched.stderr.join('\n')).toContain("fatal: invalid refspec 'main:foo.lock'");
    expect(fetched.world).toBe(published);

    const teammate = exec(published, 'teammate push a//b NOTES.md "notes" "m"');
    expect(teammate.exitCode).toBe(128);
    expect(teammate.stderr.join('\n')).toContain("'a//b' is not a valid branch name");
    expect(teammate.world.origin!.refs[branchRef('a//b')]).toBeUndefined();

    // A PR whose source branch name is somehow invalid (seeded remote) must
    // not materialise a local branch with that name via gh pr checkout.
    const seeded = structuredClone(published);
    const tip = headOid(seeded.local)!;
    seeded.origin!.refs[branchRef('a//b')] = { kind: 'direct', target: tip };
    seeded.hosting.pullRequests.push({
      id: 1, title: 'bad', sourceBranch: 'a//b', targetBranch: 'main', status: 'open', commits: [],
    });
    const gh = exec(seeded, 'gh pr checkout 1');
    expect(gh.exitCode).toBe(128);
    expect(gh.stderr.join('\n')).toContain("'a//b' is not a valid branch name");
    expect(gh.world.local.refs[branchRef('a//b')]).toBeUndefined();
  });
});

describe('merge base', () => {
  const linear = () => {
    const repo = emptyRepo({ initialized: true });
    const sig = { name: 'T', email: 't@e', timestamp: 0, tzOffset: '+0000' };
    const tree = writeObject(repo, { type: 'tree', entries: [] });
    const mk = (parents: Oid[], message: string) =>
      writeObject(repo, { type: 'commit', tree, parents, author: sig, committer: sig, message });
    return { repo, mk };
  };

  it('finds the fork point of a diamond', () => {
    const { repo, mk } = linear();
    const a = mk([], 'a');
    const b = mk([a], 'b');
    const c = mk([a], 'c');
    expect(mergeBase(repo, b, c)).toBe(a);
    expect(isAncestor(repo, a, b)).toBe(true);
    expect(isAncestor(repo, b, c)).toBe(false);
  });

  it('treats an ancestor as its own base in a linear history', () => {
    const { repo, mk } = linear();
    const a = mk([], 'a');
    const b = mk([a], 'b');
    expect(mergeBase(repo, a, b)).toBe(a);
  });

  it('returns nothing for unrelated histories', () => {
    const { repo, mk } = linear();
    const a = mk([], 'a');
    const b = mk([], 'b-root');
    expect(mergeBase(repo, a, b)).toBeNull();
  });

  it('reports both bases of a criss-cross', () => {
    const { repo, mk } = linear();
    const root = mk([], 'root');
    const a = mk([root], 'a');
    const b = mk([root], 'b');
    const m1 = mk([a, b], 'm1');
    const m2 = mk([b, a], 'm2');
    expect(mergeBases(repo, m1, m2).sort()).toEqual([a, b].sort());
  });
});

describe('merging', () => {
  const diverged = () => run([
    'git init',
    'echo "line one" > file.txt',
    'git add .', 'git commit -m "base"',
    'git switch -c feature',
  ]);

  it('fast-forwards when the branch has no commits of its own', () => {
    let w = diverged();
    w = run(['echo "line one\nfeature" > file.txt', 'git commit -am "feature work"', 'git switch main'], w);
    const r = exec(w, 'git merge feature');
    expect(r.stdout.join('\n')).toContain('Fast-forward');
    expect(r.events.some((e) => e.type === 'merged' && e.strategy === 'fast-forward')).toBe(true);
    // A fast-forward creates no commit — the label just slides.
    expect(graph(r.world).length).toBe(2);
  });

  it('makes a real merge commit with --no-ff', () => {
    let w = diverged();
    w = run(['echo "line one\nfeature" > file.txt', 'git commit -am "feature work"', 'git switch main'], w);
    const r = exec(w, 'git merge --no-ff feature');
    expect(r.exitCode).toBe(0);
    const head = headOid(r.world.local)!;
    expect(r.world.local.objects[head]).toMatchObject({ type: 'commit' });
    expect((r.world.local.objects[head] as { parents: string[] }).parents).toHaveLength(2);
  });

  it('does a three-way merge of independent changes', () => {
    let w = diverged();
    w = run(['echo "line one\nfrom feature" > file.txt', 'git commit -am "feature"',
             'git switch main', 'echo "from main\nline one" > file.txt', 'git commit -am "main"'], w);
    const r = exec(w, 'git merge feature');
    expect(r.exitCode).toBe(0);
    expect(fileLines(r.world, 'file.txt')).toEqual(['from main', 'line one', 'from feature']);
  });

  it('conflicts when both sides change the same line, and keeps the evidence', () => {
    let w = diverged();
    w = run(['echo "theirs" > file.txt', 'git commit -am "feature edit"',
             'git switch main', 'echo "ours" > file.txt', 'git commit -am "main edit"'], w);

    const r = exec(w, 'git merge feature');
    expect(r.exitCode).toBe(1);
    expect(r.stdout.join('\n')).toContain('CONFLICT (content): Merge conflict in file.txt');

    // The conflicted state must survive a failed command.
    const after = r.world;
    expect(unmergedPaths(after.local.index)).toEqual(['file.txt']);
    expect(after.local.index.entries.filter((e) => e.path === 'file.txt').map((e) => e.stage).sort())
      .toEqual([1, 2, 3]);
    expect(fileLines(after, 'file.txt')).toEqual([
      '<<<<<<< HEAD', 'ours', '=======', 'theirs', '>>>>>>> feature',
    ]);
    expect(after.local.operation.kind).toBe('merge');

    // Committing is blocked until the stages collapse to stage 0.
    expect(exec(after, 'git commit -m "nope"').exitCode).toBe(1);

    const resolved = run(['echo "both" > file.txt', 'git add file.txt'], after);
    expect(unmergedPaths(resolved.local.index)).toEqual([]);

    const committed = run(['git commit -m "resolve"'], resolved);
    const head = headOid(committed.local)!;
    expect((committed.local.objects[head] as { parents: string[] }).parents).toHaveLength(2);
    expect(committed.local.operation.kind).toBe('none');
  });

  it('restores the pre-merge state on --abort', () => {
    let w = diverged();
    w = run(['echo "theirs" > file.txt', 'git commit -am "feature edit"',
             'git switch main', 'echo "ours" > file.txt', 'git commit -am "main edit"'], w);
    const conflicted = exec(w, 'git merge feature').world;
    const aborted = run(['git merge --abort'], conflicted);
    expect(aborted.local.operation.kind).toBe('none');
    expect(fileLines(aborted, 'file.txt')).toEqual(['ours']);
    expect(unmergedPaths(aborted.local.index)).toEqual([]);
  });
});
