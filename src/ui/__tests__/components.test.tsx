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
import App from '../../App';
import { LESSONS } from '../../curriculum/lessons';
import { runScenario } from '../../curriculum/runScenario';
import { execute } from '../../engine/execute';

// jsdom has no layout scrolling, but Terminal/CurriculumRail call these in effects.
if (typeof Element !== 'undefined') {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
}

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mount(el: React.ReactElement): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(el); });
  return { container, unmount: () => { act(() => root.unmount()); container.remove(); } };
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
}) {
  const lesson = LESSONS[over.lessonIndex];
  const previous = LESSONS[over.lessonIndex - 1] ?? null;
  const onPrevious = over.onPrevious ?? vi.fn();
  return mount(
    <LessonPanel
      lesson={lesson}
      stepIndex={0}
      completedSteps={[]}
      lessonComplete={false}
      hintLevel={0}
      lessonNumber={over.lessonIndex + 1}
      lessonTotal={LESSONS.length}
      onShowHint={() => {}}
      onFillCommand={() => {}}
      onResetStep={() => {}}
      onResetLesson={() => {}}
      onPrevious={onPrevious}
      hasPrevious={!!previous}
      previousTitle={previous?.title ?? null}
      onNext={() => {}}
      hasNext={over.lessonIndex < LESSONS.length - 1}
      onPrediction={() => {}}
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
