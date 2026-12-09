import { describe, expect, it } from 'vitest';
import { exec, fileLines, graph, run } from './helpers';
import { headOid, resolveRefToOid } from '../refs';
import { status } from '../status';
import type { World } from '../types';

/** A local repo with one commit, pushed to origin. */
const published = (): World => run([
  'git init',
  'echo "hello" > README.md', 'git add .', 'git commit -m "initial"',
  'git remote add origin https://github.com/you/project.git',
  'git push -u origin main',
]);

describe('push', () => {
  it('copies the objects and moves both the remote ref and the tracking ref', () => {
    const w = published();
    const tip = headOid(w.local)!;
    expect(resolveRefToOid(w.origin!, 'refs/heads/main')).toBe(tip);
    expect(resolveRefToOid(w.local, 'refs/remotes/origin/main')).toBe(tip);
    expect(w.origin!.objects[tip]).toBeDefined();
  });

  it('demands an upstream before it will guess', () => {
    const w = run([
      'git init', 'echo x > a.txt', 'git add .', 'git commit -m "c"',
      'git remote add origin https://github.com/you/project.git',
    ]);
    const r = exec(w, 'git push');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('\n')).toContain('has no upstream branch');
    expect(r.stderr.join('\n')).toContain('git push --set-upstream origin main');
  });

  it('rejects a non-fast-forward push', () => {
    let w = published();
    w = run(['teammate push main README.md "their work" "teammate commit"'], w);
    w = run(['echo "my work" > README.md', 'git commit -am "my commit"'], w);

    const r = exec(w, 'git push');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('\n')).toContain('(fetch first)');
    expect(r.stderr.join('\n')).toContain('failed to push some refs');
    // Nothing moved on the server.
    expect(resolveRefToOid(r.world.origin!, 'refs/heads/main'))
      .toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));
  });
});

describe('fetch vs pull', () => {
  it('fetch updates only the remote-tracking ref, never your branch', () => {
    let w = published();
    const mine = headOid(w.local)!;
    w = run(['teammate push main NOTES.md "notes" "teammate commit"'], w);

    w = run(['git fetch'], w);
    expect(headOid(w.local)).toBe(mine);                       // my branch is untouched
    expect(w.local.worktree.files['NOTES.md']).toBeUndefined(); // my files are untouched
    expect(resolveRefToOid(w.local, 'refs/remotes/origin/main'))
      .toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));    // but I now know where they are

    const s = status(w.local);
    expect(s.behind).toBe(1);
    expect(s.ahead).toBe(0);
  });

  it('pull fast-forwards when you have no local commits', () => {
    let w = published();
    w = run(['teammate push main NOTES.md "notes" "teammate commit"'], w);
    const r = exec(w, 'git pull');
    expect(r.stdout.join('\n')).toContain('Fast-forward');
    expect(r.world.local.worktree.files['NOTES.md']).toBeDefined();
  });

  it('pull on diverged history merges and does NOT discard local work', () => {
    // The old engine silently threw the local commit away here.
    let w = published();
    w = run(['teammate push main THEIRS.md "theirs" "their commit"'], w);
    w = run(['echo "mine" > MINE.md', 'git add .', 'git commit -m "my commit"'], w);
    const mine = headOid(w.local)!;

    const r = exec(w, 'git pull');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain("Merge made by the 'ort' strategy");

    const head = headOid(r.world.local)!;
    expect((r.world.local.objects[head] as { parents: string[] }).parents).toContain(mine);
    expect(r.world.local.worktree.files['MINE.md']).toBeDefined();   // my work survived
    expect(r.world.local.worktree.files['THEIRS.md']).toBeDefined(); // and I got theirs
  });

  it('pull --rebase replays my commit on top of theirs', () => {
    let w = published();
    w = run(['teammate push main THEIRS.md "theirs" "their commit"'], w);
    w = run(['echo "mine" > MINE.md', 'git add .', 'git commit -m "my commit"'], w);

    const r = exec(w, 'git pull --rebase');
    expect(r.exitCode).toBe(0);
    const messages = graph(r.world).map((l) => l.replace(/^\w+ (\([^)]*\) )?/, ''));
    expect(messages).toEqual(['my commit', 'their commit', 'initial']);
    expect(r.world.local.worktree.files['MINE.md']).toBeDefined();
    expect(r.world.local.worktree.files['THEIRS.md']).toBeDefined();
  });
});

