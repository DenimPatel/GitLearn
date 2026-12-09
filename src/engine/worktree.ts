import { hashObject, readBlob, writeObject } from './objects';
import { indexFromFlat, indexFlat } from './gitIndex';
import { flatTreeOfCommit, type FlatTree } from './trees';
import { isIgnored, parseIgnore } from './ignore';
import { E } from './errors';
import type { Oid, Repository } from './types';

const RESERVED_COMPONENTS = new Set(['__proto__', 'constructor', 'prototype']);

/** IMP-027: normalizes a learner-supplied path. Strips a leading `./` or a
 *  `/project/` prefix, collapses `a/./b`, `a//b`, resolves `..` inside the
 *  project, and refuses paths that escape it or use prototype-polluting
 *  component names (which would silently vanish from plain-object trees). */
export function normalizePath(path: string): string {
  let p = path;
  if (p.startsWith('/project/')) p = p.slice('/project/'.length);
  else if (p.startsWith('/')) p = p.slice(1);
  const parts: string[] = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) throw new Error(`path-escapes:${path}`);
      parts.pop();
      continue;
    }
    if (RESERVED_COMPONENTS.has(part)) throw new Error(`path-reserved:${path}`);
    parts.push(part);
  }
  return parts.join('/');
}

export function writeFile(repo: Repository, path: string, content: string): void {
  repo.worktree.files[normalizePath(path)] = content;
}

export function deleteFile(repo: Repository, path: string): void {
  delete repo.worktree.files[path];
}

export const readFile = (repo: Repository, path: string): string | undefined =>
  repo.worktree.files[path];

export const worktreePaths = (repo: Repository): string[] =>
  Object.keys(repo.worktree.files).sort();

export function ignorePatterns(repo: Repository): string[] {
  return parseIgnore(repo.worktree.files['.gitignore']);
}

/** IMP-038: .gitignore files in nested directories apply to their subtree,
 *  with patterns interpreted relative to that directory. */
/** IMP-146: build the pattern list once, then test many paths (status does). */
export function ignoredChecker(repo: Repository): (path: string) => boolean {
  const rootPatterns = ignorePatterns(repo);
  const nested: { dir: string; patterns: string[] }[] = [];
  for (const [file, content] of Object.entries(repo.worktree.files)) {
    if (!file.endsWith('/.gitignore')) continue;
    nested.push({ dir: file.slice(0, -'/.gitignore'.length), patterns: parseIgnore(content) });
  }
  return (path: string): boolean => {
    if (path === '.gitignore' || path.endsWith('/.gitignore')) return false;
    if (isIgnored(path, rootPatterns)) return true;
    for (const { dir, patterns } of nested) {
      if (path.startsWith(dir + '/') && isIgnored(path.slice(dir.length + 1), patterns)) return true;
    }
    return false;
  };
}

export const ignored = (repo: Repository, path: string): boolean => {
  if (path === '.gitignore' || path.endsWith('/.gitignore')) return false;
  if (isIgnored(path, ignorePatterns(repo))) return true;
  for (const [file, content] of Object.entries(repo.worktree.files)) {
    if (!file.endsWith('/.gitignore')) continue;
    const dir = file.slice(0, -'/.gitignore'.length);
    if (path === dir || path.startsWith(dir + '/')) {
      const rel = path.slice(dir.length + 1);
      if (isIgnored(rel, parseIgnore(content))) return true;
    }
  }
  return false;
};

/** Hashes a working-tree file into the object database and returns its oid. */
export function blobFromWorktree(repo: Repository, path: string): Oid {
  return writeObject(repo, { type: 'blob', content: repo.worktree.files[path] ?? '' });
}

/** The working tree as path -> oid, for comparison against a tree or the index.
 *  Hashes without storing: this runs on read-only queries like `git status`,
 *  which must never mutate the object database. */
// IMP-146: identical contents hash identically — cache by content string.
const hashCache = new Map<string, Oid>();

