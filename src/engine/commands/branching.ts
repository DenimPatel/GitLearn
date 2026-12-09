import { register, requireRepo, type CommandSpec } from '../registry';
import { E, GitError } from '../errors';
import { hasFlag } from '../parseArgs';
import {
  HEAD, branchRef, currentBranchName, currentBranchRef, deleteRef, headOid,
  listBranches, remotesPrefix, resolveRefToOid, setHeadDetached, setHeadToBranch,
  shortenRef, tagRef, listTags,
} from '../refs';
import { firstLine, readCommit, short, writeObject } from '../objects';
import { isValidBranchName, isValidRefName, isValidTagName, revParse, tryRevParse } from '../revparse';
import { isAncestor } from '../merge/mergeBase';
import { checkoutTree } from '../worktree';
import { signature } from '../clock';
import type { Oid, Repository } from '../types';

function requireHead(repo: Repository): Oid {
  const oid = headOid(repo);
  if (!oid) throw E.noCommitsYet();
  return oid;
}

const branch: CommandSpec = {
  name: 'branch', summary: 'List, create or delete branches — a branch is just a movable label',
  syntax: 'git branch <name>',
  flags: [
    { long: 'delete', short: 'd', arg: 'none' },
    { long: 'force-delete', short: 'D', arg: 'none' },
    { long: 'all', short: 'a', arg: 'none' },
    { long: 'move', short: 'm', arg: 'none' },
    { long: 'verbose', short: 'v', arg: 'none' },
    { long: 'list', short: 'l', arg: 'none' },
    { long: 'merged', arg: 'none' },
    { long: 'no-merged', arg: 'none' },
    { long: 'remotes', short: 'r', arg: 'none' },
    { long: 'contains', arg: 'required' },
  ],
  concepts: ['branch', 'ref', 'dag'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const [first, second] = args.positionals;

    if (hasFlag(args, 'delete', 'force-delete')) {
      const name = first;
      const ref = branchRef(name);
      if (!repo.refs[ref]) throw E.branchNotFound(name);
      if (currentBranchRef(repo) === ref) throw E.cannotDeleteCurrent(name);
      const tip = resolveRefToOid(repo, ref)!;
      const head = headOid(repo);
      if (args.flags['force-delete'] === undefined && head && !isAncestor(repo, tip, head)) {
        throw E.notFullyMerged(name);
      }
      deleteRef(repo, ref);
      out.line(`Deleted branch ${name} (was ${short(tip)}).`);
      out.event({ type: 'ref-deleted', ref });
      return;
    }

    if (args.flags.move !== undefined) {
      const from = second ? first : currentBranchName(repo);
      const to = second ?? first;
      if (!from) throw E.branchNotFound('HEAD');
      const oid = resolveRefToOid(repo, branchRef(from));
      if (!oid) throw E.branchNotFound(from);
      if (!to || !isValidBranchName(to)) throw E.invalidRefName(to ?? '');
      if (repo.refs[branchRef(to)]) throw E.branchExists(to);
      // IMP-170: real git moves the whole branch — ref, reflog, upstream
      // config (branch.<name>.remote/merge, verbatim: merge still names the
      // old remote branch), and HEAD when it was checked out. The old code
      // ran deleteRef (dropping reflog + upstream) and assigned a bare ref.
      const fromRef = branchRef(from);
      const toRef = branchRef(to);
      const wasCurrent = currentBranchRef(repo) === fromRef;
      const oldLog = repo.reflogs[fromRef] ?? [];
      const oldUpstream = repo.upstream[fromRef];
      // IMP-170 attempt 2: match the exact subsection (between `branch.` and
      // the LAST dot), not a prefix — `branch.a.b.remote` is branch `a.b`,
      // not `a`, and survives renaming `a`. Keys are stored lowercased.
      const movedConfig = Object.entries(repo.config).filter(([k]) => {
        const lk = k.toLowerCase();
        const lastDot = lk.lastIndexOf('.');
        return lk.startsWith('branch.') && lastDot > 'branch.'.length
          && lk.slice('branch.'.length, lastDot) === from.toLowerCase();
      });
      deleteRef(repo, fromRef);
      repo.refs[toRef] = { kind: 'direct', target: oid };
      if (oldUpstream) repo.upstream[toRef] = oldUpstream;
      for (const [k] of movedConfig) delete repo.config[k];
      for (const [k, v] of movedConfig) {
        repo.config[`branch.${to}.${k.slice(k.lastIndexOf('.') + 1)}`] = v;
      }
      const renameMsg = `Branch: renamed refs/heads/${from} to refs/heads/${to}`;
      repo.reflogs[toRef] = [
        { before: oid, after: oid, who: signature(repo), message: renameMsg },
        ...oldLog,
      ];
      if (wasCurrent) setHeadToBranch(repo, toRef, renameMsg);
      return;
    }

    // IMP-095: listing forms — pattern via --list or a bare positional that
    // is not an existing branch, --merged/--no-merged, --contains.
    const globToRe = (pat: string) => new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    const wantsList = args.flags.list !== undefined || args.flags.merged !== undefined
      || args.flags['no-merged'] !== undefined || args.flags.contains !== undefined || args.flags.remotes !== undefined
      || (first !== undefined && (first.includes('*') || first.includes('?')) && !repo.refs[branchRef(first)]);
    if (!first || wantsList) {
      const current = currentBranchName(repo);
      const head = headOid(repo);
      const pattern = args.flags.list !== undefined || (first?.includes('*') || first?.includes('?')) ? first : undefined;
      const containsArg = (args.flags.contains as string[] | undefined)?.[0];
      const containsOid = containsArg ? revParse(repo, containsArg) : null;
      const showRemote = args.flags.all !== undefined || args.flags.remotes !== undefined;
      const verbose = args.flags.verbose !== undefined || args.flags.merged !== undefined || args.flags['no-merged'] !== undefined;
      for (const b of listBranches(repo)) {
        if (pattern && !globToRe(pattern).test(b.short)) continue;
        if (args.flags.merged !== undefined && head && !isAncestor(repo, b.oid, head)) continue;
        if (args.flags['no-merged'] !== undefined && head && isAncestor(repo, b.oid, head)) continue;
        if (containsOid && !isAncestor(repo, containsOid, b.oid)) continue;
        out.line(`${b.short === current ? '* ' : '  '}${b.short}${verbose ? ` ${short(b.oid)} ${firstLine(readCommit(repo, b.oid).message)}` : ''}`);
      }
      if (showRemote) {
        for (const [name, ref] of Object.entries(repo.refs)) {
          if (name.startsWith(remotesPrefix) && ref.kind === 'direct') {
            out.line(`  remotes/${shortenRef(name)}`);
          }
        }
      }
      return;
    }

    if (!isValidBranchName(first)) throw E.invalidRefName(first);
    if (repo.refs[branchRef(first)]) throw E.branchExists(first);
    const at = second ? revParse(repo, second) : requireHead(repo);
    repo.refs[branchRef(first)] = { kind: 'direct', target: at };
    repo.reflogs[branchRef(first)] = [{
      before: null, after: at, who: signature(repo), message: `branch: Created from ${second ?? 'HEAD'}`,
    }];
    out.event({ type: 'ref-created', ref: branchRef(first), at });
  },
};

