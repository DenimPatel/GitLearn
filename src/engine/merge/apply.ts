import { readCommit } from '../objects';
import { flatTreeOfCommit } from '../trees';
import { indexFlat } from '../gitIndex';
import { mergeFlatTrees, mergeTrees, type TreeMergeResult } from './mergeTrees';
import type { Oid, Repository } from '../types';

/**
 * The single primitive behind cherry-pick, revert and rebase: replay the change
 * a commit introduced on top of a different commit, as a three-way merge whose
 * base is the picked commit's own parent.
 */
export function applyCommit(
  repo: Repository, onto: Oid, pick: Oid, ontoLabel: string, pickLabel: string,
): TreeMergeResult {
  const parent = readCommit(repo, pick).parents[0] ?? null;
  return mergeTrees(repo, parent, onto, pick, ontoLabel, pickLabel);
}

/** IMP-097: cherry-pick/revert of a merge commit needs `-m <n>`: use the
 *  n-th parent as the diff base (git's mainline option). */
export function applyCommitMainline(
  repo: Repository, onto: Oid, pick: Oid, mainline: number, ontoLabel: string, pickLabel: string,
): TreeMergeResult {
  const parents = readCommit(repo, pick).parents;
  const parent = parents[mainline - 1] ?? null;
  if (!parent && parents.length) throw new Error(`mainline parent ${mainline} does not exist`);
  return mergeTrees(repo, parent, onto, pick, ontoLabel, pickLabel);
}

/**
 * IMP-166: like `applyCommit`, but "ours" is the current index rather than a
 * commit. Used by `cherry-pick -n`, which stages each pick without moving
 * HEAD: the next pick must merge against what is already staged (earlier
 * picks plus any work staged beforehand), or a range of picks would lose or
 * spuriously conflict on all but the last one. `mainline` is null for the
 * first-parent default, otherwise the 1-based `-m <n>` parent.
 */
export function applyCommitOntoIndex(
  repo: Repository, pick: Oid, mainline: number | null, ontoLabel: string, pickLabel: string,
): TreeMergeResult {
  const parents = readCommit(repo, pick).parents;
  const parent = mainline === null ? (parents[0] ?? null) : (parents[mainline - 1] ?? null);
  if (mainline !== null && !parent && parents.length) {
    throw new Error(`mainline parent ${mainline} does not exist`);
  }
  return mergeFlatTrees(
    repo,
    flatTreeOfCommit(repo, parent),
    indexFlat(repo.index),
    flatTreeOfCommit(repo, pick),
    ontoLabel,
    pickLabel,
  );
}

/** `git revert` is the same operation with base and theirs swapped: take the
 *  commit's parent as the incoming side, so its change is undone. */
export function revertCommit(
  repo: Repository, onto: Oid, target: Oid, ontoLabel: string, targetLabel: string,
): TreeMergeResult {
  const parent = readCommit(repo, target).parents[0] ?? null;
  return mergeTreesForRevert(repo, target, onto, parent, ontoLabel, targetLabel);
}

/** IMP-178: `git revert -m <n>` of a merge undoes the change vs the n-th parent. */
export function revertCommitMainline(
  repo: Repository, onto: Oid, target: Oid, mainline: number, ontoLabel: string, targetLabel: string,
): TreeMergeResult {
  const parents = readCommit(repo, target).parents;
  const parent = parents[mainline - 1] ?? null;
  if (!parent && parents.length) throw new Error(`mainline parent ${mainline} does not exist`);
  return mergeTreesForRevert(repo, target, onto, parent, ontoLabel, targetLabel);
}

function mergeTreesForRevert(
  repo: Repository, base: Oid, ours: Oid, theirs: Oid | null, oursLabel: string, theirsLabel: string,
): TreeMergeResult {
  if (theirs === null) {
    // IMP-024: reverting a root commit removes everything it introduced.
    // (The old code merged against the root itself — a no-op that produced
    // an empty revert commit.) Files changed since the root conflict, the
    // way a modify/delete conflict does in a normal three-way merge.
    const baseFlat = flatTreeOfCommit(repo, base);
    const oursFlat = flatTreeOfCommit(repo, ours);
    const merged: Record<string, Oid> = {};
    const conflicts: TreeMergeResult['conflicts'] = [];
    for (const [path, oid] of Object.entries(oursFlat)) {
      if (baseFlat[path] === undefined) { merged[path] = oid; continue; }
      if (oursFlat[path] === baseFlat[path]) continue; // introduced by root, untouched since → removed
      conflicts.push({
        path, kind: 'modify/delete', base: baseFlat[path], ours: oid, theirs: null,
        content: '',
      });
      merged[path] = oid;
    }
    return { merged, conflicts, autoMerged: [] };
  }
  return mergeTrees(repo, base, ours, theirs, oursLabel, theirsLabel);
}
