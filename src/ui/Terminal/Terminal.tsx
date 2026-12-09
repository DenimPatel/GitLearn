import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { allCommands } from '../../engine/registry';
import { listBranches, listTags } from '../../engine/refs';
import type { TerminalEntry } from '../../state/useEngine';
import type { World } from '../../engine/types';

interface Props {
  entries: TerminalEntry[];
  prompt: string;
  world: World;
  onRun: (command: string) => void;
  /** Filled into the input by a chip, so the learner still presses Enter. */
  draft: string;
  onDraftChange: (value: string) => void;
  /** Autofocus on first mount (welcome screen). */
  autoFocus?: boolean;
  /** User-chosen text size in px (IMP-105); undefined = responsive default. */
  fontSize?: number;
}

/** Everything the learner could plausibly be typing: commands, then live refs
 *  and paths from their own repository. */
function completionsFor(world: World, input: string): string[] {
  const parts = input.split(/\s+/);
  const repo = world.local;

  if (parts.length <= 1) {
    const names = [...allCommands('shell').map((c) => c.name), 'git'];
    return names.filter((n) => n.startsWith(parts[0] ?? '')).sort();
  }
  if (parts[0] === 'git' && parts.length === 2) {
    return allCommands('git').map((c) => c.name).filter((n) => n.startsWith(parts[1])).sort();
  }

  const last = parts[parts.length - 1];
  const candidates = [
    ...Object.keys(repo.worktree.files),
    ...listBranches(repo).map((b) => b.short),
    ...listTags(repo).map((t) => t.short),
    'HEAD', 'origin/main', '--staged', '--oneline', '--graph', '--all',
  ];
  return [...new Set(candidates)].filter((c) => c.startsWith(last) && c !== last).sort();
}

