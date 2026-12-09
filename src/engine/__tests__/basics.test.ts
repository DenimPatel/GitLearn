import { describe, expect, it } from 'vitest';
import { exec, graph, oneCommit, run } from './helpers';
import { emptyWorld } from '../world';
import { headOid } from '../refs';
import { readCommit } from '../objects';
import { indexFlat, unmergedPaths } from '../gitIndex';
import { status } from '../status';

describe('init and the three trees', () => {
  it('refuses every command outside a repository', () => {
    const r = exec(emptyWorld(), 'git status');
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr[0]).toContain('not a git repository');
  });

  it('leaves an unborn branch after init', () => {
    const w = run(['git init']);
    expect(w.local.refs['HEAD']).toEqual({ kind: 'symbolic', target: 'refs/heads/main' });
    expect(headOid(w.local)).toBeNull();
    expect(w.local.refs['refs/heads/main']).toBeUndefined();
  });

  it('moves a file working dir -> index -> commit', () => {
    let w = run(['git init', 'echo "hi" > a.txt']);
    expect(status(w.local).untracked).toEqual(['a.txt']);

    w = run(['git add a.txt'], w);
    expect(status(w.local).staged).toEqual([{ path: 'a.txt', state: 'staged-new' }]);
    expect(status(w.local).untracked).toEqual([]);

    w = run(['git commit -m "add a"'], w);
    expect(status(w.local).clean).toBe(true);
    expect(graph(w)).toEqual([expect.stringContaining('(HEAD -> main) add a')]);
  });

  it('refuses an empty commit and reports why', () => {
    const w = oneCommit();
    const r = exec(w, 'git commit -m "nothing"');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('\n')).toContain('nothing to commit, working tree clean');
  });

  it('refuses an empty root commit on an unborn branch without --allow-empty', () => {
    const w = run(['git init']);
    const r = exec(w, 'git commit -m "empty root"');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('\n')).toContain('No commits yet');
    expect(r.stderr.join('\n')).toContain('nothing to commit');
    expect(headOid(r.world.local)).toBeNull();
  });

  it('allows an empty root commit with --allow-empty, then refuses the next empty', () => {
    const w = run(['git init']);
    const r = exec(w, 'git commit --allow-empty -m "empty root"');
    expect(r.exitCode).toBe(0);
    expect(headOid(r.world.local)).not.toBeNull();
    expect(r.stdout.join('\n')).toContain('(root-commit)');

    const again = exec(r.world, 'git commit -m "nothing"');
    expect(again.exitCode).toBe(1);
    expect(again.stderr.join('\n')).toContain('nothing to commit, working tree clean');
    expect(exec(r.world, 'git commit --allow-empty -m "second empty"').exitCode).toBe(0);
  });

  it('does not copy the commit back over the working tree', () => {
    // The old engine did this, which hid the point of the index entirely.
    let w = oneCommit();
    w = run(['echo "edited" > README.md'], w);
    w = run(['git add README.md', 'git commit -m "edit"'], w);
    expect(w.local.worktree.files['README.md']).toBe('edited\n');
  });

  it('is deterministic: the same script yields the same object ids', () => {
    const a = oneCommit();
    const b = oneCommit();
    expect(headOid(a.local)).toBe(headOid(b.local));
    expect(Object.keys(a.local.objects).sort()).toEqual(Object.keys(b.local.objects).sort());
  });

  it('survives a JSON round trip unchanged', () => {
    const w = oneCommit();
    expect(JSON.parse(JSON.stringify(w))).toEqual(w);
  });

  it('dedups identical content into one blob', () => {
    const w = run(['git init', 'echo "same" > a.txt', 'echo "same" > b.txt', 'git add .']);
    const flat = indexFlat(w.local.index);
    expect(flat['a.txt']).toBe(flat['b.txt']);
  });

  it('honours .gitignore', () => {
    const w = run([
      'git init',
      'echo "secret.txt" > .gitignore',
      'echo "shh" > secret.txt',
      'echo "ok" > public.txt',
    ]);
    expect(status(w.local).untracked).toEqual(['.gitignore', 'public.txt']);
  });

  it('has no unmerged entries in ordinary use', () => {
    expect(unmergedPaths(oneCommit().local.index)).toEqual([]);
  });
});

