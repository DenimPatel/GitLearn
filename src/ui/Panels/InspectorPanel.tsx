import { useRef, useState, type KeyboardEvent } from 'react';
import { Card, Empty } from '../primitives';
import { unmergedPaths } from '../../engine/gitIndex';
import { listBranches, listRemoteRefs, listTags, headOid, shortenRef } from '../../engine/refs';
import { short } from '../../engine/objects';
import type { Repository, World } from '../../engine/types';

type Tab = 'objects' | 'refs' | 'reflog' | 'stash';

/** Makes the object database, the refs and the reflog directly inspectable.
 *  Several lessons ask the learner to look in here, because "nothing is lost"
 *  is much more convincing when you can see the unreferenced commit sitting
 *  in the database. */
export function InspectorPanel({ world, onFillCommand }: { world: World; onFillCommand?: (cmd: string) => void }) {
  const [tab, setTab] = useState<Tab>('refs');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const repo = world.local;

  if (!repo.initialized) return <Card title="Inspector"><Empty>No repository yet.</Empty></Card>;

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'refs', label: 'Refs', count: listBranches(repo).length + listTags(repo).length + listRemoteRefs(repo).length },
    { id: 'objects', label: 'Objects', count: Object.keys(repo.objects).length },
    { id: 'reflog', label: 'Reflog', count: (repo.reflogs['HEAD'] ?? []).length },
    { id: 'stash', label: 'Stash', count: repo.stash.length },
  ];

  const onTabKey = (e: KeyboardEvent, index: number) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? tabs.length - 1
      : (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    setTab(tabs[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <Card
      title="Inspector"
      right={
        <div className="flex flex-wrap gap-0.5" role="tablist" aria-label="Inspector views" onKeyDown={(e) => onTabKey(e, tabs.findIndex((t) => t.id === tab))}>
          {tabs.map((t, i) => (
            <button key={t.id} type="button" role="tab" id={`inspector-tab-${t.id}`}
              aria-selected={tab === t.id} aria-controls={`inspector-panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              ref={(el) => { tabRefs.current[i] = el; }}
              onClick={() => setTab(t.id)}
              className={`min-h-[28px] rounded-md px-1.5 py-1 text-[10px] transition-colors ${
                tab === t.id ? 'bg-accent/20 text-accent' : 'text-fg-subtle hover:text-fg-muted'}`}>
              {t.label} <span>{t.count}</span>
            </button>
          ))}
        </div>
      }
      bodyClass="gl-scroll overflow-y-auto p-2 font-mono text-[11px]"
    >
      <div role="tabpanel" id={`inspector-panel-${tab}`} aria-labelledby={`inspector-tab-${tab}`} tabIndex={0}>
        {tab === 'refs' && <Refs repo={repo} onFillCommand={onFillCommand} />}
        {tab === 'objects' && <Objects repo={repo} />}
        {tab === 'reflog' && <Reflog repo={repo} />}
        {tab === 'stash' && <Stash repo={repo} />}
      </div>
    </Card>
  );
}

function Refs({ repo, onFillCommand }: { repo: Repository; onFillCommand?: (cmd: string) => void }) {
  const groups = [
    { label: 'heads', refs: listBranches(repo) },
    { label: 'tags', refs: listTags(repo) },
    { label: 'remotes', refs: listRemoteRefs(repo) },
  ].filter((g) => g.refs.length);

  if (!groups.length) return <Empty>No refs yet — make a commit.</Empty>;
  const head = headOid(repo);

  return (
    <div className="space-y-2">
      {groups.map((g) => (
        <div key={g.label}>
          <p className="mb-0.5 text-[9.5px] uppercase tracking-wider text-fg-subtle">{g.label}</p>
          {g.refs.map((r) => {
            const fill = onFillCommand && g.label === 'heads' ? `git switch ${r.short}`
              : onFillCommand && g.label === 'tags' ? `git show ${r.short}` : undefined;
            const inner = (
              <>
                <span className={r.oid === head ? 'text-accent' : 'text-fg-subtle'}>{short(r.oid)}{r.oid === head && <span className="sr-only"> (HEAD)</span>}</span>
                <span className="truncate text-fg-muted" title={`${r.name} — ${r.oid}`}>{r.name}</span>
              </>
            );
            return fill ? (
              <button key={r.name} type="button" onClick={() => onFillCommand!(fill)}
                aria-label={`${r.name}, ${short(r.oid)}${r.oid === head ? ', currently checked out' : ''}. Fill terminal with ${fill}`}
                title={`Fill: ${fill}`}
                className="flex w-full gap-2 rounded px-0.5 py-0.5 text-left transition-colors hover:bg-surface-hover">{inner}</button>
            ) : (
              <div key={r.name} className="flex gap-2 py-px">{inner}</div>
            );
          })}
        </div>
      ))}
      <div className="border-t border-border pt-1.5">
        <span className="text-fg-subtle">HEAD → </span>
        <span className="text-accent">
          {repo.refs['HEAD']?.kind === 'symbolic'
            ? (repo.refs['HEAD'] as { target: string }).target
            : head ? `${short(head)} (detached)` : '(unborn)'}
        </span>
      </div>
    </div>
  );
}

function Objects({ repo }: { repo: Repository }) {
  const counts = { blob: 0, tree: 0, commit: 0, tag: 0 };
  for (const o of Object.values(repo.objects)) counts[o.type]++;
  const all = Object.values(repo.objects);
  const recent = all.slice(-40).reverse();
  if (!all.length) return <Empty>No objects yet — make a commit and watch blobs appear here.</Empty>;

  return (
    <div>
      <p className="mb-1 text-[11px] text-fg-subtle">Showing {recent.length} of {all.length} objects (newest first)</p>
      <div className="mb-1.5 flex gap-3 border-b border-border pb-1.5 text-[11px] text-fg-subtle">
        {Object.entries(counts).map(([k, v]) => <span key={k}>{k} <span className="text-fg-muted">{v}</span></span>)}
      </div>
      {recent.map((o) => (
        <div key={o.oid} className="flex gap-2 py-px" title={`${o.type} ${o.oid}`}>
          <span className="w-14 shrink-0 text-fg-subtle">{o.type}</span>
          <span className="shrink-0 text-accent">{short(o.oid)}</span>
          <span className="truncate text-fg-subtle">
            {o.type === 'commit' ? o.message.split('\n')[0]
              : o.type === 'blob' ? JSON.stringify(o.content.slice(0, 32))
              : o.type === 'tree' ? `${o.entries.length} entries`
              : o.tag}
          </span>
        </div>
      ))}
    </div>
  );
}

function Reflog({ repo }: { repo: Repository }) {
  const entries = repo.reflogs['HEAD'] ?? [];
  if (!entries.length) return <Empty>Nothing yet. The reflog fills as HEAD moves.</Empty>;
  return (
    <div>
      {entries.map((e, i) => (
        <div key={i} className="flex gap-2 py-px">
          <span className="shrink-0 text-accent">{short(e.after)}</span>
          <span className="shrink-0 text-fg-subtle">HEAD@{`{${i}}`}</span>
          <span className="truncate text-fg-muted">{e.message}</span>
        </div>
      ))}
    </div>
  );
}

function Stash({ repo }: { repo: Repository }) {
  if (!repo.stash.length) return <Empty>Stash is empty.</Empty>;
  return (
    <div>
      {repo.stash.map((s, i) => (
        <div key={s.oid} className="flex gap-2 py-px">
          <span className="shrink-0 text-fg-subtle">stash@{`{${i}}`}</span>
          <span className="truncate text-fg-muted">{s.message}</span>
        </div>
      ))}
    </div>
  );
}

export const conflictCount = (repo: Repository): number => unmergedPaths(repo.index).length;
export const refName = shortenRef;
