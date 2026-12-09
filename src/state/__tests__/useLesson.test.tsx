// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useEngine } from '../useEngine';
import { useLesson } from '../useLesson';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

type EngineApi = ReturnType<typeof useEngine>;
type LessonApi = ReturnType<typeof useLesson>;
let api: { engine: EngineApi; lesson: LessonApi } | null = null;

function Harness() {
  const engine = useEngine();
  const lesson = useLesson(engine.world, engine.reset);
  api = { engine, lesson };
  return null;
}

function mountHarness(): () => void {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(<Harness />); });
  return () => { act(() => { root.unmount(); }); container.remove(); };
}

function enterLesson(id: string): void {
  act(() => { api!.lesson.enterLesson(id); });
}

/** Mirrors App.tsx: run through the engine, then observe the result. */
function runCommand(command: string): void {
  act(() => {
    const result = api!.engine.run(command);
    if (result) api!.lesson.observe(result);
  });
}

function stepIndex(): number {
  return api!.lesson.stepIndex;
}

describe('useLesson step-scoped history (IMP-206)', () => {
  let unmount: () => void;

  beforeEach(() => {
    localStorage.clear();
    unmount = mountHarness();
    enterLesson('git-status');
  });

  afterEach(async () => {
    unmount();
    api = null;
    // saveProgress debounces for 300ms; let any pending write land, then
    // clear, so one test's progress cannot leak into the next test's seed.
    await new Promise((r) => setTimeout(r, 350));
    localStorage.clear();
  });

  it('a command satisfying step 1 does not satisfy step 2 on an unrelated command', () => {
    const steps = api!.lesson.lesson.steps;
    // Step 1 (clean): `git status`.
    runCommand(steps[0].suggested[0]);
    expect(stepIndex()).toBe(1);

    // Step 2 (dirty) needs both the edit and its own `git status`. Running
    // only the edit (an unrelated command for this step's ranCommand check)
    // must not pass on the `git status` run during step 1.
    runCommand(steps[1].suggested[0]);
    expect(stepIndex()).toBe(1);
    expect(api!.lesson.completedSteps).not.toContain(steps[1].id);
  });

  it('the correct command run during the step still passes, including the triggering command', () => {
    const steps = api!.lesson.lesson.steps;
    runCommand(steps[0].suggested[0]);
    expect(stepIndex()).toBe(1);

    runCommand(steps[1].suggested[0]);
    runCommand(steps[1].suggested[1]);
    expect(stepIndex()).toBe(2);
    expect(api!.lesson.completedSteps).toContain(steps[1].id);
  });

  it('reset-step clears step history so pre-reset commands cannot satisfy the step', () => {
    const steps = api!.lesson.lesson.steps;
    runCommand(steps[0].suggested[0]);
    expect(stepIndex()).toBe(1);

    // `git status` before the edit does not pass step 2, but it is in this
    // step's history until the step is reset.
    runCommand(steps[1].suggested[1]);
    expect(stepIndex()).toBe(1);

    act(() => { api!.lesson.resetStep(); });

    // After the rewind, the edit alone must not pass on the pre-reset status.
    runCommand(steps[1].suggested[0]);
    expect(stepIndex()).toBe(1);

    runCommand(steps[1].suggested[1]);
    expect(stepIndex()).toBe(2);
  });

  it('IMP-209: exposed step context is step-sliced with the true step-start world', () => {
    // Drive to the last step ('ignored') of cleaning-untracked: the
    // previous step ('force') passes on `git clean -f`.
    act(() => { api!.lesson.enterLesson('cleaning-untracked'); });
    const cleanSteps = api!.lesson.lesson.steps;
    for (const step of cleanSteps.slice(0, 4)) {
      for (const cmd of step.suggested) runCommand(cmd);
    }
    expect(api!.lesson.stepIndex).toBe(4);
    const atEntry = api!.lesson.checkContext;
    // The `git clean -f` that passed 'force' belongs to the previous step:
    // step-sliced history for 'ignored' starts empty (IMP-206), while
    // lastCommand/lastResult still name the actual triggering command.
    expect(atEntry.history).toEqual([]);
    expect(atEntry.lastCommand).toBe('git clean -f');
    expect(atEntry.lastResult?.command).toBe('git clean -f');
    expect(atEntry.worldAtStepStart).toBe(api!.engine.world);

    // A wrong in-step command joins this step's history; the step-start
    // world stays put.
    runCommand('git clean -f');
    expect(api!.lesson.stepIndex).toBe(4);
    const afterWrong = api!.lesson.checkContext;
    expect(afterWrong.history.map((h) => h.command)).toEqual(['git clean -f']);
    expect(afterWrong.lastCommand).toBe('git clean -f');
    expect(afterWrong.worldAtStepStart).toBe(atEntry.worldAtStepStart);

    act(() => { api!.lesson.resetStep(); });
    const afterReset = api!.lesson.checkContext;
    expect(afterReset.history).toEqual([]);
    expect(afterReset.lastCommand).toBe('');
    expect(afterReset.lastResult).toBeNull();
    expect(afterReset.worldAtStepStart).toBe(api!.engine.world);
  });

  it('IMP-289: resetStep after completion is a no-op (world and transcript preserved)', () => {
    const steps = api!.lesson.lesson.steps;
    for (const step of steps) {
      for (const cmd of step.suggested) runCommand(cmd);
    }
    expect(api!.lesson.lessonComplete).toBe(true);

    // Post-completion experimentation adds transcript entries.
    runCommand('git status');
    const worldBefore = api!.engine.world;
    const entriesBefore = api!.engine.entries.length;
    expect(entriesBefore).toBeGreaterThan(0);

    act(() => { api!.lesson.resetStep(); });

    // Pre-fix this restored the final snapshot and cleared entries; the
    // step-start world after completion is that final snapshot, so a
    // post-completion reset-step must do nothing at all.
    expect(api!.engine.world).toBe(worldBefore);
    expect(api!.engine.entries.length).toBe(entriesBefore);
  });
});
