// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { Prediction } from '../Lesson/Prediction';
import { Markdown } from '../Lesson/Markdown';
import { ThreeTrees } from '../Panels/ThreeTrees';
import { runScenario } from '../../curriculum/runScenario';
import { execute } from '../../engine/execute';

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