describe('the diff matrix', () => {
  it('separates worktree-vs-index from index-vs-HEAD', () => {
    let w = oneCommit();
    w = run(['echo "staged" > README.md', 'git add README.md', 'echo "unstaged" > README.md'], w);

    const staged = exec(w, 'git diff --staged');
    expect(staged.stdout.join('\n')).toContain('+staged');

    const unstaged = exec(w, 'git diff');
    expect(unstaged.stdout.join('\n')).toContain('+unstaged');
    expect(unstaged.stdout.join('\n')).toContain('-staged');
  });
});

describe('git diff ranges (IMP-181)', () => {
  const diverged = () => run([
    'git init',
    'echo "base" > README.md',
    'git add README.md',
    'git commit -m "base"',
    'git switch -c feature',
    'echo "feature-line" > README.md',
    'git add README.md',
    'git commit -m "feature change"',
    'git switch main',
    'echo "main-line" > README.md',
    'git add README.md',
    'git commit -m "main change"',
  ]);

  it('refuses git diff A...B honestly instead of exiting 0 with no output', () => {
    const w = diverged();
    const r = exec(w, 'git diff main...feature');
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout).toEqual([]);
    const err = r.stderr.join('\n');
    expect(err).toContain('symmetric');
    expect(err).toContain('main...feature');
    expect(err).toContain('git diff main..feature');
    expect(err).toContain('git diff feature..main');
    expect(r.world).toBe(w);
  });

  it('refuses every three-dot form: flags, pathspec, open-ended, unknown revs', () => {
    const w = diverged();
    for (const cmd of [
      'git diff --stat main...feature',
      'git diff --shortstat main...feature',
      'git diff --cached main...feature',
      'git diff --staged main...feature',
      'git diff main...feature -- README.md',
      'git diff ...feature',
      'git diff main...',
      'git diff HEAD...feature',
      'git diff nope...alsonope',
    ]) {
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).not.toBe(0);
      expect(r.stdout, cmd).toEqual([]);
      expect(r.stderr.join('\n'), cmd).toContain('...');
      expect(r.stderr.join('\n'), cmd).toContain('symmetric');
    }
    const open = exec(w, 'git diff ...feature');
    expect(open.stderr.join('\n')).toContain('git diff HEAD..feature');
  });

  it('git diff A..B diffs A to B and B..A reverses it, like real git', () => {
    const w = diverged();
    const fwd = exec(w, 'git diff main..feature');
    expect(fwd.exitCode).toBe(0);
    expect(fwd.stdout.join('\n')).toContain('-main-line');
    expect(fwd.stdout.join('\n')).toContain('+feature-line');

    const rev = exec(w, 'git diff feature..main');
    expect(rev.exitCode).toBe(0);
    expect(rev.stdout.join('\n')).toContain('-feature-line');
    expect(rev.stdout.join('\n')).toContain('+main-line');

    const stat = exec(w, 'git diff --stat main..feature');
    expect(stat.exitCode).toBe(0);
    expect(stat.stdout.join('\n')).toContain('README.md');

    const pathspec = exec(w, 'git diff main..feature -- README.md');
    expect(pathspec.exitCode).toBe(0);
    expect(pathspec.stdout.join('\n')).toContain('+feature-line');

    // Open-ended two-dot defaults the missing side to HEAD (here main).
    const open = exec(w, 'git diff ..feature');
    expect(open.exitCode).toBe(0);
    expect(open.stdout.join('\n')).toContain('+feature-line');

    // The two-argument form keeps working alongside the range form.
    const twoArg = exec(w, 'git diff main feature');
    expect(twoArg.exitCode).toBe(0);
    expect(twoArg.stdout.join('\n')).toContain('-main-line');
    expect(twoArg.stdout.join('\n')).toContain('+feature-line');

    // An unknown side is an error, never a silent empty diff.
    const bad = exec(w, 'git diff nope..feature');
    expect(bad.exitCode).not.toBe(0);
    expect(bad.stderr.join('\n')).toContain('nope');
  });

  it('three dots in a pathspec after -- diffs the file instead of refusing', () => {
    const w = run([
      'git init',
      'echo "v1" > a...b.txt',
      'git add .',
      'git commit -m "base"',
      'echo "v2" > a...b.txt',
    ]);
    const r = exec(w, 'git diff -- a...b.txt');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain('+v2');
  });
});

