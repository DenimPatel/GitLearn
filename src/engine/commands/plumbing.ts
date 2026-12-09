import { register, requireRepo, type CommandSpec } from '../registry';
import { hashObject, prettyPrint, writeObject } from '../objects';
import { isValidRefName, resolveAbbrevOid, revParse } from '../revparse';
import { indexFlat, indexPaths, unmergedPaths } from '../gitIndex';
import { flattenTree, treeOfCommit, writeTreeFromIndex } from '../trees';
import { mergeBase } from '../merge/mergeBase';
import { commitRange } from '../revparse';
import { status } from '../status';
import { E } from '../errors';
import { HEAD, currentBranchRef, deleteRef, listBranches, listTags, resolveRefToOid, updateRef, walkHistory } from '../refs';
import { ignored, worktreePaths } from '../worktree';

/** Plumbing commands: the cheapest lessons on this model, because they make the
 *  object database and the index directly visible instead of merely described. */

const catFile: CommandSpec = {
  name: 'cat-file', summary: 'Print any object straight out of the database',
  syntax: 'git cat-file -p <oid>',
  flags: [{ long: 'pretty', short: 'p', arg: 'none' }, { long: 'type', short: 't', arg: 'none' }],
  concepts: ['object-database', 'blob', 'tree', 'commit-object'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const oid = revParseObject(repo, args.positionals[0] ?? HEAD);
    if (args.flags.type !== undefined) { out.line(repo.objects[oid].type); return; }
    out.line(...prettyPrint(repo, oid));
  },
};

function revParseObject(repo: Parameters<typeof revParse>[0], rev: string): string {
  // Unlike revParse, this keeps trees and blobs as themselves. IMP-287: the
  // abbreviation rule itself is the shared resolveAbbrevOid, so a prefix
  // ambiguous across types refuses here exactly as it does via rev-parse.
  if (/^[0-9a-f]{4,40}$/.test(rev)) {
    const match = resolveAbbrevOid(repo, rev);
    if (match) return match;
  }
  return revParse(repo, rev);
}

const hashObjectCmd: CommandSpec = {
  name: 'hash-object', summary: 'Show the id a piece of content would get',
  syntax: 'git hash-object <file>',
  flags: [{ long: 'write', short: 'w', arg: 'none' }],
  concepts: ['hashing', 'content-addressing', 'object-database'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    for (const p of args.positionals) {
      const content = repo.worktree.files[p];
      if (content === undefined) throw E.shell(`fatal: could not open '${p}' for reading`);
      const oid = args.flags.write !== undefined
        ? writeObject(repo, { type: 'blob', content })
        : hashObject({ type: 'blob', content });
      out.line(oid);
    }
  },
};

const lsFiles: CommandSpec = {
  name: 'ls-files', summary: 'Show the index, including conflict stages',
  syntax: 'git ls-files -s',
  flags: [
    { long: 'stage', short: 's', arg: 'none' }, { long: 'unmerged', short: 'u', arg: 'none' },
    { long: 'others', short: 'o', arg: 'none' }, { long: 'deleted', short: 'd', arg: 'none' },
    { long: 'modified', short: 'm', arg: 'none' }, { long: 'exclude-standard', arg: 'none' },
  ],
  concepts: ['index', 'merge-stages', 'conflict-resolution'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    if (args.flags.unmerged !== undefined) {
      for (const e of repo.index.entries.filter((x) => x.stage !== 0)) {
        out.line(`${e.mode} ${e.oid} ${e.stage}\t${e.path}`);
      }
      return;
    }
    if (args.flags.deleted !== undefined || args.flags.others !== undefined || args.flags.modified !== undefined) {
      const report = status(repo);
      if (args.flags.deleted !== undefined) for (const f of report.unstaged.filter((x) => x.state === 'deleted')) out.line(f.path);
      if (args.flags.modified !== undefined) for (const f of report.unstaged.filter((x) => x.state === 'modified')) out.line(f.path);
      if (args.flags.others !== undefined) {
        // IMP-287: --exclude-standard applies the standard .gitignore rules
        // to --others only (probed against real git): without it every
        // untracked file lists, ignored included; with it, status's
        // ignore-filtered untracked list is used. Tracked files matching an
        // ignore pattern still list under cached/-m/-d either way.
        if (args.flags['exclude-standard'] !== undefined) {
          for (const pth of report.untracked) out.line(pth);
        } else {
          const tracked = new Set(indexPaths(repo.index));
          for (const pth of worktreePaths(repo)) if (!tracked.has(pth)) out.line(pth);
        }
      }
      return;
    }
    if (args.flags.stage !== undefined) {
      for (const e of repo.index.entries) out.line(`${e.mode} ${e.oid} ${e.stage}\t${e.path}`);
      return;
    }
    for (const p of Object.keys(indexFlat(repo.index)).sort()) out.line(p);
    for (const p of unmergedPaths(repo.index)) out.line(p);
  },
};

