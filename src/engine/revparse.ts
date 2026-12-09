import { readCommit } from './objects';
import { E } from './errors';
import { HEAD, branchRef, headOid, remotesPrefix, resolveRefToOid, tagRef } from './refs';
import type { GitObject, Oid, Repository } from './types';

/**
 * Resolves a revision string to a commit id.
 * Supported grammar: HEAD, a branch/tag/remote-tracking name, a full or
 * abbreviated oid, ~n, ^n, @{n} (reflog), @{-1} (previous branch), stash@{n}.
 * Anything else gets git's real "unknown revision" error rather than a guess.
 */
export function revParse(repo: Repository, rev: string): Oid {
  const oid = tryRevParse(repo, rev);
  if (!oid) throw E.unknownRevision(rev);
  return oid;
}

export function tryRevParse(repo: Repository, rev: string): Oid | null {
  if (!rev) return null;

  // Trailing ~n / ^n suffixes, applied right to left.
  const m = rev.match(/^(.*?)((?:[~^]\d*)+)$/);
  if (m && m[1]) {
    let oid: Oid | null = tryRevParse(repo, m[1]);
    if (!oid) return null;
    const steps = m[2].match(/[~^]\d*/g) ?? [];
    for (const s of steps) {
      const n = s.length > 1 ? parseInt(s.slice(1), 10) : 1;
      if (s[0] === '~') {
        for (let i = 0; i < n; i++) {
          const c: GitObject | undefined = repo.objects[oid!];
          if (!c || c.type !== 'commit' || !c.parents.length) return null;
          oid = c.parents[0];
        }
      } else {
        if (n === 0) continue; // HEAD^0 is HEAD itself in real git
        const c: GitObject | undefined = repo.objects[oid!];
        if (!c || c.type !== 'commit') return null;
        const p: Oid | undefined = c.parents[n - 1];
        if (!p) return null;
        oid = p;
      }
    }
    return oid;
  }

  // IMP-091: `<rev>^{}` / `<rev>^{commit}` peel annotated tags to their commit.
  const peel = rev.match(/^(.+)\^\{(commit|tag)?\}$/);
  if (peel) {
    const base = tryRevParse(repo, peel[1]);
    if (!base) return null;
    let oid = base;
    // tryRevParse may already have dereferenced; peel any tag chain explicitly.
    for (;;) {
      const o: GitObject | undefined = repo.objects[oid];
      if (o?.type === 'tag') { oid = o.object; continue; }
      break;
    }
    return repo.objects[oid]?.type === 'commit' ? oid : null;
  }

  // IMP-091: `<branch>@{upstream}` / `@{u}` — the tracking branch.
  const upstreamMatch = rev.match(/^(.*)@\{(upstream|u)\}$/);
  if (upstreamMatch) {
    const [, name] = upstreamMatch;
    let branchFull: string | null = null;
    if (name === '') {
      const head = repo.refs[HEAD];
      branchFull = head?.kind === 'symbolic' ? head.target : null;
    } else {
      branchFull = resolveRefName(repo, name);
    }
    if (!branchFull) return null;
    const up = repo.upstream[branchFull];
    if (!up) return null;
    const oid = resolveRefToOid(repo, up);
    return oid ? derefTag(repo, oid) : null;
  }

  // Reflog and previous-branch syntax.
  const at = rev.match(/^(.*)@\{(-?\d+)\}$/);
  if (at) {
    const [, name, nRaw] = at;
    const n = parseInt(nRaw, 10);
    if (name === '' && n < 0) return null;
    if (name === 'stash') return repo.stash[n]?.oid ?? null;
    if (n < 0) {
      // @{-1}: the branch we were on before the current one.
      const log = repo.reflogs[HEAD] ?? [];
      let hops = -n;
      for (const entry of log) {
        const from = entry.message.match(/^checkout: moving from (\S+) to /);
        if (from && --hops === 0) return tryRevParse(repo, from[1]);
      }
      return null;
    }
    const full = name === '' || name === 'HEAD' ? HEAD : resolveRefName(repo, name);
    const log = full ? repo.reflogs[full] : undefined;
    return log?.[n]?.after ?? null;
  }

  if (rev === HEAD) return headOid(repo);

  const refName = resolveRefName(repo, rev);
  if (refName) {
    const oid = resolveRefToOid(repo, refName);
    if (oid) return derefTag(repo, oid);
  }

  // Full or abbreviated object id.
  if (/^[0-9a-f]{4,40}$/.test(rev)) {
    const match = resolveAbbrevOid(repo, rev);
    if (match) return derefTag(repo, match);
  }

  return null;
}

/**
 * IMP-287: the one abbreviated-oid rule every surface shares — a unique
 * prefix resolves to that object whatever its type, and a prefix matching
 * more than one object (of any type) is ambiguous. Real git refuses such a
 * prefix identically in rev-parse and cat-file (exit 128); the old code
 * silently preferred a sole commit match, so the same prefix resolved via
 * rev-parse yet refused via cat-file. Throws E.ambiguousOid when ambiguous.
 */
