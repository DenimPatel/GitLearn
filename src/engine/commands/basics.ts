import { register, requireRepo, type CommandSpec } from '../registry';
import { E, GitError } from '../errors';
import { flagValue, flagValues, hasFlag } from '../parseArgs';
import { initRepo } from '../world';
import {
  HEAD, currentBranchName, headOid, headLabel, isDetached, resolveSymbolic,
  updateRef, walkHistory, refsAt,
} from '../refs';
import { firstLine, readBlob, readCommit, readObject, short, writeObject } from '../objects';
import {
  hasUnmerged, indexFlat, indexRemove, indexSet, unmergedPaths,
} from '../gitIndex';
import { flatTreeOfCommit, flattenTree, writeTreeFromIndex } from '../trees';
import { revParse, tryRevParse, commitRange } from '../revparse';
import { blobFromWorktree, ignored, normalizePath, worktreeFlat } from '../worktree';
import { renderStatus, status } from '../status';
import { signature, formatDate } from '../clock';
import { renderStat, unifiedDiff, summaryLine, type FileDiff } from '../diff/unified';
import { diffLines, splitLines } from '../diff/lcs';
import type { Oid, Repository } from '../types';

const init: CommandSpec = {
  name: 'init', summary: 'Create a new, empty repository',
  syntax: 'git init', flags: [], concepts: ['repository', 'git-directory'],
  handler: ({ world, out }) => {
    if (world.local.initialized) {
      out.line('Reinitialized existing Git repository in /project/.git/');
      return;
    }
    initRepo(world.local);
    out.line('Initialized empty Git repository in /project/.git/');
    out.event({ type: 'repo-initialized' });
  },
};

/** Stages a path. This is also how a conflict is resolved: writing a stage-0
 *  entry drops the 1/2/3 stages for that path. Returns true if it resolved one. */
function stagePath(repo: Repository, path: string): boolean {
  const wasUnmerged = unmergedPaths(repo.index).includes(path);
  if (repo.worktree.files[path] === undefined) indexRemove(repo.index, path);
  else indexSet(repo.index, path, blobFromWorktree(repo, path));
  return wasUnmerged;
}

/** Applies only the first change-group (hunk) of old→new; the rest stays old. */
function firstHunkPartial(oldStr: string, newStr: string): string {
  const ops = diffLines(splitLines(oldStr), splitLines(newStr));
  const changed = ops.map((o) => o.type !== 'eq');
  const first = changed.indexOf(true);
  if (first === -1) return oldStr;
  let end = first;
  for (;;) {
    const next = changed.indexOf(true, end + 1);
    if (next !== -1 && next - end <= 6) end = next; else break;
  }
  const lines: string[] = [];
  ops.forEach((op, i) => {
    if (op.type === 'eq') lines.push(op.line);
    else if (i <= end) { if (op.type === 'ins') lines.push(op.line); }
    else if (op.type === 'del') lines.push(op.line);
  });
  const joined = lines.join('\n');
  return joined === '' ? '' : joined + '\n';
}

/** Expands a pathspec. Plain `git add .`/`-A` mean everything (still honouring
 *  any pathspecs given alongside `-A`), `-u`/`--update` means already-tracked
 *  files only (in the index, including staged-new and unmerged paths), and
 *  otherwise an exact path or directory prefix. Under `-u` a pathspec naming
 *  only untracked files stages nothing and succeeds silently, as in real git;
 *  one matching nothing at all is an error. */
