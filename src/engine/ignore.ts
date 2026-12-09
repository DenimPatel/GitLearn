/** A small .gitignore matcher: enough for build output, secrets and node_modules,
 *  which is all the curriculum needs. Supports *, ?, **, dir/, leading /, a
 *  slash anywhere (anchoring), and ! negation. (IMP-038) */

export function parseIgnore(content: string | undefined): string[] {
  if (!content) return [];
  return content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
}

function patternToRegExp(pattern: string): RegExp {
  let p = pattern;
  const anchoredStart = p.startsWith('/');
  if (anchoredStart) p = p.slice(1);
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.slice(0, -1);
  // Git anchors any pattern containing a slash (other than a trailing one).
  const anchored = anchoredStart || p.includes('/');

  let body = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      // ** crosses directory boundaries.
      if (p[i + 2] === '/') { body += '(?:.*/)?'; i += 2; }
      else { body += '.*'; i += 1; }
      continue;
    }
    if (c === '*') { body += '[^/]*'; continue; }
    if (c === '?') { body += '[^/]'; continue; }
    body += /[.+^${}()|[\]\\]/.test(c) ? '\\' + c : c;
  }

  // Unanchored patterns match at any depth; a directory match covers
  // everything under it. A dir-only pattern must not match a plain file.
  const prefix = anchored ? '^' : '^(?:.*/)?';
  const suffix = dirOnly ? '/.*$' : '(?:/.*)?$';
  return new RegExp(`${prefix}${body}${suffix}`);
}

export function isIgnored(path: string, patterns: string[]): boolean {
  let ignored = false;
  for (const raw of patterns) {
    // \# and \! are literal leading characters, not comment/negation.
    const literal = raw.startsWith('\\#') || raw.startsWith('\\!');
    const negate = !literal && raw.startsWith('!');
    const pattern = (negate ? raw.slice(1) : raw).replace(/^\\([#!])/, '$1');
    if (patternToRegExp(pattern).test(path)) ignored = !negate;
  }
  return ignored;
}