/** Shared by `switch` and `checkout`: move HEAD, and bring the working tree with it. */
function doCheckout(
  repo: Repository, target: string, opts: { create?: string; detach?: boolean; force?: boolean },
  out: { line: (...s: string[]) => void; event: (e: never) => void },
): void {
  const from = headOid(repo);

  if (opts.create) {
    if (!isValidBranchName(opts.create)) throw E.invalidRefName(opts.create);
    if (repo.refs[branchRef(opts.create)]) throw E.branchExists(opts.create);
    const at = target ? revParse(repo, target) : requireHead(repo);
    repo.refs[branchRef(opts.create)] = { kind: 'direct', target: at };
    repo.reflogs[branchRef(opts.create)] = [{
      before: null, after: at, who: signature(repo), message: 'branch: Created from HEAD',
    }];
    checkoutTree(repo, from, at, { force: opts.force, verb: 'checkout' });
    setHeadToBranch(repo, branchRef(opts.create), `checkout: moving from ${labelOf(repo, from)} to ${opts.create}`);
    (out.event as (e: unknown) => void)({ type: 'ref-created', ref: branchRef(opts.create), at });
    (out.event as (e: unknown) => void)({ type: 'head-moved', to: opts.create, detached: false });
    out.line(`Switched to a new branch '${opts.create}'`);
    return;
  }

  const branchTarget = repo.refs[branchRef(target)] ? branchRef(target) : null;
  if (branchTarget && !opts.detach) {
    const to = resolveRefToOid(repo, branchTarget)!;
    checkoutTree(repo, from, to, { force: opts.force, verb: 'checkout' });
    setHeadToBranch(repo, branchTarget, `checkout: moving from ${labelOf(repo, from)} to ${target}`);
    (out.event as (e: unknown) => void)({ type: 'head-moved', to: target, detached: false });
    out.line(`Switched to branch '${target}'`);
    return;
  }

  // Anything else resolves to a commit, and checking out a commit detaches HEAD.
  const to = revParse(repo, target);
  checkoutTree(repo, from, to, { force: opts.force, verb: 'checkout' });
  setHeadDetached(repo, to, `checkout: moving from ${labelOf(repo, from)} to ${target}`);
  (out.event as (e: unknown) => void)({ type: 'head-moved', to: short(to), detached: true });
  out.line(
    'Note: switching to ' + `'${target}'.`,
    '',
    'You are in \'detached HEAD\' state. You can look around, make experimental',
    'changes and commit them, and you can discard any commits you make in this',
    'state without impacting any branches by switching back to a branch.',
    '',
    `HEAD is now at ${short(to)} ${firstLine(readCommit(repo, to).message)}`,
  );
}

