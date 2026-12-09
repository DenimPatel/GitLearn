import { describe, expect, it } from 'vitest';
import { LESSONS, MODULES } from '../lessons';
import { SCENARIOS } from '../scenarios';
import { runScenario } from '../runScenario';
import { execute } from '../../engine/execute';
import { CONCEPTS_BY_ID } from '../concepts';
import type { CheckContext } from '../types';
import type { CommandResult, World } from '../../engine/types';

describe('scenarios', () => {
  for (const scenario of SCENARIOS) {
    it(`"${scenario.id}" builds without error`, () => {
      expect(runScenario(scenario.id).local).toBeDefined();
    });
  }

  it('are deterministic', () => {
    for (const s of SCENARIOS) {
      expect(JSON.stringify(runScenario(s.id))).toBe(JSON.stringify(runScenario(s.id)));
    }
  });
});

describe('lessons', () => {
  it('have unique ids and valid scenarios', () => {
    const ids = LESSONS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const l of LESSONS) {
      expect(() => runScenario(l.scenario), `${l.id} scenario`).not.toThrow();
    }
  });

  it('reference only concepts that exist in the inventory', () => {
    for (const l of LESSONS) {
      for (const id of l.concepts) {
        expect(CONCEPTS_BY_ID[id], `lesson "${l.id}" references unknown concept "${id}"`).toBeDefined();
      }
    }
  });

  it('have predictions whose answer index is in range', () => {
    for (const l of LESSONS) {
      if (!l.prediction) continue;
      expect(l.prediction.answerIndex).toBeGreaterThanOrEqual(0);
      expect(l.prediction.answerIndex).toBeLessThan(l.prediction.options.length);
    }
  });

  /**
   * The most valuable test in the suite. For every lesson: build its scenario,
   * run each step's own suggested commands in order, and assert the step's check
   * then passes. It proves the curriculum and the engine agree, so the engine can
   * be refactored with confidence — and it forces every `suggested` list to be a
   * genuinely correct answer rather than an approximate one.
   */
  for (const lesson of LESSONS) {
    it(`"${lesson.title}" is completable by its own suggested commands`, () => {
      let world: World = runScenario(lesson.scenario);
      const history: CommandResult[] = [];

      // IMP-049: boss-level is deliberately unguided — there is no suggested
      // command to replay, so assert its honesty instead of completability.
      if (lesson.id === 'boss-level') {
        for (const step of lesson.steps) expect(step.suggested, `boss step ${step.id}`).toEqual([]);
        return;
      }
      for (const step of lesson.steps) {
        const worldAtStepStart = world;
        // IMP-206: mirror useLesson's step-scoped history — a step's check
        // sees only the commands run during that step, so a lesson cannot
        // pass replay by relying on an earlier step's command. (`history`
        // above stays lesson-wide only for the failure message below.)
        const stepHistory: CommandResult[] = [];
        for (const cmd of step.suggested) {
          const result = execute(world, cmd);
          history.push(result);
          stepHistory.push(result);
          world = result.world;
        }
        const ctx: CheckContext = {
          lastCommand: step.suggested[step.suggested.length - 1] ?? '',
          lastResult: stepHistory[stepHistory.length - 1] ?? null,
          history: stepHistory,
          worldAtStepStart,
        };
        expect(
          step.check(world, ctx),
          `lesson "${lesson.id}" step "${step.id}" did not pass after running:\n` +
            step.suggested.map((s) => `  $ ${s}`).join('\n') +
            '\nlast stderr: ' + (history[history.length - 1]?.stderr.join(' ') ?? '(none)'),
        ).toBe(true);
      }
    });
  }
});

