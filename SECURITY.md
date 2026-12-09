# Security policy

## Scope

GitLearn is a fully client-side static site. It has no server, no accounts,
and no network calls beyond loading its own bundled assets and the Google
Fonts stylesheet. Nothing you type is sent anywhere: the Git simulator runs
entirely in your browser, and the only persisted data is your learning
progress in `localStorage` under the key `gitlearn.progress.v1`
(lesson/step completion, hints used, prediction choices, and whether you
have seen the intro).

## Reporting

Please report vulnerabilities privately via GitHub's "Report a vulnerability"
button on the Security tab of this repository, rather than opening a public
issue. Include reproduction steps and impact.

## Threat model notes for contributors

- Lesson text is rendered by a small in-repo Markdown renderer
  (`src/ui/Lesson/Markdown.tsx`). It escapes all HTML, including quotes —
  keep it that way; never add raw-HTML passthrough.
- Learner input reaches the engine as a command string. The engine caps
  command length/argument counts and diff sizes, rejects prototype-polluting
  and escaping paths, and refuses unbounded alias recursion
  (`src/engine/execute.ts`, `src/engine/worktree.ts`).
- Stored progress is deep-validated on load (`src/curriculum/progress.ts`):
  corrupt or type-confused storage must degrade to defaults, never throw.
- Production dependencies are audited in CI (`npm run audit:prod`).
  Dev-only advisories in the test runner are tracked there but do not ship.
