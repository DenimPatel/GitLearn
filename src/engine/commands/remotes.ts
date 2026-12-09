import { register, requireRepo, type CommandSpec } from '../registry';
import { E } from '../errors';
import {
  HEAD, branchRef, currentBranchName, currentBranchRef, headOid, headsPrefix,
  remoteRef, resolveRefToOid, resolveSymbolic, setHeadDetached, shortenRef, tagRef, updateRef, walkHistory,
} from '../refs';
import { short, writeObject } from '../objects';
import { commitRange, isValidShortRefName } from '../revparse';
import { isAncestor, mergeBase } from '../merge/mergeBase';
import { mergeTrees } from '../merge/mergeTrees';
import { checkoutTree } from '../worktree';
import { writeFlatTree } from '../trees';
import { indexFromFlat } from '../gitIndex';
import { emptyRepo, initRepo } from '../world';
import { signature } from '../clock';
import { runRebase, stepsFrom } from '../sequencer';
import { applyMergeResult, reportMerge } from './merging';
import { flatTreeOfCommit } from '../trees';
import type { Oid, Repository, World } from '../types';

const DEFAULT_URL = 'https://github.com/you/project.git';

function requireOrigin(world: World): Repository {
  if (!world.origin || !world.local.remotes.origin) throw E.noRemote('origin');
  return world.origin;
}

/** IMP-171: the remote's HEAD branch cannot be deleted — a clone of it would
 *  have no branch checked out (real git: `receive.denyDeleteCurrent`). */
function assertNotRemoteHead(origin: Repository, branch: string, url: string): void {
  if (resolveSymbolic(origin, HEAD) === branchRef(branch)) throw E.remoteHeadDelete(branch, url);
}

/** Copies a commit and everything it reaches from one repository into another.
 *  This is what "pushing" and "fetching" actually move: objects, then a ref. */
/** Copies one object (and, for an annotated tag, the tag object itself plus
 *  its target history) — clone/fetch of annotated tags used to lose the tag. */
function transferAnyObject(from: Repository, to: Repository, oid: Oid): number {
  const obj = from.objects[oid];
  if (!obj) return 0;
  if (obj.type === 'tag') {
    let copied = 0;
    if (!to.objects[oid]) { to.objects[oid] = obj; copied++; }
    return copied + transferObjects(from, to, obj.object);
  }
  if (obj.type === 'commit') return transferObjects(from, to, oid);
  if (!to.objects[oid]) { to.objects[oid] = obj; return 1; }
  return 0;
}

function transferObjects(from: Repository, to: Repository, tip: Oid): number {
  let copied = 0;
  for (const oid of walkHistory(from, [tip])) {
    const commit = from.objects[oid];
    if (!to.objects[oid]) { to.objects[oid] = commit; copied++; }
    const stack: Oid[] = [(commit as { tree: Oid }).tree];
    while (stack.length) {
      const t = stack.pop()!;
      const obj = from.objects[t];
      if (!obj) continue;
      if (!to.objects[t]) { to.objects[t] = obj; copied++; }
      if (obj.type === 'tree') for (const e of obj.entries) stack.push(e.oid);
    }
  }
  return copied;
}

