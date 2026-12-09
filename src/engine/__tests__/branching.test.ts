import { describe, expect, it } from 'vitest';
import { exec, fileLines, graph, oneCommit, run } from './helpers';
import { branchRef, currentBranchName, headOid, isDetached, resolveRefToOid, tagRef } from '../refs';
import { mergeBase, isAncestor, mergeBases } from '../merge/mergeBase';
import { unmergedPaths } from '../gitIndex';
import { emptyRepo } from '../world';
import { writeObject } from '../objects';
import { isValidBranchName, isValidRefName, tryRevParse } from '../revparse';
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

// IMP-291: align the ref-name charset with real git (probed against git 2.43
// in a /tmp scratch repo: `git branch a@b`, `a+b`, `@a`, `a@`, `+foo`, `foo+`
// all exit 0; `a@{b}`/`@{` exit 128 "is not a valid branch name"; `HEAD`
// exits 128 as a branch but succeeds as a tag). Per spec a lone `@` is also
// refused as a short branch/tag name, even though `refs/heads/@` plumbing
// formats pass in real git.
describe('ref-name charset parity: @, +, HEAD (IMP-291)', () => {
  it('accepts @ and + in branch names (interior/leading/trailing) and they resolve and switch normally', () => {
    for (const name of ['foo@bar', 'a@b', 'foo+bar', 'a+b', '@foo', 'foo@', '@a', 'a@', '+foo', 'foo+', 'a/+b', 'a/@b', '@@', '+']) {
      const w = oneCommit();
      const tip = headOid(w.local)!;
      const created = exec(w, `git branch ${name}`);
      expect(created.exitCode, name).toBe(0);
      expect(created.world.local.refs[branchRef(name)]?.kind, name).toBe('direct');
      expect(tryRevParse(created.world.local, name), name).toBe(tip);
      const switched = exec(created.world, `git switch ${name}`);
      expect(switched.exitCode, name).toBe(0);
      expect(currentBranchName(switched.world.local), name).toBe(name);
    }

    const w = oneCommit();
    const tip = headOid(w.local)!;
    const made = exec(w, 'git switch -c user@host/feature');
    expect(made.exitCode).toBe(0);
    expect(currentBranchName(made.world.local)).toBe('user@host/feature');
    const back = run(['git switch main'], made.world);
    expect(currentBranchName(back.local)).toBe('main');
    const again = exec(back, 'git switch user@host/feature');
    expect(again.exitCode).toBe(0);
    expect(currentBranchName(again.world.local)).toBe('user@host/feature');
    expect(headOid(again.world.local)).toBe(tip);
    expect(tryRevParse(again.world.local, 'user@host/feature')).toBe(tip);

    const co = exec(oneCommit(), 'git checkout -b co@b+x');
    expect(co.exitCode).toBe(0);
    expect(currentBranchName(co.world.local)).toBe('co@b+x');
  });

  it('still refuses a lone @ and any @{ sequence as branch and tag names, atomically', () => {
    for (const name of ['@', '@{', 'foo@{bar}', 'a@{b}', 'a/@{b}', '@{b}', 'a@{b']) {
      const w = oneCommit();
      const r = exec(w, `git branch ${name}`);
      expect(r.exitCode, name).toBe(128);
      expect(r.stderr.join('\n'), name).toBe(`fatal: '${name}' is not a valid branch name`);
      expect(r.world, name).toBe(w);
      expect(r.world.local.refs[branchRef(name)], name).toBeUndefined();
    }
    for (const name of ['@', 'foo@{bar}', '@{']) {
      const w = oneCommit();
      const r = exec(w, `git tag ${name}`);
      expect(r.exitCode, name).toBe(128);
      expect(r.stderr.join('\n'), name).toContain(`'${name}' is not a valid tag name.`);
      expect(r.world, name).toBe(w);
      expect(r.world.local.refs[tagRef(name)], name).toBeUndefined();
    }
    expect(isValidBranchName('@')).toBe(false);
    expect(isValidBranchName('a@{b}')).toBe(false);
  });

  it('refuses HEAD as a branch name (branch / switch -c / checkout -b / branch -m) but allows it as a tag', () => {
    for (const cmd of ['git branch HEAD', 'git switch -c HEAD', 'git checkout -b HEAD']) {
      const w = oneCommit();
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).toBe(128);
      expect(r.stderr.join('\n'), cmd).toBe("fatal: 'HEAD' is not a valid branch name");
      expect(r.world, cmd).toBe(w);
      expect(currentBranchName(r.world.local), cmd).toBe('main');
      expect(r.world.local.refs[branchRef('HEAD')], cmd).toBeUndefined();
    }
    const w = run(['git branch old'], oneCommit());
    const renamed = exec(w, 'git branch -m old HEAD');
    expect(renamed.exitCode).toBe(128);
    expect(renamed.stderr.join('\n')).toBe("fatal: 'HEAD' is not a valid branch name");
    expect(renamed.world).toBe(w);
    expect(renamed.world.local.refs[branchRef('old')]).toBeDefined();

    // Plain `git switch HEAD` still means the HEAD commit (detach), not a branch.
    const detached = exec(oneCommit(), 'git switch HEAD');
    expect(detached.exitCode).toBe(0);
    expect(isDetached(detached.world.local)).toBe(true);
    const tagged = exec(oneCommit(), 'git tag HEAD');
    expect(tagged.exitCode).toBe(0);
    expect(tagged.world.local.refs[tagRef('HEAD')]).toBeDefined();
    const annotated = exec(oneCommit(), 'git tag -a HEAD -m "head tag"');
    expect(annotated.exitCode).toBe(0);
    expect(annotated.world.local.refs[tagRef('HEAD')]).toBeDefined();

    // Only the exact name HEAD is reserved: real git accepts these.
    for (const name of ['head', 'Head', 'HEADx', 'xHEAD', 'HEAD/foo', 'a/HEAD']) {
      const r = exec(oneCommit(), `git branch ${name}`);
      expect(r.exitCode, name).toBe(0);
      expect(r.world.local.refs[branchRef(name)], name).toBeDefined();
    }
    expect(isValidBranchName('HEAD')).toBe(false);
    expect(isValidBranchName('head')).toBe(true);
  });

  it('keeps refusing the pre-IMP-202 charset, and accepts @/+ at the other ref-creating surfaces', () => {
    for (const name of ['a..b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a b', 'a\tb', 'a\u0001b',
      'foo.lock', '.foo', 'foo.', '/foo', 'foo/', 'a//b', '-foo']) {
      expect(isValidBranchName(name), JSON.stringify(name)).toBe(false);
    }
    for (const name of ['foo@bar', 'a+b', '@a', 'a@', '+foo', 'foo+', 'user@host/feature']) {
      expect(isValidBranchName(name), name).toBe(true);
    }
    expect(isValidRefName('refs/heads/foo@bar')).toBe(true);
    expect(isValidRefName('refs/heads/a@{b}')).toBe(false);
    expect(isValidRefName('refs/tags/HEAD')).toBe(true);
    // Plumbing full-ref format in real git accepts refs/heads/HEAD
    // (update-ref / symbolic-ref / push refspec dst all create it).
    expect(isValidRefName('refs/heads/HEAD')).toBe(true);

    const w = oneCommit();
    const upd = exec(w, 'git update-ref refs/heads/a@b HEAD');
    expect(upd.exitCode).toBe(0);
    expect(upd.world.local.refs[branchRef('a@b')]).toBeDefined();
    const badUpd = exec(w, 'git update-ref refs/heads/a@{b} HEAD');
    expect(badUpd.exitCode).toBe(128);
    expect(badUpd.stderr.join('\n')).toContain("refusing to update ref with bad name 'refs/heads/a@{b}'");
    expect(badUpd.world).toBe(w);

    const tagged = exec(w, 'git tag rel+1@x');
    expect(tagged.exitCode).toBe(0);
    expect(tagged.world.local.refs[tagRef('rel+1@x')]).toBeDefined();

    const published = run([
      'git init', 'echo "hello" > README.md', 'git add .', 'git commit -m "initial"',
      'git remote add origin https://github.com/you/project.git', 'git push -u origin main',
    ]);
    const pushed = exec(published, 'git push origin main:foo@bar');
    expect(pushed.exitCode).toBe(0);
    expect(pushed.world.origin!.refs[branchRef('foo@bar')]).toBeDefined();

    const pushedHead = exec(published, 'git push origin main:HEAD');
    expect(pushedHead.exitCode).toBe(0);
    expect(pushedHead.world.origin!.refs[branchRef('HEAD')]).toBeDefined();
    expect(pushedHead.world.local.refs[branchRef('HEAD')]).toBeUndefined();

    const badPush = exec(published, 'git push origin main:a@{b}');
    expect(badPush.exitCode).toBe(128);
    expect(badPush.stderr.join('\n')).toContain("fatal: invalid refspec 'main:a@{b}'");
    expect(badPush.world).toBe(published);

    const fetched = exec(published, 'git fetch origin main:foo+bar');
    expect(fetched.exitCode).toBe(0);
    expect(fetched.world.local.refs[branchRef('foo+bar')]).toBeDefined();

    const teammate = exec(published, 'teammate push a+b NOTES.md "notes" "m"');
    expect(teammate.exitCode).toBe(0);
    expect(teammate.world.origin!.refs[branchRef('a+b')]).toBeDefined();
  });
});