describe('IMP-207 step checks are false at step entry', () => {
  /**
   * Allowlist of steps whose check is already true in the step-start world
   * (empty step history, no last command/result), so any first command in
   * the step advances them without the taught action. Each entry was
   * verified empirically by evaluating the check at entry over the replay
   * progression (reports/impl-IMP-207.md). IMP-208 repairs the first six
   * entries (teamwork rebase, undo clean, merge-no-ff prep, bisect tests)
   * and empties them; the remaining genuine entries need a follow-up repair
   * beyond IMP-208's current scope. boss-level/resume is a replay artifact
   * (see its entry below), not a live defect or a repair target. A stale entry (step no longer entry-true, or
   * unknown) fails this test, so repaired steps must be removed from here.
   */
  const ENTRY_TRUE_AT_ENTRY: Record<string, string> = {
    // IMP-208 scope:
    'the-push-you-have-to-force/rebase':
      "check is onBranch('add-login') and feature-needs-rebase ends on add-login, so it is true before `git rebase main`",
    'force-with-lease/rebase':
      "same check and scenario as the-push-you-have-to-force/rebase: true before `git rebase main`",
    'cleaning-untracked/status':
      "check is hasUntracked('notes.txt') and untracked-mess starts with notes.txt untracked, so it is true before `git status`",
    'merge-no-ff/prep':
      "check is onBranch('main') and two-branches starts on main, so it is true before the switch/commit/switch-back sequence",
    'finding-with-bisect/first-test':
      "check is fileContains('app.txt', 'OK'); the start step's bisect checkout already landed on an OK midpoint before this step marks anything",
    'finding-with-bisect/second-test':
      "check is fileContains('app.txt', 'OK'); the checkout after the first mark already shows OK before this step tests and marks",
    // Beyond IMP-208's current scope (follow-up repair needed):
    'restore-staged/stage':
      "check staged('app.js') only tests index presence; small-history's index already contains the tracked, clean app.js, so it is true before the edit/add",
    'restore-staged/unstage':
      "fileContains('app.js', '42') and not-clean are both already true after the stage step's edit+add, before unstaging",
    'three-way-merge/files':
      'feature.txt and docs.md both exist immediately after the merge and inspect steps, before `ls`; the check never requires ls to have run',
    'rebase-onto/look':
      "linearSince('topic') is true at entry (topic..HEAD is empty once HEAD is the topic tip), before `git log`",
    'fixup-and-autosquash/patch':
      "check staged('app.js') only tests index presence; fixup-history's index already contains the tracked, clean app.js",
    'comparing-ranges/discard':
      "fileContains('app.js', 'console.log(2)') remains true after the wip append, i.e. at entry, before `git restore` discards it",
    // boss-level replay artifact (live-entry-false; canonical route tested below):
    'boss-level/resume':
      "replay-entry-true / live-entry-false because boss suggested=[] leaves the replay entry world at the scenario world (notes.md contains 'half-finished', stash=0), while live entry after publish has stash=1 and committed notes.md text without 'half-finished' (park stashed the edit)",
  };

  it('every step check is false at step entry, except the documented allowlist', () => {
    const violations: string[] = [];
    const allowlistedSeen = new Set<string>();
    for (const lesson of LESSONS) {
      let world: World = runScenario(lesson.scenario);
      for (const step of lesson.steps) {
        // Every lesson is evaluated, including boss-level: its suggested
        // lists are [] (IMP-049), so its replay entry world stays at the
        // scenario world — the same progression the replay test uses.
        // boss-level/resume is allowlisted above for exactly that artifact;
        // the canonical-route test below covers its live entry worlds.
        // Entry ctx: the step-start world, empty step-scoped history, and
        // no last command/result yet — the state before the learner runs
        // anything in this step.
        const ctx: CheckContext = {
          lastCommand: '',
          lastResult: null,
          history: [],
          worldAtStepStart: world,
        };
        let entryTrue = false;
        try {
          entryTrue = step.check(world, ctx);
        } catch (e) {
          violations.push(
            `lesson "${lesson.id}" step "${step.id}" check threw at step entry: ${String(e)}`,
          );
        }
        if (entryTrue) {
          const key = `${lesson.id}/${step.id}`;
          if (key in ENTRY_TRUE_AT_ENTRY) allowlistedSeen.add(key);
          else {
            violations.push(
              `lesson "${lesson.id}" step "${step.id}" check is true at step entry: ${step.goal}`,
            );
          }
        }
        for (const cmd of step.suggested) {
          world = execute(world, cmd).world;
        }
      }
    }
    for (const key of Object.keys(ENTRY_TRUE_AT_ENTRY)) {
      if (!allowlistedSeen.has(key)) {
        violations.push(
          `stale allowlist entry "${key}" is no longer entry-true (or does not exist) — remove it: ${ENTRY_TRUE_AT_ENTRY[key]}`,
        );
      }
    }
    expect(
      violations,
      'step checks true at entry (or stale allowlist entries):\n' + violations.join('\n'),
    ).toEqual([]);
  });

  it('boss-level steps are false at live entry under the canonical continuous route', () => {
    // boss plays continuously in the live app, so its true step-start worlds
    // come from this route (the intro's shape), not from suggested replay.
    const boss = LESSONS.find((l) => l.id === 'boss-level')!;
    const route: Record<string, string[]> = {
      park: ['git stash push -m "park unfinished"'],
      integrate: ['git pull', 'echo "colour = green" > config.txt', 'git add config.txt', 'git commit -m "Resolve red/green collision"'],
      publish: ['git push origin main'],
      resume: ['git stash pop'],
    };
    let world: World = runScenario(boss.scenario);
    for (const step of boss.steps) {
      const entryCtx: CheckContext = { lastCommand: '', lastResult: null, history: [], worldAtStepStart: world };
      expect(step.check(world, entryCtx), `boss-level step "${step.id}" is true at live entry`).toBe(false);
      for (const cmd of route[step.id] ?? []) world = execute(world, cmd).world;
      expect(step.check(world, { ...entryCtx, worldAtStepStart: world }), `boss-level step "${step.id}" after canonical route`).toBe(true);
    }
  });
});

