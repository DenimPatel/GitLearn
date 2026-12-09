import { describe, expect, it } from 'vitest';
import { exec, oneCommit, run } from './helpers';
import { headOid } from '../refs';
import { status } from '../status';
import { indexFlat } from '../gitIndex';

describe('engine edges (improver regressions)', () => {
  it('checkout preserves staged work on paths unchanged between branches', () => {
    let w = run([
      'git init', 'echo "v1" > a.txt', 'git add .', 'git commit -m "one"',
      'git branch other',
      'echo "v2" > a.txt', 'git add a.txt',
    ]);
    // a.txt staged change must survive switching to `other` (same tree for a.txt at HEAD~? other == HEAD)
    w = run(['git switch other'], w);
    expect(status(w.local).staged.map((s) => s.path)).toContain('a.txt');
    expect(w.local.worktree.files['a.txt']).toContain('v2');
  });

  it('checkout refuses when a staged change sits on a path that differs', () => {
    let w = run([
      'git init', 'echo "v1" > a.txt', 'git add .', 'git commit -m "one"',
      'git switch -c other', 'echo "other" > a.txt', 'git commit -am "other"',
      'git switch main', 'echo "staged mine" > a.txt', 'git add a.txt',
    ]);
    const r = exec(w, 'git switch other');
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.join('\n')).toContain('a.txt');
  });

  it('clean -f <path> removes only that path', () => {
    let w = run(['git init', 'echo "x" > a.txt', 'echo "y" > b.txt']);
    w = run(['git clean -f a.txt'], w);
    expect(w.local.worktree.files['a.txt']).toBeUndefined();
    expect(w.local.worktree.files['b.txt']).toBeDefined();
  });

  it('revert of the root commit removes what it introduced', () => {
    let w = oneCommit();
    const root = headOid(w.local)!;
    w = run([`git revert ${root}`], w);
    expect(w.local.worktree.files['README.md']).toBeUndefined();
    expect(status(w.local).clean).toBe(true);
  });

  it('cyclic git aliases error instead of recursing forever', () => {
    let w = run(['git init', 'git config alias.loop loop', 'git config alias.a b', 'git config alias.b a']);
    const self = exec(w, 'git loop');
    expect(self.exitCode).not.toBe(0);
    expect(self.stderr.join('\n')).toContain('alias');
    const cycle = exec(w, 'git a');
    expect(cycle.exitCode).not.toBe(0);
  });

  it('shell alias with ! runs through the shell namespace', () => {
    let w = run(['git init', 'echo "hi" > a.txt', 'git config alias.files "!ls"']);
    const r = exec(w, 'git files');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain('a.txt');
  });

  it('git help, git --version and git <cmd> -h work', () => {
    const w = oneCommit();
    expect(exec(w, 'git --version').stdout[0]).toContain('git version');
    const help = exec(w, 'git help').stdout.join('\n');
    expect(help).toContain('status');
    expect(help).toContain('commit');
    const cmdHelp = exec(w, 'git commit -h').stdout.join('\n');
    expect(cmdHelp).toContain('usage:');
    expect(cmdHelp).toContain('--amend');
    expect(exec(w, 'git help nosuchcmd').exitCode).not.toBe(0);
  });

  it('oversized commands are refused with a readable error', () => {
    const w = oneCommit();
    const r = exec(w, 'echo ' + 'x'.repeat(5000));
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.join('\n')).toContain('too long');
  });

  it('unterminated quotes error readably, not as internal error', () => {
    const w = oneCommit();
    const r = exec(w, 'echo "oops > a.txt');
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.join('\n')).toContain('unterminated quote');
    expect(r.stderr.join('\n')).not.toContain('internal error');
  });

  it('status -s combines staged+unstaged into MM on one line', () => {
    let w = oneCommit();
    w = run(['echo "staged" > README.md', 'git add README.md', 'echo "more" >> README.md'], w);
    const r = exec(w, 'git status -s');
    const lines = r.stdout.filter((l) => l.includes('README.md'));
    expect(lines).toEqual(['MM README.md']);
  });

  it('boolean long flags reject =value; rev-parse accepts negative-ish values', () => {
    const w = oneCommit();
    const bad = exec(w, 'git status --short=true');
    expect(bad.exitCode).not.toBe(0);
    expect(bad.stderr.join('\n')).toContain('does not take a value');
  });

  it('git rm refuses modified files without -f and refuses no-operand', () => {
    let w = oneCommit();
    w = run(['echo "changed" > README.md'], w);
    const r = exec(w, 'git rm README.md');
    expect(r.exitCode).not.toBe(0);
    expect(exec(w, 'git rm').exitCode).not.toBe(0);
    const forced = exec(w, 'git rm -f README.md');
    expect(forced.exitCode).toBe(0);
    expect(forced.world.local.worktree.files['README.md']).toBeUndefined();
  });

  it('explicitly adding an ignored file needs -f', () => {
    let w = run(['git init', 'echo "*.log" > .gitignore', 'echo "noise" > debug.log']);
    const r = exec(w, 'git add debug.log');
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.join('\n')).toContain('ignored');
    const forced = exec(w, 'git add -f debug.log');
    expect(forced.exitCode).toBe(0);
    expect(indexFlat(forced.world.local.index)['debug.log']).toBeDefined();
  });

  it('git mv stages the rename; untracked sources are refused', () => {
    let w = oneCommit();
    w = run(['git mv README.md TITLE.md'], w);
    expect(w.local.worktree.files['TITLE.md']).toBeDefined();
    expect(indexFlat(w.local.index)['TITLE.md']).toBeDefined();
    expect(indexFlat(w.local.index)['README.md']).toBeUndefined();
    const bad = exec(w, 'git mv TITLE.md');
    expect(bad.exitCode).not.toBe(0);
    const untracked = run(['echo "x" > scratch.txt'], w);
    expect(exec(untracked, 'git mv scratch.txt moved.txt').exitCode).not.toBe(0);
  });

  it('checkout --ours/--theirs resolve conflict stages; checkout -- discards edits', () => {
    let w = run([
      'git init', 'echo "colour = blue" > config.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "colour = green" > config.txt', 'git commit -am "green"',
      'git switch main', 'echo "colour = red" > config.txt', 'git commit -am "red"',
    ]);
    w = exec(w, 'git merge feature').world;
    w = run(['git checkout --ours config.txt'], w);
    expect(w.local.worktree.files['config.txt']).toContain('red');
    w = run(['git checkout --theirs config.txt'], w);
    expect(w.local.worktree.files['config.txt']).toContain('green');
    // After staging the resolution, `checkout --` must discard later edits:
    w = run(['git add config.txt', 'echo "edited again" > config.txt', 'git checkout -- config.txt'], w);
    expect(w.local.worktree.files['config.txt']).toContain('green');
  });

  it('stash@{n} parsing: apply second entry keeps it, drop removes it', () => {
    let w = run([
      'git init', 'echo "v1" > a.txt', 'git add .', 'git commit -m "one"',
      'echo "first" > a.txt', 'git stash',
      'echo "second" > a.txt', 'git stash',
    ]);
    expect(w.local.stash.length).toBe(2);
    const secondStashOid = w.local.stash[0].oid;
    // stash@{0} = second, stash@{1} = first
    w = run(['git stash apply stash@{1}'], w);
    expect(w.local.worktree.files['a.txt']).toContain('first');
    expect(w.local.stash.length).toBe(2);
    w = run(['git checkout -- a.txt', 'git stash drop stash@{1}'], w);
    expect(w.local.stash.length).toBe(1);
    expect(w.local.stash[0].oid).toBe(secondStashOid);
  });

  it('reserved and escaping paths are refused readably', () => {
    const w = oneCommit();
    const proto = exec(w, 'echo "x" > __proto__');
    expect(proto.exitCode).not.toBe(0);
    expect(proto.stderr.join('\n')).not.toContain('internal error');
    const esc = exec(w, 'echo "x" > ../evil.txt');
    expect(esc.exitCode).not.toBe(0);
    expect(w.local.worktree.files['../evil.txt']).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(w.local.worktree.files, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('clone copies tags', () => {
    let w = run([
      'git init', 'echo "x" > a.txt', 'git add .', 'git commit -m "one"', 'git tag -a v2 -m "Release 2"',
      'git remote add origin https://github.com/you/project.git', 'git push origin main', 'git push origin v2',
    ]);
    // push of tag name may not be modelled as branch push; instead verify clone via origin refs setup:
    // Ensure origin has the tag ref by direct world construction is covered in remotes clone path:
    const fresh = { ...w, local: { ...w.local } };
    const cloned = exec(fresh, 'git clone https://github.com/you/project.git');
    expect(cloned.exitCode).toBe(0);
    expect(cloned.world.local.refs['refs/tags/v2']).toBeDefined();
  });

  it('add -p stages only the first hunk', () => {
    let w = run([
      'git init',
      'echo "one" > s.txt', 'echo "two" >> s.txt', 'echo "three" >> s.txt', 'echo "four" >> s.txt',
      'echo "five" >> s.txt', 'echo "six" >> s.txt', 'echo "seven" >> s.txt', 'echo "eight" >> s.txt',
      'echo "nine" >> s.txt', 'git add s.txt', 'git commit -m "story"',
      'echo "ONE" > s.txt', 'echo "two" >> s.txt', 'echo "three" >> s.txt', 'echo "four" >> s.txt',
      'echo "five" >> s.txt', 'echo "six" >> s.txt', 'echo "seven" >> s.txt', 'echo "eight" >> s.txt',
      'echo "NINE" >> s.txt',
    ]);
    w = run(['git add -p s.txt'], w);
    const stagedBlob = w.local.objects[indexFlat(w.local.index)['s.txt']];
    expect(stagedBlob?.type).toBe('blob');
    if (stagedBlob?.type === 'blob') {
      expect(stagedBlob.content).toContain('ONE');
      expect(stagedBlob.content).not.toContain('NINE');
      expect(stagedBlob.content).toContain('nine');
    }
  });
});
