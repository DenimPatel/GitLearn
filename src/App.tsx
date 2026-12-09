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
import { LESSONS, lessonIndex } from './curriculum/lessons';
import { loadProgress } from './curriculum/progress';
import { emptyWorld } from './engine/world';
import { allCommands } from './engine/registry';
import { toneFor, TONE_CLASS } from './design/tokens';
import type { CommandResult } from './engine/types';

const ConceptMap = lazy(() => import('./ui/Lesson/ConceptMap').then((m) => ({ default: m.ConceptMap })));
const Welcome = lazy(() => import('./ui/Welcome/Welcome').then((m) => ({ default: m.Welcome })));

type Mode = 'learn' | 'playground';

const focusTerminal = () => {
  requestAnimationFrame(() => document.getElementById('gl-terminal-input')?.focus());
};

/** Single-quote a string for our tokenizer: newlines survive inside quotes,
 *  embedded single quotes use the standard '\'' shell idiom. (IMP-011) */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export default function App() {
  const [mode, setMode] = useState<Mode>('learn');
  const [draft, setDraft] = useState('');
  const [conceptMapOpen, setConceptMapOpen] = useState(false);
  const [showRail, setShowRail] = useState(true);
  /** Below xl the side panels have no room, so they open as a drawer instead of
   *  disappearing — a learner on a tablet must still be able to read the lesson. */
  const [drawer, setDrawer] = useState<'none' | 'lesson' | 'rail'>('none');
  /** Read before any effect runs: useLesson writes a currentLessonId on mount,
   *  so asking storage later would always look like a return visit. */
  const [showWelcome, setShowWelcome] = useState(() => !loadProgress().seenIntro);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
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
    focusTerminal();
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
      if (e.key === 'Escape') { setConceptMapOpen(false); setDrawer('none'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
      focusTerminal();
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
      onPrediction={lesson.recordPrediction}
      predictedChoice={lesson.progress.predictionsChosen?.[lesson.lesson.id]}
      world={engine.world}
    />
  );

  if (showWelcome) {
    return (
      <Suspense fallback={<p className="p-6 text-fg-muted">Loading GitLearn…</p>}>
        <Welcome onStart={leaveWelcome} />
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

      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2 sm:gap-3">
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

        <p className="ml-auto hidden max-w-[16rem] truncate text-[12px] text-fg-subtle xl:block">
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
          <div className="flex shrink-0 flex-col gap-2 md:min-h-0 md:flex-[1.15] md:flex-row lg:shrink">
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
            right={<CommandPalette onPick={setDraft} />}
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
          <div className="gl-enter flex h-full w-full max-w-sm flex-col border-l border-border bg-surface"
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
            onClose={() => { setConceptMapOpen(false); focusTerminal(); }}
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
  const buttonRef = useRef<HTMLButtonElement>(null);

  const q = query.trim().toLowerCase();
  const commands = [...allCommands('git'), ...allCommands('shell')]
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q));

  const close = () => {
    setOpen(false);
    setQuery('');
    buttonRef.current?.focus();
  };

  return (
    <div className="relative">
      <Button size="sm" variant="subtle" buttonRef={buttonRef} aria-expanded={open} aria-haspopup onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide commands' : 'All commands'}
      </Button>
      {open && (
        <div className="gl-enter absolute right-0 top-9 z-40 w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-surface p-2 shadow-2xl"
          role="dialog" aria-label="All commands">
          <input value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') close(); }}
            placeholder="Filter commands…" aria-label="Filter commands"
            enterKeyHint="search"
            className="mb-2 w-full rounded-lg border border-border bg-surface-raised px-2 py-1.5 text-[16px] text-fg placeholder:text-fg-subtle sm:text-[12px]" />
          <ul className="gl-scroll max-h-80 space-y-0.5 overflow-y-auto" aria-label="Commands">
            {commands.length === 0 && (
              <li className="px-2 py-3 text-center text-[12px] text-fg-muted">
                No commands match “{query}”.{' '}
                <button type="button" onClick={() => setQuery('')} className="text-accent underline-offset-2 hover:underline">
                  Clear filter
                </button>
              </li>
            )}
            {commands.map((c) => (
              <li key={`${c.namespace ?? 'git'}:${c.name}`}>
                <button type="button"
                  onClick={() => { onPick(c.syntax.split('  |  ')[0]); setOpen(false); buttonRef.current?.focus(); }}
                  aria-label={`Fill terminal with ${c.syntax.split('  |  ')[0]}`}
                  className="w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover">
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
      )}
    </div>
  );
}