const labelOf = (repo: Repository, oid: Oid | null): string =>
  currentBranchName(repo) ?? (oid ? short(oid) : 'HEAD');

const checkout: CommandSpec = {
  name: 'checkout', summary: 'Switch branches, detach HEAD, or restore files',
  syntax: 'git checkout <branch>  |  git checkout -- <file>  |  git checkout --ours <file>',
  flags: [
    { long: 'branch', short: 'b', arg: 'none' },
    { long: 'detach', arg: 'none' },
    { long: 'force', short: 'f', arg: 'none' },
    { long: 'ours', arg: 'none' },
    { long: 'theirs', arg: 'none' },
  ],
  concepts: ['branch', 'detached-head', 'working-directory'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const create = args.flags.branch !== undefined;
    const [a, b] = args.positionals;
    // IMP-036: `git checkout -- <path>` restores paths from the index (or a
    // conflict stage with --ours/--theirs). parseArgs drops the `--`, so the
    // raw line is how we tell paths from a branch name.
    const isPathRestore = /\s--(\s|$)/.test(args.raw) || args.flags.ours !== undefined || args.flags.theirs !== undefined;
    if (isPathRestore && !create) {
      restorePaths(repo, args.positionals, args.flags.ours !== undefined ? 2 : args.flags.theirs !== undefined ? 3 : 0);
      return;
    }
    if (a === '-') {
      const prev = tryRevParse(repo, '@{-1}');
      if (!prev) throw E.unknownRevision('-');
      const prevName = listBranches(repo).find((x) => x.oid === prev)?.short;
      doCheckout(repo, prevName ?? prev, {}, out as never);
      return;
    }
    if (!create && !a) throw E.shell('fatal: missing branch or commit argument');
    doCheckout(
      repo,
      create ? (b ?? '') : a,
      { create: create ? a : undefined, detach: args.flags.detach !== undefined, force: args.flags.force !== undefined },
      out as never,
    );
  },
};

/** `git checkout -- <path>`: discard worktree changes, from the index — or
 *  from stage 2/3 when resolving a conflict with --ours/--theirs. */
