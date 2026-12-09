import { useId, useState } from 'react';
import { Button } from '../primitives';
import type { Prediction as PredictionData } from '../../curriculum/types';

/** A checkpoint asked before a subtle command runs. The point is not the quiz —
 *  it is that committing to an answer turns passive reading into a belief that
 *  can then be corrected.
 *  IMP-009: real radiogroup semantics, sr state text, and the choice is
 *  persisted so revisiting a lesson does not re-ask a answered question.
 *  IMP-242: sync when the persisted choice changes externally (lesson reset
 *  clears it to undefined, another tab re-answers) — otherwise the mounted
 *  component would stay locked on its first-mount state forever. */
export function Prediction({ data, onAnswer, initialChoice }: {
  data: PredictionData;
  onAnswer: (choice: number, correct: boolean) => void;
  initialChoice?: number;
}) {
  const groupId = useId();
  const valid = (v: number | undefined): number | null =>
    v !== undefined && v >= 0 && v < data.options.length ? v : null;
  const [choice, setChoice] = useState<number | null>(() => valid(initialChoice));
  // Adjust state when the prop changes (React's render-phase pattern): a
  // cleared choice (reset lesson) must unlock in place, a newly recorded one
  // must lock. Local picks that the parent echoes back sync to the same value.
  const [seenInitial, setSeenInitial] = useState(initialChoice);
  if (initialChoice !== seenInitial) {
    setSeenInitial(initialChoice);
    setChoice(valid(initialChoice));
  }
  const answered = choice !== null;
  const correct = choice === data.answerIndex;

  const pick = (i: number) => {
    if (answered) return;
    setChoice(i);
    onAnswer(i, i === data.answerIndex);
  };

  return (
    <div className="rounded-lg border border-accent/30 bg-accent/[0.06] p-3">
      <fieldset>
        <legend className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-accent">
          Predict first
        </legend>
        <p id={`${groupId}-q`} className="mb-2.5 text-[13px] text-fg">{data.question}</p>

        <div className="space-y-1.5" role="radiogroup" aria-labelledby={`${groupId}-q`}>
          {data.options.map((option, i) => {
            const isAnswer = i === data.answerIndex;
            const picked = choice === i;
            const style = !answered
              ? 'border-border bg-surface-raised hover:border-accent/50 hover:bg-surface-hover'
              : isAnswer
                ? 'border-success/60 bg-success/10 text-success'
                : picked
                  ? 'border-danger/60 bg-danger/10 text-danger'
                  : 'border-border bg-surface text-fg-muted opacity-70';
            const state = !answered ? '' : isAnswer ? ' (correct answer)' : picked ? ' (your answer)' : '';
            return (
              <label key={i}
                className={`block w-full cursor-pointer rounded-md border px-2.5 py-1.5 text-[12px] transition-colors ${style} ${answered ? 'cursor-default' : ''}`}>
                <input type="radio" name={groupId} value={i} checked={picked} disabled={answered}
                  onChange={() => pick(i)} className="sr-only" />
                {option}
                {state && <span className="sr-only">{state}</span>}
                {answered && isAnswer && <span aria-hidden className="float-right font-semibold">✓</span>}
                {answered && picked && !isAnswer && <span aria-hidden className="float-right font-semibold">✗</span>}
              </label>
            );
          })}
        </div>
      </fieldset>

      {answered && (
        <div className="gl-enter mt-2.5 border-t border-border pt-2" role="status">
          <p className={`mb-1 text-[11px] font-semibold ${correct ? 'text-success' : 'text-warning'}`}>
            {correct ? 'Right.' : 'Not quite.'}
          </p>
          <p className="text-[12px] leading-relaxed text-fg-muted">{data.explanation}</p>
        </div>
      )}
    </div>
  );
}

export function HintBlock({ hints, level, onMore }: {
  hints: string[]; level: number; onMore: () => void;
}) {
  if (!hints.length) return null;
  return (
    <div className="rounded-lg border border-border bg-surface-raised p-2.5" aria-live="polite">
      {hints.slice(0, level).map((hint, i) => (
        <p key={i} className="gl-enter mb-1.5 text-[12px] leading-relaxed text-fg-muted last:mb-0">
          <span className="mr-1.5 font-mono text-[10px] text-fg-subtle">{i + 1}.</span>
          {hint}
        </p>
      ))}
      {level < hints.length && (
        <Button size="sm" variant="subtle" onClick={onMore}>
          {level === 0 ? 'Stuck? Show a hint' : 'Another hint'}
        </Button>
      )}
    </div>
  );
}