const remote: CommandSpec = {
  name: 'remote', summary: '"origin" is a nickname for a URL — nothing more',
  syntax: 'git remote add origin <url>',
  flags: [{ long: 'verbose', short: 'v', arg: 'none' }],
  concepts: ['remote', 'distributed'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const [sub, name, url] = args.positionals;

    if (!sub || args.flags.verbose !== undefined) {
      for (const [n, cfg] of Object.entries(repo.remotes)) {
        out.line(`${n}\t${cfg.url} (fetch)`, `${n}\t${cfg.url} (push)`);
      }
      return;
    }
    if (sub === 'add') {
      if (repo.remotes[name]) throw E.remoteExists(name);
      repo.remotes[name] = { url: url ?? DEFAULT_URL };
      // The other side is a real repository, bare like a server's copy.
      if (name === 'origin' && !world.origin) {
        world.origin = emptyRepo({ bare: true });
        initRepo(world.origin);
      }
      return;
    }
    if (sub === 'remove' || sub === 'rm') {
      if (!repo.remotes[name]) throw E.noRemote(name ?? '');
      delete repo.remotes[name];
      for (const refName of Object.keys(repo.refs)) {
        if (refName.startsWith(`refs/remotes/${name}/`)) delete repo.refs[refName];
      }
      return;
    }
    if (sub === 'rename') {
      const [oldName, newName] = [name, url];
      if (!oldName || !repo.remotes[oldName]) throw E.noRemote(oldName ?? '');
      if (!newName) throw E.shell('usage: git remote rename <old> <new>');
      if (repo.remotes[newName]) throw E.remoteExists(newName);
      repo.remotes[newName] = repo.remotes[oldName];
      delete repo.remotes[oldName];
      for (const [refName, ref] of Object.entries(repo.refs)) {
        if (refName.startsWith(`refs/remotes/${oldName}/`)) {
          repo.refs[`refs/remotes/${newName}/${refName.slice(`refs/remotes/${oldName}/`.length)}`] = ref;
          delete repo.refs[refName];
        }
      }
      for (const [branchRefKey, upstream] of Object.entries(repo.upstream)) {
        if (upstream.startsWith(`refs/remotes/${oldName}/`)) repo.upstream[branchRefKey] = `refs/remotes/${newName}/${upstream.slice(`refs/remotes/${oldName}/`.length)}`;
      }
      if (oldName === 'origin' && world.origin && !world.local.remotes.origin) world.origin = null;
      out.line(`Renamed remote '${oldName}' to '${newName}'.`);
      return;
    }
    if (sub === 'set-url') {
      if (!name || !repo.remotes[name]) throw E.noRemote(name ?? '');
      if (!url) throw E.shell('usage: git remote set-url <name> <newurl>');
      repo.remotes[name].url = url;
      return;
    }
    if (sub === 'get-url') {
      if (!name || !repo.remotes[name]) throw E.noRemote(name ?? '');
      out.line(repo.remotes[name].url);
      return;
    }
    if (sub === 'show') {
      if (!name || !repo.remotes[name]) throw E.noRemote(name ?? '');
      out.line(`* remote ${name}`, `  Fetch URL: ${repo.remotes[name].url}`, `  Push  URL: ${repo.remotes[name].url}`);
      return;
    }
    throw E.shell(`error: Unknown subcommand: ${sub}`);
  },
};

