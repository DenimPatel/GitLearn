import { describe, expect, it } from 'vitest';
import { exec, graph, oneCommit, run } from './helpers';
import { headOid } from '../refs';
import { indexFlat } from '../gitIndex';

describe('plumbing commands', () => {
  it('cat-file -p prints a commit, -t prints its type', () => {
    const w = oneCommit();
    const head = headOid(w.local)!;
    const r = exec(w, `git cat-file -p ${head}`);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.join('\n')).toContain('Initial commit');
    expect(exec(w, `git cat-file -t ${head}`).stdout).toEqual(['commit']);
  });

  it('cat-file on a blob oid prints content, not a commit error', () => {
    const w = oneCommit();
    const blob = indexFlat(w.local.index)['README.md'];
    const r = exec(w, `git cat-file -p ${blob}`);
    expect(r.stdout.join('\n')).toContain('hello');
  });

  it('hash-object matches git: same content, same id, with and without -w', () => {
    let w = oneCommit();
    const before = Object.keys(w.local.objects).length;
    const r = exec(w, 'git hash-object README.md');
    expect(r.stdout[0]).toBe(indexFlat(w.local.index)['README.md']);
    expect(Object.keys(exec(w, 'git hash-object README.md').world.local.objects).length).toBe(before);
    w = run(['echo "brand new" > new.txt'], w);
    const written = exec(w, 'git hash-object -w new.txt');
    expect(written.world.local.objects[written.stdout[0]]?.type).toBe('blob');
  });

  it('ls-files lists the index; -s shows stages', () => {
    const w = oneCommit();
    expect(exec(w, 'git ls-files').stdout).toEqual(['README.md']);
    const staged = exec(w, 'git ls-files -s').stdout.join('\n');
    expect(staged).toContain('README.md');
    expect(staged).toContain(' 0\t');
  });

  it('ls-tree lists a commit tree, -r recurses', () => {
    let w = run(['git init', 'echo "x" > dir/a.txt', 'git add .', 'git commit -m "add dir"']);
    const plain = exec(w, 'git ls-tree HEAD').stdout.join('\n');
    expect(plain).toContain('dir');
    const recursive = exec(w, 'git ls-tree -r HEAD').stdout.join('\n');
    expect(recursive).toContain('dir/a.txt');
  });

  it('rev-parse resolves HEAD, HEAD~n, HEAD^0 and --abbrev-ref', () => {
    const w = run([
      'git init', 'echo "1" > a.txt', 'git add .', 'git commit -m "one"',
      'echo "2" > a.txt', 'git commit -am "two"',
    ]);
    const head = headOid(w.local)!;
    expect(exec(w, 'git rev-parse HEAD').stdout).toEqual([head]);
    expect(exec(w, 'git rev-parse HEAD^0').stdout).toEqual([head]);
    const parent = exec(w, 'git rev-parse HEAD~1').stdout[0];
    expect(parent).not.toBe(head);
    expect(exec(w, 'git rev-parse --abbrev-ref HEAD').stdout).toEqual(['main']);
    expect(exec(w, 'git rev-parse --short HEAD').stdout[0]).toHaveLength(7);
  });

  it('show-ref lists branches, tags and HEAD', () => {
    const w = run(['git init', 'echo "x" > a.txt', 'git add .', 'git commit -m "one"', 'git tag v1'], );
    const out = exec(w, 'git show-ref').stdout.join('\n');
    expect(out).toContain('refs/heads/main');
    expect(out).toContain('refs/tags/v1');
    expect(out).toContain('HEAD');
  });

  it('check-ignore reports ignored paths and exits 1 for clean ones', () => {
    let w = run([
      'git init', 'echo "*.log" > .gitignore', 'echo "noise" > debug.log', 'echo "code" > app.js',
    ]);
    const ignored = exec(w, 'git check-ignore debug.log');
    expect(ignored.exitCode).toBe(0);
    expect(ignored.stdout).toEqual(['debug.log']);
    const clean = exec(w, 'git check-ignore app.js');
    expect(clean.exitCode).toBe(1);
    expect(clean.stdout).toEqual([]);
    const verbose = exec(w, 'git check-ignore -v debug.log');
    expect(verbose.stdout.join('\n')).toContain('.gitignore');
    void w;
    w = oneCommit();
    expect(graph(w).length).toBeGreaterThan(0);
  });

  it('check-ignore handles ** and directory patterns in nested gitignore', () => {
    const w = run([
      'git init',
      'echo "build/**" > .gitignore',
      'echo "x" > build/deep/out.bin',
      'echo "tmp/" > sub/.gitignore',
      'echo "y" > sub/tmp/cache.txt',
    ]);
    expect(exec(w, 'git check-ignore build/deep/out.bin').exitCode).toBe(0);
    expect(exec(w, 'git check-ignore sub/tmp/cache.txt').exitCode).toBe(0);
    expect(exec(w, 'git check-ignore build').exitCode).toBe(1);
  });
});
