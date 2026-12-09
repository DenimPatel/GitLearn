import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useEngine } from './state/useEngine';
import { useLesson } from './state/useLesson';
import { Terminal } from './ui/Terminal/Terminal';
import { ThreeTrees } from './ui/Panels/ThreeTrees';
import { RemotePanel } from './ui/Panels/RemotePanel';
import { InspectorPanel } from './ui/Panels/InspectorPanel';
import { CommitGraph } from './ui/Graph/CommitGraph';
import { LessonPanel } from './ui/Lesson/LessonPanel';
import { CurriculumRail } from './ui/Lesson/CurriculumRail';
import { ConflictPanel } from './ui/Conflict/ConflictPanel';
import { Button, BranchIcon, Card } from './ui/primitives';
import { loadPrefs, savePrefs } from './ui/prefs';
import { useFocusTrap } from './ui/useFocusTrap';
import { LESSONS, lessonIndex, LESSONS_BY_ID } from './curriculum/lessons';
import { loadProgress } from './curriculum/progress';
import { emptyWorld } from './engine/world';
import { allCommands } from './engine/registry';
import { toneFor, TONE_CLASS } from './design/tokens';
import type { CommandResult } from './engine/types';

const ConceptMap = lazy(() => import('./ui/Lesson/ConceptMap').then((m) => ({ default: m.ConceptMap })));
const Welcome = lazy(() => import('./ui/Welcome/Welcome').then((m) => ({ default: m.Welcome })));

type Mode = 'learn' | 'playground';

const focusTerminalInput = () => {
  requestAnimationFrame(() => document.getElementById('gl-terminal-input')?.focus());
};