const clone: CommandSpec = {
  name: 'clone', summary: 'Copy an entire repository — history and all',
  syntax: 'git clone [--bare] [-b <branch>] <url>',
  flags: [
    { long: 'bare', arg: 'none' },
    { long: 'branch', short: 'b', arg: 'required' },
    { long: 'depth', arg: 'required' },
  ],
  concepts: ['clone', 'distributed', 'remote-tracking-ref'],
  handler: ({ world, args, out }) => {
    const url = args.positionals[0] ?? DEFAULT_URL;
    if (!world.origin) throw E.noRemote(url);
    const origin = world.origin;
    if (args.flags.depth !== undefined) {
      throw E.shell('error: --depth (shallow clone) is not modelled here — this clone always copies full history. Remove --depth to proceed.');
    }
    const bare = args.flags.bare !== undefined;
    const branchFlag = (args.flags.branch as string[] | undefined)?.[0];

    const local = emptyRepo({ bare });
    initRepo(local);
    local.remotes.origin = { url };
    out.line(`Cloning into 'project'...`);

    for (const [name, ref] of Object.entries(origin.refs)) {
      if (!name.startsWith(headsPrefix) || ref.kind !== 'direct') continue;
      transferObjects(origin, local, ref.target);
      local.refs[remoteRef('origin', shortenRef(name))] = { kind: 'direct', target: ref.target };
    }

    // IMP-032: tags come with the clone, like every other ref.
    for (const [name, ref] of Object.entries(origin.refs)) {
      if (!name.startsWith('refs/tags/')) continue;
      if (ref.kind !== 'direct') continue;
      transferAnyObject(origin, local, ref.target);
      local.refs[name] = { kind: 'direct', target: ref.target };
    }

    const originHead = resolveSymbolic(origin, HEAD);
    const defaultBranch = branchFlag ?? (originHead.startsWith(headsPrefix) ? shortenRef(originHead) : 'main');
    const tip = resolveRefToOid(origin, branchRef(defaultBranch));
    // IMP-171: `clone --branch <missing>` is fatal in real git (exit 128, no
    // repo created) — it used to fall through here and produce an empty clone.
    // A tag name is accepted instead and checked out detached, as real git does.
    let tagTip: Oid | null = null;
    if (!tip && branchFlag) {
      const tagOid = resolveRefToOid(origin, tagRef(branchFlag));
      const tagObj = tagOid ? local.objects[tagOid] : undefined;
      if (tagOid && tagObj) tagTip = tagObj.type === 'tag' ? tagObj.object : tagOid;
    }
    if (branchFlag && !tip && !tagTip) throw E.cloneBranchNotFound(branchFlag);
    const checkoutTip = tip ?? tagTip;
    if (checkoutTip) {
      if (tip) {
        local.refs[branchRef(defaultBranch)] = { kind: 'direct', target: tip };
        local.upstream[branchRef(defaultBranch)] = remoteRef('origin', defaultBranch);
        local.refs[HEAD] = { kind: 'symbolic', target: branchRef(defaultBranch) };
      } else {
        local.refs[HEAD] = { kind: 'direct', target: checkoutTip };
      }
      if (!bare) {
        const flat = flatTreeOfCommit(local, checkoutTip);
        local.index = indexFromFlat(flat);
        for (const [pth, oid] of Object.entries(flat)) {
          local.worktree.files[pth] = (local.objects[oid] as { content: string }).content;
        }
      }
      out.line(`Receiving objects: 100% (${walkHistory(local, [checkoutTip]).length} commits), done.`);
    }
    world.local = local;
    out.event({ type: 'cloned' });
  },
};

