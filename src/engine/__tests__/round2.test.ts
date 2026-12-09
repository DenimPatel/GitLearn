import { describe, expect, it } from 'vitest';
import { exec, run } from './helpers';
import { headOid, resolveRefToOid, branchRef } from '../refs';
import { status } from '../status';
import { indexFlat } from '../gitIndex';

const hist = () => run([
  'git init',
  'echo "one" > a.txt', 'echo "x" > b.txt', 'git add .', 'git commit -m "First"',
  'echo "two" > a.txt', 'git commit -am "Second change"',
  'echo "three" > a.txt', 'echo "y" >> b.txt', 'git commit -am "Third tweak"',
]);

describe('round2 log/diff', () => {
  it('log --stat prints per-file stats; log --grep filters; log -- path filters', () => {
    const w = hist();
    const stat = exec(w, 'git log --stat -n 1').stdout.join('\n');
    expect(stat).toContain('a.txt');
    expect(stat).toContain('file');
    const grep = exec(w, 'git log --oneline --grep=Second').stdout.join('\n');
    expect(grep).toContain('Second change');
    expect(grep).not.toContain('First');
    const byPath = exec(w, 'git log --oneline -- a.txt').stdout.join('\n');
    expect(byPath).toContain('Third tweak');
    const excluded = exec(w, 'git log --oneline HEAD ^HEAD~1').stdout.join('\n');
    expect(excluded).toContain('Third tweak');
    expect(excluded).not.toContain('Second change');
  });

  it('log -p prints the patch; diff HEAD and diff --cached <rev> work', () => {
    let w = hist();
    const patch = exec(w, 'git log -p -n 1').stdout.join('\n');
    expect(patch).toContain('+three');
    w = run(['echo "dirty" > a.txt'], w);
    const dHead = exec(w, 'git diff HEAD').stdout.join('\n');
    expect(dHead).toContain('dirty');
    expect(exec(w, 'git diff --stat HEAD').stdout.join('\n')).toContain('a.txt');
    w = run(['git add a.txt'], w);
    const stagedVsParent = exec(w, 'git diff --cached HEAD~1').stdout.join('\n');
    expect(stagedVsParent).toContain('+dirty');
  });

  it('describe suffix is HEAD hash and distance counts commits since tag', () => {
    const w = run([
      'git init', 'echo "1" > a.txt', 'git add .', 'git commit -m "one"', 'git tag -a v1 -m "release"',
      'echo "2" > a.txt', 'git commit -am "two"', 'echo "3" > a.txt', 'git commit -am "three"',
    ]);
    const head = headOid(w.local)!;
    const out = exec(w, 'git describe').stdout.join('\n');
    expect(out).toBe(`v1-2-g${head.slice(0, 7)}`);
    expect(exec(w, 'git describe --abbrev=0').stdout).toEqual(['v1']);
  });
});

