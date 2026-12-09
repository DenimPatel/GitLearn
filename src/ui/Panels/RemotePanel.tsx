import { memo } from 'react';
import { Badge, Card, Empty } from '../primitives';
import { CommitGraph } from '../Graph/CommitGraph';
import { status } from '../../engine/status';
import type { World } from '../../engine/types';

/** origin shown as what it is: a second repository, side by side with yours.
 *  The ahead/behind readout is the visible consequence of remote-tracking refs
 *  being a cached memory rather than a live view. */
function RemotePanelImpl({ world, onFillCommand }: { world: World; onFillCommand?: (cmd: string) => void }) {
  const { origin, local, hosting } = world;
  const url = local.remotes.origin?.url;

  if (!origin || !url) {
    return (
      <Card title="origin" subtitle="no remote yet">
        <Empty>
          Add one with{' '}
          {onFillCommand
            ? <button type="button" onClick={() => onFillCommand('git remote add origin https://github.com/you/project.git')} className="font-mono text-accent underline-offset-2 hover:underline">git remote add origin &lt;url&gt;</button>
            : <span className="font-mono text-accent">git remote add origin &lt;url&gt;</span>}
        </Empty>
      </Card>
    );
  }

  const s = status(local);
  const prs = hosting.pullRequests;

  return (
    <Card
      title="origin"
      subtitle={`${url.replace('https://', '')} — the remote copy of this repo`}
      right={
        <div className="flex flex-wrap gap-1">
          {s.ahead > 0 && <Badge tone="warning"><span aria-hidden>↑</span>{s.ahead} ahead<span className="sr-only"> commits not yet pushed</span></Badge>}
          {s.behind > 0 && <Badge tone="accent"><span aria-hidden>↓</span>{s.behind} behind<span className="sr-only"> commits not yet fetched</span></Badge>}
          {s.upstream && s.ahead === 0 && s.behind === 0 && <Badge tone="success">in sync</Badge>}
          {!s.upstream && <Badge tone="muted">no upstream<span className="sr-only"> — this branch is not tracking a remote branch</span></Badge>}
        </div>
      }
      bodyClass="flex min-h-0 flex-col"
    >
      <div className="min-h-0 flex-1">
        <CommitGraph repo={origin} showHead={false} emptyLabel="Nothing pushed yet — try git push" repoLabel="origin" />
      </div>

      {prs.length > 0 && (
        <div className="shrink-0 border-t border-border p-2">
          <h3 className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-fg-muted">
            Pull requests
          </h3>
          <ul className="space-y-1">
            {prs.map((pr) => (
              <li key={pr.id} className="flex items-center gap-2 text-[11px]">
                <Badge tone={pr.status === 'merged' ? 'accent' : pr.status === 'open' ? 'success' : 'muted'}>
                  #{pr.id} {pr.status}
                </Badge>
                <span className="truncate text-fg-muted" title={pr.title}>{pr.title}</span>
                <span className="ml-auto shrink-0 font-mono text-[10px] text-fg-subtle">
                  {pr.sourceBranch} → {pr.targetBranch}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

export const RemotePanel = memo(RemotePanelImpl);
