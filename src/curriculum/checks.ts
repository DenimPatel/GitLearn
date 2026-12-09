import {
  branchRef, currentBranchName, headOid, isDetached, remoteRef, resolveRefToOid, tagRef,
} from '../engine/refs';
import { indexFlat, unmergedPaths } from '../engine/gitIndex';
import { status } from '../engine/status';
import { flatTreeOfCommit } from '../engine/trees';
import { walkHistory } from '../engine/refs';
import { readCommit } from '../engine/objects';
import { isAncestor } from '../engine/merge/mergeBase';
import { commitRange } from '../engine/revparse';
import { unreachableCommits } from '../engine/commands/investigate';
import type { Check } from './types';

/** Declarative validators, so a lesson author states what should be true rather
 *  than writing an ad-hoc reducer. Checks read state, not command strings, so a
 *  learner who takes a different correct route still passes. */

export const isRepo = (): Check => (w) => w.local.initialized;

export const fileExists = (path: string): Check => (w) => w.local.worktree.files[path] !== undefined;

export const fileContains = (path: string, text: string): Check => (w) =>
  (w.local.worktree.files[path] ?? '').includes(text);

export const fileLacks = (path: string, text: string): Check => (w) =>
  w.local.worktree.files[path] !== undefined && !w.local.worktree.files[path].includes(text);

export const staged = (path: string): Check => (w) => indexFlat(w.local.index)[path] !== undefined;

export const stagedCount = (n: number): Check => (w) => status(w.local).staged.length === n;

export const isClean = (): Check => (w) => status(w.local).clean;

export const hasUntracked = (path: string): Check => (w) => status(w.local).untracked.includes(path);

export const commitCount = (n: number): Check => (w) => {
  const head = headOid(w.local);
  return head ? walkHistory(w.local, [head]).length === n : n === 0;
};

export const commitCountAtLeast = (n: number): Check => (w) => {
  const head = headOid(w.local);
  return head ? walkHistory(w.local, [head]).length >= n : n === 0;
};

export const branchExists = (name: string): Check => (w) =>
  resolveRefToOid(w.local, branchRef(name)) !== null;

export const branchMissing = (name: string): Check => (w) =>
  resolveRefToOid(w.local, branchRef(name)) === null;

export const onBranch = (name: string): Check => (w) => currentBranchName(w.local) === name;

export const detached = (): Check => (w) => isDetached(w.local);

export const tagExists = (name: string): Check => (w) =>
  resolveRefToOid(w.local, tagRef(name)) !== null;

export const branchesDiverged = (a: string, b: string): Check => (w) =>
  resolveRefToOid(w.local, branchRef(a)) !== resolveRefToOid(w.local, branchRef(b));

export const branchesEqual = (a: string, b: string): Check => (w) =>
  resolveRefToOid(w.local, branchRef(a)) === resolveRefToOid(w.local, branchRef(b));

/** True when `ancestor`'s tip is an ancestor of `branch`'s tip (equality counts). */
export const branchIsAncestorOf = (ancestor: string, branch: string): Check => (w) => {
  const ancestorOid = resolveRefToOid(w.local, branchRef(ancestor));
  const branchOid = resolveRefToOid(w.local, branchRef(branch));
  return !!ancestorOid && !!branchOid && isAncestor(w.local, ancestorOid, branchOid);
};

/** True once the tip of `branch` is a merge commit. */
export const headIsMerge = (): Check => (w) => {
  const head = headOid(w.local);
  if (!head) return false;
  const c = w.local.objects[head];
  return c?.type === 'commit' && c.parents.length > 1;
};

export const conflicted = (): Check => (w) => unmergedPaths(w.local.index).length > 0;

export const conflictResolved = (): Check => (w) =>
  w.local.operation.kind === 'none' && unmergedPaths(w.local.index).length === 0;

export const stashCount = (n: number): Check => (w) => w.local.stash.length === n;

export const remoteExists = (name = 'origin'): Check => (w) => w.local.remotes[name] !== undefined;

export const pushed = (branch: string): Check => (w) =>
  !!w.origin && resolveRefToOid(w.origin, branchRef(branch)) === resolveRefToOid(w.local, branchRef(branch))
  && resolveRefToOid(w.local, branchRef(branch)) !== null;

export const trackingRefAt = (branch: string): Check => (w) =>
  !!w.origin &&
  resolveRefToOid(w.local, remoteRef('origin', branch)) === resolveRefToOid(w.origin, branchRef(branch));

/** The learner has fetched but has deliberately NOT moved their own branch. */
export const fetchedButNotMerged = (branch: string): Check => (w, ctx) =>
  trackingRefAt(branch)(w, ctx) &&
  resolveRefToOid(w.local, branchRef(branch)) !== resolveRefToOid(w.local, remoteRef('origin', branch));