/** Single-quote a string for our tokenizer: newlines survive inside quotes,
 *  embedded single quotes use the standard '\'' shell idiom. (IMP-011) */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export default function App() {
  const [mode, setMode] = useState<Mode>('learn');
  const [draft, setDraft] = useState('');
  const [conceptMapOpen, setConceptMapOpen] = useState(false);
  const [prefs0] = useState(loadPrefs);
  const [showRail, setShowRail] = useState(prefs0.railOpen);
  const [termFontPx, setTermFontPx] = useState<number | null>(prefs0.termFontPx);
  const [focusTerminal, setFocusTerminal] = useState(prefs0.focusTerminal);
  const [copied, setCopied] = useState(false);
  useEffect(() => { savePrefs({ railOpen: showRail, termFontPx, focusTerminal }); },
    [showRail, termFontPx, focusTerminal]);
  /** Below xl the side panels have no room, so they open as a drawer instead of
   *  disappearing — a learner on a tablet must still be able to read the lesson. */
  const [drawer, setDrawer] = useState<'none' | 'lesson' | 'rail'>('none');
  /** Read before any effect runs: useLesson writes a currentLessonId on mount,
   *  so asking storage later would always look like a return visit. */
  const [showWelcome, setShowWelcome] = useState(() => !loadProgress().seenIntro);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerBoxRef = useRef<HTMLDivElement>(null);
  useFocusTrap(drawer !== 'none', drawerBoxRef);
  const lastTriggerRef = useRef<HTMLElement | null>(null);

  const engine = useEngine();
  const lesson = useLesson(engine.world, engine.reset);

  const handleRun = useCallback((command: string) => {
    const result: CommandResult | null = engine.run(command);
    if (result && mode === 'learn') lesson.observe(result);
  }, [engine, lesson, mode]);

  const goToLesson = useCallback((id: string) => {
    setMode('learn');
    setConceptMapOpen(false);
    setDrawer('none');
    lesson.enterLesson(id);
    setDraft('');
    focusTerminalInput();
  }, [lesson]);

  // Writing a file from the conflict panel goes through the shell, so the
  // terminal transcript stays an honest record of everything that happened.
  // IMP-011: single-quoting keeps $, backticks and double quotes literal.
  const writeFile = useCallback((path: string, content: string) => {
    const text = content.replace(/\n$/, '');
    handleRun(`echo ${shellQuote(text)} > ${path}`);
  }, [handleRun]);

  const fillDraft = useCallback((cmd: string) => {
    setDraft(cmd);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // IMP-102: Escape returns focus like any other close path.
      if (conceptMapOpen) { setConceptMapOpen(false); focusTerminalInput(); }
      else if (drawer !== 'none') closeDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // closeDrawer is stable (useCallback []), referenced via closure.
  }, [conceptMapOpen, drawer]); // eslint-disable-line react-hooks/exhaustive-deps

  // IMP-003: when a dialog/drawer opens, move focus into it; when it closes,
  // return focus to the control that opened it (or the terminal).
  useEffect(() => {
    if (drawer !== 'none') {
      lastTriggerRef.current = document.activeElement as HTMLElement | null;
      drawerCloseRef.current?.focus();
    }
  }, [drawer]);

  const closeDrawer = useCallback(() => {
    setDrawer('none');
    if (lastTriggerRef.current && document.contains(lastTriggerRef.current)) {
      lastTriggerRef.current.focus();
    } else {
      focusTerminalInput();
    }
  }, []);

  const enterPlayground = () => {
    setMode('playground');
    engine.reset(emptyWorld());
    setDraft('');
  };

  const enterLearn = () => {
    // IMP-006/UI-06: returning from playground must rebuild the lesson world,
    // not leave the empty playground world under a lesson panel.
    goToLesson(lesson.lesson.id);
  };

  const number = lessonIndex(lesson.lesson.id) + 1;

  const leaveWelcome = () => { lesson.dismissIntro(); setShowWelcome(false); };

  // IMP-116: replaying the intro on a returning learner offers a way back in.
  // IMP-226: a brand-new learner (intro never seen, nothing completed) gets no
  // Continue button duplicating Skip intro. currentLessonId alone is not
  // progress — useLesson writes it back on mount before any real progress.
  const resumeTarget = (() => {
    const p = lesson.progress;
    if (!p.seenIntro && p.completedLessons.length === 0) return undefined;
    if (p.currentLessonId && LESSONS_BY_ID[p.currentLessonId]) return LESSONS_BY_ID[p.currentLessonId];
    return LESSONS.find((l) => !p.completedLessons.includes(l.id)) ?? LESSONS[LESSONS.length - 1];
  })();
  const resumeTitle = resumeTarget?.title;
  // IMP-226: must go through the leaveWelcome funnel — goToLesson alone leaves
  // the showWelcome gate keeping <Welcome/> mounted, so the button looked dead.
  const resumeLesson = resumeTarget ? () => { leaveWelcome(); goToLesson(resumeTarget.id); } : undefined;

  const lessonPanel = (
    <LessonPanel
      lesson={lesson.lesson}
      stepIndex={lesson.stepIndex}
      completedSteps={lesson.completedSteps}
      lessonComplete={lesson.lessonComplete}
      hintLevel={lesson.hintLevel}
      lessonNumber={number}
      lessonTotal={LESSONS.length}
      onShowHint={lesson.showHint}
      onFillCommand={(cmd) => { setDraft(cmd); setDrawer('none'); }}
      onResetStep={lesson.resetStep}
      onResetLesson={lesson.resetLesson}
      onNext={() => lesson.next && goToLesson(lesson.next.id)}
      hasNext={!!lesson.next}
      onPrevious={() => lesson.previous && goToLesson(lesson.previous.id)}
      hasPrevious={!!lesson.previous}
      previousTitle={lesson.previous?.title ?? null}
      onPrediction={lesson.recordPrediction}
      predictedChoice={lesson.progress.predictionsChosen?.[lesson.lesson.id]}
      world={engine.world}
      checkContext={lesson.checkContext}
    />
  );

  if (showWelcome) {
    return (
      <Suspense fallback={<p className="p-6 text-fg-muted">Loading GitLearn…</p>}>
        <Welcome onStart={leaveWelcome} onResume={resumeLesson} resumeTitle={resumeTitle} />
      </Suspense>
    );
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-bg text-fg">
      {/* IMP-002: skip links — the rail alone is ~70 tab stops before the terminal. */}
      <a href="#gl-terminal-input"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[60] focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-[#04121f]">
        Skip to terminal
      </a>
      <a href="#gl-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-36 focus:top-2 focus:z-[60] focus:rounded-lg focus:bg-accent focus:px-3 focus:py-2 focus:text-[#04121f]">
        Skip to main panels
      </a>
      <h1 className="sr-only">GitLearn — learn Git by doing</h1>

      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2 print:hidden sm:gap-3">
        <button type="button" onClick={() => setShowRail((v) => !v)}
          aria-expanded={showRail} aria-controls="gl-curriculum"
          className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-accent transition-colors hover:bg-surface-hover"
          title="Toggle the curriculum list">
          <BranchIcon />
          <span className="text-[14px] font-semibold tracking-tight text-fg">GitLearn</span>
          <span className="sr-only">(toggle curriculum list)</span>
        </button>

        <div className="flex rounded-lg border border-border bg-surface-raised p-0.5" role="group" aria-label="Mode">
          {(['learn', 'playground'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} aria-current={mode === m ? 'page' : undefined}
              onClick={() => (m === 'playground' ? enterPlayground() : enterLearn())}
              className={`min-h-[28px] rounded-md px-2.5 py-1 text-[12px] capitalize transition-colors ${
                mode === m ? 'bg-accent/20 text-accent' : 'text-fg-muted hover:text-fg'}`}>
              {m}
            </button>
          ))}
        </div>

        <p className="ml-auto hidden whitespace-nowrap text-[12px] text-fg-subtle xl:block">
          {mode === 'learn'
            ? 'Type real Git commands. Nothing here can break.'
            : 'Free play — every command available, no goals.'}
        </p>

        {mode === 'learn' && (
          <div className="ml-auto flex gap-1.5 xl:ml-0">
            <Button size="sm" variant="ghost" className="lg:hidden"
              aria-expanded={drawer === 'rail'}
              onClick={() => (drawer === 'rail' ? closeDrawer() : setDrawer('rail'))}>
              Lessons
            </Button>
            <Button size="sm" variant="primary" className="xl:hidden"
              aria-expanded={drawer === 'lesson'}
              onClick={() => (drawer === 'lesson' ? closeDrawer() : setDrawer('lesson'))}>
              Lesson {number}
            </Button>
          </div>
        )}
        <Button size="sm" variant="ghost" onClick={() => { setConceptMapOpen(true); }}>Concept map</Button>
      </header>

      <div className="flex min-h-0 flex-1">
        {mode === 'learn' && showRail && (
          <aside id="gl-curriculum" aria-label="Curriculum" className="hidden w-60 shrink-0 border-r border-border bg-surface lg:block">
            <CurriculumRail
              progress={lesson.progress}
              currentId={lesson.lesson.id}
              onSelect={goToLesson}
              onOpenConceptMap={() => setConceptMapOpen(true)}
              onReplayIntro={() => setShowWelcome(true)}
            />
          </aside>
        )}

        {/* The visualiser gets the most room on screen: reading it is the skill. */}
        <main id="gl-main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2 lg:overflow-hidden">
          <div className={`flex shrink-0 flex-col gap-2 md:min-h-0 md:flex-[1.15] md:flex-row lg:shrink ${focusTerminal ? 'print:hidden md:hidden' : ''}`}>
            <div className="flex min-h-[240px] min-w-0 flex-col gap-2 md:min-h-0 md:flex-[1.6]">
              <ThreeTrees world={engine.world} onFillCommand={fillDraft} />
              <Card title="History" subtitle="commits, and the labels pointing at them"
                className="min-h-[180px] flex-1 md:min-h-0" bodyClass="min-h-0">
                <CommitGraph repo={engine.world.local} repoLabel="your repo" />
              </Card>
            </div>
            <div className="flex min-w-0 flex-col gap-2 md:flex-1">
              <RemotePanel world={engine.world} onFillCommand={fillDraft} />
              <InspectorPanel world={engine.world} onFillCommand={fillDraft} />
            </div>
          </div>

          <Card title="Terminal" subtitle="real Git commands — try `git help`"
            right={(
              <div className="flex flex-wrap items-center gap-1.5 print:hidden">
                <Button size="sm" variant="subtle" aria-expanded={focusTerminal}
                  onClick={() => setFocusTerminal((v) => !v)}
                  title={focusTerminal ? 'Show the visualiser panels again' : 'Hide the visualiser to give the terminal the screen'}>
                  {focusTerminal ? 'Show panels' : 'Focus terminal'}
                </Button>
                <Button size="sm" variant="subtle"
                  onClick={() => {
                    const text = engine.entries.map((e2) =>
                      `${e2.prompt} ${e2.command}\n${[...e2.stdout, ...e2.stderr].join('\n')}`).join('\n');
                    try { void navigator.clipboard?.writeText(text); } catch { /* clipboard unavailable */ }
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1600);
                  }}
                  aria-label="Copy the terminal transcript">
                  {copied ? 'Copied!' : 'Copy'}
                </Button>
                <Button size="sm" variant="subtle" onClick={() => handleRun('clear')}
                  aria-label="Clear the terminal output">
                  Clear
                </Button>
                <span className="flex items-center gap-0.5" role="group" aria-label="Terminal text size">
                  <Button size="sm" variant="ghost"
                    onClick={() => setTermFontPx((v) => Math.max(11, (v ?? 12.5) - 1))}
                    aria-label="Decrease terminal text size">A−</Button>
                  <Button size="sm" variant="ghost"
                    onClick={() => setTermFontPx((v) => Math.min(18, (v ?? 12.5) + 1))}
                    aria-label="Increase terminal text size">A+</Button>
                </span>
                <CommandPalette onPick={setDraft} />
              </div>
            )}
            className="min-h-[210px] flex-1 md:min-h-[160px]" bodyClass="flex min-h-0 flex-col">
            <ConflictPanel world={engine.world} onFillCommand={setDraft} onWriteFile={writeFile} />
            <div className="min-h-0 flex-1">
              <Terminal
                entries={engine.entries}
                prompt={engine.prompt}
                world={engine.world}
                onRun={handleRun}
                draft={draft}
                onDraftChange={setDraft}
                fontSize={termFontPx ?? undefined}
              />
            </div>
          </Card>
        </main>

        {mode === 'learn' && (
          <aside aria-label={`Lesson: ${lesson.lesson.title}`} className="hidden w-[22rem] shrink-0 border-l border-border bg-surface xl:block">
            {lessonPanel}
          </aside>
        )}
      </div>

      {drawer !== 'none' && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/60"
          onClick={closeDrawer} role="dialog" aria-modal="true"
          aria-label={drawer === 'lesson' ? `Lesson: ${lesson.lesson.title}` : 'Curriculum lessons'}>
          <div ref={drawerBoxRef} className="gl-enter flex h-full w-full max-w-sm flex-col border-l border-border bg-surface"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
              <span className="text-[12px] font-semibold uppercase tracking-[0.09em] text-fg-muted">
                {drawer === 'lesson' ? 'Lesson' : 'Lessons'}
              </span>
              <Button size="sm" variant="ghost" onClick={closeDrawer} buttonRef={drawerCloseRef}>
                Close
              </Button>
            </div>
            <div className="min-h-0 flex-1">
              {drawer === 'lesson' ? lessonPanel : (
                <CurriculumRail
                  progress={lesson.progress}
                  currentId={lesson.lesson.id}
                  onSelect={goToLesson}
                  onOpenConceptMap={() => { setDrawer('none'); setConceptMapOpen(true); }}
                  onReplayIntro={() => { setDrawer('none'); setShowWelcome(true); }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {conceptMapOpen && (
        <Suspense fallback={null}>
          <ConceptMap
            progress={lesson.progress}
            onClose={() => { setConceptMapOpen(false); focusTerminalInput(); }}
            onGoToLesson={goToLesson}
          />
        </Suspense>
      )}
    </div>
  );
}

/** Every command the engine knows, grouped and filterable — the reference the
 *  learner keeps after the lessons are done. */
function CommandPalette({ onPick }: { onPick: (cmd: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const commands = [...allCommands('git'), ...allCommands('shell')]
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q));

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setActiveIndex(0);
    buttonRef.current?.focus();
  }, []);

  // IMP-227: autofocus the filter on open so ArrowDown/Enter work immediately
  // and Escape is reachable from the default focus spot. No focus trap (unlike
  // the modal drawer/ConceptMap): this is a non-modal combobox popup, and the
  // toggle must stay reachable — Escape from toggle focus is a requirement.
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // IMP-227: global Escape + outside-click/backdrop close while open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onPointerDown = (e: MouseEvent) => {
      const root = rootRef.current;
      if (root && e.target instanceof Node && !root.contains(e.target)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, close]);

  // IMP-227: keep the active option visible when arrowing past the fold.
  useEffect(() => {
    if (!open) return;
    const el = document.getElementById(`gl-palette-opt-${activeIndex}`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const pickAt = (i: number) => {
    const c = commands[i];
    if (!c) return;
    onPick(c.syntax.split('  |  ')[0]);
    close();
  };

  return (
    <div className="relative" ref={rootRef}>
      <Button size="sm" variant="subtle" buttonRef={buttonRef} aria-expanded={open} aria-haspopup onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide commands' : 'All commands'}
      </Button>
      {open && (
        <>
        <div data-testid="gl-palette-backdrop" aria-hidden="true" onClick={close}
          className="fixed inset-0 z-30 bg-black/40" />
        <div className="gl-enter absolute right-0 top-9 z-40 w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-surface p-2 shadow-2xl"
          role="dialog" aria-label="All commands">
          <input ref={inputRef} value={query} onChange={(e) => { setQuery(e.target.value); setActiveIndex(0); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              else if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((v) => Math.min(v + 1, commands.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((v) => Math.max(v - 1, 0)); }
              else if (e.key === 'Enter') { e.preventDefault(); pickAt(activeIndex); }
            }}
            placeholder="Filter commands…  (↑↓ + Enter)" aria-label="Filter commands"
            role="combobox" aria-expanded={open} aria-controls="gl-palette-list"
            aria-activedescendant={commands[activeIndex] ? `gl-palette-opt-${activeIndex}` : undefined}
            enterKeyHint="search"
            className="mb-2 w-full rounded-lg border border-border bg-surface-raised px-2 py-1.5 text-[16px] text-fg placeholder:text-fg-subtle sm:text-[12px]" />
          <ul id="gl-palette-list" role="listbox" className="gl-scroll max-h-80 space-y-0.5 overflow-y-auto" aria-label="Commands">
            {commands.length === 0 && (
              <li className="px-2 py-3 text-center text-[12px] text-fg-muted">
                No commands match “{query}”.{' '}
                <button type="button" onClick={() => setQuery('')} className="text-accent underline-offset-2 hover:underline">
                  Clear filter
                </button>
              </li>
            )}
            {commands.map((c, i) => (
              <li key={`${c.namespace ?? 'git'}:${c.name}`} id={`gl-palette-opt-${i}`} role="option" aria-selected={i === activeIndex}>
                <button type="button"
                  onMouseEnter={() => setActiveIndex(i)}
                  onClick={() => pickAt(i)}
                  aria-label={`Fill terminal with ${c.syntax.split('  |  ')[0]}`}
                  className={`w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover ${i === activeIndex ? 'bg-surface-hover' : ''}`}>
                  <span className={`font-mono text-[11.5px] ${TONE_CLASS[toneFor(c.syntax)].split(' ')[0]}`}>
                    {c.syntax}
                  </span>
                  <span className="block text-[11px] leading-snug text-fg-subtle">{c.summary}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 px-1 text-[11px] text-fg-subtle">Picking fills the terminal — press Enter to run it.</p>
        </div>
        </>
      )}
    </div>
  );
}
