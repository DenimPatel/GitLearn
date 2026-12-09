// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPrefs, loadPrefs, savePrefs } from '../prefs';
/** IMP-246: prefs.ts had 0% coverage. Per code: railOpen defaults true unless a real boolean; termFontPx
 *  is kept only in [11, 18] and falls back to null (default size) outside it — NOT clamped to the bound;
 *  focusTerminal is true only for the literal boolean true. */
const KEY = 'gitlearn.prefs.v1';
const seed = (raw: unknown) => localStorage.setItem(KEY, typeof raw === 'string' ? raw : JSON.stringify(raw));
beforeEach(() => localStorage.clear());
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
describe('prefs persistence (IMP-246)', () => {
  it('absent storage returns defaults', () => {
    expect(loadPrefs()).toEqual(defaultPrefs());
    expect(defaultPrefs()).toEqual({ railOpen: true, termFontPx: null, focusTerminal: false });
  });
  it('round-trip: savePrefs then loadPrefs returns the same values', () => {
    const prefs = { railOpen: false, termFontPx: 14, focusTerminal: true };
    savePrefs(prefs);
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')).toEqual(prefs); expect(loadPrefs()).toEqual(prefs);
  });
  it('corrupt / non-object JSON degrades to defaults, never throws', () => {
    for (const raw of ['{bad json', 'null', '42', '"text"', '[]', 'true']) { seed(raw); expect(() => loadPrefs()).not.toThrow(); expect(loadPrefs(), raw).toEqual(defaultPrefs()); }
  });
  it('railOpen: a real boolean is kept, anything else defaults to true', () => {
    for (const [v, want] of [[false, false], [true, true], [0, true], ['no', true], [null, true]] as Array<[unknown, boolean]>) { seed({ railOpen: v }); expect(loadPrefs().railOpen, String(v)).toBe(want); }
  });
  it('focusTerminal: only literal true survives', () => {
    for (const [v, want] of [[true, true], [false, false], [1, false], ['yes', false], [null, false]] as Array<[unknown, boolean]>) { seed({ focusTerminal: v }); expect(loadPrefs().focusTerminal, String(v)).toBe(want); }
  });
  it('termFontPx: 11..18 inclusive kept; out-of-range/wrong-type falls back to null (not clamped)', () => {
    for (const v of [11, 14, 18]) { seed({ termFontPx: v }); expect(loadPrefs().termFontPx, String(v)).toBe(v); }
    for (const v of [10, 19, 0, -5, '14', true, null]) { seed({ termFontPx: v }); expect(loadPrefs().termFontPx, String(v)).toBeNull(); }
    seed({}); expect(loadPrefs().termFontPx).toBeNull();
  });
  it('storage failures are swallowed on save and default on load', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => savePrefs({ railOpen: false, termFontPx: 12, focusTerminal: true })).not.toThrow();
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(loadPrefs()).toEqual(defaultPrefs());
  });
});
