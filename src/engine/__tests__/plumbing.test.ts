import { describe, expect, it } from 'vitest';
import { exec, graph, oneCommit, run } from './helpers';
import { headOid } from '../refs';
import { indexFlat } from '../gitIndex';
import { hashObject, writeObject } from '../objects';
import type { World } from '../types';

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

  // IMP-287: a prefix matching objects of different types must refuse
  // identically everywhere (real git 2.43: rev-parse/cat-file/show/diff all
  // exit 128 "short object ID ... is ambiguous"); the old revparse path
  // silently preferred the commit when exactly one match was a commit.
  it('abbreviated oid ambiguous across types refuses identically via rev-parse and cat-file (IMP-287)', () => {
    const base = oneCommit();
    const head = headOid(base.local)!;
    const blob = indexFlat(base.local.index)['README.md'];
    const tree = Object.values(base.local.objects).find((o) => o.type === 'tree')!.oid;
    // Unique abbreviations still resolve before the colliding pair is seeded.
    expect(exec(base, `git rev-parse ${head.slice(0, 7)}`).stdout).toEqual([head]);
    expect(exec(base, `git rev-parse ${blob.slice(0, 7)}`).stdout).toEqual([blob]);
    expect(exec(base, `git cat-file -t ${blob.slice(0, 7)}`).stdout).toEqual(['blob']);
    expect(exec(base, `git cat-file -t ${tree.slice(0, 7)}`).stdout).toEqual(['tree']);

    // Deterministically mine a commit/blob pair sharing a 4-char prefix:
    // index 512 blob prefixes, then vary a commit message until its id
    // lands on one (birthday bound — a few hundred pure hashes, same hit
    // every run, independent of the fixture head above).
    const sig = { name: 'You', email: 'you@example.com', timestamp: 1735689600, tzOffset: '+0000' };
    const blobByPrefix = new Map<string, { content: string; oid: string }>();
    for (let i = 0; i < 512; i++) {
      const content = `ambig-blob-${i}\n`;
      const oid = hashObject({ type: 'blob', content });
      const p = oid.slice(0, 4);
      if (!blobByPrefix.has(p)) blobByPrefix.set(p, { content, oid });
    }
    let minedBlob: { content: string; oid: string } | undefined;
    let minedCommit: { message: string; oid: string } | undefined;
    for (let j = 0; j < 100000 && !minedCommit; j++) {
      const message = `ambig-commit-${j}\n`;
      const oid = hashObject({ type: 'commit', tree, parents: [], author: sig, committer: sig, message });
      const hit = blobByPrefix.get(oid.slice(0, 4));
      if (hit) { minedBlob = hit; minedCommit = { message, oid }; }
    }
    expect(minedCommit).toBeDefined();
    expect(minedBlob).toBeDefined();
    const pref = minedCommit!.oid.slice(0, 4);
    expect(minedBlob!.oid.startsWith(pref)).toBe(true);

    const seeded = JSON.parse(JSON.stringify(base)) as World;
    expect(writeObject(seeded.local, { type: 'blob', content: minedBlob!.content })).toBe(minedBlob!.oid);
    expect(writeObject(seeded.local, {
      type: 'commit', tree, parents: [], author: sig, committer: sig, message: minedCommit!.message,
    })).toBe(minedCommit!.oid);
    expect(seeded.local.objects[minedBlob!.oid].type).toBe('blob');
    expect(seeded.local.objects[minedCommit!.oid].type).toBe('commit');

    const revParse = exec(seeded, `git rev-parse ${pref}`);
    const catType = exec(seeded, `git cat-file -t ${pref}`);
    const catPretty = exec(seeded, `git cat-file -p ${pref}`);
    for (const r of [revParse, catType, catPretty]) {
      expect(r.exitCode).toBe(128);
      expect(r.stdout).toEqual([]);
      expect(r.stderr.join('\n')).toContain('ambiguous');
    }
    // Identical refusal, byte for byte, across the rev-parse/cat-file paths.
    expect(catType.stderr).toEqual(revParse.stderr);
    expect(catPretty.stderr).toEqual(revParse.stderr);
    // The same refusal on the other revParse-driven surfaces.
    for (const cmd of [`git show ${pref}`, `git diff ${pref}`]) {
      const r = exec(seeded, cmd);
      expect(r.exitCode).toBe(128);
      expect(r.stderr.join('\n')).toContain('ambiguous');
    }

    // Longer, now-unique abbreviations of both colliding objects resolve.
    const uniquePrefix = (oid: string): string => {
      for (let n = 4; n <= 40; n++) {
        if (Object.keys(seeded.local.objects).filter((o) => o.startsWith(oid.slice(0, n))).length === 1) {
          return oid.slice(0, n);
        }
      }
      return oid;
    };
    expect(exec(seeded, `git rev-parse ${uniquePrefix(head)}`).stdout).toEqual([head]);
    expect(exec(seeded, `git rev-parse ${uniquePrefix(minedCommit!.oid)}`).stdout).toEqual([minedCommit!.oid]);
    expect(exec(seeded, `git cat-file -t ${uniquePrefix(minedBlob!.oid)}`).stdout).toEqual(['blob']);
    expect(exec(seeded, `git rev-parse ${uniquePrefix(minedBlob!.oid)}`).stdout).toEqual([minedBlob!.oid]);
  });

  // IMP-287: --exclude-standard is real-git behaviour probed in /tmp —
  // it filters only --others output; tracked files matching an ignore
  // pattern still list under cached (default/-s), -m and -d.
  it('ls-files --exclude-standard filters ignored others, not tracked files (IMP-287)', () => {
    const w = run([
      'git init',
      'echo "v1" > tracked.log',
      'echo "v1" > app.js',
      'echo "v1" > gone.txt',
      'git add .',
      'git commit -m "base"',
      'echo "*.log" > .gitignore',
      'echo "build/" >> .gitignore',
      'git add .gitignore',
      'git commit -m "ignore logs and build"',
      'echo "v2" > tracked.log',
      'echo "v2" > app.js',
      'rm gone.txt',
      'echo "noise" > scratch.log',
      'echo "new" > fresh.txt',
      'echo "bin" > build/out.bin',
    ]);
    // Cached (default): tracked.log matches *.log but is tracked — listed
    // with and without the flag, exactly as real git.
    const cached = ['.gitignore', 'app.js', 'gone.txt', 'tracked.log'];
    expect(exec(w, 'git ls-files').stdout).toEqual(cached);
    expect(exec(w, 'git ls-files --exclude-standard').stdout).toEqual(cached);
    expect(exec(w, 'git ls-files -s --exclude-standard').stdout.join('\n')).toContain('\ttracked.log');
    // Modified/deleted are tracked too: the flag changes nothing there.
    expect(exec(w, 'git ls-files -m').stdout).toEqual(['app.js', 'tracked.log']);
    expect(exec(w, 'git ls-files -m --exclude-standard').stdout).toEqual(['app.js', 'tracked.log']);
    expect(exec(w, 'git ls-files -d').stdout).toEqual(['gone.txt']);
    expect(exec(w, 'git ls-files -d --exclude-standard').stdout).toEqual(['gone.txt']);
    // Others: without the flag real git lists every untracked file,
    // ignored included; with it, standard exclusions hide them.
    expect(exec(w, 'git ls-files -o').stdout).toEqual(['build/out.bin', 'fresh.txt', 'scratch.log']);
    expect(exec(w, 'git ls-files --others --exclude-standard').stdout).toEqual(['fresh.txt']);
    expect(exec(w, 'git ls-files -o --exclude-standard').stdout).toEqual(['fresh.txt']);
    // Combined modes: the flag filters the others part only.
    expect(exec(w, 'git ls-files -o -m').stdout)
      .toEqual(['app.js', 'tracked.log', 'build/out.bin', 'fresh.txt', 'scratch.log']);
    expect(exec(w, 'git ls-files -o -m --exclude-standard').stdout)
      .toEqual(['app.js', 'tracked.log', 'fresh.txt']);
  });
});