export function resolveAbbrevOid(repo: Repository, rev: string): Oid | null {
  const matches = Object.keys(repo.objects).filter((o) => o.startsWith(rev));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw E.ambiguousOid(rev);
  return null;
}

/** An annotated tag resolves to the commit it points at. */
function derefTag(repo: Repository, oid: Oid): Oid {
  const o = repo.objects[oid];
  return o && o.type === 'tag' ? o.object : oid;
}

/** Maps a short name to a full ref name, in git's own precedence order. */
export function resolveRefName(repo: Repository, name: string): string | null {
  if (name === HEAD) return HEAD;
  for (const full of [name, tagRef(name), branchRef(name), remotesPrefix + name]) {
    if (repo.refs[full]) return full;
  }
  return null;
}

/** Commits reachable from `tip` but not from `exclude` — the `a..b` range. */
export function commitRange(repo: Repository, exclude: Oid | null, tip: Oid): Oid[] {
  const excluded = new Set<Oid>();
  if (exclude) {
    const stack = [exclude];
    while (stack.length) {
      const oid = stack.pop()!;
      if (excluded.has(oid) || !repo.objects[oid]) continue;
      excluded.add(oid);
      stack.push(...readCommit(repo, oid).parents);
    }
  }
  const out: Oid[] = [];
  const seen = new Set<Oid>();
  const stack = [tip];
  while (stack.length) {
    const oid = stack.pop()!;
    if (seen.has(oid) || excluded.has(oid) || !repo.objects[oid]) continue;
    seen.add(oid);
    out.push(oid);
    stack.push(...readCommit(repo, oid).parents);
  }
  // Oldest first, which is the order a rebase replays them in.
  return out.sort((a, b) => readCommit(repo, a).committer.timestamp - readCommit(repo, b).committer.timestamp);
}

/**
 * Real git ref-format component rules (`git check-ref-format`), as probed
 * against git itself: no empty component (`a//b`), no component starting
 * with `.` (`.foo`, `a/.foo`), no component ending in `.lock` (`foo.lock`,
 * `a/b.lock`, `foo.lock/bar`), no `..`, and the whole name may not end in
 * `.` (`foo.`). An intermediate component may end in `.` — `foo./bar` is
 * legal git — so only the final character is checked for that.
 */
const hasValidRefComponents = (n: string): boolean =>
  n !== '' && !n.startsWith('/') && !n.endsWith('/') && !n.endsWith('.')
  && !n.includes('//') && !n.includes('..')
  && n.split('/').every((c) => c !== '' && !c.startsWith('.') && !c.endsWith('.lock'));

// IMP-291: `@` and `+` join the charset (real git 2.43, probed in /tmp:
// `git branch foo@bar|foo+bar|@a|a@|+foo|foo+|a/@b|@/b` all exit 0), while
// `~ ^ : ? * [ \` space and control chars stay excluded by omission.
const SHORT_REF_CHARSET = /^[A-Za-z0-9._\-\/+@]+$/;

/**
 * Generic short ref name (tag, refspec destination, …): the charset above,
 * component rules, no leading `-`, no lone `@`, and no `@{` sequence anywhere
 * (`foo@{bar}`, `a@{b}`, `@{`, `a/@{b}` are refused by real git with exit 128).
 * A lone `@` is refused per IMP-291's spec — real git 2.43 in fact creates
 * `refs/heads/@`, but this simulator follows the spec's short-name rule.
 */
export const isValidShortRefName = (n: string): boolean =>
  SHORT_REF_CHARSET.test(n) && !n.startsWith('-') && n !== '@' && !n.includes('@{')
  && hasValidRefComponents(n);

/**
 * Porcelain branch creation names additionally refuse the exact name `HEAD`
 * (real git: `git branch HEAD`, `git switch -c HEAD`, `git checkout -b HEAD`
 * and rename-to-HEAD all exit 128 "is not a valid branch name"). Only the
 * exact, case-sensitive name is reserved — `head`, `Head`, `HEAD/foo` and
 * `a/HEAD` are accepted by real git and here.
 */
export const isValidBranchName = (n: string): boolean => n !== HEAD && isValidShortRefName(n);

/** Tag names share the short-ref charset but may be `HEAD` (real git parity). */
export const isValidTagName = isValidShortRefName;

/**
 * A full ref name (`refs/heads/x`, `refs/tags/v1.0`) — same component and
 * charset rules, plus no `@{`. This is the plumbing format real git checks
 * with `git check-ref-format refs/heads/<name>`: it accepts the component
 * `HEAD` (and `@`) there, so `refs/heads/HEAD` stays valid for update-ref /
 * symbolic-ref even though porcelain branch creation refuses the name `HEAD`.
 */
export const isValidRefName = (full: string): boolean =>
  full === HEAD
  || (full.startsWith('refs/') && SHORT_REF_CHARSET.test(full) && !full.includes('@{')
    && hasValidRefComponents(full));
