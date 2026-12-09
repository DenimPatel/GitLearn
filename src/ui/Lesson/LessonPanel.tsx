import { memo, useEffect, useRef, useState } from 'react';
import { Button, CheckIcon } from '../primitives';
import { Markdown } from './Markdown';
import { HintBlock, Prediction } from './Prediction';
import { toneFor, TONE_CLASS } from '../../design/tokens';
import { MODULE_TITLES } from '../../curriculum/concepts';
import type { CheckContext, Lesson } from '../../curriculum/types';
import type { World } from '../../engine/types';

interface Props {
  lesson: Lesson;
  stepIndex: number;
  completedSteps: string[];
  lessonComplete: boolean;
  hintLevel: number;
  lessonNumber: number;
  lessonTotal: number;
  onShowHint: () => void;
  onFillCommand: (command: string) => void;
  onResetStep: () => void;
  onResetLesson: () => void;
  onNext: () => void;
  hasNext: boolean;
  onPrevious: () => void;
  hasPrevious: boolean;
  previousTitle?: string | null;
  onPrediction: (choice: number, correct: boolean) => void;
  predictedChoice?: number;
  world?: World;
  /** IMP-209: real step context from useLesson (step-sliced history, actual
   *  last command/result, true worldAtStepStart) — same ctx checks receive. */
  checkContext?: CheckContext;
}