const lsTree: CommandSpec = {
  name: 'ls-tree', summary: 'List what a commit’s tree contains',
  syntax: 'git ls-tree <commit>',
  flags: [{ long: 'recursive', short: 'r', arg: 'none' }],
  concepts: ['tree', 'object-database', 'snapshot'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const oid = revParse(repo, args.positionals[0] ?? HEAD);
    const tree = treeOfCommit(repo, oid) ?? oid;
    if (args.flags.recursive !== undefined) {
      for (const [p, blob] of Object.entries(flattenTree(repo, tree)).sort()) {
        out.line(`100644 blob ${blob}\t${p}`);
      }
      return;
    }
    out.line(...prettyPrint(repo, tree));
  },
};

const revParseCmd: CommandSpec = {
  name: 'rev-parse', summary: 'Resolve a revision expression to a commit id',
  syntax: 'git rev-parse HEAD',
  flags: [{ long: 'short', arg: 'none' }, { long: 'abbrev-ref', arg: 'none' }],
  concepts: ['ref', 'revision'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const rev = args.positionals[0] ?? HEAD;
    if (args.flags['abbrev-ref'] !== undefined) {
      const r = repo.refs[HEAD];
      out.line(r && r.kind === 'symbolic' ? r.target.replace('refs/heads/', '') : 'HEAD');
      return;
    }
    const oid = revParse(repo, rev);
    out.line(args.flags.short !== undefined ? oid.slice(0, 7) : oid);
  },
};

const showRef: CommandSpec = {
  name: 'show-ref', summary: 'List every ref and what it points at',
  syntax: 'git show-ref', flags: [], concepts: ['ref', 'branch', 'tag'],
  readonly: true,
  handler: ({ world, out }) => {
    const repo = requireRepo(world);
    for (const b of [...listBranches(repo), ...listTags(repo)]) out.line(`${b.oid} ${b.name}`);
    const head = resolveRefToOid(repo, HEAD);
    if (head) out.line(`${head} HEAD`);
  },
};