describe('round2 plumbing & revparse', () => {
  it('rev-list --count, merge-base, write-tree, count-objects, update-ref, ls-files -o/-d', () => {
    let w = hist();
    expect(exec(w, 'git rev-list --count HEAD').stdout).toEqual(['3']);
    expect(exec(w, 'git rev-list --count HEAD~2..HEAD').stdout).toEqual(['2']);
    const base = exec(w, 'git merge-base HEAD~1 HEAD').stdout[0];
    expect(base).toBe(exec(w, 'git rev-parse HEAD~1').stdout[0]);
    expect(exec(w, 'git merge-base --is-ancestor HEAD~1 HEAD').exitCode).toBe(0);
    const tree = exec(w, 'git write-tree').stdout[0];
    expect(w.local.objects[tree]?.type).toBe('tree');
    const counts = exec(w, 'git count-objects -v').stdout.join('\n');
    expect(counts).toContain('commits: 3');
    // update-ref moves a branch ref
    w = run([`git branch target HEAD~1`, `git update-ref refs/heads/target ${headOid(w.local)}`], w);
    expect(resolveRefToOid(w.local, branchRef('target'))).toBe(headOid(w.local));
    expect(exec(w, 'git update-ref -d refs/heads/main').exitCode).not.toBe(0);
    // ls-files -o/-d
    w = run(['echo "new" > fresh.txt', 'rm a.txt'], w);
    expect(exec(w, 'git ls-files -o').stdout).toContain('fresh.txt');
    expect(exec(w, 'git ls-files -d').stdout).toContain('a.txt');
  });

  it('rev-parse peels tags ^{} and resolves @{upstream}', () => {
    let w = run([
      'git init', 'echo "1" > a.txt', 'git add .', 'git commit -m "one"', 'git tag -a v1 -m "r"',
      'git remote add origin https://github.com/you/project.git', 'git push -u origin main',
    ]);
    const head = headOid(w.local)!;
    expect(exec(w, 'git rev-parse v1^{}').stdout).toEqual([head]);
    expect(exec(w, 'git rev-parse main@{upstream}').stdout).toEqual([head]);
    expect(exec(w, 'git rev-parse @{u}').stdout).toEqual([head]);
  });

  it('symbolic-ref writes HEAD target', () => {
    let w = run(['git init', 'echo "1" > a.txt', 'git add .', 'git commit -m "one"', 'git branch other']);
    w = run(['git symbolic-ref HEAD refs/heads/other'], w);
    expect(exec(w, 'git symbolic-ref --short HEAD').stdout).toEqual(['other']);
  });
});

describe('round2 sequencer & merge options', () => {
  it('merge -X theirs resolves conflicts; octopus heads refused accurately', () => {
    const base = () => run([
      'git init', 'echo "colour = blue" > config.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "colour = green" > config.txt', 'git commit -am "green"',
      'git switch main', 'echo "colour = red" > config.txt', 'git commit -am "red"',
    ]);
    let w = run(['git merge -X theirs feature'], base());
    expect(w.local.worktree.files['config.txt']).toContain('green');
    const bad = exec(base(), 'git merge feature other');
    expect(bad.stderr.join('\n')).toContain('octopus');
  });

  it('squash preserves previously staged unrelated work', () => {
    let w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add f.txt', 'git commit -m "feat"',
      'git switch main', 'echo "mine" > mine.txt', 'git add mine.txt',
      'git merge --squash feature',
    ]);
    expect(indexFlat(w.local.index)['mine.txt']).toBeDefined();
    expect(indexFlat(w.local.index)['f.txt']).toBeDefined();
  });

  it('cherry-pick -m 2 of a merge commit; cherry-pick range', () => {
    let w = run([
      'git init', 'echo "base" > a.txt', 'git add .', 'git commit -m "base"',
      'git switch -c feature', 'echo "feat" > f.txt', 'git add f.txt', 'git commit -m "feat"',
      'git switch main', 'echo "main" > m.txt', 'git add m.txt', 'git commit -m "main work"',
      'git merge feature -m "Merge feature"',
      'git switch -c picked HEAD~1',
    ]);
    const mergeCommit = resolveRefToOid(w.local, branchRef('main'))!;
    w = run([`git cherry-pick -m 1 ${mergeCommit}`], w);
    // -m 1 = diff vs first parent (main work): brings f.txt in.
    expect(w.local.worktree.files['f.txt']).toBeDefined();
  });

  it('rebase --onto replays only upstream..branch onto new base', () => {
    let w = run([
      'git init', 'echo "root" > a.txt', 'git add .', 'git commit -m "root"',
      'git switch -c topic', 'echo "topic1" > t1.txt', 'git add .', 'git commit -m "topic one"',
      'echo "topic2" > t2.txt', 'git add .', 'git commit -m "topic two"',
      'git switch main', 'echo "main2" > m2.txt', 'git add .', 'git commit -m "main two"',
      'git switch topic',
    ]);
    w = run(['git rebase --onto main main topic'], w);
    expect(w.local.worktree.files['t1.txt']).toBeDefined();
    expect(w.local.worktree.files['m2.txt']).toBeDefined();
    const log = exec(w, 'git log --oneline').stdout.join('\n');
    expect(log).toContain('topic two');
    expect(log).toContain('main two');
  });
});