const fetch: CommandSpec = {
  name: 'fetch', summary: 'Download from the remote — and touch nothing of yours',
  syntax: 'git fetch [<remote>] [<refspec>] [--prune]',
  flags: [
    { long: 'all', arg: 'none' }, { long: 'prune', arg: 'none' },
    { long: 'tags', short: 't', arg: 'none' }, { long: 'force', short: 'f', arg: 'none' },
  ],
  concepts: ['fetch', 'fetch-vs-pull', 'remote-tracking-ref'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const remoteName = args.positionals.find((x) => repo.remotes[x]) ?? 'origin';
    if (!repo.remotes[remoteName]) throw E.noRemote(remoteName);
    const origin = requireOrigin(world);
    const url = repo.remotes[remoteName].url;
    const updated: string[] = [];
    const refspec = args.positionals.find((x) => x.includes(':'));
    const prune = args.flags.prune !== undefined;

    const fetchBranch = (branch: string, dstBranch: string | null) => {
      const remoteTip = resolveRefToOid(origin, branchRef(branch));
      if (!remoteTip) return;
      const tracking = remoteRef(remoteName, branch);
      const before = resolveRefToOid(repo, tracking);
      if (before !== remoteTip) {
        transferObjects(origin, repo, remoteTip);
        repo.refs[tracking] = { kind: 'direct', target: remoteTip };
        updated.push(`   ${before ? short(before) : '*'}..${short(remoteTip)}  ${branch} -> ${remoteName}/${branch}`);
        out.event({ type: 'ref-moved', ref: tracking, from: before, to: remoteTip });
      }
      if (dstBranch) {
        // `git fetch origin main:mine` — a refspec with an explicit destination
        // is the one fetch form that moves a local branch (fast-forward only).
        // IMP-171: never into the checked-out branch — real git refuses outright
        // (exit 128, even with -f / when up to date), because the worktree and
        // index belong to that branch. A bare repo has no worktree, so it may.
        const dstRef = branchRef(dstBranch);
        if (!repo.bare && currentBranchName(repo) === dstBranch) {
          throw E.fetchIntoCurrent(dstRef);
        }
        const current = resolveRefToOid(repo, dstRef);
        if (current !== remoteTip) {
          if (current && !isAncestor(repo, current, remoteTip) && args.flags.force === undefined) {
            throw E.shell(`fatal: refusing to fetch into '${dstBranch}' would clobber local commits (not a fast-forward). Use a different destination or -f.`);
          }
          transferObjects(origin, repo, remoteTip);
          updateRef(repo, dstRef, remoteTip, 'fetch refspec');
          if (repo.refs[HEAD]?.kind === 'symbolic' && repo.refs[HEAD].kind === 'symbolic' && (repo.refs[HEAD] as { target: string }).target === dstRef) {
            checkoutTree(repo, current, remoteTip, { force: true });
          }
          updated.push(`   ${current ? short(current) : '*'}..${short(remoteTip)}  ${branch} -> ${dstBranch}`);
        }
      }
    };

    if (refspec) {
      const [src, dst] = refspec.split(':');
      if (dst && !isValidShortRefName(dst)) throw E.invalidRefspec(refspec);
      fetchBranch(src, dst || null);
    } else {
      const onlyBranch = args.positionals.find((x) => x !== remoteName && !x.startsWith('-'));
      for (const [name, ref] of Object.entries(origin.refs)) {
        if (!name.startsWith(headsPrefix) || ref.kind !== 'direct') continue;
        const branch = shortenRef(name);
        if (onlyBranch && branch !== onlyBranch) continue;
        fetchBranch(branch, null);
      }
      if (prune) {
        const prefix = `refs/remotes/${remoteName}/`;
        for (const existing of Object.keys(repo.refs)) {
          if (!existing.startsWith(prefix)) continue;
          const branch = existing.slice(prefix.length);
          if (!resolveRefToOid(origin, branchRef(branch))) {
            delete repo.refs[existing];
            updated.push(` - [pruned] ${remoteName}/${branch}`);
          }
        }
      }
    }

    // Tags pointing into fetched history come along (annotated objects included).
    for (const [name, ref] of Object.entries(origin.refs)) {
      if (!name.startsWith('refs/tags/') || ref.kind !== 'direct') continue;
      if (repo.refs[name]) continue;
      transferAnyObject(origin, repo, ref.target);
      repo.refs[name] = { kind: 'direct', target: ref.target };
      updated.push(` * [new tag] ${shortenRef(name)}`);
    }

    if (updated.length) {
      out.line(`From ${url}`, ...updated);
      out.event({ type: 'fetched', refs: updated });
    }
  },
};