describe('malformed diff ranges and diff --cached two revs (IMP-293)', () => {
  const diverged = () => run([
    'git init',
    'echo "base" > README.md',
    'git add README.md',
    'git commit -m "base"',
    'git switch -c feature',
    'echo "feature-line" > README.md',
    'git add README.md',
    'git commit -m "feature change"',
    'git switch main',
    'echo "main-line" > README.md',
    'git add README.md',
    'git commit -m "main change"',
  ]);

  it('refuses git diff A..B..C with exit 128 naming the malformed range, never truncating to A..B', () => {
    const w = diverged();
    for (const cmd of [
      'git diff main..feature..main',
      'git diff main..feature..foo',
      'git diff ..feature..main',
      'git diff main..feature..',
      'git diff main...feature..foo',
      'git diff --stat main..feature..main',
      'git diff --cached main..feature..main',
    ]) {
      const token = cmd.split(' ').pop()!;
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).toBe(128);
      expect(r.stdout, cmd).toEqual([]);
      const err = r.stderr.join('\n');
      expect(err, cmd).toContain(token);
      expect(err, cmd).toContain('malformed');
      expect(r.world, cmd).toBe(w);
    }
  });

  it('git diff A....B refuses with symmetric guidance naming the typed token and correct suggestions', () => {
    const w = diverged();
    for (const [cmd, fwd, rev] of [
      ['git diff main....feature', 'git diff main..feature', 'git diff feature..main'],
      ['git diff main.....feature', 'git diff main..feature', 'git diff feature..main'],
      ['git diff ....feature', 'git diff HEAD..feature', 'git diff feature..HEAD'],
      ['git diff main....', 'git diff main..HEAD', 'git diff HEAD..main'],
    ] as const) {
      const token = cmd.split(' ').pop()!;
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).not.toBe(0);
      expect(r.stdout, cmd).toEqual([]);
      const err = r.stderr.join('\n');
      expect(err, cmd).toContain('symmetric');
      expect(err, cmd).toContain(`'${token}'`);
      expect(err, cmd).toContain(fwd);
      expect(err, cmd).toContain(rev);
      expect(err, cmd).not.toContain('.feature..main');
      expect(err, cmd).not.toContain('git diff main...feature');
      expect(err, cmd).not.toContain('git diff HEAD...feature');
      expect(r.world, cmd).toBe(w);
    }
  });

  it('git diff --cached with two revs (separate or A..B) exits 129 usage instead of ignoring one', () => {
    const w = diverged();
    for (const cmd of [
      'git diff --cached main feature',
      'git diff --staged main feature',
      'git diff --cached main..feature',
      'git diff --staged main..feature',
      'git diff --cached main..main',
      'git diff --cached main feature -- README.md',
      'git diff --stat --cached main..feature',
    ]) {
      const r = exec(w, cmd);
      expect(r.exitCode, cmd).toBe(129);
      expect(r.stdout, cmd).toEqual([]);
      const err = r.stderr.join('\n');
      expect(err, cmd).toContain('usage: git diff');
      expect(err, cmd).toContain('--cached');
      expect(r.world, cmd).toBe(w);
    }

    // An unknown side of a --cached range is still a 128 unknown revision,
    // as in real git, not masked by the two-rev usage refusal.
    const bad = exec(w, 'git diff --cached nope..feature');
    expect(bad.exitCode).toBe(128);
    expect(bad.stderr.join('\n')).toContain('nope');
  });

  it('git diff --cached alone and with one rev keep working; well-formed ranges unchanged', () => {
    let w = diverged();
    w = run(['echo "staged-line" > README.md', 'git add README.md'], w);

    const plain = exec(w, 'git diff --cached');
    expect(plain.exitCode).toBe(0);
    expect(plain.stdout.join('\n')).toContain('-main-line');
    expect(plain.stdout.join('\n')).toContain('+staged-line');

    const oneRev = exec(w, 'git diff --cached main');
    expect(oneRev.exitCode).toBe(0);
    expect(oneRev.stdout.join('\n')).toContain('-main-line');
    expect(oneRev.stdout.join('\n')).toContain('+staged-line');

    const otherRev = exec(w, 'git diff --cached feature');
    expect(otherRev.exitCode).toBe(0);
    expect(otherRev.stdout.join('\n')).toContain('-feature-line');
    expect(otherRev.stdout.join('\n')).toContain('+staged-line');

    const range = exec(w, 'git diff main..feature');
    expect(range.exitCode).toBe(0);
    expect(range.stdout.join('\n')).toContain('-main-line');
    expect(range.stdout.join('\n')).toContain('+feature-line');

    const twoArg = exec(w, 'git diff main feature');
    expect(twoArg.exitCode).toBe(0);
    expect(twoArg.stdout.join('\n')).toContain('+feature-line');
  });

  it('a malformed-looking pathspec after -- still diffs the file', () => {
    const w = run([
      'git init',
      'echo "v1" > a..b..c.txt',
      'git add .',
      'git commit -m "base"',
      'echo "v2" > a..b..c.txt',
    ]);
    const r = exec(w, 'git diff -- a..b..c.txt');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain('+v2');
  });
});

