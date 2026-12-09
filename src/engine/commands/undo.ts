import { register, requireRepo, type CommandSpec } from '../registry';
import { E } from '../errors';
import { hasFlag } from '../parseArgs';
import {
  HEAD, headLabel, headOid, resolveSymbolic, shortenRef, updateRef,
} from '../refs';
import { firstLine, readBlob, readCommit, short, writeObject } from '../objects';
import { commitRange, resolveRefName, revParse } from '../revparse';
import { flatTreeOfCommit, writeFlatTree, writeTreeFromIndex } from '../trees';
import { hasUnmerged, indexFromFlat, indexFlat, indexRemove, indexSet } from '../gitIndex';
import { hardResetTo, writeFile, deleteFile, worktreeFlat, worktreePaths, ignored } from '../worktree';
import { status } from '../status';
import { revertCommit, revertCommitMainline } from '../merge/apply';
import { renderStat, unifiedDiff } from '../diff/unified';
import { mergeTrees } from '../merge/mergeTrees';
import { applyMergeResult, reportMerge } from './merging';
import { signature } from '../clock';
import { requireHead } from './branching';
import type { Oid, Repository } from '../types';

const restore: CommandSpec = {
  name: 'restore', summary: 'Throw away changes, or unstage them',
  syntax: 'git restore <file>  |  git restore --staged <file>',
  flags: [
    { long: 'staged', short: 'S', arg: 'none' },
    { long: 'worktree', short: 'W', arg: 'none' },
    { long: 'source', short: 's', arg: 'required' },
  ],
  concepts: ['three-trees', 'undo', 'index'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const staged = args.flags.staged !== undefined;
    const worktree = args.flags.worktree !== undefined || !staged;
    const sourceFlag = (args.flags.source as string[] | undefined)?.[0];
    const source = sourceFlag ? revParse(repo, sourceFlag) : headOid(repo);
    if (!args.positionals.length) throw E.pathspecNotMatch('');

    // `restore` works from a committed or staged copy. An untracked file has no
    // such copy, so git refuses rather than silently deleting your file.
    const headTree = flatTreeOfCommit(repo, headOid(repo));
    for (const path of args.positionals) {
      if (indexFlat(repo.index)[path] === undefined && headTree[path] === undefined) {
        throw E.pathspecNotMatch(path);
      }
    }

    for (const path of args.positionals) {
      if (staged) {
        // --staged copies HEAD's version back into the index, leaving your file alone.
        const head = flatTreeOfCommit(repo, source);
        if (head[path]) indexSet(repo.index, path, head[path]);
        else indexRemove(repo.index, path);
        out.event({ type: 'file-unstaged', path });
      }
      if (worktree) {
        const from = staged || sourceFlag ? flatTreeOfCommit(repo, source) : indexFlat(repo.index);
        if (from[path] !== undefined) writeFile(repo, path, readBlob(repo, from[path]).content);
        else deleteFile(repo, path);
        out.event({ type: 'file-written', path });
      }
    }
  },
};