function resolvePathspecs(repo: Repository, specs: string[], mode: 'all' | 'update' | 'pathspec'): string[] {
  const idx = indexFlat(repo.index);
  const candidateList = [
    ...new Set([
      ...Object.keys(repo.worktree.files),
      ...Object.keys(idx),
      ...unmergedPaths(repo.index),
    ]),
  ];
  if (mode === 'pathspec') {
    if (specs.some((s) => s === '.' || s === '-A' || s === '*')) {
      return candidateList.filter((p) => !ignored(repo, p) || idx[p] !== undefined).sort();
    }
    const exact: string[] = [];
    for (const rawSpec of specs) {
      const s = rawSpec === '.' || rawSpec === '*' ? rawSpec : normalizePath(rawSpec);
      const matches = candidateList.filter((p) => p === s || p.startsWith(s.replace(/\/$/, '') + '/'));
      if (!matches.length) throw E.pathspecNotMatch(s);
      exact.push(...matches);
    }
    return [...new Set(exact)].sort();
  }
  const tracked = new Set([...Object.keys(idx), ...unmergedPaths(repo.index)]);
  const pool = mode === 'update'
    ? [...tracked]
    : candidateList.filter((p) => !ignored(repo, p) || idx[p] !== undefined);
  if (!specs.length) return pool.sort();
  const matchesSpec = (list: string[], s: string) =>
    list.filter((p) => p === s || p.startsWith(s.replace(/\/$/, '') + '/'));
  const out = new Set<string>();
  for (const rawSpec of specs) {
    if (rawSpec === '.' || rawSpec === '*') { pool.forEach((p) => out.add(p)); continue; }
    const s = normalizePath(rawSpec);
    const inPool = matchesSpec(pool, s);
    if (inPool.length) { inPool.forEach((p) => out.add(p)); continue; }
    if (mode === 'all' && candidateList.includes(s) && ignored(repo, s) && idx[s] === undefined) {
      // `-A` naming an ignored file explicitly: hand it to the caller, whose
      // ignored-file check refuses it unless `-f` was given (real git does).
      out.add(s);
      continue;
    }
    // A pathspec matching only untracked (or ignored) files stages nothing.
    if (matchesSpec(candidateList, s).length) continue;
    throw E.pathspecNotMatch(s);
  }
  return [...out].sort();
}

const add: CommandSpec = {
  name: 'add', summary: 'Stage changes for the next commit',
  syntax: 'git add <file>  |  git add .',
  flags: [{ long: 'all', short: 'A', arg: 'none' }, { long: 'update', short: 'u', arg: 'none' }, { long: 'force', short: 'f', arg: 'none' }, { long: 'patch', short: 'p', arg: 'none' }, { long: 'interactive', short: 'i', arg: 'none' }],
  // -f also stages explicitly-named ignored files, as in real git.
  concepts: ['index', 'staging', 'conflict-resolution'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const wantAll = hasFlag(args, 'all');
    const wantUpdate = hasFlag(args, 'update');
    if (wantAll && wantUpdate) {
      throw new GitError(["fatal: options '-A' and '-u' cannot be used together"], 128, [], 'add-all-update');
    }
    if (!args.positionals.length && !wantAll && !wantUpdate) {
      throw E.pathspecNotMatch('');
    }
    const paths = resolvePathspecs(repo, args.positionals, wantUpdate ? 'update' : wantAll ? 'all' : 'pathspec');
    if (args.flags.force === undefined) {
      for (const p of paths) {
        if (ignored(repo, p) && indexFlat(repo.index)[p] === undefined) {
          throw E.shell(`The following paths are ignored by one of your .gitignore files:\n${p}\nhint: Use -f if you really want to add them.`);
        }
      }
    }
    // IMP-044: `git add -p` stages the first hunk only. A real terminal asks
    // hunk by hunk; this simulator stages the first hunk and says so, leaving
    // the rest unstaged for a follow-up `git add`.
    if (hasFlag(args, 'patch', 'interactive')) {
      for (const p of paths) {
        const wtContent = repo.worktree.files[p];
        if (wtContent === undefined) continue;
        const idxOid = indexFlat(repo.index)[p];
        const oldContent = idxOid ? readBlob(repo, idxOid).content : '';
        if (oldContent === wtContent) continue;
        const partial = firstHunkPartial(oldContent, wtContent);
        indexSet(repo.index, p, writeObject(repo, { type: 'blob', content: partial }));
        const rest = partial === wtContent ? null : 'the rest is still unstaged';
        out.line(rest ? `Staged first hunk of ${p} (${rest}).` : `Staged ${p}.`);
        out.event({ type: 'file-staged', path: p });
      }
      return;
    }
    for (const p of paths) {
      const before = indexFlat(repo.index)[p];
      const resolved = stagePath(repo, p);
      if (resolved) out.event({ type: 'conflict-resolved', path: p });
      if (before !== indexFlat(repo.index)[p]) out.event({ type: 'file-staged', path: p });
    }
  },
};