describe('git add -u / --update (tracked files only)', () => {
  const base = () => run([
    'git init',
    'echo "v1" > tracked.txt',
    'echo "v1" > gone.txt',
    'echo "v1" > dir/tracked.txt',
    'git add .',
    'git commit -m "base"',
  ]);

  it('stages tracked modifications and deletions, never untracked files', () => {
    let w = base();
    w = run(['echo "v2" > tracked.txt', 'rm gone.txt', 'echo "new" > untracked.txt'], w);
    const r = exec(w, 'git add -u');
    expect(r.exitCode).toBe(0);
    expect(status(r.world.local).staged).toEqual([
      { path: 'gone.txt', state: 'staged-deleted' },
      { path: 'tracked.txt', state: 'staged-modified' },
    ]);
    expect(status(r.world.local).unstaged).toEqual([]);
    expect(status(r.world.local).untracked).toEqual(['untracked.txt']);
    expect(indexFlat(r.world.local.index)['untracked.txt']).toBeUndefined();
  });

  it('--update behaves like -u; -A still stages both tracked and untracked', () => {
    let w = base();
    w = run(['echo "v2" > tracked.txt', 'echo "new" > untracked.txt'], w);
    const upd = exec(w, 'git add --update');
    expect(upd.exitCode).toBe(0);
    expect(status(upd.world.local).staged).toEqual([{ path: 'tracked.txt', state: 'staged-modified' }]);
    expect(status(upd.world.local).untracked).toEqual(['untracked.txt']);

    const all = exec(w, 'git add -A');
    expect(all.exitCode).toBe(0);
    expect(status(all.world.local).staged).toEqual([
      { path: 'tracked.txt', state: 'staged-modified' },
      { path: 'untracked.txt', state: 'staged-new' },
    ]);
    expect(status(all.world.local).untracked).toEqual([]);
  });

  it('-u <dir> restricts staging to tracked files under that directory', () => {
    let w = base();
    w = run([
      'echo "v2" > tracked.txt',
      'echo "v2" > dir/tracked.txt',
      'echo "new" > untracked.txt',
      'echo "new" > dir/untracked.txt',
    ], w);
    const r = exec(w, 'git add -u dir');
    expect(r.exitCode).toBe(0);
    expect(status(r.world.local).staged).toEqual([{ path: 'dir/tracked.txt', state: 'staged-modified' }]);
    expect(status(r.world.local).unstaged).toEqual([{ path: 'tracked.txt', state: 'modified' }]);
    expect(status(r.world.local).untracked).toEqual(['dir/untracked.txt', 'untracked.txt']);
  });

  it('-u naming only an untracked file is a silent no-op, even with -f', () => {
    let w = base();
    w = run(['echo "v2" > tracked.txt', 'echo "new" > untracked.txt'], w);
    for (const cmd of ['git add -u untracked.txt', 'git add -uf untracked.txt']) {
      const r = exec(w, cmd);
      expect(r.exitCode).toBe(0);
      expect(status(r.world.local).staged).toEqual([]);
      expect(status(r.world.local).untracked).toEqual(['untracked.txt']);
    }
  });

  it('-u with a nonexistent pathspec fails atomically', () => {
    let w = base();
    w = run(['echo "v2" > tracked.txt'], w);
    const r = exec(w, 'git add -u tracked.txt nope.txt');
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.join('\n')).toContain("pathspec 'nope.txt' did not match");
    expect(status(r.world.local).staged).toEqual([]);
    expect(status(r.world.local).unstaged).toEqual([{ path: 'tracked.txt', state: 'modified' }]);
  });

  it('-u updates a staged-new file and honours ./ pathspecs', () => {
    let w = base();
    w = run([
      'echo "v2" > tracked.txt',
      'echo "one" > staged-new.txt',
      'git add staged-new.txt',
      'echo "two" >> staged-new.txt',
      'echo "new" > untracked.txt',
    ], w);
    const r = exec(w, 'git add -u ./tracked.txt');
    expect(r.exitCode).toBe(0);
    expect(status(r.world.local).staged).toEqual([
      { path: 'staged-new.txt', state: 'staged-new' },
      { path: 'tracked.txt', state: 'staged-modified' },
    ]);

    const upd = exec(w, 'git add -u');
    expect(upd.exitCode).toBe(0);
    expect(status(upd.world.local).staged).toEqual([
      { path: 'staged-new.txt', state: 'staged-new' },
      { path: 'tracked.txt', state: 'staged-modified' },
    ]);
    expect(status(upd.world.local).unstaged).toEqual([]);
    expect(status(upd.world.local).untracked).toEqual(['untracked.txt']);
    expect(indexFlat(upd.world.local.index)['staged-new.txt']).toBeDefined();
  });

  it('-u skips untracked ignored files but stages tracked files matching .gitignore', () => {
    const w = run([
      'git init',
      'echo "v1" > tracked.log',
      'echo "v1" > tracked.txt',
      'git add .',
      'git commit -m "base"',
      'echo "*.log" > .gitignore',
      'git add .gitignore',
      'git commit -m "ignore logs"',
      'echo "v2" > tracked.log',
      'echo "v2" > tracked.txt',
      'echo "noise" > scratch.log',
      'echo "new" > untracked.txt',
    ]);
    const r = exec(w, 'git add -u');
    expect(r.exitCode).toBe(0);
    expect(status(r.world.local).staged).toEqual([
      { path: 'tracked.log', state: 'staged-modified' },
      { path: 'tracked.txt', state: 'staged-modified' },
    ]);
    expect(status(r.world.local).untracked).toEqual(['untracked.txt']);
    expect(indexFlat(r.world.local.index)['scratch.log']).toBeUndefined();

    // Explicitly naming an ignored untracked file under -u is likewise a no-op.
    const named = exec(w, 'git add -u scratch.log');
    expect(named.exitCode).toBe(0);
    expect(indexFlat(named.world.local.index)['scratch.log']).toBeUndefined();
  });

  it('-A <dir> stages only that directory and skips ignored files inside it', () => {
    let w = base();
    w = run([
      'echo "*.log" > .gitignore',
      'echo "v2" > tracked.txt',
      'echo "v2" > dir/tracked.txt',
      'echo "new" > untracked.txt',
      'echo "new" > dir/untracked.txt',
      'echo "noise" > dir/scratch.log',
    ], w);
    const r = exec(w, 'git add -A dir');
    expect(r.exitCode).toBe(0);
    expect(status(r.world.local).staged).toEqual([
      { path: 'dir/tracked.txt', state: 'staged-modified' },
      { path: 'dir/untracked.txt', state: 'staged-new' },
    ]);
    expect(status(r.world.local).unstaged).toEqual([{ path: 'tracked.txt', state: 'modified' }]);
    expect(status(r.world.local).untracked).toEqual(['.gitignore', 'untracked.txt']);
    expect(indexFlat(r.world.local.index)['dir/scratch.log']).toBeUndefined();

    // Explicitly naming the ignored file under -A refuses it (or stages with -f).
    const named = exec(w, 'git add -A dir/scratch.log');
    expect(named.exitCode).not.toBe(0);
    expect(named.stderr.join('\n')).toContain('ignored');
    const forced = exec(w, 'git add -A -f dir/scratch.log');
    expect(forced.exitCode).toBe(0);
    expect(indexFlat(forced.world.local.index)['dir/scratch.log']).toBeDefined();
    expect(indexFlat(forced.world.local.index)['untracked.txt']).toBeUndefined();
  });

  it('-A and -u together are refused, like real git', () => {
    let w = base();
    w = run(['echo "v2" > tracked.txt', 'echo "new" > untracked.txt'], w);
    for (const cmd of ['git add -A -u', 'git add --all --update', 'git add -Au']) {
      const r = exec(w, cmd);
      expect(r.exitCode).not.toBe(0);
      expect(r.stderr.join('\n')).toContain("options '-A' and '-u' cannot be used together");
      expect(status(r.world.local).staged).toEqual([]);
    }
  });
});