const reset: CommandSpec = {
  name: 'reset', summary: 'Move HEAD — and optionally drag the other two trees with it',
  syntax: 'git reset --soft|--mixed|--hard <commit>',
  flags: [
    { long: 'soft', arg: 'none' },
    { long: 'mixed', arg: 'none' },
    { long: 'hard', arg: 'none' },
  ],
  concepts: ['reset-modes', 'three-trees', 'undo', 'ref'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const mode = args.flags.hard !== undefined ? 'hard' : args.flags.soft !== undefined ? 'soft' : 'mixed';
    const head = headOid(repo);

    // IMP-084: `git reset <tree-ish> -- <path>...` unstages ONLY those paths,
    // from that revision. (The old code treated this as a full mixed reset
    // and silently unstaged everything else too.)
    const dashDashAt = args.raw.search(/\s--(\s|$)/);
    if (dashDashAt !== -1 && !hasFlag(args, 'soft', 'hard', 'mixed')) {
      const revPart = args.raw.slice(0, dashDashAt).trim().split(/\s+/).slice(2)[0];
      const paths = args.raw.slice(dashDashAt).trim().split(/\s+/).slice(1);
      if (!paths.length) throw E.pathspecNotMatch('');
      const fromTree = flatTreeOfCommit(repo, revPart ? revParse(repo, revPart) : head);
      for (const pth of paths) {
        if (fromTree[pth]) indexSet(repo.index, pth, fromTree[pth]);
        else indexRemove(repo.index, pth);
        out.event({ type: 'file-unstaged', path: pth });
      }
      return;
    }

    // `git reset <paths>` is the old spelling of `git restore --staged`.
    const looksLikePaths = args.positionals.length > 0 &&
      args.positionals.every((p) => repo.worktree.files[p] !== undefined || indexFlat(repo.index)[p] !== undefined);
    if (looksLikePaths && !hasFlag(args, 'soft', 'hard', 'mixed')) {
      const headTree = flatTreeOfCommit(repo, head);
      for (const p of args.positionals) {
        if (headTree[p]) indexSet(repo.index, p, headTree[p]);
        else indexRemove(repo.index, p);
        out.event({ type: 'file-unstaged', path: p });
      }
      return;
    }

    const target = args.positionals[0] ? revParse(repo, args.positionals[0]) : requireHead(repo);

    // Three trees, three modes: soft moves HEAD only; mixed also resets the
    // index; hard also resets the working tree.
    updateRef(repo, HEAD, target, `reset: moving to ${args.positionals[0] ?? 'HEAD'}`);
    if (mode === 'mixed') repo.index = indexFromFlat(flatTreeOfCommit(repo, target));
    if (mode === 'hard') hardResetTo(repo, target);
    repo.operation = { kind: 'none' };

    out.event({ type: 'ref-moved', ref: resolveSymbolic(repo, HEAD), from: head, to: target });
    if (mode === 'hard') out.line(`HEAD is now at ${short(target)} ${firstLine(readCommit(repo, target).message)}`);
    else if (mode === 'mixed') {
      const changed = unstagedAfterReset(repo);
      if (changed.length) {
        out.line('Unstaged changes after reset:');
        for (const p of changed) out.line(`M\t${p}`);
      }
    }
  },
};

function unstagedAfterReset(repo: Repository): string[] {
  const idx = indexFlat(repo.index);
  const wt = worktreeFlat(repo);
  return [...new Set([...Object.keys(idx), ...Object.keys(wt)])]
    .filter((p) => idx[p] !== undefined && idx[p] !== wt[p]).sort();
}