const rm: CommandSpec = {
  name: 'rm', summary: 'Delete a file and stage the deletion',
  syntax: 'git rm <file>',
  flags: [{ long: 'cached', arg: 'none' }, { long: 'force', short: 'f', arg: 'none' }],
  concepts: ['index'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    if (!args.positionals.length) throw E.shell('fatal: No pathspec was given. Which files should I remove?');
    for (const rawPath of args.positionals) {
      const p = normalizePath(rawPath);
      if (indexFlat(repo.index)[p] === undefined) throw E.pathspecNotMatch(p);
      // IMP-035: real git refuses to lose uncommitted work without -f.
      if (args.flags.force === undefined && args.flags.cached === undefined) {
        const wt = repo.worktree.files[p];
        const stagedOid = indexFlat(repo.index)[p];
        const headTree = flatTreeOfCommit(repo, headOid(repo));
        const modified = wt === undefined ? headTree[p] !== undefined
          : stagedOid !== headTree[p] || wt !== readBlob(repo, stagedOid).content;
        if (modified) throw E.shell(`error: the following file has local modifications:\n    ${p}\n(use --cached to keep the file, or -f to force removal)`);
      }
      indexRemove(repo.index, p);
      if (args.flags.cached === undefined) delete repo.worktree.files[p];
      out.line(`rm '${p}'`);
      out.event({ type: 'file-staged', path: p });
    }
  },
};

const mv: CommandSpec = {
  name: 'mv', summary: 'Rename or move a tracked file (and stage the rename)',
  syntax: 'git mv <old> <new>',
  flags: [{ long: 'force', short: 'f', arg: 'none' }],
  concepts: ['index', 'three-trees'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const [rawSrc, rawDest] = args.positionals;
    if (!rawSrc || !rawDest) throw E.shell('fatal: Renaming or copying requires 2 arguments');
    const src = normalizePath(rawSrc);
    const dest = normalizePath(rawDest);
    if (indexFlat(repo.index)[src] === undefined) {
      throw E.shell(`fatal: not under version control, source=${src}`);
    }
    if (indexFlat(repo.index)[dest] !== undefined && args.flags.force === undefined) {
      throw E.shell(`fatal: destination exists, source=${src}, destination=${dest}`);
    }
    const content = repo.worktree.files[src];
    if (content === undefined) throw E.shell(`fatal: cannot move '${src}': No such file or directory`);
    delete repo.worktree.files[src];
    repo.worktree.files[dest] = content;
    indexRemove(repo.index, src);
    indexSet(repo.index, dest, blobFromWorktree(repo, dest));
    out.line(`rename ${src} => ${dest}`);
    out.event({ type: 'file-staged', path: dest });
  },
};

const commit: CommandSpec = {
  name: 'commit', summary: 'Record the staged snapshot in history (signing is unavailable in the simulator)',
  syntax: 'git commit -m "message"',
  flags: [
    { long: 'message', short: 'm', arg: 'required', repeatable: true },
    { long: 'all', short: 'a', arg: 'none' },
    { long: 'amend', arg: 'none' },
    { long: 'allow-empty', arg: 'none' },
    { long: 'no-edit', arg: 'none' },
    { long: 'fixup', arg: 'required' },
    { long: 'gpg-sign', short: 'S', arg: 'optional' },
  ],
  concepts: ['commit-object', 'snapshot', 'index', 'branch-advance'],
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    if (repo.operation.kind === 'rebase') throw E.cannotCommitDuringRebase();
    if (hasUnmerged(repo.index)) throw E.unmergedFiles();
    if (!repo.config['user.name'] || !repo.config['user.email']) throw E.identityUnknown();
    // IMP-143: -S checks for a signing key like real git (and refuses without
    // one), but this simulator performs no cryptography — it says so.
    // IMP-167: the success line must not claim a signature (no gpgsig header
    // is ever written); it states signing is unavailable instead.
    const wantSign = args.flags['gpg-sign'] !== undefined;
    if (wantSign && !repo.config['user.signingkey']) {
      throw E.shell('error: gpg failed to sign the data\nerror: signing key not configured (set user.signingkey first)');
    }

    if (args.flags.all !== undefined) {
      // -a stages modifications and deletions of already-tracked paths only.
      for (const p of Object.keys(indexFlat(repo.index))) stagePath(repo, p);
    }

    const head = headOid(repo);
    const amend = args.flags.amend !== undefined;
    if (amend && !head) throw E.unknownRevision('HEAD');

    const merging = repo.operation.kind === 'merge';
    const parents: Oid[] = amend
      ? readCommit(repo, head!).parents
      : merging
        ? [head!, (repo.operation as { theirs: Oid }).theirs]
        : head ? [head] : [];

    const tree = writeTreeFromIndex(repo);
    const parentTree = parents[0] ? readCommit(repo, parents[0]).tree : null;
    // IMP-169: on an unborn branch there is no parent tree to compare against,
    // so an empty index is an empty root commit — refused without
    // --allow-empty just like any later empty commit.
    const isEmpty = parentTree === null
      ? Object.keys(indexFlat(repo.index)).length === 0
      : tree === parentTree;
    if (isEmpty && args.flags['allow-empty'] === undefined && !merging && !amend) {
      throw E.nothingToCommit(headLabel(repo), !head);
    }

    const messages = flagValues(args, 'message');
    let message = messages.join('\n\n');
    if (!message && merging) message = (repo.operation as { message: string }).message;
    if (!message && amend) message = readCommit(repo, head!).message;
    // `commit --fixup <commit>` is a note to your future self: the subject marks
    // which commit this one belongs on top of, for `rebase --autosquash` to move.
    const fixupTarget = flagValue(args, 'fixup');
    if (fixupTarget) message = `fixup! ${firstLine(readCommit(repo, revParse(repo, fixupTarget)).message)}`;
    if (!message) throw E.emptyCommitMessage();

    // IMP-203: a fresh commit captures one tick shared by author and committer.
    // An amend keeps the original author, exactly as rebase/cherry-pick keep
    // theirs, so only its committer is newly stamped.
    const author = amend ? readCommit(repo, head!).author : signature(repo);
    const oid = writeObject(repo, {
      type: 'commit', tree, parents, author,
      committer: amend ? signature(repo) : author, message,
    });

    updateRef(repo, HEAD, oid, `commit${amend ? ' (amend)' : merging ? ' (merge)' : ''}: ${firstLine(message)}`);
    repo.operation = { kind: 'none' };

    const rootNote = !parents.length ? ' (root-commit)' : '';
    out.line(`[${headLabel(repo)}${rootNote} ${short(oid)}] ${firstLine(message)}`);
    if (wantSign) out.line('No signature was written (signing is unavailable in the simulator — no cryptography is performed here).');
    if (!merging) {
      const stat = statBetween(repo, parentTree, tree);
      out.line(summaryLine(stat));
    }
    out.event({ type: 'commit-created', oid, parents });
    out.event({ type: 'ref-moved', ref: resolveSymbolic(repo, HEAD), from: head, to: oid });
  },
};