function LessonPanelImpl(props: Props) {
  const {
    lesson, stepIndex, completedSteps, lessonComplete, hintLevel,
    lessonNumber, lessonTotal, onShowHint, onFillCommand, onResetStep,
    onResetLesson, onNext, hasNext, onPrevious, hasPrevious, previousTitle,
    onPrediction, predictedChoice, world, checkContext,
  } = props;

  const current = lesson.steps[stepIndex];
  // IMP-045 rendered pitfalls; IMP-209 evaluates them with the real step
  // context from useLesson, not a fabricated empty one (which made
  // action-dependent pitfalls un-fireable and let precondition pitfalls
  // fire on arrival). Standalone mounts without the hook fall back to an
  // empty-history ctx over `world`, so state-only pitfalls still render.
  const pitfallCtx: CheckContext | null = world
    ? (checkContext ?? { lastCommand: '', lastResult: null, history: [], worldAtStepStart: world })
    : null;
  const activePitfalls = world && pitfallCtx && current?.pitfalls
    ? current.pitfalls.filter((pf) => {
        try {
          return pf.when(world, pitfallCtx);
        } catch { return false; }
      })
    : [];
  // IMP-016: destructive resets ask twice (one-click "Reset lesson" used to
  // rebuild the world instantly, taking progress in this session with it).
  const [confirmingReset, setConfirmingReset] = useState<'step' | 'lesson' | null>(null);
  const activeStepRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    setConfirmingReset(null);
  }, [lesson.id, stepIndex, lessonComplete]);

  useEffect(() => {
    // Keep the current step in view as steps complete, without yanking a
    // reader who is deliberately scrolled elsewhere in a hidden drawer copy.
    const el = activeStepRef.current;
    if (el && el.offsetParent !== null) el.scrollIntoView({ block: 'nearest' });
  }, [stepIndex, lesson.id]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b border-border px-4 py-3">
        <p className="mb-1 text-[10px] uppercase tracking-[0.09em] text-fg-subtle">
          {MODULE_TITLES[lesson.module]} · {lessonNumber} of {lessonTotal}
        </p>
        <h2 className="text-[16px] font-semibold leading-snug text-fg">{lesson.title}</h2>
        <p className="mt-1 text-[12.5px] leading-snug text-accent">{lesson.idea}</p>
      </header>

      <div className="gl-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5" tabIndex={0}>
        <p className="sr-only" role="status">
          {lessonComplete
            ? `Lesson complete: ${lesson.title}`
            : current ? `Step ${stepIndex + 1} of ${lesson.steps.length}: ${current.goal}` : ''}
        </p>
        <Markdown source={lesson.intro} />

        {lesson.prediction && <Prediction data={lesson.prediction} onAnswer={onPrediction} initialChoice={predictedChoice} />}

        <div>
          <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.09em] text-fg-muted">
            Steps
          </h2>
          <ol className="space-y-1.5">
            {lesson.steps.map((step, i) => {
              const done = completedSteps.includes(step.id);
              const active = i === stepIndex && !lessonComplete;
              return (
                <li key={step.id} ref={active ? activeStepRef : undefined}
                  aria-current={active ? 'step' : undefined}
                  className={`rounded-lg border px-2.5 py-2 transition-colors ${
                    active ? 'border-accent/50 bg-accent/[0.07]'
                      : done ? 'border-border bg-surface-raised/60'
                      : 'border-border bg-transparent'}`}>
                  <div className="flex items-start gap-2">
                    <span className={`mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] ${
                      done ? 'border-success bg-success/20 text-success'
                        : active ? 'border-accent text-accent' : 'border-border text-fg-subtle'}`}>
                      {done ? <CheckIcon /> : i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className={`text-[12.5px] leading-snug ${done ? 'text-fg-muted line-through' : 'text-fg'}`}>
                        {step.goal}
                        <span className="sr-only">
                          {done ? ' (completed)' : active ? ' (current step)' : ' (not started)'}
                        </span>
                      </p>
                      {(active || done) && step.detail && (
                        <p className="mt-1 text-[11.5px] leading-relaxed text-fg-muted">{step.detail}</p>
                      )}
                      {active && step.doneWhen && (
                        <p className="mt-1 text-[11px] text-fg-subtle">Done when: {step.doneWhen}</p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>

        {current && (
          <div className="space-y-2.5">
            {current.suggested.length > 0 && (
            <div>
              <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-fg-muted">
                Commands you might need
              </h2>
              <p className="mb-2 text-[11px] leading-snug text-fg-subtle">
                Clicking one fills the terminal — you still press Enter.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {current.suggested.map((cmd) => (
                  <button key={cmd} type="button" onClick={() => onFillCommand(cmd)}
                    className={`rounded-md border px-2 py-1 font-mono text-[11px] transition-colors ${TONE_CLASS[toneFor(cmd)]}`}
                    title="Put this in the terminal">
                    {cmd}
                  </button>
                ))}
              </div>
            </div>
            )}
            {activePitfalls.map((pf, i) => (
              <p key={i} role="status" className="gl-enter rounded-lg border border-warning/50 bg-warning/[0.08] p-2.5 text-[12px] leading-relaxed text-warning">
                {pf.message}
              </p>
            ))}
            <HintBlock hints={current.hints} level={hintLevel} onMore={onShowHint} />
          </div>
        )}

        {lessonComplete && (
          <div className="gl-enter rounded-lg border border-success/40 bg-success/[0.08] p-3">
            <p className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-success">
              <CheckIcon /> Lesson complete
            </p>
            {lesson.outro && <p className="text-[12.5px] leading-relaxed text-fg-muted">{lesson.outro}</p>}
            <p className="mt-2 text-[11.5px] text-fg-subtle">
              Keep experimenting here as long as you like — nothing can break.
            </p>
          </div>
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2.5">
        {/* IMP-289: after completion stepStartWorld is the final snapshot, so
            Reset step would only restore it and clear the transcript. Hide it
            (absent, not focusable); Reset lesson is the post-completion action. */}
        {!lessonComplete && (
          <Button size="sm" variant="subtle"
            onClick={() => {
              if (confirmingReset === 'step') { onResetStep(); setConfirmingReset(null); }
              else setConfirmingReset('step');
            }}
            title="Undo back to the start of this step">
            {confirmingReset === 'step' ? 'Click again to confirm' : 'Reset step'}
          </Button>
        )}
        <Button size="sm" variant="subtle"
          onClick={() => {
            if (confirmingReset === 'lesson') { onResetLesson(); setConfirmingReset(null); }
            else setConfirmingReset('lesson');
          }}
          title="Rebuild this lesson from scratch">
          {confirmingReset === 'lesson' ? 'Click again to confirm' : 'Reset lesson'}
        </Button>
        <span className="basis-full text-[11px] text-fg-subtle sm:basis-auto">
          {confirmingReset ? 'This rebuilds the lesson world. Your saved progress ticks stay saved.' : ''}
        </span>
        <Button size="sm" variant="ghost" onClick={onPrevious}
          disabled={!hasPrevious}
          aria-label={hasPrevious && previousTitle ? `Previous lesson: ${previousTitle}` : 'Previous lesson'}
          title={hasPrevious
            ? `Go to the previous lesson${previousTitle ? `: ${previousTitle}` : ''}`
            : 'This is the first lesson'}>
          {hasPrevious && previousTitle
            ? <span className="max-w-[13rem] truncate">← Previous: {previousTitle}</span>
            : '← Previous lesson'}
        </Button>
        <Button size="sm" variant={lessonComplete ? 'primary' : 'ghost'} onClick={onNext}
          disabled={!hasNext} className="ml-auto"
          title={hasNext ? 'Go to the next lesson' : 'This is the last lesson'}>
          Next lesson →
        </Button>
      </footer>
    </div>
  );
}

export const LessonPanel = memo(LessonPanelImpl);