function commonPrefix(options: string[]): string {
  if (!options.length) return '';
  let prefix = options[0];
  for (const o of options.slice(1)) {
    while (!o.startsWith(prefix)) prefix = prefix.slice(0, -1);
    if (!prefix) break;
  }
  return prefix;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function Terminal({ entries, prompt, world, onRun, draft, onDraftChange, autoFocus = false, fontSize }: Props) {
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [completions, setCompletions] = useState<string[]>([]);
  const [activeCompletion, setActiveCompletion] = useState(-1);
  // IMP-006: half-typed drafts survive ↑/↓ excursions instead of being lost.
  const draftStash = useRef('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Stick to the bottom only if the reader is already near it, and never
    // smooth-scroll under reduced motion.
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (nearBottom) {
      el.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }, [entries.length]);

  useEffect(() => {
    if (draft) inputRef.current?.focus();
  }, [draft]);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  const commandHistory = entries.filter((e) => e.command !== 'clear').map((e) => e.command);
  const lastEntry = entries[entries.length - 1];

  const submit = () => {
    // IMP-104: Enter accepts the highlighted completion instead of running.
    if (activeCompletion >= 0 && completions[activeCompletion]) {
      completeWith(completions[activeCompletion]);
      return;
    }
    const value = draft.trim();
    if (!value) return;
    draftStash.current = '';
    onRun(value);
    onDraftChange('');
    setHistoryIndex(-1);
    setCompletions([]);
    setActiveCompletion(-1);
  };

  const completeWith = (completion: string) => {
    const parts = draft.split(/\s+/);
    parts[parts.length - 1] = completion;
    onDraftChange(parts.join(' ') + ' ');
    setCompletions([]);
    setActiveCompletion(-1);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); return; }

    if (e.ctrlKey && e.key === 'c') {
      const input = inputRef.current;
      const hasInputSelection = input && input.selectionStart !== input.selectionEnd;
      if (!hasInputSelection && !window.getSelection()?.toString()) {
        e.preventDefault();
        draftStash.current = '';
        onDraftChange('');
        setHistoryIndex(-1);
        setCompletions([]);
      }
      return;
    }

    if (e.key === 'Tab') {
      const options = completionsFor(world, draft);
      // IMP-006: Tab completes only when there is something to complete —
      // otherwise it must leave the terminal (it used to trap keyboard users).
      if (!options.length) return;
      e.preventDefault();
      if (options.length === 1) {
        completeWith(options[0]);
      } else {
        const prefix = commonPrefix(options);
        const parts = draft.split(/\s+/);
        if (prefix.length > (parts[parts.length - 1]?.length ?? 0)) {
          parts[parts.length - 1] = prefix;
          onDraftChange(parts.join(' '));
        }
        setCompletions(options.slice(0, 12));
        setActiveCompletion(options.length === 1 ? 0 : -1);
      }
      return;
    }

    if (completions.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setActiveCompletion((cur) => {
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        const next = cur === -1 ? (dir === 1 ? 0 : completions.length - 1) : (cur + dir + completions.length) % completions.length;
        return next;
      });
      return;
    }

    if (e.key === 'ArrowUp') {
      if (!commandHistory.length) return;
      e.preventDefault();
      if (historyIndex === -1) draftStash.current = draft;
      const next = historyIndex === -1 ? commandHistory.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      onDraftChange(commandHistory[next]);
      return;
    }
    if (e.key === 'ArrowDown') {
      if (historyIndex === -1) return;
      e.preventDefault();
      const next = historyIndex + 1;
      if (next >= commandHistory.length) {
        setHistoryIndex(-1);
        onDraftChange(draftStash.current);
        draftStash.current = '';
      } else {
        setHistoryIndex(next);
        onDraftChange(commandHistory[next]);
      }
      return;
    }
    if (completions.length) setCompletions([]);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-terminal font-mono text-[12.5px] leading-[1.55]"
      style={fontSize ? { fontSize: `${fontSize}px` } : undefined}
      onClick={() => inputRef.current?.focus()}>
      {/* IMP-004: the transcript is a live log — a screen-reader learner hears
          command output (and failures) without hunting for it. */}
      <div ref={scrollRef} role="log" aria-live="polite" aria-label="Terminal output"
        className="gl-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2" tabIndex={0}>
        {entries.length === 0 && (
          <p className="text-fg-subtle">
            Type a command and press Enter. <span className="text-fg-muted">Tab</span> completes,{' '}
            <span className="text-fg-muted">↑</span> recalls, <span className="text-fg-muted">clear</span> empties this pane.
            {' '}<span className="text-fg-muted">git help</span> lists every command.
          </p>
        )}
        {entries.map((entry) => (
          <div key={entry.id} className="gl-enter mb-1.5">
            <div className="flex gap-2">
              <span className="shrink-0 text-success" aria-hidden>{entry.prompt}</span>
              <span className="min-w-0 break-words text-fg">{entry.command}</span>
              {entry.exitCode !== 0 && (
                <span className="ml-auto shrink-0 text-danger" title={`Exit code ${entry.exitCode}`}>
                  <span className="sr-only">failed, exit code {entry.exitCode}</span>
                  <span aria-hidden>[{entry.exitCode}]</span>
                </span>
              )}
            </div>
            {entry.stdout.map((line, i) => (
              <div key={`o${i}`} className="whitespace-pre-wrap break-words text-fg-muted">{line || ' '}</div>
            ))}
            {entry.stderr.map((line, i) => (
              <div key={`e${i}`}
                className={`whitespace-pre-wrap break-words ${line.startsWith('hint:') ? 'text-warning' : 'text-danger'}`}>
                {line || ' '}
              </div>
            ))}
          </div>
        ))}

        {lastEntry && lastEntry.exitCode !== 0 && (
          <p className="sr-only" role="status">
            Command failed: {lastEntry.command} (exit {lastEntry.exitCode})
          </p>
        )}

        {completions.length > 0 && (
          <div className="mb-1.5 flex flex-wrap gap-1 text-fg-subtle" role="listbox" aria-label="Completions">
            {completions.map((c, i) => (
              <button key={c} type="button" role="option" aria-selected={i === activeCompletion}
                onClick={() => completeWith(c)}
                className={`rounded px-1.5 py-0.5 font-mono text-[12px] transition-colors hover:bg-surface-hover ${i === activeCompletion ? 'bg-accent/25 text-fg' : 'text-fg-muted hover:text-fg'}`}>
                {c}
              </button>
            ))}
          </div>
        )}

        <div className="flex gap-2">
          <label htmlFor="gl-terminal-input" className="shrink-0 text-success">{prompt}</label>
          <input
            id="gl-terminal-input"
            ref={inputRef}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            enterKeyHint="go"
            aria-label={`Git command, prompt ${prompt.replace(/\$$/, '')}`}
            aria-describedby="gl-terminal-hint"
            style={fontSize ? { fontSize: `${fontSize}px` } : undefined}
            onPaste={(e) => {
              // IMP-124: pasting several lines runs them one by one.
              const text = e.clipboardData.getData('text');
              const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
              if (lines.length > 1) {
                e.preventDefault();
                for (const line of lines) onRun(line);
                onDraftChange('');
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[16px] text-fg caret-accent outline-none sm:text-[12.5px]"
          />
        </div>
        <span id="gl-terminal-hint" className="sr-only">
          Press Enter to run. Tab completes a command or path. Arrow up recalls earlier commands.
        </span>
      </div>
    </div>
  );
}