describe('IMP-212 content literals', () => {
  const lesson = (id: string) => {
    const found = LESSONS.find((l) => l.id === id);
    expect(found, `lesson "${id}"`).toBeDefined();
    return found!;
  };

  it('telling-git commit doneWhen counts the 4th commit (small-history has 3)', () => {
    const step = lesson('telling-git-who-you-are').steps.find((s) => s.id === 'commit');
    expect(step?.doneWhen).toBe('the commit count becomes 4');
  });

  it('gitignore doneWhen texts name secrets.env, never debug.log', () => {
    const steps = lesson('gitignore').steps;
    expect(steps.find((s) => s.id === 'noise')?.doneWhen).toContain('secrets.env');
    expect(steps.find((s) => s.id === 'ignore')?.doneWhen).toBe(
      'secrets.env no longer appears as untracked',
    );
    expect(JSON.stringify(steps)).not.toContain('debug.log');
  });

  it('fetch-refspec intro names add-login and outro has no glued typo', () => {
    const found = lesson('fetch-refspec');
    expect(found.intro).toContain('add-login:review');
    expect(found.intro).toContain('`add-login`');
    expect(found.intro).not.toContain('`feature`');
    expect(found.outro).toContain('general-purpose cherry-pick');
    expect(found.outro).not.toContain('general-purposeCherry-pick');
  });
});