describe('clone', () => {
  it('brings down the whole history and sets up tracking', () => {
    const w = published();
    // Start over from an empty world that still has the same origin attached.
    const fresh = { local: { ...w.local }, origin: w.origin, hosting: w.hosting, history: w.history };
    const cloned = run(['git clone https://github.com/you/project.git'], fresh as typeof w);
    expect(cloned.local.worktree.files['README.md']).toBeDefined();
    expect(cloned.local.upstream['refs/heads/main']).toBe('refs/remotes/origin/main');
    expect(resolveRefToOid(cloned.local, 'refs/remotes/origin/main')).toBe(headOid(cloned.local));
  });
});

describe('pull requests', () => {
  it('merges on the server, leaving the local branch behind until you pull', () => {
    let w = published();
    w = run([
      'git switch -c feature',
      'echo "feature" > feature.txt', 'git add .', 'git commit -m "add feature"',
      'git push -u origin feature',
      'gh pr create --title "Add feature"',
    ], w);
    expect(w.hosting.pullRequests[0]).toMatchObject({ status: 'open', sourceBranch: 'feature', targetBranch: 'main' });

    w = run(['gh pr merge'], w);
    expect(w.hosting.pullRequests[0].status).toBe('merged');

    // The merge happened on origin; the local main knows nothing yet.
    expect(resolveRefToOid(w.local, 'refs/heads/main'))
      .not.toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));

    w = run(['git switch main', 'git pull origin main'], w);
    expect(resolveRefToOid(w.local, 'refs/heads/main'))
      .toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));
    expect(fileLines(w, 'feature.txt')).toEqual(['feature']);
  });

  it('refuses a pull request from a branch that was never pushed', () => {
    const w = run(['git switch -c local-only', 'echo x > x.txt', 'git add .', 'git commit -m "x"'], published());
    const r = exec(w, 'gh pr create --title "nope"');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('\n')).toContain('git push -u origin local-only');
  });
});

describe('history ordering', () => {
  it('never places a commit above one that descends from it', () => {
    // A branch that is simply behind is also a tip, so a date-only sort could
    // list it above its own child. History must stay topological.
    let w = published();
    w = run(['teammate push main NOTES.md "notes" "teammate commit"', 'git fetch'], w);

    const order = graph(w);
    const localTip = order.findIndex((l) => l.includes('HEAD -> main'));
    const remoteTip = order.findIndex((l) => l.includes('origin/main'));
    expect(remoteTip).toBeLessThan(localTip);
  });

  it('gives a teammate’s later commit a later timestamp than yours', () => {
    let w = published();
    const mine = headOid(w.local)!;
    w = run(['teammate push main NOTES.md "notes" "teammate commit"', 'git fetch'], w);
    const theirs = resolveRefToOid(w.local, 'refs/remotes/origin/main')!;

    const at = (oid: string) =>
      (w.local.objects[oid] as { committer: { timestamp: number } }).committer.timestamp;
    expect(at(theirs)).toBeGreaterThan(at(mine));
  });
});

