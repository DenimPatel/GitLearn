import { describe, expect, it } from 'vitest';
import { exec, run } from './helpers';
import { resolveRefToOid, branchRef } from '../refs';
import { readCommit } from '../objects';

function publishedWithFeature() {
  return run([
    'git init',
    'echo "# My Project" > README.md',
    'git add README.md',
    'git commit -m "Initial commit"',
    'git remote add origin https://github.com/you/project.git',
    'git push -u origin main',
    'git switch -c feature',
    'echo "feature work" > feature.txt',
    'git add feature.txt',
    'git commit -m "Add feature"',
    'echo "more" >> feature.txt',
    'git commit -am "Extend feature"',
    'git push -u origin feature',
  ]);
}

describe('gh pr strategies', () => {
  it('list shows the open PR', () => {
    let w = publishedWithFeature();
    w = run(['gh pr create --title "Add feature"'], w);
    const r = exec(w, 'gh pr list');
    expect(r.stdout.join('\n')).toContain('#1');
    expect(r.stdout.join('\n')).toContain('open');
  });

  it('rebase merge replays commits linearly with no merge commit', () => {
    let w = publishedWithFeature();
    w = run(['gh pr create --title "Add feature"', 'gh pr merge --rebase'], w);
    const pr = w.hosting.pullRequests[0];
    expect(pr).toMatchObject({ status: 'merged', mergeStrategy: 'rebase' });
    const tip = resolveRefToOid(w.origin!, branchRef('main'))!;
    const c = readCommit(w.origin!, tip);
    expect(c.parents.length).toBe(1);
    expect(c.message).toBe('Extend feature');
  });

  it('rebase merge with --delete-branch removes the source branch remotely', () => {
    let w = publishedWithFeature();
    w = run(['gh pr create --title "Add feature"', 'gh pr merge --rebase --delete-branch'], w);
    expect(resolveRefToOid(w.origin!, branchRef('feature'))).toBeNull();
    expect(resolveRefToOid(w.local, 'refs/remotes/origin/feature')).toBeNull();
  });

  it('squash merge lands one commit with the PR title', () => {
    let w = publishedWithFeature();
    w = run(['gh pr create --title "Add feature"', 'gh pr merge --squash'], w);
    const pr = w.hosting.pullRequests[0];
    expect(pr.mergeStrategy).toBe('squash');
    const tip = resolveRefToOid(w.origin!, branchRef('main'))!;
    const c = readCommit(w.origin!, tip);
    expect(c.parents.length).toBe(1);
    expect(c.message).toContain('Add feature (#1)');
  });

  it('default merge creates a merge commit with two parents', () => {
    let w = publishedWithFeature();
    w = run(['gh pr create --title "Add feature"', 'gh pr merge'], w);
    const tip = resolveRefToOid(w.origin!, branchRef('main'))!;
    expect(readCommit(w.origin!, tip).parents.length).toBe(2);
  });

  it('refuses to merge a conflicting PR automatically', () => {
    let w = run([
      'git init',
      'echo "colour = blue" > config.txt',
      'git add .', 'git commit -m "base"',
      'git remote add origin https://github.com/you/project.git',
      'git push -u origin main',
      'git switch -c feature',
      'echo "colour = green" > config.txt', 'git commit -am "green"',
      'git push -u origin feature',
      'git switch main',
      'echo "colour = red" > config.txt', 'git commit -am "red"',
      'git push',
      'git switch feature',
      'gh pr create --title "Green"',
    ]);
    const r = exec(w, 'gh pr merge');
    expect(w.hosting.pullRequests[0].status).toBe('open');
    expect(r.stdout.join('\n') + r.stderr.join('\n')).toContain('conflict');
  });
});