const push: CommandSpec = {
  name: 'push', summary: 'Publish your commits to the remote',
  syntax: 'git push  |  git push -u origin <branch>',
  flags: [
    { long: 'set-upstream', short: 'u', arg: 'none' },
    { long: 'force', short: 'f', arg: 'none' },
    { long: 'force-with-lease', arg: 'none' },
    { long: 'delete', short: 'd', arg: 'none' },
  ],
  concepts: ['push', 'non-fast-forward', 'remote-tracking-ref', 'upstream', 'force-push'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const origin = requireOrigin(world);
    const url = repo.remotes.origin.url;

    // Deleting a remote branch is a push in reverse, and has nothing to do with
    // your local branches — the hosting provider usually offers it after a merge.
    if (args.flags.delete !== undefined) {
      const name = args.positionals[1] ?? currentBranchName(repo);
      if (!name) throw E.noCommitsYet();
      if (!origin.refs[branchRef(name)]) throw E.branchNotFound(name);
      assertNotRemoteHead(origin, name, url);
      delete origin.refs[branchRef(name)];
      if (resolveSymbolic(origin, HEAD) === branchRef(name)) delete origin.refs[HEAD];
      delete repo.refs[remoteRef('origin', name)];
      out.line(`To ${url}`, ` - [deleted]         ${name}`);
      out.event({ type: 'ref-deleted', ref: branchRef(name) });
      return;
    }

    const rawBranch = args.positionals[1] ?? currentBranchName(repo);
    if (!rawBranch) throw E.noCommitsYet();
    // IMP-095: `git push origin :branch` deletes the remote branch (empty src).
    if (rawBranch.startsWith(':')) {
      const dst = rawBranch.slice(1);
      if (!origin.refs[branchRef(dst)]) throw E.branchNotFound(dst);
      assertNotRemoteHead(origin, dst, url);
      delete origin.refs[branchRef(dst)];
      delete repo.refs[remoteRef('origin', dst)];
      out.line(`To ${url}`, ` - [deleted]         ${dst}`);
      out.event({ type: 'ref-deleted', ref: branchRef(dst) });
      return;
    }
    // IMP-095: `git push origin src:dst` publishes src under a different name.
    const [srcBranch, dstBranch] = rawBranch.includes(':') ? rawBranch.split(':') : [rawBranch, rawBranch];
    const branch = srcBranch;
    const remoteBranch = dstBranch || srcBranch;
    if (rawBranch.includes(':') && !isValidShortRefName(remoteBranch)) throw E.invalidRefspec(rawBranch);

    const localRef = branchRef(branch);
    const localTip = resolveRefToOid(repo, localRef);
    if (!localTip) {
      // IMP-052b: `git push origin <tag>` publishes the tag ref itself.
      const tagName = `refs/tags/${branch}`;
      const tagRefObj = repo.refs[tagName];
      if (tagRefObj?.kind === 'direct') {
        const tagOid = tagRefObj.target;
        const tagObj = repo.objects[tagOid];
        const commitTip = tagObj?.type === 'tag' ? tagObj.object : tagOid;
        transferObjects(repo, origin, commitTip);
        if (!origin.objects[tagOid] && tagObj) origin.objects[tagOid] = tagObj;
        origin.refs[tagName] = { kind: 'direct', target: tagOid };
        out.line(`To ${url}`, ` * [new tag]         ${branch} -> ${branch}`);
        out.event({ type: 'pushed', ref: tagName, forced: false });
        return;
      }
      throw E.branchNotFound(branch);
    }

    if (!args.positionals.length && !repo.upstream[localRef] && args.flags['set-upstream'] === undefined) {
      throw E.noUpstream(branch);
    }

    const remoteRefName = branchRef(remoteBranch);
    const remoteTip = resolveRefToOid(origin, remoteRefName);
    const force = args.flags.force !== undefined;
    const lease = args.flags['force-with-lease'] !== undefined;
    // Reject unless we're strictly ahead: the remote has work we don't have.
    const needsForce = !!remoteTip && !isAncestor(repo, remoteTip, localTip);

    // --force-with-lease is the safe force: it only overwrites if the remote is
    // exactly where *you* last saw it. If a teammate moved it since your last
    // fetch, your cached refs/remotes/origin/<branch> is stale and the push is
    // refused — which is the whole point, because --force would have destroyed
    // their commit.
    if (lease && needsForce) {
      const tracking = resolveRefToOid(repo, remoteRef('origin', branch));
      if (tracking !== remoteTip) throw E.staleInfo(branch, url);
    }

    if (needsForce && !force && !lease) {
      throw E.nonFastForward(branch, url);
    }

    transferObjects(repo, origin, localTip);
    origin.refs[remoteRefName] = { kind: 'direct', target: localTip };
    if (!origin.refs[HEAD]) origin.refs[HEAD] = { kind: 'symbolic', target: localRef };
    repo.refs[remoteRef('origin', remoteBranch)] = { kind: 'direct', target: localTip };
    if (args.flags['set-upstream'] !== undefined && remoteBranch === branch) repo.upstream[localRef] = remoteRef('origin', branch);

    const count = walkHistory(repo, [localTip]).length;
    out.line(
      `Enumerating objects: ${count}, done.`,
      `To ${url}`,
      remoteTip
        ? `   ${short(remoteTip)}..${short(localTip)}  ${branch} -> ${remoteBranch}`
        : ` * [new branch]      ${branch} -> ${remoteBranch}`,
    );
    if (args.flags['set-upstream'] !== undefined) {
      out.line(`branch '${branch}' set up to track 'origin/${branch}'.`);
    }
    out.event({ type: 'pushed', ref: localRef, forced: needsForce && (force || lease) });
  },
};

