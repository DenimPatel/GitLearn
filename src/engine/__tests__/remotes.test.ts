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
