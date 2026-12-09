import { register, requireRepo, type CommandSpec } from '../registry';
import { E } from '../errors';
import {
  HEAD, currentBranchRef, headOid, setHeadDetached, updateRef, shortenRef,
} from '../refs';
import { firstLine, readCommit, short, writeObject } from '../objects';
import { commitRange, revParse } from '../revparse';
import { isAncestor, mergeBase } from '../merge/mergeBase';
import { applyCommit, applyCommitMainline, applyCommitOntoIndex } from '../merge/apply';
import { walkHistory } from '../refs';
import { writeFlatTree, writeTreeFromIndex } from '../trees';
import { hasUnmerged, indexFlat } from '../gitIndex';
import { signature } from '../clock';
import { checkoutTree, hardResetTo } from '../worktree';
import { abortRebase, runRebase, stepsFrom } from '../sequencer';
import { applyMergeResult, applyOverlayResult, reportMerge } from './merging';
import { requireHead } from './branching';
import type { Oid, RebaseStep } from '../types';

const rebase: CommandSpec = {
  name: 'rebase', summary: 'Replay your commits onto a new base — new commits, new hashes',
  syntax: 'git rebase <branch>',
  flags: [
    { long: 'continue', arg: 'none' },
    { long: 'abort', arg: 'none' },
    { long: 'skip', arg: 'none' },
    { long: 'interactive', short: 'i', arg: 'none' },
    { long: 'autosquash', arg: 'none' },
    { long: 'onto', arg: 'required' },
    { long: 'root', arg: 'none' },
  ],
  concepts: ['rebase', 'rebase-rewrites-history', 'linear-history', 'conflict-resolution'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);

    if (args.flags.abort !== undefined) { abortRebase(repo, out as never); return; }

    if (args.flags.continue !== undefined) {
      if (repo.operation.kind !== 'rebase') throw E.noRebaseInProgress();
      if (hasUnmerged(repo.index)) throw E.unmergedFiles();
      const op = repo.operation;
      if (op.current) {
        // Commit the resolution, then let the loop carry on with the rest.
        // IMP-099: a squashing/fixup step must fold into the previous commit
        // here too — the old code committed it separately, silently
        // unfolding the squash after any conflict.
        const original = readCommit(repo, op.current.oid);
        const onto = headOid(repo)!;
        const tree = writeTreeFromIndex(repo);
        const act = op.current.action;
        if ((act === 'squash' || act === 'fixup') && op.done.length) {
          const prev = readCommit(repo, onto);
          const oid = writeObject(repo, {
            type: 'commit', tree, parents: prev.parents,
            author: prev.author, committer: signature(repo),
            message: act === 'fixup' ? prev.message : `${prev.message}\n\n${original.message}`,
          });
          updateRef(repo, HEAD, oid, `rebase (continue squash): ${firstLine(original.message)}`);
          op.done[op.done.length - 1] = oid;
          op.current = null;
          out.event({ type: 'commit-created', oid, parents: prev.parents });
        } else {
          const oid = writeObject(repo, {
            type: 'commit', tree, parents: [onto],
            author: original.author, committer: signature(repo), message: original.message,
          });
          updateRef(repo, HEAD, oid, `rebase (continue): ${firstLine(original.message)}`);
          op.done.push(oid);
          op.current = null;
          out.event({ type: 'commit-created', oid, parents: [onto] });
        }
      }
      runRebase(repo, out as never);
      return;
    }

    if (args.flags.skip !== undefined) {
      if (repo.operation.kind !== 'rebase') throw E.noRebaseInProgress();
      repo.operation.current = null;
      runRebase(repo, out as never);
      return;
    }

    if (repo.operation.kind === 'rebase') throw E.rebaseInProgress();

    const head = requireHead(repo);
    const ontoFlag = (args.flags.onto as string[] | undefined)?.[0];
    const rootFlag = args.flags.root !== undefined;
    // IMP-083: real syntax is `git rebase --onto <newbase> <upstream> [<branch>]`:
    // replay <upstream>..<branch> (default: current branch) onto <newbase>.
    let upstreamName = args.positionals[0] ?? '';
    let branchTip = head;
    let branchRefArg: string | null = currentBranchRef(repo);
    if (ontoFlag && args.positionals[1]) {
      branchTip = revParse(repo, args.positionals[1]);
      branchRefArg = repo.refs[`refs/heads/${args.positionals[1]}`] ? `refs/heads/${args.positionals[1]}` : currentBranchRef(repo);
    }
    if (rootFlag && !ontoFlag) {
      throw E.shell('fatal: --root needs an explicit new base here: run `git rebase --root --onto <newbase>`');
    }
    if (!rootFlag && !upstreamName) throw E.unknownRevision('');
    const upstream = rootFlag ? branchTip : revParse(repo, upstreamName);
    const onto = ontoFlag ? revParse(repo, ontoFlag) : upstream;

    if (!rootFlag && isAncestor(repo, branchTip, onto)) {
      // Nothing of ours to replay; git fast-forwards instead.
      updateRef(repo, HEAD, onto, `rebase: fast-forward to ${upstreamName}`);
      checkoutTree(repo, branchTip, onto, { force: true });
      out.line(`Successfully rebased and updated ${shortenRef(currentBranchRef(repo) ?? HEAD)}.`);
      return;
    }
    // An interactive or autosquash rebase rewrites the todo list even when the
    // branch is already based on `onto`, so it must not short-circuit here.
    const interactive = args.flags.interactive !== undefined || args.flags.autosquash !== undefined;
    if (!ontoFlag && !rootFlag && isAncestor(repo, onto, branchTip) && !interactive) {
      out.line('Current branch is up to date.');
      return;
    }

    // IMP-082: --root replays from the very first commit of the branch.
    const base = rootFlag ? null : mergeBase(repo, branchTip, upstream);
    const picks = rootFlag
      ? [...walkHistory(repo, [branchTip])].reverse().filter((c) => c !== onto)
      : commitRange(repo, base, branchTip).filter((c) => c !== onto);
    let todo: RebaseStep[] = stepsFrom(repo, picks);
    if (args.flags.autosquash !== undefined) todo = autosquashSteps(todo);

    repo.operation = {
      kind: 'rebase', onto, origHead: branchTip, origBranch: branchRefArg,
      todo, done: [], current: null,
    };
    setHeadDetached(repo, onto, `rebase: checkout ${ontoFlag ?? upstreamName}`);
    out.event({ type: 'rebase-started', count: todo.length });
    runRebase(repo, out as never);
  },
};