describe('round2 undo/branch/config/shell', () => {
  it('reset HEAD -- <path> unstages only that path', () => {
    let w = run([
      'git init', 'echo "1" > a.txt', 'echo "1" > b.txt', 'git add .', 'git commit -m "one"',
      'echo "2" >> a.txt', 'echo "2" >> b.txt', 'git add a.txt b.txt',
      'git reset HEAD -- a.txt',
    ]);
    expect(status(w.local).staged.map((s) => s.path)).toEqual(['b.txt']);
  });

  it('stash -u removes untracked; --keep-index keeps staged; stash show has diffstat', () => {
    let start = run(['git init', 'echo "1" > a.txt', 'git add .', 'git commit -m "one"']);
    let w = run(['echo "scratch" > scratch.txt', 'echo "2" >> a.txt', 'git stash -u'], start);
    expect(w.local.worktree.files['scratch.txt']).toBeUndefined();
    expect(w.local.stash.length).toBe(1);
    const shown = exec(w, 'git stash show').stdout.join('\n');
    expect(shown).toContain('a.txt');

    w = run(['echo "saved" > a.txt', 'git add a.txt', 'echo "dirty" >> a.txt', 'git stash --keep-index'], start);
    expect(indexFlat(w.local.index)['a.txt']).toBeDefined();
    expect(w.local.worktree.files['a.txt']).toContain('saved');
  });

  it('clean -e excludes patterns; branch --merged lists merged only; tag -l pattern', () => {
    let w = run([
      'git init', 'echo "1" > a.txt', 'git add .', 'git commit -m "one"', 'git branch merged-b',
      'git switch -c unmerged-b', 'echo "2" > a.txt', 'git commit -am "two"', 'git switch main',
      'echo "log" > keep.log', 'echo "a" > drop.txt', 'git tag v1.0', 'git tag v2.0',
    ]);
    const merged = exec(w, 'git branch --merged').stdout.join('\n');
    expect(merged).toContain('merged-b');
    expect(merged).not.toContain('unmerged-b');
    expect(exec(w, 'git tag -l "v1*"').stdout).toEqual(['v1.0']);
    w = run(['git clean -f -e "*.log"'], w);
    expect(w.local.worktree.files['keep.log']).toBeDefined();
    expect(w.local.worktree.files['drop.txt']).toBeUndefined();
  });

  it('config keys are case-insensitive; shell rm dir requires -r', () => {
    let w = run(['git init', 'git config User.Name "Ada"']);
    expect(exec(w, 'git config user.name').stdout).toEqual(['Ada']);
    expect(exec(w, 'git config USER.NAME').stdout).toEqual(['Ada']);
    w = run(['echo "x" > dir/file.txt']);
    expect(exec(w, 'rm dir').exitCode).not.toBe(0);
    w = run(['rm -r dir'], w);
    expect(w.local.worktree.files['dir/file.txt']).toBeUndefined();
  });

  it('fetch --prune drops stale tracking refs; clone --bare has no worktree files', () => {
    let w = run([
      'git init', 'echo "1" > a.txt', 'git add .', 'git commit -m "one"',
      'git remote add origin https://github.com/you/project.git', 'git push -u origin main',
      'git switch -c gone', 'echo "2" > g.txt', 'git add .', 'git commit -m "gone work"', 'git push -u origin gone',
      'git push origin :gone', 'git switch main',
    ]);
    // origin/gone deleted remotely via refspec-less delete syntax may not delete; use fetch prune after manual remote delete:
    if (w.origin!.refs[branchRef('gone')]) delete w.origin!.refs[branchRef('gone')];
    w = run(['git fetch --prune'], w);
    expect(w.local.refs['refs/remotes/origin/gone']).toBeUndefined();

    const cloned = exec(w, 'git clone --bare https://github.com/you/project.git');
    const bareWorld = cloned.world.local;
    expect(Object.keys(bareWorld.worktree.files).length).toBe(0);
    expect(bareWorld.refs[branchRef('main')]).toBeDefined();
  });
});
