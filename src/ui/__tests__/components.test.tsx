// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { Prediction } from '../Lesson/Prediction';
import { LessonPanel } from '../Lesson/LessonPanel';
import { Markdown } from '../Lesson/Markdown';
import { ThreeTrees } from '../Panels/ThreeTrees';
import { Welcome } from '../Welcome/Welcome';
import { CommitGraph } from '../Graph/CommitGraph';
import { writeObject } from '../../engine/objects';
import { signature } from '../../engine/clock';
import { tagRef } from '../../engine/refs';
import App from '../../App';
import { LESSONS } from '../../curriculum/lessons';
import { runScenario } from '../../curriculum/runScenario';
import { execute } from '../../engine/execute';
import type { CommandResult, World } from '../../engine/types';
import type { CheckContext } from '../../curriculum/types';

// jsdom has no layout scrolling, but Terminal/CurriculumRail call these in effects.
if (typeof Element !== 'undefined') {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
}

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mount(el: React.ReactElement): {
  container: HTMLDivElement;
  unmount: () => void;
  rerender: (el: React.ReactElement) => void;
} {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(el); });
  return {
    container,
    unmount: () => { act(() => root.unmount()); container.remove(); },
    rerender: (next: React.ReactElement) => { act(() => { root.render(next); }); },
  };
}