describe('branch -m transfers upstream and reflog (IMP-170)', () => {
  const publishedFeature = () => run([
    'git init', 'echo "hello" > README.md', 'git add .', 'git commit -m "initial"',
    'git remote add origin https://github.com/you/project.git', 'git push -u origin main',
    'git switch -c feature', 'echo "feat" > f.txt', 'git add .', 'git commit -m "feat"',
    'git push -u origin feature',
    'echo "feat2" > g.txt', 'git add .', 'git commit -m "feat2"',
  ]);

  it('renaming the checked-out branch transfers upstream + reflog and moves HEAD', () => {
    const w = publishedFeature();
    const featTip = headOid(w.local)!; // on feature
    const upstreamBefore = w.local.upstream[branchRef('feature')];
    const upstreamTip = resolveRefToOid(w.local, upstreamBefore!)!;
    const logBefore = [...(w.local.reflogs[branchRef('feature')] ?? [])];
    expect(logBefore.length).toBeGreaterThan(0);
    const headLogLen = w.local.reflogs['HEAD'].length;

    const r = exec(w, 'git branch -m feature renamed');
    expect(r.exitCode).toBe(0);
    const repo = r.world.local;

    // Old name absent everywhere; HEAD follows the rename (real git probe).
    expect(repo.refs[branchRef('feature')]).toBeUndefined();
    expect(repo.reflogs[branchRef('feature')]).toBeUndefined();
    expect(repo.upstream[branchRef('feature')]).toBeUndefined();
    expect(repo.refs['HEAD']).toEqual({ kind: 'symbolic', target: branchRef('renamed') });
    expect(currentBranchName(repo)).toBe('renamed');

    // Upstream transferred verbatim: still origin/feature, like real git's
    // moved branch.<new>.merge=refs/heads/feature config.
    expect(repo.upstream[branchRef('renamed')]).toBe(upstreamBefore);
    expect(exec(r.world, 'git rev-parse renamed@{upstream}').stdout).toEqual([upstreamTip]);
    expect(exec(r.world, 'git rev-parse @{upstream}').stdout).toEqual([upstreamTip]);
    expect(tryRevParse(repo, 'feature@{upstream}')).toBeNull();

    // Reflog transferred: rename entry on top, then every old entry preserved.
    const renameMsg = 'Branch: renamed refs/heads/feature to refs/heads/renamed';
    const logAfter = repo.reflogs[branchRef('renamed')] ?? [];
    expect(logAfter.map((e) => e.message)).toEqual([renameMsg, ...logBefore.map((e) => e.message)]);
    expect(logAfter.map((e) => e.after)).toEqual([featTip, ...logBefore.map((e) => e.after)]);

    // HEAD reflog gained the rename entry, history below it preserved.
    expect(repo.reflogs['HEAD'][0].message).toBe(renameMsg);
    expect(repo.reflogs['HEAD'].length).toBe(headLogLen + 1);

    // `git reflog <new>` shows that branch's history with renamed@{n} labels.
    const shown = exec(r.world, 'git reflog renamed');
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toEqual(
      logAfter.map((e, i) => `${e.after.slice(0, 7)} renamed@{${i}}: ${e.message}`),
    );
    expect(shown.stdout.join('\n')).not.toContain('feature@{');
    expect(exec(r.world, 'git reflog feature').exitCode).not.toBe(0);
  });

  it('renaming a non-current branch transfers upstream/reflog/config, leaves HEAD alone; single-arg renames current', () => {
    const w = run([
      'git init', 'echo "hello" > README.md', 'git add .', 'git commit -m "initial"',
      'git remote add origin https://github.com/you/project.git',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add .', 'git commit -m "feat"',
      'git push -u origin feature',
      'git config branch.feature.remote origin',
      'git config branch.feature.merge refs/heads/feature',
      'git switch main',
    ]);
    const logBefore = [...(w.local.reflogs[branchRef('feature')] ?? [])];
    const headBefore = [...w.local.reflogs['HEAD']];

    const r = exec(w, 'git branch -m feature feat2');
    expect(r.exitCode).toBe(0);
    const repo = r.world.local;
    expect(repo.refs[branchRef('feature')]).toBeUndefined();
    expect(repo.reflogs[branchRef('feature')]).toBeUndefined();
    expect(repo.upstream[branchRef('feature')]).toBeUndefined();
    expect(repo.upstream[branchRef('feat2')]).toBe('refs/remotes/origin/feature');
    expect(repo.config['branch.feat2.remote']).toBe('origin');
    expect(repo.config['branch.feat2.merge']).toBe('refs/heads/feature');
    expect(repo.config['branch.feature.remote']).toBeUndefined();
    expect(repo.config['branch.feature.merge']).toBeUndefined();
    expect(currentBranchName(repo)).toBe('main');
    expect(repo.reflogs['HEAD'].map((e) => [e.after, e.message]))
      .toEqual(headBefore.map((e) => [e.after, e.message]));
    expect((repo.reflogs[branchRef('feat2')] ?? []).map((e) => e.message)).toEqual([
      'Branch: renamed refs/heads/feature to refs/heads/feat2',
      ...logBefore.map((e) => e.message),
    ]);

    // Single-arg form renames the current branch.
    const r2 = exec(r.world, 'git branch -m currentname');
    expect(r2.exitCode).toBe(0);
    expect(currentBranchName(r2.world.local)).toBe('currentname');
    expect(r2.world.local.refs[branchRef('main')]).toBeUndefined();
    expect(r2.world.local.reflogs[branchRef('main')]).toBeUndefined();
    expect(r2.world.local.reflogs[branchRef('currentname')][0].message)
      .toBe('Branch: renamed refs/heads/main to refs/heads/currentname');
    expect(r2.world.local.reflogs[branchRef('currentname')].map((e) => e.after))
      .toContain(headOid(r2.world.local));
  });

  // IMP-170 attempt 2: config transfer matches the exact branch subsection
  // (between `branch.` and the LAST dot), not a `branch.<from>.` prefix —
  // renaming `a` must not steal dotted sibling `a.b`'s keys (real git 2.43).
  const dottedPair = () => run([
    'git init', 'echo "hello" > README.md', 'git add .', 'git commit -m "initial"',
    'git branch a', 'git branch a.b', 'git branch a.b.c',
    'git config branch.a.remote origin', 'git config branch.a.merge refs/heads/a',
    'git config branch.a.b.remote upstream', 'git config branch.a.b.merge refs/heads/a.b',
    'git config branch.a.b.description sibling',
    'git config branch.a.b.c.remote third', 'git config branch.a.b.c.merge refs/heads/a.b.c',
  ]);
  const branchCfg = (w: ReturnType<typeof exec>['world']) =>
    exec(w, 'git config --list').stdout.filter((l) => l.startsWith('branch.')).sort();

  it('renaming a leaves dotted sibling a.b config intact, transfers a own keys', () => {
    const r = exec(dottedPair(), 'git branch -m a z');
    expect(r.exitCode).toBe(0);
    expect(branchCfg(r.world)).toEqual([
      'branch.a.b.c.merge=refs/heads/a.b.c', 'branch.a.b.c.remote=third',
      'branch.a.b.description=sibling', 'branch.a.b.merge=refs/heads/a.b',
      'branch.a.b.remote=upstream', 'branch.z.merge=refs/heads/a', 'branch.z.remote=origin',
    ]);
  });

  it('renaming a.b transfers its own keys to the new name, leaves a intact', () => {
    const r = exec(dottedPair(), 'git branch -m a.b y');
    expect(r.exitCode).toBe(0);
    expect(branchCfg(r.world)).toEqual([
      'branch.a.b.c.merge=refs/heads/a.b.c', 'branch.a.b.c.remote=third',
      'branch.a.merge=refs/heads/a', 'branch.a.remote=origin',
      'branch.y.description=sibling', 'branch.y.merge=refs/heads/a.b', 'branch.y.remote=upstream',
    ]);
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