describe('IMP-215 Git 3.0/hooks hedging and signing flag orderings', () => {
  const lesson = (id: string) => {
    const found = LESSONS.find((l) => l.id === id);
    expect(found, `lesson "${id}"`).toBeDefined();
    return found!;
  };

  it('presents unreleased Git 3.0/hooks items as planned, with an as-of caveat', () => {
    const whyMain = lesson('why-main-not-master');
    expect(whyMain.intro).not.toContain('Git 3.0 makes it the default');
    expect(whyMain.intro).toContain('expected to make it the default');
    expect(whyMain.intro).toContain('when this lesson was written');

    const switchLesson = lesson('switch-and-restore');
    expect(switchLesson.intro).not.toContain('Git 3.0 formally positions');
    expect(switchLesson.intro).toContain('expected to position');

    const git3 = lesson('git-3-defaults');
    expect(git3.intro).toContain('expected around the end of 2026');
    expect(git3.intro).toContain('may change');
    expect(git3.intro).not.toContain('New repositories use **SHA-256**');
    expect(git3.intro).not.toContain('becomes the default way refs are stored');
    expect(git3.intro).not.toContain('are formally the primary commands');
    expect(git3.intro).toContain('expected to use **SHA-256**');
    expect(git3.intro).toContain('expected to become the default');
    expect(git3.intro).toContain('expected to be formally positioned');

    const hooks = lesson('hooks');
    expect(hooks.intro).not.toContain('Git 2.54 added');
    expect(hooks.intro).toContain('planned to add **config-based hooks**');
    expect(hooks.intro).toContain('expected to report');
  });

  // Each form below reached the signing path in the engine when probed
  // (exit 0 with user.signingkey set, refusal without it): -S before or
  // after -m, the --gpg-sign long form (bare or =key), attached -Skey,
  // and bundled -aS.
  const signedForms = [
    'git commit -S -m "Add a signed line"',
    'git commit -m "Add a signed line" -S',
    'git commit --gpg-sign -m "Add a signed line"',
    'git commit -m "Add a signed line" --gpg-sign',
    'git commit -m "Add a signed line" --gpg-sign=somekey',
    'git commit -Ssomekey -m "Add a signed line"',
    'git commit -m "Add a signed line" -Ssomekey',
    'git commit -aS -m "Add a signed line"',
  ];

  const runSigningStep = (commitCmd: string, withKey = true) => {
    const signing = lesson('signing');
    const step = signing.steps.find((s) => s.id === 'sign-commit')!;
    let world = runScenario(signing.scenario);
    const setup = [
      'git config gpg.format ssh',
      ...(withKey ? ['git config user.signingkey ~/.ssh/id_ed25519.pub'] : []),
      'git config commit.gpgsign true',
    ];
    for (const cmd of setup) world = execute(world, cmd).world;
    const worldAtStepStart = world;
    const history: CommandResult[] = [];
    for (const cmd of ['echo "signed work" >> README.md', 'git add README.md', commitCmd]) {
      const result = execute(world, cmd);
      history.push(result);
      world = result.world;
    }
    const ctx: CheckContext = {
      lastCommand: commitCmd,
      lastResult: history[history.length - 1] ?? null,
      history,
      worldAtStepStart,
    };
    return step.check(world, ctx);
  };

  for (const form of signedForms) {
    it(`signing step passes for ${form}`, () => {
      expect(runSigningStep(form), form).toBe(true);
    });
  }

  it('signing step rejects an unsigned commit and a quoted -S mention', () => {
    expect(runSigningStep('git commit -m "Add a signed line"')).toBe(false);
    expect(runSigningStep('git commit -m "mention -S here"')).toBe(false);
  });

  it('signing step rejects -S when no signing key is configured (engine refuses)', () => {
    expect(runSigningStep('git commit -m "Add a signed line" -S', false)).toBe(false);
  });
});

describe('curriculum shape', () => {
  it('counts are stable and match the README (IMP-039)', async () => {
    const { default: readme } = await import('../../../README.md?raw');
    const steps = LESSONS.reduce((n, l) => n + l.steps.length, 0);
    expect(LESSONS.length).toBeGreaterThan(0);
    expect(readme, 'README lesson count drifted from the curriculum').toContain(`${LESSONS.length} lessons`);
    expect(steps).toBeGreaterThan(LESSONS.length * 2);
  });

  it('locks index.html lesson/module counts to the curriculum (IMP-262)', async () => {
    const { default: indexHtml } = await import('../../../index.html?raw');
    const lessonCounts = [...indexHtml.matchAll(/(\d+) (?:interactive )?lessons\b/g)].map((m) =>
      Number(m[1]),
    );
    expect(
      lessonCounts.length,
      'index.html should state the lesson count in both meta descriptions',
    ).toBeGreaterThanOrEqual(2);
    for (const n of lessonCounts) {
      expect(n, `index.html says ${n} lessons but LESSONS.length is ${LESSONS.length}`).toBe(
        LESSONS.length,
      );
    }
    const moduleCounts = [...indexHtml.matchAll(/(\d+) modules\b/g)].map((m) => Number(m[1]));
    expect(moduleCounts.length, 'index.html should state the module count').toBeGreaterThanOrEqual(1);
    for (const n of moduleCounts) {
      expect(n, `index.html says ${n} modules but MODULES.length is ${MODULES.length}`).toBe(
        MODULES.length,
      );
    }
  });

  it('covers every concept in the inventory with at least one lesson', () => {
    const covered = new Set(LESSONS.flatMap((l) => l.concepts));
    const uncovered = Object.keys(CONCEPTS_BY_ID).filter((id) => !covered.has(id));
    expect(uncovered, `concepts with no lesson: ${uncovered.join(', ')}`).toEqual([]);
  });

  it('groups into modules in order', () => {
    expect(MODULES.map((m) => m.module)).toEqual([
      'why', 'snapshots', 'undo', 'branching', 'toolkit', 'investigating', 'distributed',
      'github', 'teamwork', 'scale', 'modern', 'synthesis',
    ]);
  });
});