const cherryPick: CommandSpec = {
  name: 'cherry-pick', summary: 'Copy one commit’s change onto the current branch',
  syntax: 'git cherry-pick <commit>',
  flags: [
    { long: 'continue', arg: 'none' }, { long: 'abort', arg: 'none' },
    { long: 'mainline', short: 'm', arg: 'required' }, { long: 'no-commit', short: 'n', arg: 'none' },
  ],
  concepts: ['cherry-pick', 'rebase-rewrites-history'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);

    if (args.flags.abort !== undefined) {
      if (repo.operation.kind !== 'cherry-pick') throw E.noMergeInProgress();
      repo.operation = { kind: 'none' };
      // IMP-025: aborting restores HEAD's tree, discarding conflict markers.
      hardResetTo(repo, headOid(repo));
      return;
    }
    if (args.flags.continue !== undefined) {
      if (repo.operation.kind !== 'cherry-pick') throw E.noMergeInProgress();
      if (hasUnmerged(repo.index)) throw E.unmergedFiles();
    }

    const mainlineRaw = (args.flags.mainline as string[] | undefined)?.[0];
    // IMP-166: `-n` stages the pick and creates no commit. A conflicted `-n`
    // pick remembers that in the sequencer state, so a plain `--continue`
    // (after resolving and staging by hand) resumes staging the remaining
    // picks instead of suddenly committing them.
    const storedNoCommit = repo.operation.kind === 'cherry-pick' && repo.operation.noCommit === true;
    const noCommit = args.flags['no-commit'] !== undefined
      || (args.flags.continue !== undefined && storedNoCommit);
    const continuing = args.flags.continue !== undefined;
    // IMP-178: a conflicted `-m` pick remembers its mainline for `--continue`.
    const storedMainline = repo.operation.kind === 'cherry-pick' ? repo.operation.mainline : undefined;
    const mainlineNum: number | null = mainlineRaw !== undefined ? parseInt(mainlineRaw, 10) : storedMainline ?? null;
    const pending: Oid[] = continuing
      ? (repo.operation.kind === 'cherry-pick' ? [repo.operation.picking, ...repo.operation.remaining] : [])
      : args.positionals.flatMap((p) => {
          // IMP-097: `git cherry-pick A..B` replays the whole range, oldest first.
          const range = p.match(/^(.+)\.\.(.+)$/);
          if (range && !p.includes('...')) return commitRange(repo, revParse(repo, range[1]), revParse(repo, range[2]));
          return [revParse(repo, p)];
        });
    if (!pending.length) throw E.unknownRevision(args.positionals[0] ?? '');

    // IMP-178: validate the queue up front — a merge without `-m` refuses (128)
    // applying nothing; `--continue` entry 0 is already applied, so exempt.
    for (let i = 0; i < pending.length; i++) {
      if (continuing && i === 0) continue;
      if (readCommit(repo, pending[i]).parents.length > 1 && mainlineNum === null) {
        throw E.mergeNoMainline(pending[i], 'cherry-pick');
      }
    }
    for (let i = 0; i < pending.length; i++) {
      const pick = pending[i];
      const onto = requireHead(repo);
      const original = readCommit(repo, pick);

      if (continuing && i === 0) {
        // IMP-166: a resolved `-n` pick is already staged; record nothing and
        // let any remaining picks stage too. The loop's end clears the
        // sequencer state, exactly as a clean `-n` pick leaves it clean.
        if (noCommit) continue;
        // The conflict was resolved by hand; just record it.
        const tree = writeTreeFromIndex(repo);
        const oid = writeObject(repo, {
          type: 'commit', tree, parents: [onto],
          author: original.author, committer: signature(repo), message: original.message,
        });
        updateRef(repo, HEAD, oid, `cherry-pick: ${firstLine(original.message)}`);
        repo.operation = { kind: 'none' };
        out.line(`[${shortenRef(currentBranchRef(repo) ?? HEAD)} ${short(oid)}] ${firstLine(original.message)}`);
        out.event({ type: 'commit-created', oid, parents: [onto] });
        continue;
      }

      if (noCommit) {
        // Stage only: merge against the current index (earlier `-n` picks
        // and anything staged beforehand are part of "ours") and overlay the
        // change onto index + working tree. HEAD never moves, no commit is
        // created, and a clean finish leaves the sequencer state clean.
        const baseline = indexFlat(repo.index);
        const staged = applyCommitOntoIndex(
          repo, pick, mainlineNum, 'HEAD', firstLine(original.message),
        );
        applyOverlayResult(repo, staged, baseline);
        if (reportMerge(staged, out as never)) {
          repo.operation = { kind: 'cherry-pick', picking: pick, remaining: pending.slice(i + 1), noCommit: true, ...(mainlineNum !== null ? { mainline: mainlineNum } : {}) };
          out.line(
            `error: could not apply ${short(pick)}... ${firstLine(original.message)}`,
            'hint: After resolving the conflicts, mark them with',
            'hint: "git add/rm <pathspec>", then run "git cherry-pick --continue".',
          );
          out.exit(1);
          return;
        }
        continue;
      }

      const result = mainlineNum !== null
        ? applyCommitMainline(repo, onto, pick, mainlineNum, 'HEAD', firstLine(original.message))
        : applyCommit(repo, onto, pick, 'HEAD', firstLine(original.message));
      applyMergeResult(repo, result);
      if (reportMerge(result, out as never)) {
        repo.operation = { kind: 'cherry-pick', picking: pick, remaining: pending.slice(i + 1), ...(mainlineNum !== null ? { mainline: mainlineNum } : {}) };
        out.line(
          `error: could not apply ${short(pick)}... ${firstLine(original.message)}`,
          'hint: After resolving the conflicts, mark them with',
          'hint: "git add/rm <pathspec>", then run "git cherry-pick --continue".',
        );
        out.exit(1);
        return;
      }

      const tree = writeFlatTree(repo, result.merged);
      // Same change, same author, different parent — therefore a different id.
      const oid = writeObject(repo, {
        type: 'commit', tree, parents: [onto],
        author: original.author, committer: signature(repo), message: original.message,
      });
      updateRef(repo, HEAD, oid, `cherry-pick: ${firstLine(original.message)}`);
      out.line(`[${shortenRef(currentBranchRef(repo) ?? HEAD)} ${short(oid)}] ${firstLine(original.message)}`);
      out.event({ type: 'commit-created', oid, parents: [onto] });
    }
    repo.operation = { kind: 'none' };
  },
};

/**
 * Git's autosquash: a commit whose subject is `fixup! <subject>` (or
 * `squash! <subject>`) is moved to sit directly after the commit it names, and
 * its action changes so the rebase folds it in. `fixup` discards the message;
 * `squash` keeps it.
 */
export function autosquashSteps(steps: RebaseStep[]): RebaseStep[] {
  const isFixup = (s: RebaseStep) => /^(fixup|squash)! /.test(s.label);
  const fixups = steps.filter(isFixup);
  if (!fixups.length) return steps;

  const out: RebaseStep[] = [];
  const used = new Set<RebaseStep>();
  for (const base of steps.filter((s) => !isFixup(s))) {
    out.push(base);
    for (const f of fixups) {
      const m = f.label.match(/^(fixup|squash)! (.+)$/);
      if (m && m[2] === base.label) {
        out.push({ ...f, action: m[1] === 'squash' ? 'squash' : 'fixup' });
        used.add(f);
      }
    }
  }
  // A fixup whose target is not in the range is left where it was, as git does.
  for (const f of fixups) if (!used.has(f)) out.push(f);
  return out;
}

register(rebase, cherryPick);