function restorePaths(repo: import('../types').Repository, paths: string[], stage: 0 | 2 | 3): void {
  if (!paths.length) throw E.pathspecNotMatch('');
  for (const raw of paths) {
    const path = raw.replace(/^\.\//, '');
    if (stage !== 0) {
      const entry = repo.index.entries.find((e) => e.path === path && e.stage === stage);
      if (!entry) throw E.pathspecNotMatch(path);
      const blob = repo.objects[entry.oid];
      if (blob?.type === 'blob') repo.worktree.files[path] = blob.content;
    } else {
      const entries = repo.index.entries.filter((e) => e.path === path && e.stage === 0);
      if (!entries.length) throw E.pathspecNotMatch(path);
      const blob = repo.objects[entries[0].oid];
      if (blob?.type === 'blob') repo.worktree.files[path] = blob.content;
    }
  }
}

const switchCmd: CommandSpec = {
  name: 'switch', summary: 'Switch branches (the modern, clearer half of checkout)',
  syntax: 'git switch <branch>  |  git switch -c <new-branch>',
  flags: [
    { long: 'create', short: 'c', arg: 'none' },
    { long: 'detach', short: 'd', arg: 'none' },
    { long: 'force', short: 'f', arg: 'none' },
  ],
  concepts: ['branch', 'detached-head', 'working-directory'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const create = args.flags.create !== undefined;
    const [a, b] = args.positionals;
    if (a === '-') {
      const prev = tryRevParse(repo, '@{-1}');
      if (!prev) throw E.unknownRevision('-');
      const name = listBranches(repo).find((x) => x.oid === prev)?.short;
      doCheckout(repo, name ?? prev, {}, out as never);
      return;
    }
    doCheckout(
      repo, create ? (b ?? '') : a,
      { create: create ? a : undefined, detach: args.flags.detach !== undefined, force: args.flags.force !== undefined },
      out as never,
    );
  },
};

const tag: CommandSpec = {
  name: 'tag', summary: 'Mark a commit with a permanent name',
  syntax: 'git tag <name>  |  git tag -a <name> -m "msg"',
  flags: [
    { long: 'annotate', short: 'a', arg: 'none' },
    { long: 'message', short: 'm', arg: 'required' },
    { long: 'delete', short: 'd', arg: 'none' },
    { long: 'list', short: 'l', arg: 'none' },
  ],
  concepts: ['tag', 'ref', 'annotated-tag'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const [name, target] = args.positionals;

    if (!name || args.flags.list !== undefined) {
      const pattern = name && args.flags.list !== undefined ? name : undefined;
      for (const t of listTags(repo)) {
        if (pattern && !new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(t.short)) continue;
        out.line(t.short);
      }
      return;
    }
    if (args.flags.delete !== undefined) {
      // IMP-095: `git tag -d a b c` deletes them all (and says which failed).
      let failed = false;
      for (const n of args.positionals) {
        if (!repo.refs[tagRef(n)]) { out.line(`error: tag '${n}' not found.`); failed = true; continue; }
        deleteRef(repo, tagRef(n));
        out.line(`Deleted tag '${n}'`);
      }
      if (failed) out.exit(1);
      return;
    }
    if (!isValidTagName(name)) throw E.invalidTagName(name);
    if (repo.refs[tagRef(name)]) throw E.alreadyExistsTag(name);

    const at = target ? revParse(repo, target) : requireHead(repo);
    const annotate = args.flags.annotate !== undefined || args.flags.message !== undefined;
    if (annotate) {
      // An annotated tag is a real object with its own id, tagger and message;
      // a lightweight tag is only a ref. That difference is the lesson.
      const message = (args.flags.message as string[] | undefined)?.[0] ?? name;
      const oid = writeObject(repo, {
        type: 'tag', object: at, objectType: 'commit', tag: name, tagger: signature(repo), message,
      });
      repo.refs[tagRef(name)] = { kind: 'direct', target: oid };
    } else {
      repo.refs[tagRef(name)] = { kind: 'direct', target: at };
    }
    out.event({ type: 'ref-created', ref: tagRef(name), at });
  },
};

const symbolicRef: CommandSpec = {
  name: 'symbolic-ref', summary: 'Show (or set!) what HEAD actually points at',
  syntax: 'git symbolic-ref HEAD [<ref>]', flags: [{ long: 'short', arg: 'none' }],
  concepts: ['ref', 'detached-head'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const [refName, target] = args.positionals;
    if (target) {
      // IMP-074: writing HEAD's symbolic target — plumbing's detach/reattach.
      if (refName !== HEAD) throw E.shell(`fatal: refusing to rewrite '${refName ?? ''}' symbolically here`);
      const fullTarget = target.startsWith('refs/') ? target : branchRef(target);
      if (!isValidRefName(fullTarget)) throw E.invalidSymbolicRef(fullTarget);
      repo.refs[HEAD] = { kind: 'symbolic', target: fullTarget };
      out.event({ type: 'head-moved', to: shortenRef(fullTarget), detached: false });
      return;
    }
    const r = repo.refs[HEAD];
    if (!r || r.kind !== 'symbolic') {
      throw new GitError(['fatal: ref HEAD is not a symbolic ref'], 128, [], 'detached');
    }
    out.line(args.flags.short !== undefined ? shortenRef(r.target) : r.target);
  },
};

register(branch, checkout, switchCmd, tag, symbolicRef);
export { doCheckout, requireHead, labelOf };