describe('dead spec-only flags (IMP-167)', () => {
  it('commit help does not list --no-verify and states signing is unavailable', () => {
    const w = oneCommit();
    for (const cmd of ['git commit -h', 'git help commit']) {
      const help = exec(w, cmd).stdout.join('\n');
      expect(help).toContain('usage:');
      expect(help).not.toContain('--no-verify');
      expect(help).toContain('signing is unavailable in the simulator');
    }
  });

  it('commit --no-verify errors honestly and changes nothing', () => {
    let w = oneCommit();
    w = run(['echo "v2" > README.md', 'git add README.md'], w);
    const before = headOid(w.local);
    const r = exec(w, 'git commit --no-verify -m "v2"');
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.join('\n')).toContain('unknown option');
    expect(r.stderr.join('\n')).toContain('--no-verify');
    expect(headOid(r.world.local)).toBe(before);
  });

  it('commit -S output claims no signature header and show has no gpgsig', () => {
    let w = oneCommit();
    w = run(['git config user.signingkey test-key', 'echo "v2" > README.md', 'git add README.md'], w);
    const before = headOid(w.local);
    const r = exec(w, 'git commit -S -m "signed change"');
    expect(r.exitCode).toBe(0);
    expect(headOid(r.world.local)).not.toBe(before);
    const out = r.stdout.join('\n');
    expect(out).not.toContain('Commit signed');
    expect(out).not.toContain('gpgsig');
    expect(out).toContain('signing is unavailable in the simulator');
    const shown = exec(r.world, 'git show HEAD');
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout.join('\n')).not.toContain('gpgsig');
  });
});