function statBetween(repo: Repository, aTree: Oid | null, bTree: Oid | null) {
  const a = flattenTree(repo, aTree);
  const b = flattenTree(repo, bTree);
  let files = 0, insertions = 0, deletions = 0;
  for (const p of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[p] === b[p]) continue;
    files++;
    const d = unifiedDiff(p, a[p] ? readBlob(repo, a[p]).content : '', b[p] ? readBlob(repo, b[p]).content : '');
    insertions += d.insertions;
    deletions += d.deletions;
  }
  return { files, insertions, deletions };
}

const statusCmd: CommandSpec = {
  name: 'status', summary: 'Show what changed, and where it currently lives',
  syntax: 'git status [-s]',
  flags: [{ long: 'short', short: 's', arg: 'none' }],
  concepts: ['three-trees', 'index', 'working-directory'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    if (args.flags.short !== undefined) {
      // IMP-031: one line per path with a two-column XY code, like real git:
      // staged state in column 1, worktree state in column 2 (MM, AM, …).
      const s = status(repo);
      const stagedCode: Record<string, string> = { 'staged-new': 'A', 'staged-modified': 'M', 'staged-deleted': 'D' };
      const unstagedCode: Record<string, string> = { modified: 'M', deleted: 'D' };
      const rows = new Map<string, [string, string]>();
      for (const f of s.staged) rows.set(f.path, [stagedCode[f.state] ?? '?', ' ']);
      for (const f of s.unstaged) {
        const row = rows.get(f.path) ?? [' ', ' '];
        row[1] = unstagedCode[f.state] ?? '?';
        rows.set(f.path, row);
      }
      for (const p of s.unmerged) rows.set(p, ['U', 'U']);
      for (const [path, [x, y]] of [...rows.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        out.line(`${x}${y} ${path}`);
      }
      for (const p of s.untracked) out.line(`?? ${p}`);
      return;
    }
    out.line(...renderStatus(repo));
  },
};

const log: CommandSpec = {
  name: 'log', summary: 'Walk history backwards through parent links',
  syntax: 'git log --oneline --graph',
  flags: [
    { long: 'oneline', arg: 'none' },
    { long: 'graph', arg: 'none' },
    { long: 'all', arg: 'none' },
    { long: 'max-count', short: 'n', arg: 'required' },
    { long: 'stat', arg: 'none' },
    { long: 'patch', short: 'p', arg: 'none' },
    { long: 'author', arg: 'required' },
    { long: 'grep', arg: 'required' },
    { long: 'shortstat', arg: 'none' },
    { long: 'pickaxe', short: 'S', arg: 'required' },
  ],
  concepts: ['history', 'dag', 'parent'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    // IMP-065: `git log -- <path>` filters by path; `^rev` excludes a rev's ancestry.
    const dashDashAt = args.raw.search(/\s--(\s|$)/);
    const pathFilters = dashDashAt === -1 ? [] : args.raw.slice(dashDashAt).trim().split(/\s+/).slice(1);
    const revArgs = args.positionals.filter((x) => !pathFilters.length || !args.raw.slice(dashDashAt).includes(x) || tryRevParse(repo, x) !== null);
    const negativeTips = args.positionals.filter((x) => x.startsWith('^')).map((x) => revParse(repo, x.slice(1)));
    const positiveRevs = revArgs.filter((x) => !x.startsWith('^'));
    let commits: Oid[];
    if (negativeTips.length && !positiveRevs.length) {
      const head = headOid(repo);
      commits = head ? walkHistory(repo, [head]) : [];
    } else if (positiveRevs.length) {
      commits = commitsForRevisions(repo, positiveRevs);
    } else {
      const head = headOid(repo);
      const tips: Oid[] = args.flags.all !== undefined
        ? Object.values(repo.refs)
            .filter((r): r is { kind: 'direct'; target: Oid } => r.kind === 'direct')
            .map((r) => r.target)
        : head ? [head] : [];
      if (!tips.length) throw E.noCommitsYet();
      commits = walkHistory(repo, tips);
    }

    if (negativeTips.length) {
      const excluded = new Set(negativeTips.flatMap((t) => walkHistory(repo, [t])));
      commits = commits.filter((o) => !excluded.has(o));
    }
    if (pathFilters.length) {
      commits = commits.filter((oid) => commitTouchesPaths(repo, oid, pathFilters));
    }
    const grep = flagValue(args, 'grep');
    if (grep) commits = commits.filter((oid) => readCommit(repo, oid).message.includes(grep));

    const author = flagValue(args, 'author');
    if (author) {
      const needle = author.toLowerCase();
      commits = commits.filter((oid) => {
        const a = readCommit(repo, oid).author;
        return a.name.toLowerCase().includes(needle) || a.email.toLowerCase().includes(needle);
      });
    }

    // Pickaxe: keep only commits whose change adds or removes the given string.
    // Comparing against the first parent is the standard simplification.
    const pickaxe = flagValue(args, 'pickaxe');
    if (pickaxe) commits = commits.filter((oid) => commitTouches(repo, oid, pickaxe));

    const limit = args.flags['max-count'];
    if (Array.isArray(limit)) commits = commits.slice(0, parseInt(limit[0], 10));

    const oneline = args.flags.oneline !== undefined;
    const graph = args.flags.graph !== undefined;
    const patch = args.flags.patch !== undefined;
    const prefix = graph ? '* ' : '';

    for (const oid of commits) {
      const c = readCommit(repo, oid);
      const decoration = decorate(repo, oid);
      if (oneline) {
        out.line(`${prefix}${short(oid)}${decoration} ${firstLine(c.message)}`);
      } else {
        out.line(`commit ${oid}${decoration}`);
        if (c.parents.length > 1) out.line(`Merge: ${c.parents.map(short).join(' ')}`);
        out.line(`Author: ${c.author.name} <${c.author.email}>`);
        out.line(`Date:   ${formatDate(c.author.timestamp)}`);
        out.line('');
        for (const l of c.message.split('\n')) out.line(`    ${l}`);
        out.line('');
      }
      if (patch) out.line(...diffOfCommit(repo, oid, pathFilters));
      else if (args.flags.stat !== undefined || args.flags.shortstat !== undefined) {
        const diffs = fileDiffsOfCommit(repo, oid, pathFilters);
        if (args.flags.stat !== undefined) out.line(...renderStat(diffs));
        else if (diffs.length) {
          out.line(summaryLine({ files: diffs.length, insertions: diffs.reduce((n, d) => n + d.insertions, 0), deletions: diffs.reduce((n, d) => n + d.deletions, 0) }));
        }
        out.line('');
      }
    }
  },
};

/** The unified diff a commit introduced, against its first parent. */
function diffOfCommit(repo: Repository, oid: Oid, pathFilters: string[] = []): string[] {
  return fileDiffsOfCommit(repo, oid, pathFilters).flatMap((d) => d.hunks);
}

function pathMatches(p: string, filters: string[]): boolean {
  return !filters.length || filters.some((f) => p === f || p.startsWith(f.replace(/\/$/, '') + '/'));
}

function fileDiffsOfCommit(repo: Repository, oid: Oid, pathFilters: string[] = []): FileDiff[] {
  const c = readCommit(repo, oid);
  const before = flatTreeOfCommit(repo, c.parents[0] ?? null);
  const after = flatTreeOfCommit(repo, oid);
  const out: FileDiff[] = [];
  for (const p of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    if (before[p] === after[p] || !pathMatches(p, pathFilters)) continue;
    out.push(unifiedDiff(p,
      before[p] ? readBlob(repo, before[p]).content : '',
      after[p] ? readBlob(repo, after[p]).content : ''));
  }
  return out;
}

function commitTouchesPaths(repo: Repository, oid: Oid, filters: string[]): boolean {
  return fileDiffsOfCommit(repo, oid, filters).length > 0;
}

/** Resolves `git log` positional revisions: `A`, `A..B` and `A...B`. */
function commitsForRevisions(repo: Repository, revs: string[]): Oid[] {
  if (revs.length === 1 && !revs[0].includes('..')) {
    return walkHistory(repo, [revParse(repo, revs[0])]);
  }
  const selected = new Set<Oid>();
  for (const rev of revs) {
    if (rev.includes('...')) {
      const [a, b] = rev.split('...');
      const ao = revParse(repo, a || 'HEAD');
      const bo = revParse(repo, b || 'HEAD');
      commitRange(repo, ao, bo).forEach((o) => selected.add(o));
      commitRange(repo, bo, ao).forEach((o) => selected.add(o));
    } else if (rev.includes('..')) {
      const [a, b] = rev.split('..');
      const ao = revParse(repo, a || 'HEAD');
      const bo = revParse(repo, b || 'HEAD');
      commitRange(repo, ao, bo).forEach((o) => selected.add(o));
    } else {
      walkHistory(repo, [revParse(repo, rev)]).forEach((o) => selected.add(o));
    }
  }
  // Newest first, matching the order walkHistory would give.
  return [...selected].sort((a, b) =>
    readCommit(repo, b).committer.timestamp - readCommit(repo, a).committer.timestamp || (a < b ? -1 : 1));
}

/** True when a commit's change adds or removes a line containing `needle`. */
function commitTouches(repo: Repository, oid: Oid, needle: string): boolean {
  const c = readCommit(repo, oid);
  const before = flatTreeOfCommit(repo, c.parents[0] ?? null);
  const after = flatTreeOfCommit(repo, oid);
  for (const p of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[p] === after[p]) continue;
    const a = before[p] ? readBlob(repo, before[p]).content : '';
    const b = after[p] ? readBlob(repo, after[p]).content : '';
    if (a.includes(needle) !== b.includes(needle)) return true;
  }
  return false;
}

