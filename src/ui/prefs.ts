/** UI preferences (IMP-119): rail visibility, terminal font size, focus mode.
 *  Kept separate from learning progress (`gitlearn.progress.v1`) so resetting
 *  progress files never surprises, and validated like progress is. */
export interface UiPrefs {
  railOpen: boolean;
  termFontPx: number | null;
  focusTerminal: boolean;
}

const KEY = 'gitlearn.prefs.v1';

export const defaultPrefs = (): UiPrefs => ({ railOpen: true, termFontPx: null, focusTerminal: false });

export function loadPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultPrefs();
    const p = JSON.parse(raw) as Partial<UiPrefs>;
    return {
      railOpen: typeof p.railOpen === 'boolean' ? p.railOpen : true,
      termFontPx:
        typeof p.termFontPx === 'number' && p.termFontPx >= 11 && p.termFontPx <= 18 ? p.termFontPx : null,
      focusTerminal: p.focusTerminal === true,
    };
  } catch {
    return defaultPrefs();
  }
}

export function savePrefs(p: UiPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Storage unavailable — prefs are a convenience only.
  }
}