const checkIgnore: CommandSpec = {
  name: 'check-ignore', summary: 'Ask Git whether a path would be ignored (and by which rule)',
  syntax: 'git check-ignore -v <path>',
  flags: [{ long: 'verbose', short: 'v', arg: 'none' }, { long: 'non-matching', arg: 'none' }],
  concepts: ['gitignore', 'untracked'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    if (!args.positionals.length) throw E.shell('usage: git check-ignore [-v] <path>...');
    let matched = false;
    for (const raw of args.positionals) {
      const path = raw.replace(/^\.\//, '');
      const isIgnoredPath = ignored(repo, path);
      if (isIgnoredPath) {
        matched = true;
        out.line(args.flags.verbose !== undefined ? `.gitignore\t${path}` : path);
      } else if (args.flags['non-matching'] !== undefined) {
        out.line(`::\t${path}`);
      }
    }
    if (!matched) out.exit(1);
  },
};

const countObjects: CommandSpec = {
  name: 'count-objects', summary: 'Count the objects in the database (how much history you really have)',
  syntax: 'git count-objects -v',
  flags: [{ long: 'verbose', short: 'v', arg: 'none' }],
  concepts: ['object-database'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const all = Object.values(repo.objects);
    if (args.flags.verbose === undefined) { out.line(String(all.length)); return; }
    const by = (t: string) => all.filter((o) => o.type === t).length;
    out.line(
      `count: ${all.length}`,
      `size: 0`,
      `in-pack: 0`,
      `packs: 0`,
      `commits: ${by('commit')}`,
      `trees: ${by('tree')}`,
      `blobs: ${by('blob')}`,
      `tags: ${by('tag')}`,
      'size-pack: 0',
      `prune-packable: 0`,
      `garbage: 0`,
      `size-garbage: 0`,
    );
  },
};

const updateRefCmd: CommandSpec = {
  name: 'update-ref', summary: 'Move a ref by plumbing (what every porcelain does under the hood)',
  syntax: 'git update-ref <ref> <newvalue> [<oldvalue>]  |  git update-ref -d <ref>',
  flags: [{ long: 'delete', short: 'd', arg: 'none' }],
  concepts: ['ref', 'plumbing'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const [ref, value, oldValue] = args.positionals;
    if (!ref) throw E.shell('usage: git update-ref [-d] <ref> <newvalue> [<oldvalue>]');
    const fullRef = ref === HEAD || ref.startsWith('refs/') ? ref : `refs/heads/${ref}`;
    if (args.flags.delete !== undefined) {
      if (!repo.refs[fullRef]) throw E.shell(`fatal: ${fullRef} does not exist`);
      // The current branch cannot be deleted via update-ref either.
      if (currentBranchRef(repo) === fullRef) throw E.shell(`fatal: cannot delete the current branch ${fullRef}`);
      deleteRef(repo, fullRef);
      out.event({ type: 'ref-deleted', ref: fullRef });
      return;
    }
    if (!value) throw E.shell('usage: git update-ref <ref> <newvalue> [<oldvalue>]');
    if (!isValidRefName(fullRef)) throw E.badRefName(fullRef);
    const target = revParse(repo, value);
    const current = resolveRefToOid(repo, fullRef);
    if (oldValue && current !== oldValue) {
      throw E.shell(`fatal: ${fullRef} was expected to be ${oldValue} but is ${current ?? 'missing'} (refusing to race)`);
    }
    updateRef(repo, fullRef, target, `update-ref: ${value}`);
    out.event({ type: 'ref-moved', ref: fullRef, from: current, to: target });
  },
};

const revList: CommandSpec = {
  name: 'rev-list', summary: 'List commits in a range (the engine under log)',
  syntax: 'git rev-list [--count] <rev>  |  git rev-list <a>..<b>',
  flags: [
    { long: 'count', arg: 'none' }, { long: 'max-count', short: 'n', arg: 'required' },
    { long: 'all', arg: 'none' },
  ],
  concepts: ['plumbing', 'history', 'dag'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    let oids: import('../types').Oid[];
    const range = args.positionals.find((x) => x.includes('..') && !x.includes('...'));
    if (range) {
      const [a, b] = range.split('..');
      oids = commitRange(repo, a ? revParse(repo, a) : null, b ? revParse(repo, b) : revParse(repo, HEAD));
    } else if (args.flags.all !== undefined) {
      oids = walkHistory(repo, args.positionals.map((x) => revParse(repo, x)));
    } else {
      oids = args.positionals.flatMap((x) => commitRange(repo, null, revParse(repo, x)));
    }
    const max = (args.flags['max-count'] as string[] | undefined)?.[0];
    if (max) oids = oids.slice(0, parseInt(max, 10));
    if (args.flags.count !== undefined) { out.line(String(new Set(oids).size)); return; }
    for (const oid of new Set(oids)) out.line(oid);
  },
};

const mergeBaseCmd: CommandSpec = {
  name: 'merge-base', summary: 'Print the best common ancestor of two commits',
  syntax: 'git merge-base <a> <b>',
  flags: [{ long: 'is-ancestor', arg: 'none' }],
  concepts: ['merge-base', 'dag', 'plumbing'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const [a, b] = args.positionals;
    if (!a || !b) throw E.shell('usage: git merge-base <commit> <commit>');
    const base = mergeBase(repo, revParse(repo, a), revParse(repo, b));
    if (args.flags['is-ancestor'] !== undefined) {
      out.exit(base && base === revParse(repo, a) ? 0 : 1);
      return;
    }
    if (!base) { out.exit(1); return; }
    out.line(base);
  },
};

const writeTree: CommandSpec = {
  name: 'write-tree', summary: 'Write the index as a tree object and print its id (what commit does internally)',
  syntax: 'git write-tree', flags: [], concepts: ['plumbing', 'tree', 'index'],
  handler: ({ world, out }) => {
    const repo = requireRepo(world);
    out.line(writeTreeFromIndex(repo));
  },
};

register(catFile, hashObjectCmd, lsFiles, lsTree, revParseCmd, showRef, checkIgnore, countObjects, updateRefCmd, revList, mergeBaseCmd, writeTree);