describe('Prediction (IMP-155)', () => {
  const data = {
    question: 'What happens?',
    options: ['Nothing', 'It breaks', 'It works'],
    answerIndex: 2,
    explanation: 'It works, because reasons.',
  };

  it('clicking an option reports the choice and correctness', () => {
    const onAnswer = vi.fn();
    const { container, unmount } = mount(<Prediction data={data} onAnswer={onAnswer} />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(inputs.length).toBe(3);
    act(() => { inputs[2].click(); });
    expect(onAnswer).toHaveBeenCalledWith(2, true);
    expect(container.textContent).toContain('Right.');
    unmount();
  });

  it('hydrates a previously chosen answer without re-asking', () => {
    const onAnswer = vi.fn();
    const { container, unmount } = mount(<Prediction data={data} onAnswer={onAnswer} initialChoice={0} />);
    expect(container.textContent).toContain('Not quite.');
    expect(container.textContent).toContain('(your answer)');
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    act(() => { inputs[1].click(); });
    expect(onAnswer).not.toHaveBeenCalled();
    unmount();
  });

  it('IMP-242: clearing initialChoice (lesson reset) unlocks a re-answer and records the new choice', () => {
    const onAnswer = vi.fn();
    const { container, unmount, rerender } = mount(<Prediction data={data} onAnswer={onAnswer} initialChoice={0} />);
    let inputs = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(container.textContent).toContain('Not quite.');
    expect(inputs[0].disabled).toBe(true);
    // Lesson reset clears the stored choice: the prop drops to undefined and
    // the already-mounted component must unlock, not stay locked forever.
    rerender(<Prediction data={data} onAnswer={onAnswer} />);
    inputs = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(inputs[2].disabled).toBe(false);
    expect(container.textContent).not.toContain('Not quite.');
    act(() => { inputs[2].click(); });
    expect(onAnswer).toHaveBeenCalledWith(2, true);
    expect(container.textContent).toContain('Right.');
    unmount();
  });
});

describe('Markdown safety (IMP-155)', () => {
  it('escapes raw HTML in lesson text instead of injecting it', () => {
    const { container, unmount } = mount(
      <Markdown source={'Safe <img src=x onerror="alert(1)"> text and "quotes"'} />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    unmount();
  });

  it('renders headings and lists with real list semantics', () => {
    const { container, unmount } = mount(<Markdown source={'### Title\n\n- one\n- two'} />);
    expect(container.querySelector('h5')?.textContent).toBe('Title');
    expect(container.querySelectorAll('li').length).toBe(2);
    unmount();
  });
});

describe('ThreeTrees deleted files (IMP-110/155)', () => {
  it('shows a deleted tracked file with a restore fill', () => {
    let world = runScenario('one-commit');
    world = execute(world, 'rm README.md').world;
    const onFill = vi.fn();
    const { container, unmount } = mount(<ThreeTrees world={world} onFillCommand={onFill} />);
    expect(container.textContent).toContain('README.md');
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('README.md'));
    expect(btn).toBeDefined();
    expect(btn?.getAttribute('aria-label')).toContain('deleted');
    act(() => { btn?.click(); });
    expect(onFill).toHaveBeenCalledWith('git restore README.md');
    unmount();
  });
});

/** IMP-226: fill the suggested chip, then press Enter in the terminal input. */
function runWelcomeChip(container: HTMLDivElement, chip: string): void {
  const btn = [...container.querySelectorAll('button')]
    .find((b) => b.textContent?.trim() === chip);
  expect(btn).toBeDefined();
  act(() => { btn?.click(); });
  const input = container.querySelector<HTMLInputElement>('#gl-terminal-input');
  expect(input).not.toBeNull();
  act(() => {
    input?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}

describe('Welcome beats (IMP-226)', () => {
  it('explains the folder is empty after `ls` in an empty folder', () => {
    const { container, unmount } = mount(<Welcome onStart={() => {}} />);
    runWelcomeChip(container, 'ls');
    expect(container.textContent).toContain('folder is empty');
    unmount();
  });

  it('closing copy names the final modules, not rebasing', () => {
    const { container, unmount } = mount(<Welcome onStart={() => {}} />);
    runWelcomeChip(container, 'ls');
    runWelcomeChip(container, 'git status');
    expect(container.textContent).toContain(`${LESSONS.length} lessons`);
    expect(container.textContent).toContain('from your first commit to modern Git and putting it all together.');
    unmount();
  });
});

const PROGRESS_KEY = 'gitlearn.progress.v1';

function seedProgress(over: Record<string, unknown>): void {
  localStorage.setItem(PROGRESS_KEY, JSON.stringify({
    version: 1,
    steps: {},
    completedLessons: [],
    currentLessonId: null,
    hintsUsed: {},
    predictionsAnswered: {},
    predictionsChosen: {},
    seenIntro: false,
    ...over,
  }));
}

describe('App Welcome Continue flow (IMP-226)', () => {
  /** Poll inside act() so lazy Welcome resolution does not emit act warnings. */
  async function waitForWelcomeText(container: HTMLDivElement, text: string): Promise<void> {
    for (let i = 0; i < 100; i++) {
      if (container.textContent?.includes(text)) return;
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    expect(container.textContent).toContain(text);
  }

  afterEach(async () => {
    // saveProgress debounces for 300ms; let any pending write land, then clear,
    // so one test's progress cannot leak into the next test's storage seed.
    await new Promise((r) => setTimeout(r, 350));
    localStorage.clear();
  });

  it('brand-new user sees no Continue-instead button duplicating Skip intro', async () => {
    localStorage.clear();
    const { container, unmount } = mount(<App />);
    await waitForWelcomeText(container, 'Learn Git by running Git.');
    const cont = [...container.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Continue instead'));
    expect(cont).toBeUndefined();
    unmount();
  });

  it('Continue instead dismisses Welcome and lands on the resumed lesson', async () => {
    const target = LESSONS[2];
    localStorage.clear();
    seedProgress({
      seenIntro: true,
      currentLessonId: target.id,
      completedLessons: [LESSONS[0].id],
    });
    const { container, unmount } = mount(<App />);
    const replay = [...container.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Replay intro'));
    expect(replay).toBeDefined();
    act(() => { replay?.click(); });
    await waitForWelcomeText(container, 'Learn Git by running Git.');
    const cont = [...container.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Continue instead'));
    expect(cont).toBeDefined();
    act(() => { cont?.click(); });
    expect(container.textContent).not.toContain('Learn Git by running Git.');
    expect(container.textContent).toContain('GitLearn — learn Git by doing');
    const headings = [...container.querySelectorAll('h2')].map((h) => h.textContent);
    expect(headings).toContain(target.title);
    unmount();
  });
});

/** IMP-233: Previous-lesson navigation in LessonPanel. Mirrors Next: a real
 *  <button> (keyboard/ARIA consistent), labelled with the previous lesson
 *  title, disabled at the very first lesson only — previous is lesson-level
 *  (LESSONS[index-1]), so the first lesson of a module still has one. */
function findPreviousButton(container: HTMLDivElement): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => /previous/i.test(b.textContent ?? '')
      || /previous/i.test(b.getAttribute('aria-label') ?? '')
      || /previous/i.test(b.title ?? ''),
  );
}

function mountLessonPanel(over: {
  lessonIndex: number;
  onPrevious?: () => void;
  lessonComplete?: boolean;
  stepIndex?: number;
  completedSteps?: string[];
  onResetStep?: () => void;
  onResetLesson?: () => void;
  world?: World;
  checkContext?: CheckContext;
}) {
  const lesson = LESSONS[over.lessonIndex];
  const previous = LESSONS[over.lessonIndex - 1] ?? null;
  const onPrevious = over.onPrevious ?? vi.fn();
  return mount(
    <LessonPanel
      lesson={lesson}
      stepIndex={over.stepIndex ?? 0}
      completedSteps={over.completedSteps ?? []}
      lessonComplete={over.lessonComplete ?? false}
      hintLevel={0}
      lessonNumber={over.lessonIndex + 1}
      lessonTotal={LESSONS.length}
      onShowHint={() => {}}
      onFillCommand={() => {}}
      onResetStep={over.onResetStep ?? (() => {})}
      onResetLesson={over.onResetLesson ?? (() => {})}
      onPrevious={onPrevious}
      hasPrevious={!!previous}
      previousTitle={previous?.title ?? null}
      onNext={() => {}}
      hasNext={over.lessonIndex < LESSONS.length - 1}
      onPrediction={() => {}}
      world={over.world}
      checkContext={over.checkContext}
    />,
  );
}

describe('LessonPanel Previous lesson (IMP-233)', () => {
  it('first lesson: Previous is present but disabled and does not navigate', () => {
    const onPrevious = vi.fn();
    const { container, unmount } = mountLessonPanel({ lessonIndex: 0, onPrevious });
    const btn = findPreviousButton(container);
    expect(btn).toBeDefined();
    expect(btn?.disabled).toBe(true);
    act(() => { btn?.click(); });
    expect(onPrevious).not.toHaveBeenCalled();
    unmount();
  });

  it('mid-course: Previous is labelled with the previous lesson title and click navigates', () => {
    const onPrevious = vi.fn();
    const { container, unmount } = mountLessonPanel({ lessonIndex: 2, onPrevious });
    const btn = findPreviousButton(container);
    expect(btn).toBeDefined();
    expect(btn?.disabled).toBe(false);
    expect(btn?.textContent).toContain(LESSONS[1].title);
    expect(btn?.getAttribute('aria-label') ?? '').toContain(LESSONS[1].title);
    act(() => { btn?.click(); });
    expect(onPrevious).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('first lesson of a module still has a Previous (lesson-level, not module-scoped)', () => {
    // LESSONS[3] opens the snapshots module; its previous is LESSONS[2].
    const onPrevious = vi.fn();
    const { container, unmount } = mountLessonPanel({ lessonIndex: 3, onPrevious });
    const btn = findPreviousButton(container);
    expect(btn).toBeDefined();
    expect(btn?.disabled).toBe(false);
    expect(btn?.textContent).toContain(LESSONS[2].title);
    act(() => { btn?.click(); });
    expect(onPrevious).toHaveBeenCalledTimes(1);
    unmount();
  });
});

describe('App Previous lesson wiring (IMP-233)', () => {
  afterEach(async () => {
    // Same debounce drain as the Welcome flow above (IMP-226).
    await new Promise((r) => setTimeout(r, 350));
    localStorage.clear();
  });

  it('clicking Previous in App loads the previous lesson fresh, down to the disabled first lesson', async () => {
    localStorage.clear();
    seedProgress({ seenIntro: true, currentLessonId: LESSONS[2].id });
    const { container, unmount } = mount(<App />);
    const headings = () => [...container.querySelectorAll('h2')].map((h) => h.textContent);
    expect(headings()).toContain(LESSONS[2].title);

    const prev1 = findPreviousButton(container);
    expect(prev1).toBeDefined();
    expect(prev1?.disabled).toBe(false);
    expect(prev1?.textContent).toContain(LESSONS[1].title);
    act(() => { prev1?.click(); });
    expect(headings()).toContain(LESSONS[1].title);

    const prev0 = findPreviousButton(container);
    expect(prev0?.disabled).toBe(false);
    expect(prev0?.textContent).toContain(LESSONS[0].title);
    act(() => { prev0?.click(); });
    expect(headings()).toContain(LESSONS[0].title);

    const prevFirst = findPreviousButton(container);
    expect(prevFirst).toBeDefined();
    expect(prevFirst?.disabled).toBe(true);
    unmount();
  });
});

/** IMP-242: a prediction is a lesson-scoped checkpoint. Reset lesson (full
 *  replay) clears only that lesson's saved prediction so it can be answered
 *  again and the new choice persists across reload. Reset step is a
 *  step-scoped world rewind only — it must leave the prediction locked.
 *  Un-reset lessons stay locked (hydration tests above). */
describe('Prediction lesson reset (IMP-242)', () => {
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 350));
    localStorage.clear();
  });

  function clickResetTwice(container: HTMLDivElement, label: string): void {
    const firstBtn = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === label);
    expect(firstBtn).toBeDefined();
    act(() => { firstBtn?.click(); });
    const confirmBtn = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === 'Click again to confirm');
    expect(confirmBtn).toBeDefined();
    act(() => { confirmBtn?.click(); });
  }

  it('Reset lesson unlocks and re-records; Reset step leaves prediction locked; reload keeps new choice', async () => {
    const target = LESSONS.find((l) => l.prediction);
    const other = LESSONS.find((l) => l.prediction && (!target || l.id !== target.id));
    if (!target?.prediction || !other?.prediction) throw new Error('need two prediction lessons');
    const pred = target.prediction;
    const wrong = (pred.answerIndex + 1) % pred.options.length;
    localStorage.clear();
    seedProgress({
      seenIntro: true,
      currentLessonId: target.id,
      predictionsAnswered: { [target.id]: false, [other.id]: true },
      predictionsChosen: { [target.id]: wrong, [other.id]: other.prediction.answerIndex },
    });
    const first = mount(<App />);
    const radios = () => first.container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios().length).toBe(pred.options.length);
    expect(radios()[wrong].disabled).toBe(true);
    expect(first.container.textContent).toContain('Not quite.');

    // Reset step: world/history rewind only, prediction stays locked.
    clickResetTwice(first.container, 'Reset step');
    expect(radios()[wrong].disabled).toBe(true);
    expect(first.container.textContent).toContain('Not quite.');

    // Reset lesson: prediction answerable again in the same mount.
    clickResetTwice(first.container, 'Reset lesson');
    expect(radios()[pred.answerIndex].disabled).toBe(false);
    expect(first.container.textContent).not.toContain('Not quite.');
    act(() => { radios()[pred.answerIndex].click(); });
    expect(first.container.textContent).toContain('Right.');
    first.unmount();

    // New choice persisted (debounced save), other lesson untouched.
    await new Promise((r) => setTimeout(r, 350));
    const saved = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '{}') as {
      predictionsChosen?: Record<string, number>;
      predictionsAnswered?: Record<string, boolean>;
    };
    expect(saved.predictionsChosen?.[target.id]).toBe(pred.answerIndex);
    expect(saved.predictionsAnswered?.[target.id]).toBe(true);
    expect(saved.predictionsChosen?.[other.id]).toBe(other.prediction.answerIndex);

    // Reload: fresh mount hydrates the new answer, locked.
    const second = mount(<App />);
    const radios2 = second.container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios2[pred.answerIndex].disabled).toBe(true);
    expect(second.container.textContent).toContain('Right.');
    second.unmount();
  });
});

