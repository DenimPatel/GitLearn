import { memo } from 'react';
import { Badge, Card, Empty } from '../primitives';
import { status, type FileState } from '../../engine/status';
import { indexFlat, unmergedPaths } from '../../engine/gitIndex';
import { flatTreeOfCommit } from '../../engine/trees';
import { headOid } from '../../engine/refs';
import type { World } from '../../engine/types';

const STATE_STYLE: Record<string, string> = {
  untracked: 'border-fg-subtle/40 text-fg-subtle',
  modified: 'border-warning/50 text-warning',
  deleted: 'border-danger/50 text-danger',
  staged: 'border-success/50 text-success',
  committed: 'border-accent/40 text-accent',
  conflict: 'border-danger text-danger gl-pulse',
};

function Column({ title, hint, files, tone, onFillCommand }: {
  title: string; hint: string; files: { name: string; state: string; fill?: string }[]; tone: string;
  onFillCommand?: (cmd: string) => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mb-1.5 px-0.5">
        <h3 className={`text-[11px] font-semibold uppercase tracking-[0.07em] ${tone}`}>{title}</h3>
        <p className="text-[10px] leading-tight text-fg-subtle">{hint}</p>
      </div>
      <div className="gl-scroll min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
        {files.length === 0
          ? <p className="px-1 py-2 text-[10.5px] italic text-fg-subtle">empty</p>
          : files.map((f) => onFillCommand && f.fill ? (
            <button key={f.name} type="button"
              onClick={() => onFillCommand(f.fill!)}
              aria-label={`${f.name}, ${f.state}. Fill terminal with ${f.fill}`}
              className={`gl-enter block w-full truncate rounded-md border bg-surface-raised px-1.5 py-1 text-left font-mono text-[11px] transition-colors hover:bg-surface-hover ${STATE_STYLE[f.state] ?? 'border-border text-fg-muted'}`}
              title={`${f.name} — ${f.state} · fills: ${f.fill}`}>
              {f.name}<span className="sr-only"> ({f.state})</span>
            </button>
          ) : (
            <div key={f.name}
              className={`gl-enter truncate rounded-md border bg-surface-raised px-1.5 py-1 font-mono text-[11px] ${STATE_STYLE[f.state] ?? 'border-border text-fg-muted'}`}
              title={`${f.name} — ${f.state}`}>
              {f.name}<span className="sr-only"> ({f.state})</span>
            </div>
          ))}
      </div>
    </div>
  );
}

/**
 * The three trees, side by side and always visible. Nearly every command in the
 * curriculum is explained as moving a file from one of these columns to the
 * next, so the picture has to be on screen while the command runs.
 */
function ThreeTreesImpl({ world, onFillCommand }: { world: World; onFillCommand?: (cmd: string) => void }) {
  const repo = world.local;
  if (!repo.initialized) {
    return (
      <Card title="Working directory">
        <Empty>
          Not a repository yet.{' '}
          {onFillCommand
            ? <button type="button" onClick={() => onFillCommand('git init')} className="font-mono text-accent underline-offset-2 hover:underline">Fill: git init</button>
            : <>run <span className="font-mono text-accent">git init</span></>}
        </Empty>
      </Card>
    );
  }

  const s = status(repo);
  const conflicts = new Set(unmergedPaths(repo.index));
  const stateOf = (path: string): FileState | 'clean' =>
    s.unstaged.find((f) => f.path === path)?.state
    ?? (s.untracked.includes(path) ? 'untracked' : 'clean');

  // IMP-110: deleted-but-tracked files used to be invisible in this panel.
  const deletedPaths = [...new Set([
    ...s.unstaged.filter((f) => f.state === 'deleted').map((f) => f.path),
    ...s.staged.filter((f) => f.state === 'staged-deleted').map((f) => f.path),
  ])].filter((name) => !(name in repo.worktree.files)).sort();

  const working = [...Object.keys(repo.worktree.files).map((name) => missingFill(name)), ...deletedPaths.map((name) => ({
    name, state: 'deleted', fill: `git restore ${name}`,
  }))].sort((a, b) => (a.name < b.name ? -1 : 1));

  function missingFill(name: string): { name: string; state: string; fill: string } {
    const st = conflicts.has(name) ? 'conflict'
      : stateOf(name) === 'untracked' ? 'untracked'
      : stateOf(name) === 'modified' ? 'modified'
      : 'committed';
    return {
      name, state: st,
      fill: st === 'untracked' || st === 'modified' ? `git add ${name}` : `git show HEAD:${name}`,
    };
  }

  const staged = Object.keys(indexFlat(repo.index)).sort().map((name) => ({
    name,
    state: s.staged.some((f) => f.path === name) ? 'staged' : 'committed',
    fill: `git restore --staged ${name}`,
  }));

  const head = Object.keys(flatTreeOfCommit(repo, headOid(repo))).sort()
    .map((name) => ({ name, state: 'committed', fill: `git show HEAD:${name}` }));

  return (
    <Card
      title="The three trees"
      subtitle="where each file currently lives"
      right={conflicts.size
        ? <Badge tone="danger">{conflicts.size} conflicted</Badge>
        : s.clean ? <Badge tone="success">clean</Badge> : null}
      bodyClass="flex gap-2 p-2.5"
    >
      <Column title="Working dir" hint="files you can edit" tone="text-warning" files={working} onFillCommand={onFillCommand} />
      <Arrow label="git add" />
      <Column title="Index" hint="your next commit" tone="text-success" files={staged} onFillCommand={onFillCommand} />
      <Arrow label="git commit" />
      <Column title="HEAD" hint="last commit" tone="text-accent" files={head} onFillCommand={onFillCommand} />
    </Card>
  );
}

function Arrow({ label }: { label: string }) {
  return (
    <div className="flex w-11 shrink-0 flex-col items-center justify-center gap-1 pt-4 text-fg-subtle">
      <svg viewBox="0 0 24 8" className="w-full" aria-hidden>
        <path d="M0 4h19M15 1l4 3-4 3" fill="none" stroke="currentColor" strokeWidth="1.2"
          strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="text-center font-mono text-[10px] leading-tight">{label}</span>
    </div>
  );
}

export const ThreeTrees = memo(ThreeTreesImpl);
