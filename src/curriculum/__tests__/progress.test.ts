// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIELD_GUIDE_CONCEPTS, conceptStates, emptyProgress, isLessonComplete, loadProgress, progressSummary, saveProgress, stepDone, subscribeProgressSync, type Progress } from '../progress';
import { LESSONS } from '../lessons';
/** IMP-246: progress.ts had 0% coverage (migrate, 300ms debounce + pagehide/visibility flush, cross-tab sync).
 *  SECURITY.md promises deep-validated storage degrading to defaults, never throwing — tests encode that
 *  contract, not incidental retention of stale/invalid inner values (probed: negative/fractional hints and
 *  stale steps keys are retained today but cannot crash consumers, which guard lookups). */
const KEY = 'gitlearn.progress.v1';
const first = LESSONS[0].id, second = LESSONS[1].id;
const origVisibility = document.visibilityState;
const seed = (raw: unknown) => localStorage.setItem(KEY, typeof raw === 'string' ? raw : JSON.stringify(raw));
const sample = (): Progress => ({ ...emptyProgress(), steps: { [first]: ['s1', 's2'] }, completedLessons: [first], currentLessonId: first, hintsUsed: { [first]: 2 }, predictionsAnswered: { [first]: true }, predictionsChosen: { [first]: 1 }, seenIntro: true });
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
afterEach(() => { vi.runAllTimers(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); Object.defineProperty(document, 'visibilityState', { value: origVisibility, configurable: true }); });

