import { useEffect, useState } from 'react';
import { readBlob } from '../../engine/objects';
import { unmergedPaths } from '../../engine/gitIndex';
import { currentBranchName } from '../../engine/refs';
import { Button } from '../primitives';
import type { World } from '../../engine/types';

/** Shown only while a merge is unresolved. The buttons write plain file content
 *  and then ask the learner to run `git add` themselves — the panel never
 *  resolves anything behind the engine's back.
 *  IMP-011: includes a textarea editor (writing via `echo` quoting was the
 *  only option before), branch-named choices, and a warning when conflict
 *  markers are still present. */
export function ConflictPanel({ world, onFillCommand, onWriteFile }: {
  world: World;
  onFillCommand: (cmd: string) => void;
  onWriteFile: (path: string, content: string) => void;
}) {
  const repo = world.local;
  const paths = unmergedPaths(repo.index);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const pathsKey = paths.join('\n');

  useEffect(() => {
    const initial: Record<string, string> = {};
    for (const path of paths) initial[path] = repo.worktree.files[path] ?? '';
    setEdits(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathsKey]);

  if (!paths.length) return null;

  const version = (path: string, stage: 1 | 2 | 3) => {
    const entry = repo.index.entries.find((e) => e.path === path && e.stage === stage);
    return entry ? readBlob(repo, entry.oid).content : '';
  };

  const oursName = currentBranchName(repo) ?? 'HEAD';
  const theirsName = repo.operation.kind === 'merge'
    ? repo.operation.theirsLabel
    : repo.operation.kind === 'rebase'
      ? 'incoming commit'
      : 'theirs';

  return (
    <div className="gl-enter gl-scroll max-h-[45%] shrink-0 overflow-y-auto border-t border-danger/40 bg-danger/[0.06] px-3 py-2.5"
      role="alert" tabIndex={0} aria-label="Merge conflict needs your decision">
      <p className="mb-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-danger">
        {paths.length} conflict{paths.length === 1 ? '' : 's'} — Git needs you to decide
      </p>

      {paths.map((path) => {
        const draft = edits[path] ?? repo.worktree.files[path] ?? '';
        const hasMarkers = draft.includes('<<<<<<<') || draft.includes('>>>>>>>');
        return (
          <div key={path} className="mb-2.5 last:mb-0">
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[12px] text-fg">{path}</span>
              <Button size="sm" variant="ghost" onClick={() => { onWriteFile(path, version(path, 2)); setEdits((e) => ({ ...e, [path]: version(path, 2) })); }}>
                Take ours ({oursName})
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { onWriteFile(path, version(path, 3)); setEdits((e) => ({ ...e, [path]: version(path, 3) })); }}>
                Take theirs ({theirsName})
              </Button>
              <Button size="sm" variant="subtle" onClick={() => onFillCommand(`git checkout --ours ${path}`)}
                title="Fill the terminal; press Enter to run it">
                checkout --ours
              </Button>
              <Button size="sm" variant="subtle" onClick={() => onFillCommand(`git checkout --theirs ${path}`)}
                title="Fill the terminal; press Enter to run it">
                checkout --theirs
              </Button>
            </div>

            <label className="mb-1 block text-[11px] uppercase tracking-wider text-fg-subtle" htmlFor={`conflict-edit-${path}`}>
              Edit {path} to resolve it
            </label>
            <textarea
              id={`conflict-edit-${path}`}
              value={draft}
              onChange={(e) => setEdits((prev) => ({ ...prev, [path]: e.target.value }))}
              rows={3}
              spellCheck={false}
              className="mb-1.5 w-full rounded border border-border bg-surface p-1.5 font-mono text-[12px] text-fg-muted"
              aria-label={`Editor for ${path}`}
            />
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="primary" onClick={() => onWriteFile(path, draft)}>
                Write file
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onFillCommand(`git add ${path}`)}
                disabled={hasMarkers}
                title={hasMarkers ? 'Remove the <<<<<<< markers first' : `Fill: git add ${path}`}>
                Mark resolved (git add)
              </Button>
              {hasMarkers && (
                <span className="text-[11px] text-warning" role="status">
                  Conflict markers still present — edit them out, then Write file.
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-1.5 font-mono text-[11px] sm:grid-cols-3">
              {([['base', 1], [`ours · ${oursName}`, 2], [`theirs · ${theirsName}`, 3]] as const).map(([label, stage]) => (
                <div key={label} className="min-w-0 rounded border border-border bg-surface p-1.5">
                  <p className="mb-0.5 text-[10px] uppercase tracking-wider text-fg-subtle">{label}</p>
                  <pre className="gl-scroll max-h-16 overflow-auto whitespace-pre-wrap break-words text-fg-muted" tabIndex={0}>
                    {version(path, stage) || '(absent)'}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        );
      })}

      <p className="mt-1.5 text-[11.5px] text-fg-subtle">
        Edit the file however you like, then <span className="font-mono text-fg-muted">git add</span> it and{' '}
        <span className="font-mono text-fg-muted">git commit</span> — or <span className="font-mono text-fg-muted">git merge --abort</span> to back out.
      </p>
    </div>
  );
}