describe('author/committer timestamps (IMP-203)', () => {
  const sigTs = (line: string) => Number(/> (\d+) \+0000$/.exec(line)?.[1]);

  it('a fresh commit carries one timestamp for author and committer', () => {
    const w = oneCommit();
    const c = readCommit(w.local, headOid(w.local)!);
    expect(c.committer.timestamp).toBe(c.author.timestamp);

    // The serialised object `git cat-file -p` prints agrees, line for line.
    const shown = exec(w, 'git cat-file -p HEAD').stdout.join('\n');
    const authorLine = shown.split('\n').find((l) => l.startsWith('author '))!;
    const committerLine = shown.split('\n').find((l) => l.startsWith('committer '))!;
    expect(sigTs(authorLine)).toBe(c.author.timestamp);
    expect(sigTs(committerLine)).toBe(c.author.timestamp);
  });

  it('successive commits still advance monotonically, each internally equal', () => {
    let w = oneCommit();
    const first = readCommit(w.local, headOid(w.local)!);
    w = run(['echo "v2" > README.md', 'git add README.md', 'git commit -m "second"'], w);
    const second = readCommit(w.local, headOid(w.local)!);
    expect(second.author.timestamp).toBe(second.committer.timestamp);
    expect(second.author.timestamp).toBeGreaterThan(first.author.timestamp);
    expect(second.committer.timestamp).toBeGreaterThan(first.committer.timestamp);
  });

  it('merge and revert commits also share one author/committer timestamp', () => {
    let w = run([
      'git init',
      'echo "base" > README.md', 'git add README.md', 'git commit -m "base"',
      'git switch -c feature',
      'echo "feature" > feature.txt', 'git add feature.txt', 'git commit -m "feature change"',
      'git switch main',
      'echo "main" > main.txt', 'git add main.txt', 'git commit -m "main change"',
      'git merge --no-ff feature',
    ]);
    const merge = readCommit(w.local, headOid(w.local)!);
    expect(merge.parents).toHaveLength(2);
    expect(merge.committer.timestamp).toBe(merge.author.timestamp);

    w = run(['git revert -m 1 HEAD --no-edit'], w);
    const revert = readCommit(w.local, headOid(w.local)!);
    expect(revert.committer.timestamp).toBe(revert.author.timestamp);
  });
});
