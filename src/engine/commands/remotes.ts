import { register, requireRepo, type CommandSpec } from '../registry';
import { E } from '../errors';
import {
  HEAD, branchRef, currentBranchName, currentBranchRef, headOid, headsPrefix,
  remoteRef, resolveRefToOid, resolveSymbolic, setHeadDetached, shortenRef, tagRef, tagsPrefix, updateRef, walkHistory,
} from '../refs';
import { short, writeObject } from '../objects';
import { commitRange, isValidRefName, isValidShortRefName } from '../revparse';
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

/** IMP-290: a refspec destination is verbatim when fully qualified
 *  (`refs/heads/x`, `refs/tags/v1` — probed vs real git 2.43), else
 *  `refs/heads/<name>`; bare namespaces/malformed full refs are refused. */
function refspecDst(raw: string): string | null {
  if (raw.startsWith('refs/')) return raw.split('/').length >= 3 && isValidRefName(raw) ? raw : null;
  return isValidShortRefName(raw) ? branchRef(raw) : null;
}

/** IMP-290: a refspec source as a full ref — `HEAD`, verbatim `refs/...`,
 *  or a short name tried as branch then tag (push's existing precedence). */
function refspecSrc(repo: Repository, raw: string): string | null {
  if (raw === HEAD) return HEAD;
  if (raw.startsWith('refs/')) return repo.refs[raw] ? raw : null;
  if (repo.refs[branchRef(raw)]) return branchRef(raw);
  if (repo.refs[tagRef(raw)]) return tagRef(raw);
  return null;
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
          // IMP-173: a symref like origin/HEAD must be retargeted, not copied stale.
          const moved = ref.kind === 'symbolic' && ref.target.startsWith(`refs/remotes/${oldName}/`)
            ? { kind: 'symbolic' as const, target: `refs/remotes/${newName}/${ref.target.slice(`refs/remotes/${oldName}/`.length)}` }
            : ref;
          repo.refs[`refs/remotes/${newName}/${refName.slice(`refs/remotes/${oldName}/`.length)}`] = moved;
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
      // IMP-173: bare clones mirror every head as refs/heads/* (real git);
      // normal clones mirror them under refs/remotes/origin/*.
      local.refs[bare ? name : remoteRef('origin', shortenRef(name))] = { kind: 'direct', target: ref.target };
    }

    // IMP-032: tags come with the clone, like every other ref.
    for (const [name, ref] of Object.entries(origin.refs)) {
      if (!name.startsWith('refs/tags/')) continue;
      if (ref.kind !== 'direct') continue;
      transferAnyObject(origin, local, ref.target);
      local.refs[name] = { kind: 'direct', target: ref.target };
    }

    const originHead = resolveSymbolic(origin, HEAD);
    // IMP-173: refs/remotes/origin/HEAD symref to the remote's default
    // tracking branch — even when --branch picks another branch or a tag
    // (real git); bare clones have no remotes namespace at all.
    if (!bare && originHead.startsWith(headsPrefix)
      && local.refs[remoteRef('origin', shortenRef(originHead))]) {
      local.refs[remoteRef('origin', 'HEAD')] = { kind: 'symbolic', target: remoteRef('origin', shortenRef(originHead)) };
    }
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
    { long: 'no-tags', arg: 'none' },
  ],
  concepts: ['fetch', 'fetch-vs-pull', 'remote-tracking-ref'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    // IMP-173: --all fetches every configured remote — in the single-origin
    // model that is origin (other names have no backing repo here); real git
    // refuses a repository argument alongside --all, and exits 0 quietly
    // when no remotes are configured at all.
    const fetchAll = args.flags.all !== undefined;
    if (fetchAll && args.positionals.length) throw E.fetchAllArg();
    let remoteName = 'origin';
    if (fetchAll) {
      if (!Object.keys(repo.remotes).length) return;
      if (!repo.remotes.origin) throw E.noRemote('origin');
      out.line('Fetching origin');
    } else {
      // The first argument is a remote name (real git: `git fetch main`
      // looks up remote "main"), unless it is a bare refspec/URL ('main:mine',
      // 'https://…'), which defaults to origin. Unknown names are fatal.
      const first = args.positionals[0];
      if (first && !first.includes(':')) {
        if (!repo.remotes[first]) throw E.noRemote(first);
        remoteName = first;
      }
    }
    const origin = requireOrigin(world);
    const url = repo.remotes[remoteName].url;
    const updated: string[] = [];
    const refspec = args.positionals.find((x) => x.includes(':'));
    const prune = args.flags.prune !== undefined;
    const fetchedTips: Oid[] = []; // IMP-173: peeled src tips, for tag following

    // IMP-290: fetchBranch works in full refs (short = refs/heads/<name>);
    // tracking refs derive only from a refs/heads/ source, never raw input.
    const fetchBranch = (srcRef: string, dstRef: string | null, forcePlus = false) => {
      const remoteTip = resolveRefToOid(origin, srcRef);
      if (!remoteTip) return;
      const tipObj = origin.objects[remoteTip];
      fetchedTips.push(tipObj?.type === 'tag' ? tipObj.object : remoteTip);
      const trackRef = srcRef === HEAD ? resolveSymbolic(origin, HEAD) : srcRef;
      if (trackRef.startsWith(headsPrefix)) {
        const trackBranch = trackRef.slice(headsPrefix.length);
        // IMP-173: a bare repo's fetch refspec maps heads onto heads
        // (refs/remotes/* tracking refs exist only in a non-bare clone).
        const tracking = repo.bare ? trackRef : remoteRef(remoteName, trackBranch);
        // IMP-173: an explicit dst that IS the tracking ref must go through
        // the dst fast-forward/force check below — pre-updating it here
        // would mask a non-fast-forward, so only `+src:<tracking>` forces.
        const before = dstRef === tracking ? remoteTip : resolveRefToOid(repo, tracking);
        if (before !== remoteTip) {
          transferObjects(origin, repo, remoteTip);
          repo.refs[tracking] = { kind: 'direct', target: remoteTip };
          updated.push(`   ${before ? short(before) : '*'}..${short(remoteTip)}  ${trackBranch} -> ${shortenRef(tracking)}`);
          out.event({ type: 'ref-moved', ref: tracking, from: before, to: remoteTip });
        }
      }
      if (dstRef) {
        // `git fetch origin main:mine` moves a local ref (FF only). IMP-171:
        // never into the checked-out branch (128, even -f/up-to-date; bare
        // may) — compared on the *normalized* dst, so the full-ref form of
        // the checked-out branch refuses exactly like the short form.
        const dstBranch = dstRef.startsWith(headsPrefix) ? dstRef.slice(headsPrefix.length) : null;
        if (!repo.bare && dstBranch !== null && currentBranchName(repo) === dstBranch) {
          throw E.fetchIntoCurrent(dstRef);
        }
        const current = resolveRefToOid(repo, dstRef);
        if (current !== remoteTip) {
          // Transfer first so the FF check can walk the new tip locally
          // (a refused fetch discards the draft atomically, so this is safe).
          transferAnyObject(origin, repo, remoteTip);
          if (current && !isAncestor(repo, current, remoteTip)
            && args.flags.force === undefined && !forcePlus) {
            throw E.shell(`fatal: refusing to fetch into '${shortenRef(dstRef)}' would clobber local commits (not a fast-forward). Use a different destination or -f.`);
          }
          if (dstBranch !== null && origin.objects[remoteTip]?.type === 'tag') {
            throw E.shell(`error: cannot update ref '${dstRef}': trying to write non-commit object ${short(remoteTip)} to branch '${dstRef}'`);
          }
          updateRef(repo, dstRef, remoteTip, 'fetch refspec');
          if (!repo.bare && repo.refs[HEAD]?.kind === 'symbolic' && (repo.refs[HEAD] as { target: string }).target === dstRef) {
            checkoutTree(repo, current, remoteTip, { force: true });
          }
          updated.push(`   ${current ? short(current) : '*'}..${short(remoteTip)}  ${shortenRef(srcRef)} -> ${shortenRef(dstRef)}`);
        }
      }
    };

    if (refspec) {
      const forcePlus = refspec.startsWith('+');
      const spec = forcePlus ? refspec.slice(1) : refspec;
      const [srcRaw, dstRaw] = spec.split(':');
      if (srcRaw.endsWith('/*') && dstRaw?.endsWith('/*')) {
        // IMP-290: `+refs/heads/*:refs/heads/*` maps each remote ref onto
        // the same-named dst ref (checked-out refusal applies per-branch).
        const srcPrefix = srcRaw.slice(0, -1);
        const dstPrefix = dstRaw.slice(0, -1);
        for (const name of Object.keys(origin.refs)) {
          if (!name.startsWith(srcPrefix)) continue;
          const dstFull = refspecDst((dstPrefix.startsWith('refs/') ? dstPrefix : branchRef(dstPrefix)) + name.slice(srcPrefix.length));
          if (dstFull) fetchBranch(name, dstFull, forcePlus);
        }
      } else {
        const dstRef = dstRaw ? refspecDst(dstRaw) : null;
        if (dstRaw && !dstRef) throw E.invalidRefspec(refspec);
        const srcRef = refspecSrc(origin, srcRaw);
        if (srcRef) fetchBranch(srcRef, dstRef, forcePlus);
      }
    } else {
      let onlyBranch = args.positionals.find((x) => x !== remoteName && !x.startsWith('-'));
      if (onlyBranch?.startsWith(headsPrefix)) onlyBranch = shortenRef(onlyBranch);
      for (const [name, ref] of Object.entries(origin.refs)) {
        if (!name.startsWith(headsPrefix) || ref.kind !== 'direct') continue;
        const branch = shortenRef(name);
        if (onlyBranch && branch !== onlyBranch) continue;
        fetchBranch(name, null);
      }
      if (prune) {
        const prefix = `refs/remotes/${remoteName}/`;
        for (const existing of Object.keys(repo.refs)) {
          if (!existing.startsWith(prefix)) continue;
          const branch = existing.slice(prefix.length);
          // IMP-173: origin/HEAD symref is not a stale branch pointer.
          if (branch === 'HEAD' && repo.refs[existing].kind === 'symbolic') continue;
          if (!resolveRefToOid(origin, branchRef(branch))) {
            delete repo.refs[existing];
            updated.push(` - [pruned] ${remoteName}/${branch}`);
          }
        }
      }
    }

    // IMP-173 tag transfer: by default only tags pointing into the history
    // fetched above follow; --tags fetches every tag (refusing to clobber a
    // moved local one); --no-tags transfers none (an explicit tag refspec
    // above still fetches its tag, as in real git).
    if (args.flags['no-tags'] === undefined) {
      const allTags = args.flags.tags !== undefined;
      const reachable = allTags ? null : new Set(walkHistory(origin, fetchedTips));
      for (const [name, ref] of Object.entries(origin.refs)) {
        if (!name.startsWith('refs/tags/') || ref.kind !== 'direct') continue;
        const tagObj = origin.objects[ref.target];
        const target = tagObj?.type === 'tag' ? tagObj.object : ref.target;
        if (reachable && !reachable.has(target)) continue;
        if (repo.refs[name]) {
          if (allTags && resolveRefToOid(repo, name) !== ref.target) {
            throw E.shell(` ! [rejected]        ${shortenRef(name)} -> ${shortenRef(name)} (would clobber existing tag)`);
          }
          continue;
        }
        transferAnyObject(origin, repo, ref.target);
        repo.refs[name] = { kind: 'direct', target: ref.target };
        updated.push(` * [new tag] ${shortenRef(name)}`);
      }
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
      // IMP-290: `-d refs/heads/main` ≡ `-d main` (IMP-171 guard applies).
      const fullDst = name.startsWith('refs/') ? refspecDst(name) : null;
      if (name.startsWith('refs/') && !fullDst) throw E.invalidRefspec(name);
      const targetFull = fullDst ?? (origin.refs[branchRef(name)] ? branchRef(name) : origin.refs[tagRef(name)] ? tagRef(name) : branchRef(name));
      if (!origin.refs[targetFull]) throw E.branchNotFound(shortenRef(targetFull));
      const slot = targetFull.startsWith(headsPrefix) ? targetFull.slice(headsPrefix.length) : null;
      if (slot !== null) assertNotRemoteHead(origin, slot, url);
      delete origin.refs[targetFull];
      if (resolveSymbolic(origin, HEAD) === targetFull) delete origin.refs[HEAD];
      if (slot !== null) delete repo.refs[remoteRef('origin', slot)];
      out.line(`To ${url}`, ` - [deleted]         ${shortenRef(targetFull)}`);
      out.event({ type: 'ref-deleted', ref: targetFull });
      return;
    }

    const rawBranch = args.positionals[1] ?? currentBranchName(repo);
    if (!rawBranch) throw E.noCommitsYet();
    // IMP-095: `git push origin :branch` deletes the remote branch (empty src).
    // IMP-290: `:refs/heads/main` / `:refs/tags/v1` are the same deletion.
    if (rawBranch.startsWith(':')) {
      const dstFull = refspecDst(rawBranch.slice(1));
      if (!dstFull) throw E.invalidRefspec(rawBranch);
      if (!origin.refs[dstFull]) throw E.branchNotFound(shortenRef(dstFull));
      const slot = dstFull.startsWith(headsPrefix) ? dstFull.slice(headsPrefix.length) : null;
      if (slot !== null) assertNotRemoteHead(origin, slot, url);
      delete origin.refs[dstFull];
      if (slot !== null) delete repo.refs[remoteRef('origin', slot)];
      out.line(`To ${url}`, ` - [deleted]         ${shortenRef(dstFull)}`);
      out.event({ type: 'ref-deleted', ref: dstFull });
      return;
    }
    // IMP-095 src:dst rename, generalized (IMP-290): src/dst may be short,
    // fully qualified, or (src only) HEAD — both normalized to full refs.
    const hasColon = rawBranch.includes(':');
    const [srcRaw, dstRaw] = hasColon ? rawBranch.split(':') : [rawBranch, undefined];
    let dstRef: string | null = null;
    if (hasColon && dstRaw) {
      dstRef = refspecDst(dstRaw);
      if (!dstRef) throw E.invalidRefspec(rawBranch);
    }
    const srcFull = refspecSrc(repo, srcRaw);
    const srcOid = srcFull ? resolveRefToOid(repo, srcFull) : null;
    if (!srcFull || !srcOid) throw E.branchNotFound(srcRaw);
    // No colon / empty dst = same name as source (as before); HEAD src =
    // checked-out branch.
    dstRef ??= srcFull === HEAD ? currentBranchRef(repo) : srcFull;
    if (!dstRef) throw E.branchNotFound(srcRaw);
    const srcLabel = srcFull === HEAD ? HEAD : shortenRef(srcFull);
    const branch = srcFull.startsWith(headsPrefix) ? srcFull.slice(headsPrefix.length) : srcLabel;
    const localRef = srcFull.startsWith(headsPrefix) ? srcFull : branchRef(branch);
    const dstBranch = dstRef.startsWith(headsPrefix) ? dstRef.slice(headsPrefix.length) : null;
    const srcObj = repo.objects[srcOid];
    const localTip = srcObj?.type === 'tag' ? srcObj.object : srcOid;

    if (dstRef.startsWith(tagsPrefix)) {
      // IMP-052b generalized (IMP-290): a tag dst publishes the source oid
      // itself (tag object for annotated src, commit otherwise).
      const remoteTag = resolveRefToOid(origin, dstRef);
      transferAnyObject(repo, origin, srcOid);
      origin.refs[dstRef] = { kind: 'direct', target: srcOid };
      out.line(`To ${url}`, remoteTag
        ? `   ${short(remoteTag)}..${short(srcOid)}  ${srcLabel} -> ${shortenRef(dstRef)}`
        : ` * [new tag]         ${srcLabel} -> ${shortenRef(dstRef)}`);
      out.event({ type: 'pushed', ref: dstRef, forced: false });
      return;
    }
    if (dstBranch !== null && srcObj?.type === 'tag') {
      throw E.shell(`error: cannot update ref '${dstRef}': trying to write non-commit object ${short(srcOid)} to branch '${dstRef}'`);
    }

    if (!args.positionals.length && !repo.upstream[localRef] && args.flags['set-upstream'] === undefined) {
      throw E.noUpstream(branch);
    }

    const remoteTip = resolveRefToOid(origin, dstRef);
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
    origin.refs[dstRef] = { kind: 'direct', target: srcOid };
    if (!origin.refs[HEAD]) origin.refs[HEAD] = { kind: 'symbolic', target: srcFull.startsWith(headsPrefix) ? srcFull : dstRef };
    // IMP-290: tracking follows the normalized dst branch, never raw input.
    if (dstBranch !== null) repo.refs[remoteRef('origin', dstBranch)] = { kind: 'direct', target: localTip };
    if (args.flags['set-upstream'] !== undefined && dstRef === srcFull && srcFull.startsWith(headsPrefix)) {
      repo.upstream[localRef] = remoteRef('origin', branch);
    }

    const count = walkHistory(repo, [localTip]).length;
    out.line(
      `Enumerating objects: ${count}, done.`,
      `To ${url}`,
      remoteTip
        ? `   ${short(remoteTip)}..${short(localTip)}  ${srcLabel} -> ${shortenRef(dstRef)}`
        : ` * [new branch]      ${srcLabel} -> ${shortenRef(dstRef)}`,
    );
    if (args.flags['set-upstream'] !== undefined) {
      out.line(`branch '${branch}' set up to track 'origin/${branch}'.`);
    }
    out.event({ type: 'pushed', ref: dstRef, forced: needsForce && (force || lease) });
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