const revert: CommandSpec = {
  name: 'revert', summary: 'Undo a commit by adding a new one that reverses it',
  syntax: 'git revert <commit>',
  flags: [
    { long: 'no-edit', arg: 'none' }, { long: 'abort', arg: 'none' }, { long: 'continue', arg: 'none' },
    { long: 'mainline', short: 'm', arg: 'required' },
  ],
  concepts: ['revert', 'undo', 'shared-history'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);

    if (args.flags.abort !== undefined) {
      if (repo.operation.kind !== 'revert') throw E.noMergeInProgress();
      repo.operation = { kind: 'none' };
      hardResetTo(repo, headOid(repo));
      return;
    }

    const continuing = args.flags.continue !== undefined;
    if (continuing && repo.operation.kind !== 'revert') throw E.noMergeInProgress();
    if (continuing && hasUnmerged(repo.index)) throw E.unmergedFiles();
    requireHead(repo);

    // IMP-178: mirror cherry-pick's queue, ranges newest-first, explicit in listed order.
    const mainlineRaw = (args.flags.mainline as string[] | undefined)?.[0];
    const storedMainline = repo.operation.kind === 'revert' ? repo.operation.mainline : undefined;
    const mainlineNum: number | null = mainlineRaw !== undefined ? parseInt(mainlineRaw, 10) : storedMainline ?? null;
    const storedMessage = repo.operation.kind === 'revert' ? repo.operation.message : null;
    const pending: Oid[] = continuing
      ? (repo.operation.kind === 'revert' ? [repo.operation.reverting, ...(repo.operation.remaining ?? [])] : [])
      : args.positionals.length
        ? args.positionals.flatMap((p) => {
            const range = p.match(/^(.+)\.\.(.+)$/);
            if (range && !p.includes('...')) return commitRange(repo, revParse(repo, range[1]), revParse(repo, range[2])).reverse();
            return [revParse(repo, p)];
          })
        : [revParse(repo, HEAD)];

    // IMP-178: validate the whole queue up front — a merge without `-m` refuses
    // the command (128) applying nothing; `--continue` entry 0 is exempt.
    for (let i = 0; i < pending.length; i++) {
      if (continuing && i === 0) continue;
      if (readCommit(repo, pending[i]).parents.length > 1 && mainlineNum === null) {
        throw E.mergeNoMainline(pending[i], 'revert');
      }
    }

    for (let i = 0; i < pending.length; i++) {
      const target = pending[i];
      const c = readCommit(repo, target);
      const message = continuing && i === 0 && storedMessage !== null ? storedMessage
        : `Revert "${firstLine(c.message)}"\n\nThis reverts commit ${target}.`;

      if (continuing && i === 0) {
        // The conflict was resolved by hand; just record it, then carry on.
        finishRevert(repo, out as never, message);
        continue;
      }

      const head = headOid(repo)!;
      const result = mainlineNum !== null
        ? revertCommitMainline(repo, head, target, mainlineNum, headLabel(repo), `parent of ${short(target)}`)
        : revertCommit(repo, head, target, headLabel(repo), `parent of ${short(target)}`);
      applyMergeResult(repo, result);
      if (reportMerge(result, out as never)) {
        repo.operation = { kind: 'revert', reverting: target, message, remaining: pending.slice(i + 1), ...(mainlineNum !== null ? { mainline: mainlineNum } : {}) };
        out.line('error: could not revert ' + short(target) + '... ' + firstLine(c.message));
        out.line('hint: after resolving the conflicts, mark them with "git add"');
        out.line('hint: and then run "git revert --continue"');
        out.exit(1);
        return;
      }
      finishRevert(repo, out as never, message);
    }
  },
};

function finishRevert(
  repo: Repository,
  out: { line: (...s: string[]) => void; event: (e: never) => void },
  messageOverride?: string,
): void {
  const message = messageOverride ?? (repo.operation.kind === 'revert' ? repo.operation.message : 'Revert');
  const head = headOid(repo);
  const tree = writeTreeFromIndex(repo);
  const who = signature(repo); // IMP-203: one tick for author and committer.
  const oid = writeObject(repo, {
    type: 'commit', tree, parents: head ? [head] : [],
    author: who, committer: who, message,
  });
  updateRef(repo, HEAD, oid, `revert: ${firstLine(message)}`);
  repo.operation = { kind: 'none' };
  out.line(`[${headLabel(repo)} ${short(oid)}] ${firstLine(message)}`);
  (out.event as (e: unknown) => void)({ type: 'commit-created', oid, parents: head ? [head] : [] });
}

/** Minimal glob for clean -e: `*` within a segment, `**` across, `?`. */
function globMatch(pattern: string, path: string): boolean {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') { re += '.*'; i++; continue; }
    if (c === '*') { re += '[^/]*'; continue; }
    if (c === '?') { re += '[^/]'; continue; }
    re += /[.+^${}()|[\]\\]/.test(c) ? '\\' + c : c;
  }
  return new RegExp(`^${re}$`).test(path);
}