export function worktreeFlat(repo: Repository): FlatTree {
  const out: FlatTree = {};
  for (const [path, content] of Object.entries(repo.worktree.files)) {
    let oid = hashCache.get(content);
    if (!oid) {
      if (hashCache.size > 1024) hashCache.clear();
      oid = hashObject({ type: 'blob', content });
      hashCache.set(content, oid);
    }
    out[path] = oid;
  }
  return out;
}

/** Paths whose working-tree content differs from the index. */
export function dirtyPaths(repo: Repository): string[] {
  const idx = indexFlat(repo.index);
  const wt = worktreeFlat(repo);
  const paths = new Set([...Object.keys(idx), ...Object.keys(wt)]);
  return [...paths].filter((p) => idx[p] !== wt[p]).sort();
}

/**
 * Moves the working tree and index from one commit to another.
 *
 * This is the single implementation of "change which snapshot is checked out",
 * shared by checkout, switch, reset --hard, fast-forward merge, stash and rebase —
 * so branch switching, resetting and rebasing can never disagree about it.
 *
 * Git's rule, which we follow: uncommitted changes are carried across, unless a
 * path that differs between the two commits also has local modifications, in
 * which case the operation is refused rather than losing work.
 */
export function checkoutTree(
  repo: Repository,
  from: Oid | null,
  to: Oid | null,
  opts: { force?: boolean; verb?: string } = {},
): void {
  const fromFlat = flatTreeOfCommit(repo, from);
  const toFlat = flatTreeOfCommit(repo, to);
  const idx = indexFlat(repo.index);
  const wt = worktreeFlat(repo);

  if (!opts.force) {
    const blocked: string[] = [];
    const paths = new Set([...Object.keys(fromFlat), ...Object.keys(toFlat)]);
    for (const p of paths) {
      if (fromFlat[p] === toFlat[p]) continue; // unchanged between the two trees
      // IMP-022: staged changes count too. Previously `wt == idx` passed the
      // check and the index was then reset, silently discarding staged work.
      const wtChanged = (wt[p] ?? null) !== (fromFlat[p] ?? null);
      const idxChanged = (idx[p] ?? null) !== (fromFlat[p] ?? null);
      // An untracked file identical to the target version is fine to adopt.
      const wouldOverwriteIdentical = wtChanged && wt[p] !== undefined && wt[p] === toFlat[p] && fromFlat[p] === undefined;
      if ((wtChanged || idxChanged) && !wouldOverwriteIdentical) blocked.push(p);
    }
    if (blocked.length) throw E.localChangesOverwritten(blocked.sort(), opts.verb ?? 'checkout');
  }

  // IMP-022: preserve index/worktree state for paths identical in both trees
  // (staged-new files and staged edits must survive a branch switch, as in
  // real git). Only paths that differ between the trees are moved.
  const nextFlat: FlatTree = { ...idx };
  const paths = new Set([...Object.keys(fromFlat), ...Object.keys(toFlat)]);
  for (const p of paths) {
    if (fromFlat[p] === toFlat[p]) continue;
    if (toFlat[p] !== undefined) {
      nextFlat[p] = toFlat[p];
      if (opts.force || (wt[p] ?? null) === (fromFlat[p] ?? null) || (wt[p] ?? null) === (idx[p] ?? null)) {
        writeFile(repo, p, readBlob(repo, toFlat[p]).content);
      }
    } else {
      delete nextFlat[p];
      if (opts.force || (wt[p] ?? null) === (fromFlat[p] ?? null)) deleteFile(repo, p);
    }
  }
  repo.index = indexFromFlat(nextFlat);
}

/** Discards everything and makes the working tree and index match a commit exactly. */
export function hardResetTo(repo: Repository, to: Oid | null): void {
  const toFlat = flatTreeOfCommit(repo, to);
  const tracked = new Set(Object.keys(indexFlat(repo.index)));
  for (const p of Object.keys(repo.worktree.files)) {
    if (tracked.has(p) && !(p in toFlat)) deleteFile(repo, p);
  }
  for (const [p, oid] of Object.entries(toFlat)) writeFile(repo, p, readBlob(repo, oid).content);
  repo.index = indexFromFlat(toFlat);
}