describe('loadProgress migrate (IMP-246)', () => {
  it('absent storage returns empty progress', () => { expect(loadProgress()).toEqual(emptyProgress()); });
  it('corrupt / non-object JSON degrades to empty, never throws', () => {
    for (const raw of ['{bad json', 'null', '42', '"text"', '[]', 'true']) { seed(raw); expect(() => loadProgress()).not.toThrow(); expect(loadProgress(), raw).toEqual(emptyProgress()); }
  });
  it('any version other than 1 (incl. missing/string) resets to empty', () => {
    for (const version of [2, 0, '1', null]) { seed({ ...sample(), version }); expect(loadProgress(), String(version)).toEqual(emptyProgress()); }
    const { version: _v, ...noVersion } = sample(); seed(noVersion); expect(loadProgress()).toEqual(emptyProgress());
  });
  it('stale / non-string currentLessonId becomes null; a real lesson is kept', () => {
    for (const [cur, want] of [[first, first], ['no-such-lesson', null], [42, null], [null, null], [{}, null]] as Array<[unknown, string | null]>) { seed({ ...sample(), currentLessonId: cur }); expect(loadProgress().currentLessonId, String(cur)).toBe(want); }
  });
  it('completedLessons keeps only real lesson ids (stale/non-string dropped)', () => {
    seed({ ...sample(), completedLessons: ['stale', first, 42, null, second] }); expect(loadProgress().completedLessons).toEqual([first, second]);
  });
  it('steps entries are string-filtered; non-array values and non-record steps degrade', () => {
    seed({ ...sample(), steps: { [first]: ['a', 1, null, 'b'], [second]: 'nope' } });
    expect(loadProgress().steps[first]).toEqual(['a', 'b']); expect(loadProgress().steps[second]).toEqual([]);
    for (const steps of [[], 'x', null, 42]) { seed({ ...sample(), steps }); expect(loadProgress().steps, String(steps)).toEqual({}); }
  });
  it('hint/prediction records keep only correctly-typed entries', () => {
    seed({ ...sample(), hintsUsed: { good: 2, str: 'x', bool: true, nul: null }, predictionsAnswered: { yes: true, no: false, num: 1, str: 'yes' }, predictionsChosen: { good: 1, str: '1', bool: false } });
    const p = loadProgress();
    expect(p.hintsUsed).toEqual({ good: 2 }); expect(p.predictionsAnswered).toEqual({ yes: true, no: false }); expect(p.predictionsChosen).toEqual({ good: 1 });
    for (const bad of [[], 'x', null]) { seed({ ...sample(), hintsUsed: bad, predictionsAnswered: bad, predictionsChosen: bad }); const q = loadProgress(); expect([q.hintsUsed, q.predictionsAnswered, q.predictionsChosen]).toEqual([{}, {}, {}]); }
  });
  it('seenIntro: explicit boolean wins; otherwise inferred from a valid current lesson', () => {
    for (const [over, want] of [[{ seenIntro: false, currentLessonId: first }, false], [{ seenIntro: true, currentLessonId: null }, true], [{ seenIntro: 'yes', currentLessonId: first }, true], [{ currentLessonId: first }, true], [{ currentLessonId: 'stale' }, false], [{ currentLessonId: null }, false]] as Array<[Record<string, unknown>, boolean]>) { seed({ version: 1, ...over }); expect(loadProgress().seenIntro, JSON.stringify(over)).toBe(want); }
  });
  it('old-shape saves (missing maps / predictionsChosen) migrate to empty maps', () => {
    seed({ version: 1, currentLessonId: first, completedLessons: [first], predictionsAnswered: { [first]: true } });
    const p = loadProgress();
    expect(p.steps).toEqual({}); expect(p.hintsUsed).toEqual({}); expect(p.predictionsChosen).toEqual({}); expect(p.predictionsAnswered).toEqual({ [first]: true }); expect(p.seenIntro).toBe(true);
  });
  it('__proto__ keys in storage do not pollute Object.prototype or throw', () => {
    seed('{"version":1,"__proto__":{"polluted":true},"hintsUsed":{"__proto__":true}}');
    expect(() => loadProgress()).not.toThrow(); expect(({} as Record<string, unknown>)['polluted']).toBeUndefined(); expect(loadProgress().version).toBe(1);
  });
});
describe('saveProgress debounce + flush (IMP-246)', () => {
  it('round-trip: saved progress loads back unchanged after the debounce', () => {
    const p = sample(); saveProgress(p); vi.advanceTimersByTime(300);
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')).toEqual(p); expect(loadProgress()).toEqual(p);
  });
  it('debounce: nothing written before 300ms, a later save resets the timer', () => {
    const b: Progress = { ...sample(), currentLessonId: second, seenIntro: false };
    saveProgress(sample()); vi.advanceTimersByTime(299); expect(localStorage.getItem(KEY)).toBeNull();
    saveProgress(b); vi.advanceTimersByTime(299); expect(localStorage.getItem(KEY)).toBeNull();
    vi.advanceTimersByTime(1); expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')).toEqual(b);
  });
  it('pagehide flushes pending progress immediately', () => { saveProgress(sample()); window.dispatchEvent(new Event('pagehide')); expect(loadProgress()).toEqual(sample()); });
  it('visibilitychange to hidden flushes; to visible does not', () => {
    saveProgress(sample());
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); expect(localStorage.getItem(KEY)).toBeNull();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); expect(loadProgress()).toEqual(sample());
  });
  it('flush swallows storage failures and drops the pending write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    saveProgress(sample()); expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow();
    vi.restoreAllMocks(); window.dispatchEvent(new Event('pagehide')); expect(localStorage.getItem(KEY)).toBeNull();
  });
});
describe('subscribeProgressSync cross-tab (IMP-246)', () => {
  it('fires only for the progress key, and loadProgress then sees the other tab write', () => {
    let loaded: Progress | null = null; const unsub = subscribeProgressSync(() => { loaded = loadProgress(); });
    const other = { ...sample(), currentLessonId: second }; seed(other);
    window.dispatchEvent(new StorageEvent('storage', { key: 'gitlearn.other' })); expect(loaded).toBeNull();
    window.dispatchEvent(new StorageEvent('storage', { key: KEY })); expect(loaded).toEqual(other);
    unsub(); loaded = null; seed(sample()); window.dispatchEvent(new StorageEvent('storage', { key: KEY })); expect(loaded).toBeNull();
  });
});
describe('derived helpers over migrated progress (IMP-246)', () => {
  it('stale step lessons are ignored by conceptStates; real steps practice concepts', () => {
    expect(Object.values(conceptStates(emptyProgress())).every((s) => s === 'unseen')).toBe(true);
    expect(Object.values(conceptStates({ ...emptyProgress(), steps: { nope: ['x'] } })).every((s) => s === 'unseen')).toBe(true);
    const states = conceptStates({ ...sample(), completedLessons: [] });
    for (const id of LESSONS[0].concepts) expect(states[id]).toBe(FIELD_GUIDE_CONCEPTS.has(id) ? 'encountered' : 'practiced');
  });
  it('progressSummary / isLessonComplete / stepDone agree with the record', () => {
    const p = sample(), s = progressSummary(p);
    expect([s.lessonsDone, s.lessonsTotal, s.percent]).toEqual([1, LESSONS.length, Math.round((1 / LESSONS.length) * 100)]);
    expect(s.conceptsPracticed).toBeGreaterThan(0);
    expect(isLessonComplete(p, first)).toBe(true); expect(isLessonComplete(p, second)).toBe(false);
    expect(stepDone(p, first, 's1')).toBe(true); expect(stepDone(p, first, 'nope')).toBe(false); expect(stepDone(p, second, 's1')).toBe(false);
  });
});
