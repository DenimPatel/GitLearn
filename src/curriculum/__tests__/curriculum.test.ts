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
