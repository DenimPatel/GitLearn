import { useState } from 'react';
import { useEngine } from '../../state/useEngine';
import { Terminal } from '../Terminal/Terminal';
import { Button, BranchIcon, Card } from '../primitives';
import { LESSONS } from '../../curriculum/lessons';

/**
 * The first thing a newcomer sees. Deliberately almost empty: a sentence of
 * framing and a single terminal, because the workbench — graph, three trees,
 * inspector and the whole curriculum — reads as a wall of machinery to someone
 * who has never run a Git command.
 *
 * The engine here is its own instance, so nothing typed on this screen touches
 * the lesson world.
 */
export function Welcome({ onStart, onResume, resumeTitle }: { onStart: () => void; onResume?: () => void; resumeTitle?: string }) {
  const engine = useEngine();
  const [draft, setDraft] = useState('');

  /** Beats advance on *any* command, never only the suggested one: nobody may
   *  get stuck on the welcome screen for typing something else. */
  // `clear` wipes the transcript; counting entries would regress the beat.
  const commandsRun = engine.entries.filter((e) => e.command !== 'clear' && e.command !== 'reset').length;
  const beat = Math.min(commandsRun, 2);

  // IMP-226: `ls` in the empty starter folder prints nothing (like a real
  // shell), which reads as a silent no-op — the post-ls beat says it instead.
  const ranLs = engine.entries.some((e) => /^ls(\s|$)/.test(e.command));
  const folderEmpty = Object.keys(engine.world.local.worktree.files).length === 0;

  const prompts = [
    { chip: 'ls', line: <>Type <code className="font-mono text-accent">ls</code> and press Enter to see what is in the folder.</> },
    { chip: 'git status', line: <>{ranLs && folderEmpty ? <>Nothing was listed — the folder is empty. </> : null}Now <code className="font-mono text-accent">git status</code>. It is going to refuse — that is the interesting part.</> },
  ] as const;

  return (
    <div className="gl-scroll h-dvh overflow-y-auto bg-bg text-fg">
      <div className="mx-auto flex min-h-dvh w-full max-w-[36rem] flex-col justify-center gap-6 px-5 py-10">
        <div>
          <div className="mb-5 flex items-center gap-2 text-accent">
            <BranchIcon />
            <span className="text-[14px] font-semibold tracking-tight text-fg">GitLearn</span>
          </div>

          <h1 className="text-[26px] font-semibold leading-tight tracking-tight text-fg">
            Learn Git by running Git.
          </h1>
          <p className="mt-3 text-[14px] leading-relaxed text-fg-muted">
            Git keeps the history of a project — every version, who changed what, and why —
            so you never need another <code className="font-mono text-[13px] text-fg">report_final_v2_FINAL</code> again.
          </p>
          <p className="mt-2 text-[14px] leading-relaxed text-fg-muted">
            This is a real Git simulator in your browser. Every command works, nothing is
            saved anywhere, and nothing you type here can break.
          </p>
        </div>

        <div>
          <p className="mb-2 text-[13px] text-fg" aria-live="polite">
            {beat < 2
              ? <><span className="text-fg-subtle">{beat === 0 ? 'Try one now.' : 'One more.'}</span> {prompts[beat].line}</>
              : <>That error is worth reading: Git has no idea this folder exists yet. Making it a repository is the first lesson.</>}
          </p>

          {beat < 2 && (
            <button type="button" onClick={() => setDraft(prompts[beat].chip)}
              aria-label={`Fill the terminal with ${prompts[beat].chip} — you still press Enter`}
              className="mb-2 min-h-[32px] rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1 font-mono text-[12px] text-accent transition-colors hover:bg-accent/20">
              {prompts[beat].chip}
            </button>
          )}

          <Card className="h-[13rem]" bodyClass="overflow-hidden rounded-xl">
            <Terminal
              autoFocus
              entries={engine.entries}
              prompt={engine.prompt}
              world={engine.world}
              onRun={engine.run}
              draft={draft}
              onDraftChange={setDraft}
            />
          </Card>
        </div>

        <div className="flex items-center gap-3">
          {beat >= 2 ? (
            <Button variant="primary" onClick={onStart} className="gl-enter">Start learning →</Button>
          ) : (
            <Button variant="subtle" onClick={onStart}>Skip intro</Button>
          )}
          {onResume && resumeTitle && (
            <Button variant="ghost" onClick={onResume} className="gl-enter">
              Continue instead: {resumeTitle} →
            </Button>
          )}
          {beat >= 2 && (
            <span className="text-[11.5px] text-fg-subtle">
              {LESSONS.length} lessons, from your first commit to modern Git and putting it all together.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