const pull: CommandSpec = {
  name: 'pull', summary: 'fetch + merge (or + rebase) in one step',
  syntax: 'git pull  |  git pull --rebase',
  flags: [
    { long: 'rebase', short: 'r', arg: 'none' },
    { long: 'no-rebase', arg: 'none' },
    { long: 'ff-only', arg: 'none' },
  ],
  concepts: ['pull', 'fetch-vs-pull', 'merge', 'rebase'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const origin = requireOrigin(world);
    const branch = args.positionals[1] ?? currentBranchName(repo);
    if (!branch) throw E.noCommitsYet();

    // pull is literally fetch, then integrate. Do the fetch part first.
    const remoteTip = resolveRefToOid(origin, branchRef(branch));
    if (!remoteTip) throw E.branchNotFound(branch);
    transferObjects(origin, repo, remoteTip);
    const tracking = remoteRef('origin', branch);
    const beforeTracking = resolveRefToOid(repo, tracking);
    repo.refs[tracking] = { kind: 'direct', target: remoteTip };
    if (beforeTracking !== remoteTip) out.line(`From ${repo.remotes.origin.url}`);

    const localTip = headOid(repo);
    if (!localTip) {
      updateRef(repo, HEAD, remoteTip, `pull: initial`);
      checkoutTree(repo, null, remoteTip, { force: true });
      return;
    }
    if (localTip === remoteTip || isAncestor(repo, remoteTip, localTip)) {
      out.line('Already up to date.');
      return;
    }

    if (isAncestor(repo, localTip, remoteTip)) {
      out.line(`Updating ${short(localTip)}..${short(remoteTip)}`, 'Fast-forward');
      checkoutTree(repo, localTip, remoteTip, { force: true });
      updateRef(repo, HEAD, remoteTip, 'pull: Fast-forward');
      out.event({ type: 'merged', strategy: 'fast-forward', from: `origin/${branch}` });
      return;
    }

    // Diverged. This is where the old engine silently threw local work away.
    if (args.flags['ff-only'] !== undefined) throw E.ffOnlyImpossible();

    if (args.flags.rebase !== undefined) {
      // Replay our local commits on top of theirs, reusing the rebase sequencer
      // so `pull --rebase` and `rebase` can never disagree.
      const base = mergeBase(repo, localTip, remoteTip);
      const picks = commitRange(repo, base, localTip);
      repo.operation = {
        kind: 'rebase', onto: remoteTip, origHead: localTip,
        origBranch: currentBranchRef(repo), todo: stepsFrom(repo, picks), done: [], current: null,
      };
      setHeadDetached(repo, remoteTip, `pull --rebase: checkout origin/${branch}`);
      checkoutTree(repo, localTip, remoteTip, { force: true });
      out.event({ type: 'rebase-started', count: picks.length });
      runRebase(repo, out as never);
      return;
    }

    const base = mergeBase(repo, localTip, remoteTip);
    const result = mergeTrees(repo, base, localTip, remoteTip, 'HEAD', `origin/${branch}`);
    applyMergeResult(repo, result);
    const message = `Merge branch '${branch}' of ${repo.remotes.origin.url}`;
    if (reportMerge(result, out as never)) {
      repo.operation = { kind: 'merge', theirs: remoteTip, theirsLabel: `origin/${branch}`, base, message };
      out.line('Automatic merge failed; fix conflicts and then commit the result.');
      out.exit(1);
      return;
    }
    const tree = writeFlatTree(repo, result.merged);
    const who = signature(repo); // IMP-203: one tick for author and committer.
    const oid = writeObject(repo, {
      type: 'commit', tree, parents: [localTip, remoteTip],
      author: who, committer: who, message,
    });
    updateRef(repo, HEAD, oid, `pull: Merge made by the 'ort' strategy.`);
    out.line(`Merge made by the 'ort' strategy.`);
    out.event({ type: 'commit-created', oid, parents: [localTip, remoteTip] });
  },
};

register(remote, clone, fetch, push, pull);
export { transferObjects, requireOrigin };