function decorate(repo: Repository, oid: Oid): string {
  const refs = refsAt(repo, oid);
  const isHead = headOid(repo) === oid;
  const parts: string[] = [];
  if (isHead && !isDetached(repo)) {
    const branch = currentBranchName(repo);
    parts.push(`HEAD -> ${branch}`);
    for (const r of refs) if (r.label !== branch) parts.push(r.kind === 'tag' ? `tag: ${r.label}` : r.label);
  } else {
    for (const r of refs) parts.push(r.kind === 'tag' ? `tag: ${r.label}` : r.label);
  }
  return parts.length ? ` (${parts.join(', ')})` : '';
}

const show: CommandSpec = {
  name: 'show', summary: 'Show a commit and the change it introduced',
  syntax: 'git show <commit> [--stat]', flags: [{ long: 'stat', arg: 'none' }, { long: 'shortstat', arg: 'none' }], concepts: ['commit-object', 'diff'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    // IMP-042: `git show HEAD~1:README.md` prints that revision's file.
    const revPath = (args.positionals[0] ?? '').match(/^(.+):([^:]+)$/);
    if (revPath && !/^[0-9a-f]{4,40}$/.test(revPath[1])) {
      const at = tryRevParse(repo, revPath[1]);
      if (at) {
        const blob = flatTreeOfCommit(repo, at)[revPath[2]];
        if (!blob) throw E.pathspecNotMatch(revPath[2]);
        out.line(...readBlob(repo, blob).content.replace(/\n$/, '').split('\n'));
        return;
      }
    }
    const oid = revParse(repo, args.positionals[0] ?? HEAD);
    const obj = readObject(repo, oid);
    if (!obj || obj.type !== 'commit') {
      // `git show <blob>` prints the blob in real git; a tree lists. Neither is an internal error.
      if (obj?.type === 'blob') { out.line(...obj.content.replace(/\n$/, '').split('\n')); return; }
      if (obj?.type === 'tree') { out.line(...obj.entries.map((e) => `${e.mode} ${e.oid}\t${e.name}`)); return; }
      throw E.unknownRevision(args.positionals[0] ?? HEAD);
    }
    const c = readCommit(repo, oid);
    out.line(`commit ${oid}${decorate(repo, oid)}`);
    if (c.parents.length > 1) out.line(`Merge: ${c.parents.map(short).join(' ')}`);
    out.line(`Author: ${c.author.name} <${c.author.email}>`);
    out.line(`Date:   ${formatDate(c.author.timestamp)}`);
    out.line('');
    for (const l of c.message.split('\n')) out.line(`    ${l}`);
    out.line('');
    const before = flatTreeOfCommit(repo, c.parents[0] ?? null);
    const after = flatTreeOfCommit(repo, oid);
    if (args.flags.stat !== undefined || args.flags.shortstat !== undefined) {
      const diffs = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((p) => before[p] !== after[p])
        .map((p) => unifiedDiff(p, before[p] ? readBlob(repo, before[p]).content : '', after[p] ? readBlob(repo, after[p]).content : ''));
      if (args.flags.stat !== undefined) out.line(...renderStat(diffs));
      else if (diffs.length) out.line(summaryLine({ files: diffs.length, insertions: diffs.reduce((n, d) => n + d.insertions, 0), deletions: diffs.reduce((n, d) => n + d.deletions, 0) }));
      return;
    }
    for (const p of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[p] === after[p]) continue;
      out.line(...unifiedDiff(p,
        before[p] ? readBlob(repo, before[p]).content : '',
        after[p] ? readBlob(repo, after[p]).content : '').hunks);
    }
  },
};