export const upToDateWith = (branch: string): Check => (w) =>
  resolveRefToOid(w.local, branchRef(branch)) === resolveRefToOid(w.local, remoteRef('origin', branch));

export const behindBy = (n: number): Check => (w) => status(w.local).behind === n;

export const aheadBy = (n: number): Check => (w) => status(w.local).ahead === n;

export const prOpen = (): Check => (w) => w.hosting.pullRequests.some((p) => p.status === 'open');

export const prMerged = (): Check => (w) => w.hosting.pullRequests.some((p) => p.status === 'merged');

export const fileInHead = (path: string): Check => (w) =>
  flatTreeOfCommit(w.local, headOid(w.local))[path] !== undefined;

export const fileNotInHead = (path: string): Check => (w) =>
  flatTreeOfCommit(w.local, headOid(w.local))[path] === undefined;

/** Some lessons are about a command's *output*, not its effect — `git log` and
 *  `git status` change nothing, so the only honest check is that it was run.
 *  `ctx.history` is step-scoped (see useLesson), so this only matches commands
 *  run during the current step. */
export const ranCommand = (re: RegExp): Check => (_w, ctx) =>
  ctx.history.some((h) => re.test(h.command) && h.exitCode === 0);

export const ranCommandFailing = (re: RegExp): Check => (_w, ctx) =>
  ctx.history.some((h) => re.test(h.command) && h.exitCode !== 0);

/** True when a step contains a successful `git commit` that carried the
 *  signing flag — in either order relative to `-m`, as `-S`/`--gpg-sign`
 *  (bare, `=key`, or attached `-Skey`), or bundled (`-aS`). A quoted
 *  message never counts: quotes are stripped before scanning, so
 *  `git commit -m "mention -S"` is not a signed commit, and `-mS` reads
 *  `S` as the message, not a flag. The simulator writes no signature
 *  (IMP-167); a successful run prints its no-signature notice, which is
 *  also accepted — it is only printed when the signing path actually ran. */
export const ranSignedCommit = (): Check => (_w, ctx) =>
  ctx.history.some((h) => h.exitCode === 0 &&
    (signedCommitCommand(h.command) ||
      (h.stdout ?? []).some((l) => l.includes('No signature was written'))));

function signedCommitCommand(command: string): boolean {
  const tokens = command.replace(/"[^"]*"|'[^']*'/g, '""').split(/\s+/).filter(Boolean);
  if (tokens[0] !== 'git' || tokens[1] !== 'commit') return false;
  for (let i = 2; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '--') return false;
    if (tok === '--gpg-sign' || tok.startsWith('--gpg-sign=')) return true;
    if (tok === '--message' || tok === '--fixup') { i++; continue; }
    if (tok.startsWith('-') && tok.length > 1 && !tok.startsWith('--')) {
      const letters = tok.slice(1);
      for (let j = 0; j < letters.length; j++) {
        if (letters[j] === 'S') return true;
        if (letters[j] === 'm') { if (j === letters.length - 1) i++; break; }
        if (letters[j] !== 'a') break;
      }
    }
  }
  return false;
}

export const sawEvent = (type: string): Check => (_w, ctx) =>
  ctx.history.some((h) => h.events.some((e) => e.type === type));

export const mergedFastForward = (): Check => (_w, ctx) =>
  ctx.history.some((h) => h.events.some((e) => e.type === 'merged' && e.strategy === 'fast-forward'));

export const mergedThreeWay = (): Check => (_w, ctx) =>
  ctx.history.some((h) => h.events.some((e) => e.type === 'merged' && e.strategy === 'three-way'));

// --- Configuration and identity ---

export const configEquals = (key: string, value: string): Check => (w) =>
  w.local.config[key] === value;

export const configSet = (key: string): Check => (w) => w.local.config[key] !== undefined;

// --- Working tree and clean ---

export const fileAbsent = (path: string): Check => (w) => w.local.worktree.files[path] === undefined;

export const untrackedCount = (n: number): Check => (w) => status(w.local).untracked.length === n;

export const noUntracked = (): Check => (w) => status(w.local).untracked.length === 0;

// --- Commit contents ---

export const headMessageMatches = (re: RegExp): Check => (w) => {
  const head = headOid(w.local);
  return head ? re.test(readCommit(w.local, head).message) : false;
};

export const headMessageHasBody = (): Check => (w) => {
  const head = headOid(w.local);
  if (!head) return false;
  const lines = readCommit(w.local, head).message.split('\n');
  return lines.length > 2 && lines[1].trim() === '' && lines.slice(2).join('').trim().length > 0;
};