/** IMP-289: after completion stepStartWorld is the final snapshot, so Reset
 *  step would only restore that snapshot and clear the transcript while
 *  doing nothing useful. Chosen behaviour (spec "absent/disabled"): Reset
 *  step is ABSENT when lessonComplete (not merely disabled), Reset lesson
 *  remains available, and the outro stays visible. Mid-lesson Reset step
 *  two-click confirm is unchanged. */
function findResetStepButton(container: HTMLDivElement): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.textContent ?? '').trim() === 'Reset step'
      || b.title === 'Undo back to the start of this step',
  );
}

function findResetLessonButton(container: HTMLDivElement): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.textContent ?? '').trim() === 'Reset lesson'
      || b.title === 'Rebuild this lesson from scratch',
  );
}

describe('LessonPanel Reset step after completion (IMP-289)', () => {
  it('complete: Reset step is absent, Reset lesson remains available and focusable, outro visible', () => {
    const onResetStep = vi.fn();
    const onResetLesson = vi.fn();
    const lesson = LESSONS[0];
    if (!lesson.outro) throw new Error('need a lesson with an outro');
    const { container, unmount } = mountLessonPanel({
      lessonIndex: 0,
      lessonComplete: true,
      stepIndex: lesson.steps.length,
      completedSteps: lesson.steps.map((s) => s.id),
      onResetStep,
      onResetLesson,
    });
    // Absent (hidden per spec) — no focusable/clickable Reset step control.
    expect(findResetStepButton(container)).toBeUndefined();
    expect(onResetStep).not.toHaveBeenCalled();
    const resetLesson = findResetLessonButton(container);
    expect(resetLesson).toBeDefined();
    expect(resetLesson?.disabled).toBe(false);
    act(() => { resetLesson?.focus(); });
    expect(document.activeElement).toBe(resetLesson);
    // Outro/completion box stays visible.
    expect(container.textContent).toContain('Lesson complete');
    expect(container.textContent).toContain(lesson.outro);
    unmount();
  });

  it('mid-lesson: Reset step present, needs two clicks, then calls onResetStep once', () => {
    const onResetStep = vi.fn();
    const { container, unmount } = mountLessonPanel({ lessonIndex: 0, onResetStep });
    const btn = findResetStepButton(container);
    expect(btn).toBeDefined();
    expect(btn?.disabled).toBe(false);
    act(() => { btn?.click(); });
    expect(onResetStep).not.toHaveBeenCalled();
    const confirm = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => (b.textContent ?? '').trim() === 'Click again to confirm'
        && b.title === 'Undo back to the start of this step');
    expect(confirm).toBeDefined();
    act(() => { confirm?.click(); });
    expect(onResetStep).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('confirm-then-complete: a pending Reset-step confirm is cleared and the button disappears on completion', () => {
    const onResetStep = vi.fn();
    const onResetLesson = vi.fn();
    const lesson = LESSONS[0];
    const panelEl = (lessonComplete: boolean) => (
      <LessonPanel
        lesson={lesson}
        stepIndex={lessonComplete ? lesson.steps.length : 0}
        completedSteps={lessonComplete ? lesson.steps.map((s) => s.id) : []}
        lessonComplete={lessonComplete}
        hintLevel={0}
        lessonNumber={1}
        lessonTotal={LESSONS.length}
        onShowHint={() => {}}
        onFillCommand={() => {}}
        onResetStep={onResetStep}
        onResetLesson={onResetLesson}
        onPrevious={() => {}}
        hasPrevious={false}
        previousTitle={null}
        onNext={() => {}}
        hasNext
        onPrediction={() => {}}
      />
    );
    const { container, unmount, rerender } = mount(panelEl(false));
    const first = findResetStepButton(container);
    expect(first).toBeDefined();
    act(() => { first?.click(); });
    expect([...container.querySelectorAll('button')].some(
      (b) => b.textContent?.trim() === 'Click again to confirm' && b.title === 'Undo back to the start of this step',
    )).toBe(true);
    // Learner completes the final step instead of confirming: Reset step
    // must vanish and must not leak its confirm state onto Reset lesson.
    rerender(panelEl(true));
    expect(findResetStepButton(container)).toBeUndefined();
    expect(onResetStep).not.toHaveBeenCalled();
    const resetLesson = findResetLessonButton(container);
    expect(resetLesson).toBeDefined();
    expect(resetLesson?.textContent?.trim()).toBe('Reset lesson');
    expect(container.textContent).toContain('Lesson complete');
    unmount();
  });
});

/** IMP-209: pitfalls are evaluated with the REAL step context (step-sliced
 *  history, actual last command/result, true worldAtStepStart) — the same
 *  ctx shape checks receive — not a fabricated empty one. Action-presupposing
 *  pitfalls (03 clean, 02 cycle/gitignore, 05 remove) must not fire at step
 *  entry / before the warned-about action; pre-action guards (07 merge)
 *  still fire before the learner acts. */
function pitfallLesson(lessonId: string, stepId: string) {
  const lessonIndex = LESSONS.findIndex((l) => l.id === lessonId);
  const stepIndex = LESSONS[lessonIndex].steps.findIndex((s) => s.id === stepId);
  if (lessonIndex < 0 || stepIndex < 0) throw new Error(`no step ${lessonId}/${stepId}`);
  const step = LESSONS[lessonIndex].steps[stepIndex];
  if (!step.pitfalls?.length) throw new Error(`no pitfalls on ${lessonId}/${stepId}`);
  return { lessonIndex, stepIndex, message: step.pitfalls[0].message };
}

/** World at a step's start: scenario plus every earlier step's suggested. */
function worldAtStepStart(lessonId: string, stepIndex: number): World {
  const lesson = LESSONS.find((l) => l.id === lessonId);
  if (!lesson) throw new Error(`no lesson ${lessonId}`);
  let w = runScenario(lesson.scenario);
  for (let i = 0; i < stepIndex; i++) {
    for (const cmd of lesson.steps[i].suggested) w = execute(w, cmd).world;
  }
  return w;
}

function stepCtx(atStart: World, results: CommandResult[]): CheckContext {
  const last = results[results.length - 1];
  return {
    lastCommand: last?.command ?? '',
    lastResult: last ?? null,
    history: results,
    worldAtStepStart: atStart,
  };
}

describe('LessonPanel pitfalls real step context (IMP-209)', () => {
  it('03-undo clean: silent at step entry, fires after plain `git clean -f`, silent after `-fx`', () => {
    const { lessonIndex, stepIndex, message } = pitfallLesson('cleaning-untracked', 'ignored');
    const start = worldAtStepStart('cleaning-untracked', stepIndex);
    const entry = mountLessonPanel({ lessonIndex, stepIndex, world: start, checkContext: stepCtx(start, []) });
    expect(entry.container.textContent).not.toContain(message);
    entry.unmount();

    const wrong = execute(start, 'git clean -f');
    const afterWrong = mountLessonPanel({
      lessonIndex, stepIndex, world: wrong.world, checkContext: stepCtx(start, [wrong]),
    });
    expect(afterWrong.container.textContent).toContain(message);
    afterWrong.unmount();

    const right = execute(start, 'git clean -fx');
    const afterRight = mountLessonPanel({
      lessonIndex, stepIndex, world: right.world, checkContext: stepCtx(start, [right]),
    });
    expect(afterRight.container.textContent).not.toContain(message);
    afterRight.unmount();
  });

  it('07-github merge: pre-action guard still fires at step entry, before any merge', () => {
    const { lessonIndex, stepIndex, message } = pitfallLesson('merging-a-pr', 'merge');
    const start = worldAtStepStart('merging-a-pr', stepIndex);
    const { container, unmount } = mountLessonPanel({
      lessonIndex, stepIndex, world: start, checkContext: stepCtx(start, []),
    });
    expect(container.textContent).toContain(message);
    unmount();
  });

  it('02-snapshots gitignore: silent at entry, fires only after a .gitignore attempt that misses', () => {
    const { lessonIndex, stepIndex, message } = pitfallLesson('gitignore', 'ignore');
    const start = worldAtStepStart('gitignore', stepIndex);
    const entry = mountLessonPanel({ lessonIndex, stepIndex, world: start, checkContext: stepCtx(start, []) });
    expect(entry.container.textContent).not.toContain(message);
    entry.unmount();

    const wrong = execute(start, 'echo "secret" > .gitignore');
    const afterWrong = mountLessonPanel({
      lessonIndex, stepIndex, world: wrong.world, checkContext: stepCtx(start, [wrong]),
    });
    expect(afterWrong.container.textContent).toContain(message);
    afterWrong.unmount();
  });

  it('02-snapshots cycle: silent after the edit alone, fires after a commit attempt leaves it out', () => {
    const { lessonIndex, stepIndex, message } = pitfallLesson('the-cycle', 'second');
    const start = worldAtStepStart('the-cycle', stepIndex);
    const edited = execute(start, 'echo "console.log(2)" > app.js');
    const afterEdit = mountLessonPanel({
      lessonIndex, stepIndex, world: edited.world, checkContext: stepCtx(start, [edited]),
    });
    expect(afterEdit.container.textContent).not.toContain(message);
    afterEdit.unmount();

    const failedCommit = execute(edited.world, 'git commit -m "Update app.js"');
    expect(failedCommit.exitCode).not.toBe(0);
    const afterAttempt = mountLessonPanel({
      lessonIndex, stepIndex, world: failedCommit.world,
      checkContext: stepCtx(start, [edited, failedCommit]),
    });
    expect(afterAttempt.container.textContent).toContain(message);
    afterAttempt.unmount();
  });

  it('05-toolkit remove: fires for plain `rm` (unstaged deletion), silent for `git rm`', () => {
    const { lessonIndex, stepIndex, message } = pitfallLesson('rename-and-remove', 'remove');
    const start = worldAtStepStart('rename-and-remove', stepIndex);

    const plainRm = execute(start, 'rm junk.txt');
    const afterRm = mountLessonPanel({
      lessonIndex, stepIndex, world: plainRm.world, checkContext: stepCtx(start, [plainRm]),
    });
    expect(afterRm.container.textContent).toContain(message);
    afterRm.unmount();

    const gitRm = execute(start, 'git rm junk.txt');
    const afterGitRm = mountLessonPanel({
      lessonIndex, stepIndex, world: gitRm.world, checkContext: stepCtx(start, [gitRm]),
    });
    expect(afterGitRm.container.textContent).not.toContain(message);
    afterGitRm.unmount();
  });
});

/** IMP-227: opening All commands autofocuses the filter, Escape closes from
 *  anywhere while open (incl. toggle-button focus) and returns focus to the
 *  toggle, a backdrop/outside click closes, and ArrowDown navigation scrolls
 *  the active option into view. Pick/aria-activedescendant coupling preserved. */
describe('App CommandPalette keyboard/backdrop (IMP-227)', () => {
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 350));
    localStorage.clear();
  });

  function paletteToggle(container: HTMLDivElement): HTMLButtonElement {
    const btn = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => /^(All|Hide) commands$/.test((b.textContent ?? '').trim()));
    if (!btn) throw new Error('palette toggle not found');
    return btn;
  }

  function filterInput(container: HTMLDivElement): HTMLInputElement | null {
    return container.querySelector<HTMLInputElement>('input[aria-label="Filter commands"]');
  }

  function openPalette(container: HTMLDivElement): HTMLInputElement {
    act(() => { paletteToggle(container).click(); });
    const input = filterInput(container);
    expect(input).not.toBeNull();
    return input as HTMLInputElement;
  }

  function keydown(el: Element, key: string): void {
    act(() => {
      el.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  }

  function mountApp(): ReturnType<typeof mount> {
    localStorage.clear();
    seedProgress({ seenIntro: true, currentLessonId: LESSONS[0].id });
    return mount(<App />);
  }

  it('autofocuses the filter on open; Escape from toggle focus closes and returns focus to the toggle', () => {
    const { container, unmount } = mountApp();
    const input = openPalette(container);
    expect(document.activeElement).toBe(input);

    const toggle = paletteToggle(container);
    act(() => { toggle.focus(); });
    expect(document.activeElement).toBe(toggle);
    keydown(toggle, 'Escape');
    expect(filterInput(container)).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(paletteToggle(container).textContent?.trim()).toBe('All commands');
    unmount();
  });

  it('clicking the backdrop closes, and an outside mousedown closes', () => {
    const { container, unmount } = mountApp();
    openPalette(container);
    const backdrop = container.querySelector<HTMLElement>('[data-testid="gl-palette-backdrop"]');
    expect(backdrop).not.toBeNull();
    act(() => { backdrop?.click(); });
    expect(filterInput(container)).toBeNull();

    openPalette(container);
    act(() => {
      document.body.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(filterInput(container)).toBeNull();
    unmount();
  });

  it('ArrowDown past the fold scrolls the active option into view and keeps aria-activedescendant', () => {
    const seen: Element[] = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { seen.push(this); };
    try {
      const { container, unmount } = mountApp();
      const input = openPalette(container);
      const total = container.querySelectorAll('[role="option"]').length;
      expect(total).toBeGreaterThan(10);
      seen.length = 0;
      for (let i = 0; i < total; i++) keydown(input, 'ArrowDown');
      const lastId = `gl-palette-opt-${total - 1}`;
      expect(input.getAttribute('aria-activedescendant')).toBe(lastId);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen[seen.length - 1].id).toBe(lastId);
      unmount();
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  it('preserves pick: Enter on the active option fills the terminal with its split syntax', () => {
    const { container, unmount } = mountApp();
    const input = openPalette(container);
    const activeId = input.getAttribute('aria-activedescendant');
    const optBtn = container.querySelector<HTMLButtonElement>(`#${activeId} button`);
    const expected = (optBtn?.getAttribute('aria-label') ?? '').replace('Fill terminal with ', '');
    expect(expected).not.toContain('  |  ');
    keydown(input, 'Enter');
    expect(filterInput(container)).toBeNull();
    const term = container.querySelector<HTMLInputElement>('#gl-terminal-input');
    expect(term?.value).toBe(expected);
    unmount();
  });
});

/** IMP-228: annotated tag refs point at tag objects, not commits, so their
 *  labels (and, when a tag is the only ref, their commit rows) must come from
 *  dereferencing the tag object to its target commit. Lightweight tags and
 *  branch/HEAD/remote labels keep their existing rendering. */
describe('CommitGraph annotated tag labels (IMP-228)', () => {
  function run(world: World, cmds: string[]): World {
    let w = world;
    for (const cmd of cmds) {
      const res = execute(w, cmd);
      expect(res.exitCode, cmd).toBe(0);
      w = res.world;
    }
    return w;
  }

  function rowFor(container: HTMLDivElement, message: string): string {
    const row = [...container.querySelectorAll<HTMLButtonElement>('[data-graph-row]')]
      .find((b) => (b.textContent ?? '').includes(message));
    expect(row, `row for "${message}"`).toBeDefined();
    return row?.textContent ?? '';
  }

  const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

  it('annotated and lightweight tags render on their target commits; non-tag refs unchanged', () => {
    const world = run(runScenario('small-history'), [
      'git tag -a v1.0 -m "Release 1" HEAD~2',
      'git tag v0.9 HEAD~2',
      'git tag -a v1.1 -m "Release 1.1" HEAD~1',
      'git branch feature HEAD~1',
      'git tag v-head HEAD',
    ]);
    const { container, unmount } = mount(<CommitGraph repo={world.local} repoLabel="your repo" />);

    const oldest = rowFor(container, 'Initial commit');
    expect(oldest).toContain('⌂ v1.0');
    expect(oldest).toContain('⌂ v0.9');
    // Insertion order preserved (v1.0 created before v0.9), no duplication.
    expect(oldest.indexOf('v1.0')).toBeLessThan(oldest.indexOf('v0.9'));

    const middle = rowFor(container, 'Add app.js');
    expect(middle).toContain('⌂ v1.1');
    expect(middle).toContain('feature');
    expect(middle.indexOf('v1.1')).toBeLessThan(middle.indexOf('feature'));
    expect(middle).not.toContain('v1.0');

    const head = rowFor(container, 'Update app.js');
    expect(head).toContain('HEAD → main');
    expect(head).toContain('⌂ v-head');
    expect(head).not.toContain('v1.1');
    // Current branch is folded into the HEAD label, not repeated as a branch label.
    expect(occurrences(head, 'main')).toBe(1);

    // Each tag appears exactly once in the whole graph.
    const all = container.textContent ?? '';
    for (const name of ['v1.0', 'v0.9', 'v1.1', 'v-head']) {
      expect(occurrences(all, name), name).toBe(1);
    }
    unmount();
  });

  it('an annotated tag that is the only ref to a commit still surfaces that commit row', () => {
    const world = run(runScenario('small-history'), [
      'git switch -c feature',
      'echo "feature" > feature.txt',
      'git add feature.txt',
      'git commit -m "Feature work"',
      'git tag -a v-only -m "Only on feature" HEAD',
      'git switch main',
      'git branch -D feature',
    ]);
    const { container, unmount } = mount(<CommitGraph repo={world.local} repoLabel="your repo" />);
    // 3 main commits + the feature commit reachable only via the annotated tag.
    expect(container.querySelectorAll('[data-graph-row]').length).toBe(4);
    const feature = rowFor(container, 'Feature work');
    expect(feature).toContain('⌂ v-only');
    expect(rowFor(container, 'Update app.js')).not.toContain('v-only');
    unmount();
  });

  it('tag-of-tag labels peel to the commit; non-commit and cyclic tag targets render nothing and do not hang', () => {
    // execute() freezes its result world, so seed a JSON-cloned mutable copy.
    const world = JSON.parse(JSON.stringify(runScenario('small-history'))) as World;
    const repo = world.local;
    const mainRef = repo.refs['refs/heads/main'];
    if (!mainRef || mainRef.kind !== 'direct') throw new Error('main ref missing');
    const target = mainRef.target; // HEAD commit: "Update app.js"

    // Seeded (engine commands peel to a commit, so they cannot build this):
    // outer -> inner (tag object) -> commit.
    const innerOid = writeObject(repo, {
      type: 'tag', object: target, objectType: 'commit', tag: 'inner',
      tagger: signature(repo), message: 'inner',
    });
    const outerOid = writeObject(repo, {
      type: 'tag', object: innerOid, objectType: 'commit', tag: 'outer',
      tagger: signature(repo), message: 'outer',
    });
    repo.refs[tagRef('outer')] = { kind: 'direct', target: outerOid };
    repo.refs[tagRef('inner')] = { kind: 'direct', target: innerOid };

    // Annotated tag pointing at a blob (non-commit): no label, no row.
    const blobOid = writeObject(repo, { type: 'blob', content: 'not a commit' });
    const blobTagOid = writeObject(repo, {
      type: 'tag', object: blobOid, objectType: 'commit', tag: 'blobtag',
      tagger: signature(repo), message: 'blob tag',
    });
    repo.refs[tagRef('blobtag')] = { kind: 'direct', target: blobTagOid };

    // Cyclic tag objects: dereferencing must terminate and render nothing.
    const aOid = 'a'.repeat(40);
    const bOid = 'b'.repeat(40);
    const tagger = signature(repo);
    repo.objects[aOid] = {
      type: 'tag', oid: aOid, object: bOid, objectType: 'commit', tag: 'cycle-a', tagger, message: 'a',
    };
    repo.objects[bOid] = {
      type: 'tag', oid: bOid, object: aOid, objectType: 'commit', tag: 'cycle-b', tagger, message: 'b',
    };
    repo.refs[tagRef('cycle')] = { kind: 'direct', target: aOid };

    const { container, unmount } = mount(<CommitGraph repo={world.local} repoLabel="your repo" />);
    expect(container.querySelectorAll('[data-graph-row]').length).toBe(3);
    const head = rowFor(container, 'Update app.js');
    expect(head).toContain('⌂ outer');
    expect(head).toContain('⌂ inner');
    const all = container.textContent ?? '';
    expect(all).not.toContain('blobtag');
    expect(all).not.toContain('cycle');
    unmount();
  });
});