const diff: CommandSpec = {
  name: 'diff', summary: 'Compare the three trees against each other',
  syntax: 'git diff [--staged]',
  flags: [
    { long: 'staged', arg: 'none' }, { long: 'cached', arg: 'none' }, { long: 'stat', arg: 'none' }, { long: 'shortstat', arg: 'none' },
  ],
  concepts: ['three-trees', 'diff'],
  readonly: true,
  handler: ({ world, args, out }) => {
    const repo = requireRepo(world);
    const head = headOid(repo);
    const staged = hasFlag(args, 'staged', 'cached');
    const dashDashAt = args.raw.search(/\s--(\s|$)/);
    // IMP-181: a rev range (`A..B` / `A...B`) is not a rev, so without this it
    // falls through tryRevParse below and is misread as a pathspec matching no
    // file — `git diff A...B` then exits 0 with no output. Real git diffs
    // A..B as a plain tree diff and A...B against the merge-base; the
    // three-dot form is refused honestly here instead of faked (spec choice),
    // while A..B expands to its two sides so the suggested form really works.
    // Only tokens before `--` count: after it, `...` is an ordinary pathspec.
    const preDashDash = dashDashAt === -1 ? args.raw : args.raw.slice(0, dashDashAt);
    const isRangeToken = (x: string) => x.includes('..') && preDashDash.includes(x);
    // IMP-293: classify each range token by its dot-runs. A single run of
    // exactly `..` is well-formed (expanded below); a single run of 3+ dots
    // is the symmetric form (IMP-181, extended here to `A....B` whose split
    // on the first `...` used to garble the suggestion to `.feature..main`);
    // more than one run (`A..B..C`, `A...B..C`, ...) is malformed — real git
    // exits 128 naming the whole token, so never truncate it to `A..B`.
    for (const p of args.positionals) {
      if (!isRangeToken(p)) continue;
      const runs = [...p.matchAll(/\.{2,}/g)];
      if (runs.length !== 1) {
        throw new GitError([
          `fatal: ambiguous argument '${p}': unknown revision or path not in the working tree.`,
          `error: '${p}' is a malformed range; a diff range has exactly one '..' or '...' separator.`,
        ], 128, [], 'malformed-range');
      }
      const run = runs[0][0];
      if (run.length >= 3) {
        const at = runs[0].index ?? 0;
        const from = p.slice(0, at) || 'HEAD';
        const to = p.slice(at + run.length) || 'HEAD';
        throw E.shell(`error: the symmetric form '${p}' (A...B) is unsupported for git diff in this simulator. Use 'git diff ${from}..${to}' or 'git diff ${to}..${from}' instead.`);
      }
    }
    const pathFilters = dashDashAt === -1
      ? args.positionals.filter((x) => tryRevParse(repo, x) === null && !isRangeToken(x))
      : args.raw.slice(dashDashAt).trim().split(/\s+/).slice(1);
    const revArgs: string[] = [];
    for (const x of args.positionals) {
      if (isRangeToken(x)) {
        const [a, b] = x.split('..');
        revArgs.push(a || 'HEAD', b || 'HEAD');
      } else if (tryRevParse(repo, x) !== null) revArgs.push(x);
    }
    const wantStat = args.flags.stat !== undefined;
    const wantShortstat = args.flags.shortstat !== undefined;

    // IMP-293: `--cached`/`--staged` accepts at most one commit in real git;
    // two revs (separate args or an expanded `A..B`) exit 129 with usage, not
    // a staged-vs-first-rev diff silently ignoring the second. An unknown
    // rev still fails 128 first, as real git resolves revisions before the
    // usage check (separate unknown args never reach revArgs, and range
    // sides are resolved here before the refusal).
    if (staged && revArgs.length >= 2) {
      for (const r of revArgs) revParse(repo, r);
      throw new GitError([
        'usage: git diff [<options>] [<commit>] [--] [<path>...]',
        '     or: git diff [<options>] --cached [--merge-base] [<commit>] [--] [<path>...]',
        '     or: git diff [<options>] [--merge-base] <commit> [<commit>...] <commit> [--] [<path>...]',
        '     or: git diff [<options>] <commit>...<commit> [--] [<path>...]',
        '     or: git diff [<options>] <blob> <blob>',
        '     or: git diff [<options>] --no-index [--] <path> <path>',
      ], 129, [], 'diff-usage');
    }

    interface Change { path: string; before: string; after: string }
    const changes: Change[] = [];
    const collect = (left: Record<string, Oid>, right: Record<string, Oid>, rightIsWorktree: boolean) => {
      const tracked = new Set(Object.keys(indexFlat(repo.index)));
      for (const path of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
        if (left[path] === right[path] || !pathMatches(path, pathFilters)) continue;
        if (rightIsWorktree && !tracked.has(path) && left[path] === undefined) continue;
        const before = left[path] ? readBlob(repo, left[path]).content : '';
        const after = rightIsWorktree
          ? (repo.worktree.files[path] ?? '')
          : (right[path] ? readBlob(repo, right[path]).content : '');
        changes.push({ path, before, after });
      }
    };

    if (staged && revArgs.length) {
      // IMP-069: `git diff --cached <rev>` compares <rev> against the index.
      collect(flatTreeOfCommit(repo, revParse(repo, revArgs[0])), indexFlat(repo.index), false);
    } else if (revArgs.length && !staged) {
      // `git diff <rev>` (worktree vs rev, e.g. HEAD) or `git diff <a> <b>`.
      const left = flatTreeOfCommit(repo, revParse(repo, revArgs[0]));
      if (revArgs[1]) collect(left, flatTreeOfCommit(repo, revParse(repo, revArgs[1])), false);
      else collect(left, worktreeFlat(repo), true);
    } else {
      // The three-tree matrix: --staged is index vs HEAD, plain diff is worktree vs index.
      collect(
        staged ? flatTreeOfCommit(repo, head) : indexFlat(repo.index),
        staged ? indexFlat(repo.index) : worktreeFlat(repo),
        !staged,
      );
    }

    const diffs = changes.map((c) => unifiedDiff(c.path, c.before, c.after));
    if (wantStat) out.line(...renderStat(diffs));
    else if (wantShortstat) {
      if (diffs.length) out.line(summaryLine({ files: diffs.length, insertions: diffs.reduce((n, d) => n + d.insertions, 0), deletions: diffs.reduce((n, d) => n + d.deletions, 0) }));
    } else {
      for (const d of diffs) out.line(...d.hunks);
    }
  },
};

register(init, add, rm, mv, commit, statusCmd, log, show, diff);
export { stagePath, resolvePathspecs, decorate, statBetween };