export const authorOfHeadIs = (name: string): Check => (w) => {
  const head = headOid(w.local);
  return head ? readCommit(w.local, head).author.name === name : false;
};

export const noFixupCommits = (): Check => (w) => {
  const head = headOid(w.local);
  if (!head) return true;
  return !walkHistory(w.local, [head]).some((oid) =>
    /^(fixup|squash)!/.test(readCommit(w.local, oid).message));
};

/** True when history from `base` to HEAD is linear — no merge commits. */
export const linearSince = (base: string): Check => (w) => {
  const head = headOid(w.local);
  const baseOid = resolveRefToOid(w.local, branchRef(base));
  if (!head || !baseOid) return false;
  return commitRange(w.local, baseOid, head).every((oid) => readCommit(w.local, oid).parents.length <= 1);
};

// --- Tags and remotes ---

/** The tag exists and the commit it names is reachable from HEAD. */
export const tagReachable = (tag: string): Check => (w) => {
  const oid = resolveRefToOid(w.local, tagRef(tag));
  if (!oid) return false;
  const obj = w.local.objects[oid];
  const commit = obj && obj.type === 'tag' ? obj.object : oid;
  const head = headOid(w.local);
  return !!head && isAncestor(w.local, commit, head);
};

export const remoteTrackingMissing = (name: string): Check => (w) =>
  w.local.refs[`refs/remotes/origin/${name}`] === undefined;

export const remoteBranchMissing = (name: string): Check => (w) =>
  !!w.origin && resolveRefToOid(w.origin, branchRef(name)) === null;

export const remoteBranchAt = (branch: string, ref: string): Check => (w) => {
  if (!w.origin) return false;
  const at = resolveRefToOid(w.local, branchRef(ref)) ?? resolveRefToOid(w.local, tagRef(ref));
  return at !== null && resolveRefToOid(w.origin, branchRef(branch)) === at;
};

export const forcePushed = (): Check => (_w, ctx) =>
  ctx.history.some((h) => h.events.some((e) => e.type === 'pushed' && e.forced));

export const prMergedSquash = (): Check => (w) =>
  w.hosting.pullRequests.some((p) => p.status === 'merged' && p.mergeStrategy === 'squash');

export const prMergedRebase = (): Check => (w) =>
  w.hosting.pullRequests.some((p) => p.status === 'merged' && p.mergeStrategy === 'rebase');

export const prMergedStrategy = (strategy: 'merge' | 'squash' | 'rebase'): Check => (w) =>
  w.hosting.pullRequests.some((p) => p.status === 'merged' && (p.mergeStrategy ?? 'merge') === strategy);

/** IMP-042: the version of a file in HEAD (not the working copy) contains text. */
export const indexFileContains = (path: string, text: string): Check => (w) => {
  const oid = indexFlat(w.local.index)[path];
  if (!oid) return false;
  const obj = w.local.objects[oid];
  return obj?.type === 'blob' && obj.content.includes(text);
};
export const indexFileLacks = (path: string, text: string): Check => (w) =>
  !indexFileContains(path, text)(w, {} as never);

export const headFileContains = (path: string, text: string): Check => (w) => {
  const oid = flatTreeOfCommit(w.local, headOid(w.local))[path];
  if (!oid) return false;
  const obj = w.local.objects[oid];
  return obj?.type === 'blob' && obj.content.includes(text);
};

// --- Investigation ---

export const bisectStarted = (): Check => (w) =>
  w.local.bisect.origHead !== null && w.local.bisect.bad !== null;

/** True once the commit bisect had checked out at step start has been marked
 *  bad during this step, not merely displayed (file content already shows
 *  the midpoint before any mark). */
export const bisectCurrentMarkedBad = (): Check => (w, ctx) => {
  const current = ctx.worldAtStepStart.local.bisect.current;
  return current !== null && w.local.bisect.bad === current;
};

/** True once the commit bisect had checked out at step start has been marked
 *  good during this step. */
export const bisectCurrentMarkedGood = (): Check => (w, ctx) => {
  const current = ctx.worldAtStepStart.local.bisect.current;
  return current !== null && w.local.bisect.good.includes(current);
};

export const bisectFound = (oid?: string): Check => (w) => {
  const b = w.local.bisect;
  if (b.origHead === null || b.bad === null || b.remaining.length > 0) return false;
  return oid ? b.bad === oid : true;
};

export const unreachableCount = (n: number): Check => (w) => unreachableCommits(w.local).length === n;

export const all = (...checks: Check[]): Check => (w, c) => checks.every((f) => f(w, c));
export const any = (...checks: Check[]): Check => (w, c) => checks.some((f) => f(w, c));
export const not = (check: Check): Check => (w, c) => !check(w, c);