describe('IMP-171 remote refusals', () => {
  // IMP-171: three remote operations real git refuses must refuse here too,
  // and a refusal must leave the world exactly as it was.
  it('clone --branch <missing> exits nonzero (128) and creates no repo', () => {
    const w = published();
    const tip = headOid(w.local)!;
    const r = exec(w, 'git clone --branch nope https://github.com/you/project.git');
    expect(r.exitCode).toBe(128);
    expect(r.stderr.join('\n')).toContain('fatal: Remote branch nope not found in upstream origin');
    expect(r.stdout.join('\n')).toContain("Cloning into 'project'...");
    // No repo state: the pre-existing local repo is untouched, not replaced
    // by an empty clone.
    expect(headOid(r.world.local)).toBe(tip);
    expect(r.world.local.worktree.files['README.md']).toBeDefined();
    expect(resolveRefToOid(r.world.local, 'refs/heads/main')).toBe(tip);
  });

  it('clone --branch <existing branch> still checks that branch out', () => {
    const w = published();
    const fresh = { local: { ...w.local }, origin: w.origin, hosting: w.hosting, history: w.history };
    const r = exec(fresh as typeof w, 'git clone --branch main https://github.com/you/project.git');
    expect(r.exitCode).toBe(0);
    expect(r.world.local.worktree.files['README.md']).toBeDefined();
    expect(r.world.local.upstream['refs/heads/main']).toBe('refs/remotes/origin/main');
  });

  it('clone --branch <tag> checks the tag out detached, like real git', () => {
    const w = run(['git tag v1', 'git push origin v1'], published());
    const tip = headOid(w.local)!;
    const fresh = { local: { ...w.local }, origin: w.origin, hosting: w.hosting, history: w.history };
    const r = exec(fresh as typeof w, 'git clone --branch v1 https://github.com/you/project.git');
    expect(r.exitCode).toBe(0);
    expect(headOid(r.world.local)).toBe(tip);
    expect(resolveRefToOid(r.world.local, 'refs/heads/v1')).toBeNull();
    expect(r.world.local.worktree.files['README.md']).toBeDefined();
  });

  it('push -d refuses to delete the remote HEAD branch and changes nothing', () => {
    const w = published();
    const tip = resolveRefToOid(w.origin!, 'refs/heads/main');
    for (const cmd of ['git push -d origin main', 'git push origin :main']) {
      const r = exec(w, cmd);
      expect(r.exitCode).toBe(1);
      const err = r.stderr.join('\n');
      expect(err).toContain('refusing to delete the current branch: refs/heads/main');
      expect(err).toContain('(deletion of the current branch prohibited)');
      expect(resolveRefToOid(r.world.origin!, 'refs/heads/main')).toBe(tip);
      expect(r.world.origin!.refs['HEAD']).toEqual({ kind: 'symbolic', target: 'refs/heads/main' });
      expect(resolveRefToOid(r.world.local, 'refs/remotes/origin/main')).toBe(tip);
    }
  });

  it('push -d still deletes a non-HEAD remote branch', () => {
    let w = run([
      'git switch -c feature',
      'echo "feature" > feature.txt', 'git add .', 'git commit -m "add feature"',
      'git push -u origin feature', 'git switch main',
    ], published());
    const r = exec(w, 'git push -d origin feature');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain('[deleted]');
    expect(r.world.origin!.refs['refs/heads/feature']).toBeUndefined();
    expect(r.world.local.refs['refs/remotes/origin/feature']).toBeUndefined();
    w = r.world;
    expect(resolveRefToOid(w.origin!, 'refs/heads/main')).not.toBeNull();
  });

  it('fetch into the checked-out branch refuses (even -f) and touches nothing', () => {
    let w = published();
    w = run(['teammate push main NOTES.md "notes" "teammate commit"'], w);
    const mine = headOid(w.local)!;
    const filesBefore = { ...w.local.worktree.files };
    const indexBefore = w.local.index;
    for (const cmd of ['git fetch origin main:main', 'git fetch -f origin main:main']) {
      const r = exec(w, cmd);
      expect(r.exitCode).toBe(128);
      expect(r.stderr.join('\n')).toContain("refusing to fetch into branch 'refs/heads/main' checked out at");
      expect(headOid(r.world.local)).toBe(mine);
      expect(r.world.local.worktree.files).toEqual(filesBefore);
      expect(r.world.local.worktree.files['NOTES.md']).toBeUndefined();
      expect(r.world.local.index).toEqual(indexBefore);
    }
  });

  it('fetch into the checked-out branch refuses even when already up to date', () => {
    const w = published();
    const r = exec(w, 'git fetch origin main:main');
    expect(r.exitCode).toBe(128);
    expect(r.stderr.join('\n')).toContain('refusing to fetch into branch');
  });

  it('fetch into a different local branch still works and leaves the worktree alone', () => {
    let w = published();
    w = run(['git branch mine', 'teammate push main NOTES.md "notes" "teammate commit"'], w);
    const mineOnMain = headOid(w.local)!;
    const r = exec(w, 'git fetch origin main:mine');
    expect(r.exitCode).toBe(0);
    expect(resolveRefToOid(r.world.local, 'refs/heads/mine'))
      .toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));
    expect(headOid(r.world.local)).toBe(mineOnMain);
    expect(r.world.local.worktree.files['NOTES.md']).toBeUndefined();
  });
});

