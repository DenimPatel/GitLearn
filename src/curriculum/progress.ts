import { CONCEPTS } from './concepts';
import { LESSONS, LESSONS_BY_ID } from './lessons';

const KEY = 'gitlearn.progress.v1';

export interface Progress {
  version: 1;
  /** lessonId -> completed step ids */
  steps: Record<string, string[]>;
  completedLessons: string[];
  currentLessonId: string | null;
  hintsUsed: Record<string, number>;
  predictionsAnswered: Record<string, boolean>;
  /** Which prediction option was picked, per lesson (IMP-009). Older saves
   *  only have the boolean above; both are optional-safe. */
  predictionsChosen: Record<string, number>;
  /** Whether the welcome screen has been shown. First visit only. */
  seenIntro: boolean;
}

export const emptyProgress = (): Progress => ({
  version: 1,
  steps: {},
  completedLessons: [],
  currentLessonId: null,
  hintsUsed: {},
  predictionsAnswered: {},
  predictionsChosen: {},
  seenIntro: false,
});

/** Never let stale or corrupt storage break the app: any failure falls back to
 *  a fresh record rather than throwing on startup. */
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const stringArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const stringListRecord = (v: unknown): Record<string, string[]> => {
  if (!isRecord(v)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, val] of Object.entries(v)) out[k] = stringArray(val);
  return out;
};
const numberRecord = (v: unknown): Record<string, number> => {
  if (!isRecord(v)) return {};
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === 'number' && Number.isFinite(val)) out[k] = val;
  return out;
};
const booleanRecord = (v: unknown): Record<string, boolean> => {
  if (!isRecord(v)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === 'boolean') out[k] = val;
  return out;
};

/** IMP-051: deep-validate stored progress. The old shallow spread let a
 *  type-confused save (or a future migration bug) crash conceptStates and
 *  the lesson screens — corrupt storage must degrade to defaults, not throw. */
function migrate(raw: unknown): Progress {
  if (!isRecord(raw)) return emptyProgress();
  const p = raw as Partial<Progress>;
  if (p.version !== 1) return emptyProgress();
  const currentLessonId =
    typeof p.currentLessonId === 'string' && LESSONS_BY_ID[p.currentLessonId]
      ? p.currentLessonId
      : null;
  return {
    version: 1,
    steps: stringListRecord(p.steps),
    completedLessons: stringArray(p.completedLessons).filter((id) => LESSONS_BY_ID[id]),
    currentLessonId,
    hintsUsed: numberRecord(p.hintsUsed),
    predictionsAnswered: booleanRecord(p.predictionsAnswered),
    predictionsChosen: numberRecord(p.predictionsChosen),
    // Anyone with a lesson already in progress has been here before: never
    // interrupt a returning learner with the intro.
    seenIntro: typeof p.seenIntro === 'boolean' ? p.seenIntro : currentLessonId !== null,
  };
}

export function loadProgress(): Progress {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? migrate(JSON.parse(raw)) : emptyProgress();
  } catch {
    return emptyProgress();
  }
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingProgress: Progress | null = null;
let flushRegistered = false;

function flushPending(): void {
  if (!pendingProgress) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(pendingProgress));
  } catch {
    // Private browsing / quota: progress is a convenience, not state we depend on.
  }
  pendingProgress = null;
}

export function saveProgress(p: Progress): void {
  pendingProgress = p;
  if (!flushRegistered && typeof window !== 'undefined') {
    flushRegistered = true;
    // IMP-051: flush on unload/visibility change so a lesson finished in the
    // last 300ms is not lost when the tab closes.
    window.addEventListener('pagehide', flushPending);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPending();
    });
  }
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(flushPending, 300);
}

/** IMP-051: another tab saving newer progress should not be clobbered by a
 *  stale tab's next debounced write — reload when storage changes. */
export function subscribeProgressSync(onExternal: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: StorageEvent) => {
    if (e.key === KEY) onExternal();
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}

export type ConceptState = 'unseen' | 'encountered' | 'practiced';

/**
 * Mastery is derived, never stored: a concept is "encountered" once a lesson
 * that teaches it has been opened, and "practiced" once a step in that lesson
 * has actually been completed. That is what makes the concept map a record of
 * what you have done rather than what you have read.
 */
/** IMP-048: concepts this simulator deliberately does not model (taught as
 *  field guides) can be *encountered* by doing the lesson's steps, but are
 *  never credited as practised — the map must not claim you ran a worktree
 *  command you never ran. */
export const FIELD_GUIDE_CONCEPTS = new Set([
  'worktree', 'sparse-checkout', 'partial-clone', 'fork', 'signing', 'hooks', 'git-3-0', 'maintenance',
]);

export function conceptStates(p: Progress): Record<string, ConceptState> {
  const out: Record<string, ConceptState> = {};
  for (const concept of CONCEPTS) out[concept.id] = 'unseen';

  for (const [lessonId, doneSteps] of Object.entries(p.steps)) {
    const lesson = LESSONS_BY_ID[lessonId];
    if (!lesson) continue;
    for (const id of lesson.concepts) {
      if (doneSteps.length > 0 && !FIELD_GUIDE_CONCEPTS.has(id)) out[id] = 'practiced';
      else if (out[id] === 'unseen') out[id] = 'encountered';
    }
  }
  for (const lessonId of p.completedLessons) {
    const lesson = LESSONS_BY_ID[lessonId];
    if (!lesson) continue;
    for (const id of lesson.concepts) {
      if (!FIELD_GUIDE_CONCEPTS.has(id)) out[id] = 'practiced';
    }
  }
  return out;
}

export function progressSummary(p: Progress) {
  const states = conceptStates(p);
  const practiced = Object.values(states).filter((s) => s === 'practiced').length;
  return {
    lessonsDone: p.completedLessons.length,
    lessonsTotal: LESSONS.length,
    conceptsPracticed: practiced,
    conceptsTotal: CONCEPTS.length,
    percent: Math.round((p.completedLessons.length / LESSONS.length) * 100),
  };
}

export const isLessonComplete = (p: Progress, id: string): boolean =>
  p.completedLessons.includes(id);

export const stepDone = (p: Progress, lessonId: string, stepId: string): boolean =>
  (p.steps[lessonId] ?? []).includes(stepId);