const clean: CommandSpec = {
  name: 'clean', summary: 'Delete untracked files — the things restore cannot touch',
  syntax: 'git clean -n  |  git clean -f  |  git clean -fd',
  flags: [
    { long: 'dry-run', short: 'n', arg: 'none' },
    { long: 'force', short: 'f', arg: 'none' },
    { long: 'directories', short: 'd', arg: 'none' },
    { long: 'ignored', short: 'x', arg: 'none' },
    { long: 'ignored-only', short: 'X', arg: 'none' },
    { long: 'exclude', short: 'e', arg: 'required' },
  ],
  concepts: ['untracked', 'undo', 'gitignore'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const dryRun = args.flags['dry-run'] !== undefined;
    if (!dryRun && args.flags.force === undefined) {
      throw E.shell(
        'fatal: clean.requireForce defaults to true and neither -i, -n, nor -f given; refusing to clean',
      );
    }

    const tracked = indexFlat(repo.index);
    const ignoredPaths = worktreePaths(repo)
      .filter((p) => tracked[p] === undefined && ignored(repo, p));
    const untracked = status(repo).untracked;
    const includeIgnored = args.flags.ignored !== undefined;
    const onlyIgnored = args.flags['ignored-only'] !== undefined;

    let targets = onlyIgnored
      ? ignoredPaths
      : includeIgnored ? [...untracked, ...ignoredPaths] : untracked;

    // Without -d, git leaves untracked directories (and everything inside them) alone.
    if (args.flags.directories === undefined && !onlyIgnored && !includeIgnored) {
      targets = targets.filter((p) => !p.includes('/'));
    }
    targets = [...new Set(targets)].sort();
    // IMP-086: `git clean -e <pattern>` excludes matching paths.
    const excludes = (args.flags.exclude as string[] | undefined) ?? [];
    if (excludes.length) {
      const { isIgnored: matchPatterns } = { isIgnored: (pth: string, pats: string[]) => pats.some((pat) => globMatch(pat, pth)) };
      targets = targets.filter((t) => !matchPatterns(t, excludes));
    }

    // IMP-023: `git clean -f <path>` only removes under that pathspec.
    if (args.positionals.length) {
      const specs = args.positionals.map((x) => x.replace(/\/$/, ''));
      targets = targets.filter((t) => specs.some((sp) => t === sp || t.startsWith(sp + '/')));
    }

    for (const p of targets) {
      out.line(`${dryRun ? 'Would remove' : 'Removing'} ${p}`);
      if (!dryRun) deleteFile(repo, p);
    }
  },
};

const reflog: CommandSpec = {
  name: 'reflog', summary: 'Every place HEAD has been — the safety net',
  syntax: 'git reflog [<ref>]  |  git reflog --all', flags: [{ long: 'all', arg: 'none' }],
  concepts: ['reflog', 'recovery', 'nothing-is-lost'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    // IMP-170: `git reflog show [<ref>]` is the same command spelled out.
    const positionals = args.positionals[0] === 'show' ? args.positionals.slice(1) : args.positionals;

    if (args.flags.all !== undefined) {
      // Real git: every ref's reflog (HEAD included), interleaved newest-first
      // across refs and labelled with the FULL ref name. Ties break heads,
      // then remotes, then HEAD — the order real git groups same-second
      // entries in (probed against git 2.43).
      const rows: { ref: string; i: number; ts: number; line: string }[] = [];
      for (const [ref, entries] of Object.entries(repo.reflogs)) {
        entries.forEach((e, i) => rows.push({
          ref, i, ts: e.who.timestamp,
          line: `${short(e.after)} ${ref}@{${i}}: ${e.message}`,
        }));
      }
      const rank = (ref: string): number => (ref === HEAD ? 2 : ref.startsWith('refs/heads/') ? 0 : 1);
      rows.sort((a, b) => b.ts - a.ts || rank(a.ref) - rank(b.ref)
        || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0) || a.i - b.i);
      for (const r of rows) out.line(r.line);
      return;
    }

    const which = positionals[0] ?? HEAD;
    // IMP-170: resolve a short name to its FULL ref first ('main' ->
    // 'refs/heads/main'). The old code looked up reflogs['main'], missed,
    // and printed the HEAD reflog mislabelled as the branch's own.
    const ref = resolveRefName(repo, which);
    if (!ref) throw E.shell(`fatal: no reflog for '${which}'`);
    const entries = repo.reflogs[ref] ?? [];
    if (!entries.length) {
      // A ref with no log yet (a tag, say) prints nothing in real git; only
      // an unborn HEAD keeps the old warning.
      if (ref !== HEAD) return;
      throw E.shell(`warning: log for '${shortenRef(ref)}' only goes back to ${short(headOid(repo) ?? '')}`);
    }
    entries.forEach((e, i) => {
      out.line(`${short(e.after)} ${shortenRef(ref)}@{${i}}: ${e.message}`);
    });
  },
};