describe('IMP-290 full-ref push/fetch destinations', () => {
  const bogusRefs = (w: World): string[] =>
    [...Object.keys(w.local.refs), ...Object.keys(w.origin!.refs)]
      .filter((k) => k.includes('refs/heads/refs/') || k.includes('refs/tags/refs/') || k.includes('refs/remotes/origin/refs/'));
  const clean = (r: ReturnType<typeof exec>) => { expect(r.exitCode).toBe(0); expect(bogusRefs(r.world)).toEqual([]); };
  const at = (w: World, repo: 'local' | 'origin', ref: string) => resolveRefToOid(repo === 'local' ? w.local : w.origin!, ref);

  it('push branch destinations: full ≡ short, HEAD/full/no-colon sources', () => {
    const w = published(); const tip = headOid(w.local)!;
    let r = exec(w, 'git push origin main:refs/heads/x'); clean(r);
    const short = exec(published(), 'git push origin main:x');
    expect(at(r.world, 'origin', 'refs/heads/x')).toBe(tip); expect(at(r.world, 'local', 'refs/remotes/origin/x')).toBe(tip);
    expect(Object.keys(r.world.origin!.refs).sort()).toEqual(Object.keys(short.world.origin!.refs).sort());
    r = exec(r.world, 'git push origin HEAD:refs/heads/x2'); clean(r); expect(at(r.world, 'origin', 'refs/heads/x2')).toBe(tip);
    r = exec(r.world, 'git push origin refs/heads/main:refs/heads/x3'); clean(r); expect(at(r.world, 'origin', 'refs/heads/x3')).toBe(tip);
    const w2 = run(['echo "more" >> README.md', 'git commit -am "second"'], published());
    r = exec(w2, 'git push origin refs/heads/main'); clean(r); expect(at(r.world, 'origin', 'refs/heads/main')).toBe(headOid(w2.local));
  });

  it('push tag destinations create refs/tags/* (annotated oid preserved)', () => {
    const w = run(['git tag v1', 'git tag -a va -m "annotated"'], published());
    const tip = headOid(w.local)!; const vaOid = at(w, 'local', 'refs/tags/va')!;
    let r = exec(w, 'git push origin main:refs/tags/vfull'); clean(r);
    expect(at(r.world, 'origin', 'refs/tags/vfull')).toBe(tip); expect(r.world.local.refs['refs/remotes/origin/vfull']).toBeUndefined();
    r = exec(r.world, 'git push origin v1:refs/tags/v1copy'); clean(r); expect(at(r.world, 'origin', 'refs/tags/v1copy')).toBe(tip);
    r = exec(r.world, 'git push origin va:refs/tags/vacopy'); clean(r);
    expect(at(r.world, 'origin', 'refs/tags/vacopy')).toBe(vaOid); expect(r.world.origin!.objects[vaOid]?.type).toBe('tag');
    r = exec(r.world, 'git push origin refs/tags/v1'); clean(r); expect(at(r.world, 'origin', 'refs/tags/v1')).toBe(tip);
  });

  it('fetch full-ref src/dst updates the named local ref only', () => {
    const w = run(['git branch mine', 'git tag -a va -m "annotated"', 'git push origin va', 'teammate push main NOTES.md "notes" "teammate commit"'], published());
    const mine = headOid(w.local)!; const tip = at(w, 'origin', 'refs/heads/main'); const vaOid = at(w, 'local', 'refs/tags/va')!;
    let r = exec(w, 'git fetch origin refs/heads/main:refs/heads/mine'); clean(r);
    expect(at(r.world, 'local', 'refs/heads/mine')).toBe(tip); expect(at(r.world, 'local', 'refs/remotes/origin/main')).toBe(tip);
    expect(headOid(r.world.local)).toBe(mine); expect(r.world.local.worktree.files['NOTES.md']).toBeUndefined();
    r = exec(r.world, 'git fetch origin refs/heads/main:refs/tags/vfetch'); clean(r); expect(at(r.world, 'local', 'refs/tags/vfetch')).toBe(tip);
    r = exec(r.world, 'git fetch origin refs/tags/va:refs/tags/vacopy'); clean(r);
    expect(at(r.world, 'local', 'refs/tags/vacopy')).toBe(vaOid); expect(r.world.local.objects[vaOid]?.type).toBe('tag');
  });

  it('fetch into checked-out via full-ref dst refuses like short form (IMP-171)', () => {
    const w = run(['teammate push main NOTES.md "notes" "teammate commit"'], published());
    for (const cmd of ['git fetch origin main:refs/heads/main', 'git fetch origin refs/heads/main:refs/heads/main', 'git fetch -f origin refs/heads/main:refs/heads/main']) {
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).toBe(128); expect(r.stderr.join('\n'), cmd).toContain("refusing to fetch into branch 'refs/heads/main' checked out at"); expect(r.world, cmd).toBe(w);
    }
    expect(exec(published(), 'git fetch origin refs/heads/main:refs/heads/main').exitCode).toBe(128);
  });

  it('fetch +refs/heads/*:refs/heads/* maps branches; refuses when checked out', () => {
    const w = run(['git tag v1', 'git checkout v1', 'teammate push main NOTES.md "notes" "teammate commit"'], published());
    const detached = headOid(w.local); const tip = at(w, 'origin', 'refs/heads/main');
    expect(w.local.refs['HEAD']?.kind).toBe('direct');
    const r = exec(w, 'git fetch origin +refs/heads/*:refs/heads/*'); clean(r);
    expect(at(r.world, 'local', 'refs/heads/main')).toBe(tip); expect(headOid(r.world.local)).toBe(detached); expect(r.world.local.worktree.files['NOTES.md']).toBeUndefined();
    const onMain = run(['teammate push main NOTES.md "notes" "teammate commit"'], published());
    const refused = exec(onMain, 'git fetch origin +refs/heads/*:refs/heads/*');
    expect(refused.exitCode).toBe(128); expect(refused.stderr.join('\n')).toContain("refusing to fetch into branch 'refs/heads/main'"); expect(refused.world).toBe(onMain);
  });

  it('partial destinations refuse atomically; full-ref deletes keep IMP-171 guard', () => {
    const w = published();
    for (const cmd of ['git push origin main:refs/heads', 'git push origin main:refs/tags', 'git push origin main:refs/heads/', 'git fetch origin main:refs/heads', 'git fetch origin main:refs/tags/']) {
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).toBe(128); expect(r.stderr.join('\n'), cmd).toContain('invalid refspec'); expect(r.world, cmd).toBe(w);
    }
    const w2 = run(['git switch -c feature', 'echo "feature" > feature.txt', 'git add .', 'git commit -m "add feature"', 'git push -u origin feature', 'git switch main', 'git tag v1', 'git push origin v1'], published());
    for (const cmd of ['git push origin :refs/heads/main', 'git push -d origin refs/heads/main']) {
      const r = exec(w2, cmd);
      expect(r.exitCode, cmd).toBe(1); expect(r.stderr.join('\n')).toContain('refusing to delete the current branch: refs/heads/main'); expect(r.world).toBe(w2);
    }
    let r = exec(w2, 'git push origin :refs/heads/feature'); clean(r);
    expect(r.world.origin!.refs['refs/heads/feature']).toBeUndefined(); expect(r.world.local.refs['refs/remotes/origin/feature']).toBeUndefined();
    r = exec(r.world, 'git push origin :refs/tags/v1'); clean(r); expect(r.world.origin!.refs['refs/tags/v1']).toBeUndefined();
  });
});

