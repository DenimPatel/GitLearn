import { register, requireRepo, type CommandSpec } from '../registry';
import { E } from '../errors';
import { HEAD, currentBranchName, headOid, resolveSymbolic, updateRef } from '../refs';
import { readBlob, short, writeObject } from '../objects';
import { revParse, resolveRefName } from '../revparse';
import { isAncestor, mergeBase } from '../merge/mergeBase';
import { mergeTrees, type TreeMergeResult } from '../merge/mergeTrees';
import { checkoutTree, hardResetTo, writeFile } from '../worktree';
import { indexFromFlat, indexSet, indexSetStage } from '../gitIndex';
import { flatTreeOfCommit, writeFlatTree, writeTreeFromIndex, type FlatTree } from '../trees';
import { hasUnmerged } from '../gitIndex';
import { signature } from '../clock';
import { requireHead } from './branching';
import type { Repository } from '../types';

/**
 * Writes a merge result into the index and working tree.
 * Conflicted paths get stages 1/2/3 and no stage 0 — which is precisely why
 * `git commit` refuses until `git add` collapses them back to stage 0.
 */
export function applyMergeResult(repo: Repository, result: TreeMergeResult): void {
  // IMP-021: a merge that deletes a path must delete the file. Previously the
  // merged tree was written but removed paths stayed in the working tree as
  // ghosts that status then reported as untracked.
  const conflictPaths = new Set(result.conflicts.map((c) => c.path));
  const previouslyTracked = new Set(repo.index.entries.map((e) => e.path));
  for (const p of previouslyTracked) {
    if (!(p in result.merged) && !conflictPaths.has(p)) delete repo.worktree.files[p];
  }
  repo.index = indexFromFlat(result.merged);
  for (const [path, oid] of Object.entries(result.merged)) {
    writeFile(repo, path, readBlob(repo, oid).content);
  }
  for (const c of result.conflicts) {
    writeFile(repo, c.path, c.content);
    repo.index.entries = repo.index.entries.filter((e) => e.path !== c.path);
    if (c.base) indexSetStage(repo.index, c.path, c.base, 1);
    if (c.ours) indexSetStage(repo.index, c.path, c.ours, 2);
    if (c.theirs) indexSetStage(repo.index, c.path, c.theirs, 3);
  }
}

/** IMP-081: a squash overlays the incoming change on the CURRENT index,
 *  preserving staged work that has nothing to do with the squash. The old
 *  code replaced the whole index with the merged tree, silently discarding
 *  whatever the learner had already staged. */
function applySquashResult(repo: Repository, result: import('../merge/mergeTrees').TreeMergeResult): void {
  // The merge was computed against HEAD's tree — changes relative to THAT
  // tree are what get overlaid on the current index. (Using the index as
  // "ours" here would treat previously staged files as deletions.)
  applyOverlayResult(repo, result, flatTreeOfCommit(repo, headOid(repo)));
}

/**
 * IMP-166: overlays only the paths a merge changed relative to `baseline`
 * onto the current index and working tree, leaving everything else staged
 * or unstaged exactly as it was. `cherry-pick -n` passes the pre-pick index
 * as the baseline (its merge was computed against that index), so picks
 * compose cumulatively and untouched staged/unstaged work survives.
 */
export function applyOverlayResult(
  repo: Repository,
  result: import('../merge/mergeTrees').TreeMergeResult,
  baseline: FlatTree,
): void {
  const conflictPaths = new Set(result.conflicts.map((c) => c.path));
  const touched = new Set<string>();
  for (const p of new Set([...Object.keys(baseline), ...Object.keys(result.merged)])) {
    if (baseline[p] !== result.merged[p]) touched.add(p);
  }
  for (const p of conflictPaths) touched.add(p);

  for (const p of touched) {
    if (conflictPaths.has(p)) continue;
    if (p in result.merged) {
      writeFile(repo, p, readBlob(repo, result.merged[p]).content);
      repo.index.entries = repo.index.entries.filter((e) => e.path !== p);
      indexSet(repo.index, p, result.merged[p]);
    } else {
      delete repo.worktree.files[p];
      repo.index.entries = repo.index.entries.filter((e) => e.path !== p);
    }
  }
  for (const c of result.conflicts) {
    writeFile(repo, c.path, c.content);
    repo.index.entries = repo.index.entries.filter((e) => e.path !== c.path);
    if (c.base) indexSetStage(repo.index, c.path, c.base, 1);
    if (c.ours) indexSetStage(repo.index, c.path, c.ours, 2);
    if (c.theirs) indexSetStage(repo.index, c.path, c.theirs, 3);
  }
}

export function reportMerge(
  result: TreeMergeResult,
  out: { line: (...s: string[]) => void; event: (e: never) => void },
): boolean {
  for (const p of result.autoMerged) out.line(`Auto-merging ${p}`);
  for (const c of result.conflicts) {
    out.line(`CONFLICT (${c.kind}): Merge conflict in ${c.path}`);
  }
  if (result.conflicts.length) {
    (out.event as (e: unknown) => void)({ type: 'conflict', paths: result.conflicts.map((c) => c.path) });
    return true;
  }
  return false;
}