const stash: CommandSpec = {
  name: 'stash', summary: 'Park uncommitted work so you can switch context',
  syntax: 'git stash  |  git stash pop  |  git stash list',
  flags: [
    { long: 'include-untracked', short: 'u', arg: 'none' }, { long: 'message', short: 'm', arg: 'required' },
    { long: 'keep-index', short: 'k', arg: 'none' }, { long: 'all', short: 'a', arg: 'none' },
  ],
  concepts: ['stash', 'three-trees'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const sub = args.positionals[0] ?? 'push';

    if (sub === 'list') {
      repo.stash.forEach((s, i) => out.line(`stash@{${i}}: ${s.message}`));
      return;
    }

    if (sub === 'push' || sub === 'save') {
      const head = requireHead(repo);
      const wt = worktreeFlat(repo);
      const idx = indexFlat(repo.index);
      const headTree = flatTreeOfCommit(repo, head);
      // IMP-164: the paths carried as untracked. `-u` carries status's
      // untracked set; `-a` additionally carries ignored files — real git
      // removes them on push and restores them ignored on pop, i.e. every
      // worktree path that is not in the index. All of them must be stored
      // in the stash tree before they are deleted below.
      const includeUntracked = args.flags['include-untracked'] !== undefined;
      const stashAll = args.flags.all !== undefined;
      const untrackedPaths = includeUntracked || stashAll ? status(repo).untracked : [];
      const ignoredPaths = stashAll
        ? Object.keys(wt).filter((p) => idx[p] === undefined && !untrackedPaths.includes(p))
        : [];
      const carriedUntracked = [...untrackedPaths, ...ignoredPaths];
      const dirty = [...new Set([...Object.keys(wt), ...Object.keys(idx), ...Object.keys(headTree)])]
        .some((p) => headTree[p] !== wt[p] && (idx[p] !== undefined || headTree[p] !== undefined))
        || carriedUntracked.length > 0;
      if (!dirty) { out.line('No local changes to save'); return; }

      // A stash entry is a real commit whose tree is the dirty working tree, so
      // popping it can reuse the ordinary three-way merge machinery.
      // Intern the dirty working tree as real blobs, then build a tree from them.
      const carried = new Set(carriedUntracked);
      const tracked: Record<string, string> = {};
      for (const p of Object.keys(wt)) {
        if (idx[p] !== undefined || headTree[p] !== undefined || carried.has(p)) {
          tracked[p] = writeObject(repo, { type: 'blob', content: repo.worktree.files[p] });
        }
      }
      const tree = writeFlatTree(repo, tracked);
      const branch = headLabel(repo);
      const message = (args.flags.message as string[] | undefined)?.[0]
        ?? `WIP on ${branch}: ${short(head)} ${firstLine(readCommit(repo, head).message)}`;
      const who = signature(repo); // IMP-203: one tick for author and committer.
      const oid = writeObject(repo, {
        type: 'commit', tree, parents: [head],
        author: who, committer: who, message,
      });
      repo.stash.unshift(carriedUntracked.length ? { oid, message, untracked: carriedUntracked } : { oid, message });
      const keepIndex = args.flags['keep-index'] !== undefined;
      const stagedBefore = keepIndex ? idx : null;
      hardResetTo(repo, head);
      // IMP-085/IMP-164: -u/-a really take the untracked files WITH the stash
      // (their content is already in the stash tree above, so pop restores it).
      for (const pth of carriedUntracked) deleteFile(repo, pth);
      if (keepIndex && stagedBefore) {
        // --keep-index: the staged changes stay staged (and in the worktree).
        // IMP-164: the index is left exactly as it was. A HEAD path missing
        // from it is a staged deletion and must stay missing — merging the
        // staged snapshot over HEAD used to resurrect it in index + worktree.
        repo.index = indexFromFlat({ ...stagedBefore });
        for (const pth of Object.keys(headTree)) {
          if (!(pth in stagedBefore)) deleteFile(repo, pth);
        }
        for (const [pth, blobOid] of Object.entries(stagedBefore)) {
          const blob = repo.objects[blobOid];
          if (blob?.type === 'blob') writeFile(repo, pth, blob.content);
        }
      }
      out.line(`Saved working directory and index state ${message}`);
      out.event({ type: 'stash-pushed', oid });
      return;
    }

    if (sub === 'pop' || sub === 'apply') {
      const which = args.positionals[1];
      // IMP-037: stash@{-1} / stash@{2} — parse the number *inside* the braces.
      const braced = which?.match(/stash@\{(-?\d+)\}/);
      const idx = braced ? parseInt(braced[1], 10) : which ? parseInt(which.replace(/\D+/g, ''), 10) : 0;
      if (!Number.isInteger(idx) || idx < 0) throw E.noStash();
      const entry = repo.stash[idx];
      if (!entry) throw E.noStash();
      const head = requireHead(repo);

      // Base = the commit the stash was taken on, theirs = the stashed tree.
      // Popping is therefore an ordinary three-way merge, not its own algorithm.
      const stashParent = readCommit(repo, entry.oid).parents[0];
      const merged = mergeTrees(repo, stashParent, head, entry.oid, headLabel(repo), 'stash');
      applyMergeResult(repo, merged);
      if (reportMerge(merged, out as never)) {
        out.line('The stash entry is kept in case you need it again.');
        out.exit(1);
        return;
      }
      // IMP-164: paths carried as untracked (-u/-a) come back through the
      // merge into the index, but real git restores them via the stash's
      // untracked commit — untracked (or ignored), not staged. The merge
      // already wrote their content to the worktree; just de-index them,
      // unless current HEAD tracks the path by now.
      if (entry.untracked) {
        const nowHeadTree = flatTreeOfCommit(repo, head);
        for (const pth of entry.untracked) {
          if (!(pth in nowHeadTree)) indexRemove(repo.index, pth);
        }
      }
      if (sub === 'pop') {
        repo.stash.splice(idx, 1);
        out.line(`Dropped ${which ?? 'refs/stash@{0}'} (${entry.oid})`);
      }
      out.event({ type: 'stash-popped', oid: entry.oid });
      return;
    }

    if (sub === 'drop') {
      const which = args.positionals[1];
      const braced = which?.match(/stash@\{(-?\d+)\}/);
      const idx = braced ? parseInt(braced[1], 10) : which ? parseInt(which.replace(/\D+/g, ''), 10) : 0;
      const dropped = repo.stash[idx];
      if (!dropped) throw E.noStash();
      repo.stash.splice(idx, 1);
      out.line(`Dropped refs/stash@{${idx}} (${dropped.oid})`);
      return;
    }

    if (sub === 'show') {
      const which = args.positionals[1];
      const braced = which?.match(/stash@\{(-?\d+)\}/);
      const idx = braced ? parseInt(braced[1], 10) : which ? parseInt(which.replace(/\D+/g, ''), 10) : 0;
      const entry = repo.stash[idx];
      if (!entry) throw E.noStash();
      out.line(entry.message, `  (${entry.oid})`);
      // IMP-085: `stash show` prints the diffstat against the stash's base.
      const parent = readCommit(repo, entry.oid).parents[0] ?? null;
      const before = flatTreeOfCommit(repo, parent);
      const after = flatTreeOfCommit(repo, entry.oid);
      const diffs = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((pth) => before[pth] !== after[pth])
        .map((pth) => unifiedDiff(pth,
          before[pth] && repo.objects[before[pth]]?.type === 'blob' ? readBlob(repo, before[pth]).content : '',
          after[pth] && repo.objects[after[pth]]?.type === 'blob' ? readBlob(repo, after[pth]).content : ''));
      out.line(...renderStat(diffs));
      return;
    }
    if (sub === 'clear') { repo.stash = []; return; }

    throw E.shell(`error: unknown subcommand: ${sub}`);
  },
};

register(restore, reset, revert, reflog, stash, clean);