describe('IMP-173 clone/fetch ref handling', () => {
  const fresh = (w: World): World => ({ local: { ...w.local }, origin: w.origin, hosting: w.hosting, history: w.history });
  const withFeature = (w: World): World => run([
    'git switch -c feature', 'echo "feature" > feature.txt', 'git add .', 'git commit -m "add feature"',
    'git push -u origin feature', 'git switch main',
  ], w);

  it('fetch --all fetches the configured origin; a repository argument refuses (128)', () => {
    const w = run(['teammate push main NOTES.md "notes" "teammate main"', 'teammate push feature FEAT2.md "feat2" "teammate feature"'], withFeature(published()));
    const r = exec(w, 'git fetch --all');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain('Fetching origin');
    for (const b of ['main', 'feature']) {
      expect(resolveRefToOid(r.world.local, `refs/remotes/origin/${b}`)).toBe(resolveRefToOid(w.origin!, `refs/heads/${b}`));
    }
    expect(headOid(r.world.local)).toBe(headOid(w.local));
    const bad = exec(w, 'git fetch --all nope');
    expect(bad.exitCode).toBe(128);
    expect(bad.stderr.join('\n')).toContain('fetch --all does not take a repository argument');
    expect(bad.world).toBe(w);
  });

  it('fetch --all with no remotes configured is a silent no-op', () => {
    const w = run(['git init', 'echo x > a.txt', 'git add .', 'git commit -m "c"']);
    const r = exec(w, 'git fetch --all');
    expect(r.exitCode).toBe(0);
  });

  it('fetch with an unknown remote name errors 128 instead of silently fetching origin', () => {
    const w = published();
    for (const cmd of ['git fetch nope', 'git fetch nope main', 'git fetch main']) {
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).toBe(128);
      expect(r.stderr.join('\n'), cmd).toContain('does not appear to be a git repository');
      expect(r.world, cmd).toBe(w);
    }
  });

  it('fetch --no-tags transfers no tags; default follows fetched tags; explicit tag refspec still works', () => {
    const w = run(['git tag v1', 'git push origin v1', 'git tag -d v1', 'teammate push main NOTES.md "notes" "teammate commit"'], published());
    const noTags = exec(w, 'git fetch --no-tags');
    expect(noTags.exitCode).toBe(0);
    expect(resolveRefToOid(noTags.world.local, 'refs/remotes/origin/main')).toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));
    expect(noTags.world.local.refs['refs/tags/v1']).toBeUndefined();
    const followed = exec(w, 'git fetch');
    expect(followed.exitCode).toBe(0);
    expect(followed.world.local.refs['refs/tags/v1']).toBeDefined();
    const explicit = exec(w, 'git fetch --no-tags origin refs/tags/v1:refs/tags/v1');
    expect(explicit.exitCode).toBe(0);
    expect(explicit.world.local.refs['refs/tags/v1']).toBeDefined();
  });

  it('fetch --tags brings tags outside fetched history; default fetch does not', () => {
    const w = run([
      'git switch -c tmpd', 'echo "dang" > dang.txt', 'git add .', 'git commit -m "dangling work"', 'git tag vdangle',
      'git push -u origin tmpd', 'git push origin vdangle', 'git push -d origin tmpd', 'git switch main', 'git tag -d vdangle',
    ], published());
    expect(w.origin!.refs['refs/tags/vdangle']).toBeDefined();
    expect(w.origin!.refs['refs/heads/tmpd']).toBeUndefined();
    const dflt = exec(w, 'git fetch');
    expect(dflt.exitCode).toBe(0);
    expect(dflt.world.local.refs['refs/tags/vdangle']).toBeUndefined();
    const all = exec(dflt.world, 'git fetch --tags');
    expect(all.exitCode).toBe(0);
    expect(all.world.local.refs['refs/tags/vdangle']).toBeDefined();
  });

  it('fetch --tags refuses to clobber a moved local tag', () => {
    const w = run([
      'git tag v1', 'git push origin v1', 'teammate push main NOTES.md "notes" "teammate commit"',
      'git fetch', 'git push origin refs/remotes/origin/main:refs/tags/v1',
    ], published());
    const r = exec(w, 'git fetch --tags');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('\n')).toContain('would clobber existing tag');
    expect(r.world).toBe(w);
    expect(resolveRefToOid(r.world.local, 'refs/tags/v1')).toBe(headOid(w.local));
  });

  it('fetch +src:dst force-updates a diverged local branch; without + refuses; + never overrides checked-out (IMP-171)', () => {
    const w = run([
      'git branch mine', 'git switch mine', 'echo "my work" > mine.txt', 'git add .', 'git commit -m "mine work"',
      'git switch main', 'teammate push main NOTES.md "notes" "teammate commit"',
    ], published());
    const refused = exec(w, 'git fetch origin main:mine');
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.join('\n')).toContain('would clobber');
    expect(refused.world).toBe(w);
    const forced = exec(w, 'git fetch origin +main:mine');
    expect(forced.exitCode).toBe(0);
    expect(resolveRefToOid(forced.world.local, 'refs/heads/mine')).toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));
    expect(headOid(forced.world.local)).toBe(headOid(w.local));
    expect(forced.world.local.worktree.files['NOTES.md']).toBeUndefined();
    const checkedOut = exec(w, 'git fetch origin +main:main');
    expect(checkedOut.exitCode).toBe(128);
    expect(checkedOut.stderr.join('\n')).toContain('refusing to fetch into branch');
    expect(checkedOut.world).toBe(w);
  });

  it('fetch +src:<tracking ref> force-updates a rewritten tracking ref; without + refuses', () => {
    const base = run(['echo "rewritten" > README.md', 'git commit --amend -m "rewritten root"', 'git push -f origin main:feature'], published());
    const w = JSON.parse(JSON.stringify(base)) as World; // execute() freezes worlds; seed a clone
    const rewritten = headOid(w.local)!;
    const trackingBefore = resolveRefToOid(w.local, 'refs/remotes/origin/main');
    // Rewrite origin's main to the amended root (not a descendant of tracking).
    w.origin!.refs['refs/heads/main'] = { kind: 'direct', target: rewritten };
    const refused = exec(w, 'git fetch origin main:refs/remotes/origin/main');
    expect(refused.exitCode).toBe(1);
    expect(refused.world).toBe(w);
    expect(resolveRefToOid(refused.world.local, 'refs/remotes/origin/main')).toBe(trackingBefore);
    const forced = exec(w, 'git fetch origin +main:refs/remotes/origin/main');
    expect(forced.exitCode).toBe(0);
    expect(resolveRefToOid(forced.world.local, 'refs/remotes/origin/main')).toBe(rewritten);
  });

  it('clone creates refs/remotes/origin/HEAD to the remote default branch', () => {
    const w = published();
    const r = exec(fresh(w), 'git clone https://github.com/you/project.git');
    expect(r.exitCode).toBe(0);
    expect(r.world.local.refs['refs/remotes/origin/HEAD']).toEqual({ kind: 'symbolic', target: 'refs/remotes/origin/main' });
    expect(resolveRefToOid(r.world.local, 'refs/remotes/origin/HEAD')).toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));
  });

  it('clone --branch <other> still points origin/HEAD at the remote default', () => {
    const w = withFeature(published());
    const r = exec(fresh(w), 'git clone --branch feature https://github.com/you/project.git');
    expect(r.exitCode).toBe(0);
    expect(r.world.local.refs['HEAD']).toEqual({ kind: 'symbolic', target: 'refs/heads/feature' });
    expect(r.world.local.refs['refs/remotes/origin/HEAD']).toEqual({ kind: 'symbolic', target: 'refs/remotes/origin/main' });
  });

  it('fetch --prune keeps origin/HEAD while dropping stale tracking refs', () => {
    const w = withFeature(published());
    const clonedBase = exec(fresh(w), 'git clone https://github.com/you/project.git').world;
    const cloned = JSON.parse(JSON.stringify(clonedBase)) as World; // frozen by execute(); seed a clone
    delete cloned.origin!.refs['refs/heads/feature'];
    const r = exec(cloned, 'git fetch --prune');
    expect(r.exitCode).toBe(0);
    expect(r.world.local.refs['refs/remotes/origin/feature']).toBeUndefined();
    expect(r.world.local.refs['refs/remotes/origin/HEAD']).toEqual({ kind: 'symbolic', target: 'refs/remotes/origin/main' });
  });

  it('bare clone contains every head as refs/heads/*, with no remotes namespace', () => {
    const w = run([
      'git switch -c dev', 'echo "dev" > dev.txt', 'git add .', 'git commit -m "add dev"', 'git push -u origin dev', 'git switch main',
    ], withFeature(published()));
    const r = exec(fresh(w), 'git clone --bare https://github.com/you/project.git');
    expect(r.exitCode).toBe(0);
    for (const b of ['main', 'feature', 'dev']) {
      expect(r.world.local.refs[`refs/heads/${b}`]).toEqual({ kind: 'direct', target: resolveRefToOid(w.origin!, `refs/heads/${b}`) });
    }
    expect(r.world.local.refs['refs/remotes/origin/main']).toBeUndefined();
    expect(r.world.local.refs['refs/remotes/origin/HEAD']).toBeUndefined();
    expect(r.world.local.refs['HEAD']).toEqual({ kind: 'symbolic', target: 'refs/heads/main' });
    expect(Object.keys(r.world.local.worktree.files)).toEqual([]);
  });

  it('bare clone --branch <other> keeps every head and HEAD follows the choice', () => {
    const w = withFeature(published());
    const r = exec(fresh(w), 'git clone --bare --branch feature https://github.com/you/project.git');
    expect(r.exitCode).toBe(0);
    expect(r.world.local.refs['HEAD']).toEqual({ kind: 'symbolic', target: 'refs/heads/feature' });
    expect(r.world.local.refs['refs/heads/main']).toBeDefined();
    expect(r.world.local.refs['refs/heads/feature']).toBeDefined();
    expect(r.world.local.refs['refs/remotes/origin/feature']).toBeUndefined();
  });

  it('fetch in a bare clone moves heads directly (FF without +, forced with +)', () => {
    const base = exec(fresh(published()), 'git clone --bare https://github.com/you/project.git').world;
    const w = run(['teammate push main NOTES.md "notes" "teammate commit"'], base);
    const ff = exec(w, 'git fetch origin main:main');
    expect(ff.exitCode).toBe(0);
    expect(resolveRefToOid(ff.world.local, 'refs/heads/main')).toBe(resolveRefToOid(w.origin!, 'refs/heads/main'));
    expect(ff.world.local.refs['refs/remotes/origin/main']).toBeUndefined();
    expect(ff.world.local.worktree.files).toEqual({});
    const w2 = JSON.parse(JSON.stringify(ff.world)) as World; // frozen world; seed a clone
    w2.origin!.refs['refs/heads/main'] = { kind: 'direct', target: headOid(base.local)! }; // rollback = non-FF
    const refused = exec(w2, 'git fetch origin main:main');
    expect(refused.exitCode).toBe(1);
    expect(refused.world).toBe(w2);
    const forced = exec(w2, 'git fetch origin +main:main');
    expect(forced.exitCode).toBe(0);
    expect(resolveRefToOid(forced.world.local, 'refs/heads/main')).toBe(headOid(base.local));
    expect(forced.world.local.worktree.files).toEqual({});
  });
});
