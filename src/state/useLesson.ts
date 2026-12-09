import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LESSONS, LESSONS_BY_ID, lessonIndex } from '../curriculum/lessons';
import { runScenario } from '../curriculum/runScenario';
import {
  loadProgress, saveProgress, subscribeProgressSync, type Progress,
} from '../curriculum/progress';
import type { CheckContext } from '../curriculum/types';
import type { CommandResult, World } from '../engine/types';

export interface LessonState {
  lesson: (typeof LESSONS)[number];
  stepIndex: number;
  completedSteps: string[];
  lessonComplete: boolean;
  hintLevel: number;
  /** IMP-209: the live step context pitfalls evaluate against — same shape
   *  checks receive in `observe` (step-sliced history, actual last
   *  command/result, true world at step start). */
  checkContext: CheckContext;
}

/**
 * Drives one lesson at a time: builds its world from a scenario (once, on
 * entry), checks each step against the world after every command, and records
 * progress. Steps never gate which commands may run — a step that has not been
 * satisfied simply stays open.
 */
export function useLesson(
  world: World,
  resetWorld: (w: World) => void,
) {
  const [progress, setProgress] = useState<Progress>(() => loadProgress());
  const [lessonId, setLessonId] = useState<string>(
    () => loadProgress().currentLessonId ?? LESSONS[0].id,
  );
  const [stepIndex, setStepIndex] = useState(0);
  const [completedSteps, setCompletedSteps] = useState<string[]>([]);
  const [hintLevel, setHintLevel] = useState(0);
  // IMP-206: history is scoped to the current step, not the whole lesson.
  // It is cleared on lesson entry, on step reset, and whenever a step
  // passes, so a command run during step N cannot satisfy a later step's
  // ranCommand-style check. `worldAtStepStart` moves with it.
  const stepHistoryRef = useRef<CommandResult[]>([]);
  const stepIndexRef = useRef(0);
  const stepStartWorld = useRef<World>(world);
  // IMP-209: reactive mirror of the step context for pitfall rendering.
  // Refs above drive `observe`; this state lets the panel re-render with the
  // real (step-sliced) history/lastCommand/worldAtStepStart after every
  // command, reset, and lesson entry — never a fabricated empty context.
  const [checkContext, setCheckContext] = useState<CheckContext>(() => ({
    lastCommand: '', lastResult: null, history: [], worldAtStepStart: world,
  }));

  const lesson = LESSONS_BY_ID[lessonId] ?? LESSONS[0];

  const enterLesson = useCallback((id: string) => {
    const target = LESSONS_BY_ID[id];
    if (!target) return;
    // Deterministic and idempotent: always rebuilt from the scenario alone.
    const fresh = runScenario(target.scenario);
    stepStartWorld.current = fresh;
    stepHistoryRef.current = [];
    stepIndexRef.current = 0;
    setCheckContext({ lastCommand: '', lastResult: null, history: [], worldAtStepStart: fresh });
    resetWorld(fresh);
    setLessonId(id);
    setStepIndex(0);
    setCompletedSteps([]);
    setHintLevel(0);
    setProgress((p) => {
      const next: Progress = {
        ...p,
        currentLessonId: id,
        steps: { ...p.steps, [id]: p.steps[id] ?? [] },
      };
      saveProgress(next);
      return next;
    });
  }, [resetWorld]);

  // IMP-051: pick up progress saved by another tab.
  useEffect(() => subscribeProgressSync(() => setProgress(loadProgress())), []);

  // Build the first lesson's world on mount.
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    enterLesson(lessonId);
  }, [enterLesson, lessonId]);

  /**
   * Called after every command. Advances through however many steps the command
   * satisfied — a learner who runs three commands at once should not have to
   * run them again to tick three boxes.
   *
   * IMP-206: each check sees only the commands run since its step started,
   * including this triggering command. When a step passes, the slice resets
   * (and `worldAtStepStart` moves to this result's world), so the triggering
   * command — run during the completed step — cannot also satisfy the next
   * step's history-based check. State-only checks may still cascade on the
   * same world within this call.
   */
  const observe = useCallback((result: CommandResult) => {
    stepHistoryRef.current = [...stepHistoryRef.current, result];

    let index = stepIndexRef.current;
    const done: string[] = [];
    while (index < lesson.steps.length) {
      const step = lesson.steps[index];
      const ctx: CheckContext = {
        lastCommand: result.command,
        lastResult: result,
        history: stepHistoryRef.current,
        worldAtStepStart: stepStartWorld.current,
      };
      if (!step.check(result.world, ctx)) break;
      done.push(step.id);
      index++;
      stepStartWorld.current = result.world;
      stepHistoryRef.current = [];
    }
    // IMP-209: publish the post-loop step context for pitfalls. When the
    // loop advanced, history is the new step's empty slice and
    // worldAtStepStart is the triggering world — exactly the ctx the next
    // step's check saw; lastCommand/lastResult stay the actual last run.
    setCheckContext({
      lastCommand: result.command,
      lastResult: result,
      history: stepHistoryRef.current,
      worldAtStepStart: stepStartWorld.current,
    });
    if (!done.length) return;

    stepIndexRef.current = index;
    setStepIndex(index);
    setCompletedSteps((cs) => [...new Set([...cs, ...done])]);
    setHintLevel(0);
    setProgress((p) => {
      const existing = p.steps[lesson.id] ?? [];
      const next: Progress = {
        ...p,
        steps: { ...p.steps, [lesson.id]: [...new Set([...existing, ...done])] },
        completedLessons: index >= lesson.steps.length
          ? [...new Set([...p.completedLessons, lesson.id])]
          : p.completedLessons,
      };
      saveProgress(next);
      return next;
    });
  }, [lesson]);

  // Step-scoped rewind only: world back to this step's start plus this
  // step's history cleared. It deliberately does NOT clear progress — step ticks,
  // hints, or this lesson's prediction. The prediction is lesson-scoped
  // (IMP-242); only a full lesson replay (resetLesson) unlocks it.
  // IMP-289: after completion there is no open step — stepStartWorld is the
  // final snapshot, so rewinding would only clear the post-completion
  // transcript. No-op then; Reset lesson (enterLesson) is the replay path.
  const resetStep = useCallback(() => {
    if (stepIndexRef.current >= lesson.steps.length) return;
    resetWorld(stepStartWorld.current);
    stepHistoryRef.current = [];
    setCheckContext({
      lastCommand: '', lastResult: null, history: [], worldAtStepStart: stepStartWorld.current,
    });
  }, [resetWorld, lesson]);

  const resetLesson = useCallback(() => {
    // IMP-242: replaying the lesson from scratch may re-answer its
    // prediction. Clear only this lesson's persisted prediction so reload
    // stays unlocked until a new choice is recorded; other lessons, step
    // ticks and completedLessons keep enterLesson's preserve-ticks semantics.
    // (Navigating to a lesson via enterLesson alone must NOT clear it.)
    setProgress((p) => {
      if (p.predictionsChosen[lesson.id] === undefined && p.predictionsAnswered[lesson.id] === undefined) return p;
      const predictionsChosen = { ...p.predictionsChosen };
      delete predictionsChosen[lesson.id];
      const predictionsAnswered = { ...p.predictionsAnswered };
      delete predictionsAnswered[lesson.id];
      const nextP: Progress = { ...p, predictionsChosen, predictionsAnswered };
      saveProgress(nextP);
      return nextP;
    });
    enterLesson(lesson.id);
  }, [enterLesson, lesson.id]);

  const index = lessonIndex(lesson.id);
  const next = LESSONS[index + 1] ?? null;
  const previous = LESSONS[index - 1] ?? null;

  const state: LessonState = useMemo(() => ({
    lesson,
    stepIndex,
    completedSteps,
    lessonComplete: stepIndex >= lesson.steps.length,
    hintLevel,
    checkContext,
  }), [lesson, stepIndex, completedSteps, hintLevel, checkContext]);

  return {
    ...state,
    progress,
    next,
    previous,
    enterLesson,
    observe,
    resetStep,
    resetLesson,
    showHint: () => setHintLevel((h) => Math.min(h + 1, lesson.steps[stepIndex]?.hints.length ?? 0)),
    dismissIntro: () => setProgress((p) => {
      if (p.seenIntro) return p;
      const nextP: Progress = { ...p, seenIntro: true };
      saveProgress(nextP);
      return nextP;
    }),
    recordPrediction: (choice: number, correct: boolean) => setProgress((p) => {
      const nextP: Progress = {
        ...p,
        predictionsAnswered: { ...p.predictionsAnswered, [lesson.id]: correct },
        predictionsChosen: { ...p.predictionsChosen, [lesson.id]: choice },
      };
      saveProgress(nextP);
      return nextP;
    }),
  };
}