const merge: CommandSpec = {
  name: 'merge', summary: 'Join another branch’s history into this one',
  syntax: 'git merge <branch>',
  flags: [
    { long: 'no-ff', arg: 'none' },
    { long: 'ff-only', arg: 'none' },
    { long: 'abort', arg: 'none' },
    { long: 'continue', arg: 'none' },
    { long: 'message', short: 'm', arg: 'required' },
    { long: 'squash', arg: 'none' },
    { long: 'strategy-option', short: 'X', arg: 'required' },
  ],
  concepts: ['merge', 'merge-base', 'fast-forward', 'three-way-merge', 'conflict-resolution'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);

    if (args.flags.abort !== undefined) {
      if (repo.operation.kind !== 'merge') throw E.noMergeInProgress();
      repo.operation = { kind: 'none' };
      hardResetTo(repo, headOid(repo));
      return;
    }
    if (args.flags.continue !== undefined) {
      // IMP-026: `git merge --continue` concludes a resolved merge.
      if (repo.operation.kind !== 'merge') throw E.noMergeInProgress();
      if (hasUnmerged(repo.index)) throw E.unmergedFiles();
      const op = repo.operation;
      const headNow = requireHead(repo);
      const tree = writeTreeFromIndex(repo);
      const who = signature(repo); // IMP-203: one tick for author and committer.
      const oid = writeObject(repo, {
        type: 'commit', tree, parents: [headNow, op.theirs],
        author: who, committer: who, message: op.message,
      });
      updateRef(repo, HEAD, oid, 'merge (continue)');
      repo.operation = { kind: 'none' };
      out.line(`Merge made by the 'ort' strategy.`);
      out.event({ type: 'commit-created', oid, parents: [headNow, op.theirs] });
      return;
    }
    if (repo.operation.kind === 'merge') throw E.mergeInProgress('merge');

    const name = args.positionals[0];
    if (!name) throw E.notSomethingWeCanMerge('');
    if (!resolveRefName(repo, name) && !/^[0-9a-f]{4,40}$/.test(name)) {
      throw E.notSomethingWeCanMerge(name);
    }
    const theirs = revParse(repo, name);
    const ours = requireHead(repo);

    if (isAncestor(repo, theirs, ours)) { out.line('Already up to date.'); return; }

    const squash = args.flags.squash !== undefined;

    // Fast-forward: our branch has no commits of its own, so the label just slides.
    // A squash merge never fast-forwards: its whole point is to stop short of a
    // commit and leave the combined change staged. So the squash check comes first.
    if (!squash && isAncestor(repo, ours, theirs) && args.flags['no-ff'] === undefined) {
      out.line(`Updating ${short(ours)}..${short(theirs)}`, 'Fast-forward');
      checkoutTree(repo, ours, theirs, { force: true });
      updateRef(repo, HEAD, theirs, `merge ${name}: Fast-forward`);
      out.event({ type: 'merged', strategy: 'fast-forward', from: name });
      out.event({ type: 'ref-moved', ref: resolveSymbolic(repo, HEAD), from: ours, to: theirs });
      return;
    }
    if (args.flags['ff-only'] !== undefined) {
      throw E.ffOnlyImpossible();
    }

    // IMP-078: extra heads used to be silently ignored (eaten as flags).
    // Real git's octopus merge needs every head to merge cleanly at once;
    // refuse honestly and teach the sequential equivalent.
    if (args.positionals.length > 1) {
      throw E.shell(`error: octopus merges of ${args.positionals.length} heads are not supported here. Merge them one at a time: ${args.positionals.map((x) => `git merge ${x}`).join(' && ')}`);
    }
    const strategyOption = (args.flags['strategy-option'] as string[] | undefined)?.[0];
    if (strategyOption && strategyOption !== 'ours' && strategyOption !== 'theirs') {
      throw E.shell(`error: unknown merge conflict strategy option: ${strategyOption} (try ours or theirs)`);
    }

    const base = mergeBase(repo, ours, theirs);
    const oursLabel = 'HEAD';
    const message = (args.flags.message as string[] | undefined)?.[0]
      ?? `Merge branch '${name}' into ${currentBranchName(repo) ?? 'HEAD'}`;
    let result = mergeTrees(repo, base, ours, theirs, oursLabel, name);
    if (strategyOption && result.conflicts.length) {
      // IMP-079: -X ours/theirs auto-resolves every conflict to that side.
      const merged = { ...result.merged };
      for (const c of result.conflicts) {
        const side = strategyOption === 'ours' ? c.ours : c.theirs;
        if (side) merged[c.path] = side;
        else delete merged[c.path];
      }
      result = { merged, conflicts: [], autoMerged: result.autoMerged };
      out.line(`strategy-option: resolving all conflicts with '${strategyOption}'`);
    }
    if (squash) {
      applySquashResult(repo, result);
    } else {
      applyMergeResult(repo, result);
    }

    if (reportMerge(result, out as never)) {
      if (squash) {
        // A conflicted squash leaves the unmerged index but records no merge in
        // progress — there is no MERGE_HEAD to abort, exactly as in real git.
        out.line('Automatic merge failed; fix conflicts and then commit the result.');
        out.exit(1);
        return;
      }
      repo.operation = { kind: 'merge', theirs, theirsLabel: name, base, message };
      out.line('Automatic merge failed; fix conflicts and then commit the result.');
      out.exit(1);
      return;
    }

    if (squash) {
      out.line(
        'Squash commit -- not updating HEAD',
        'Automatic merge went well; stopped before committing as requested',
      );
      return;
    }

    const tree = writeFlatTree(repo, result.merged);
    const who = signature(repo); // IMP-203: one tick for author and committer.
    const oid = writeObject(repo, {
      type: 'commit', tree, parents: [ours, theirs],
      author: who, committer: who, message,
    });
    updateRef(repo, HEAD, oid, `merge ${name}`);
    out.line(`Merge made by the 'ort' strategy.`);
    out.event({ type: 'merged', strategy: 'three-way', from: name });
    out.event({ type: 'commit-created', oid, parents: [ours, theirs] });
  },
};

register(merge);
