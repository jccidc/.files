import { invoke } from '@tauri-apps/api/core';
import { usePanelsStore } from '../stores/panels';
import type { GitHubRepo } from './cloud';

export interface GitHubEntry {
  name: string;
  path: string;
  sha: string;
  size: number;
  type: 'dir' | 'file' | 'symlink' | 'submodule';
  submodule_git_url: string | null;
}
export const githubListDirectory = (pat: string, repo: string, path: string, branch: string) =>
  invoke<GitHubEntry[]>('github_list_directory', { pat, repo, path, branch });
export const githubListBranches = (pat: string, repo: string, page = 1) =>
  invoke<{ name: string }[]>('github_list_branches', { pat, repo, page });
export const githubReadBlob = (pat: string, repo: string, sha: string) =>
  invoke<string>('github_read_blob', { pat, repo, sha });
export const githubDownloadFile = (pat: string, repo: string, sha: string, destination: string) =>
  invoke<void>('github_download_file', { pat, repo, sha, destination });
export const githubValidateLocal = (repo: string, path: string) =>
  invoke<string>('github_validate_local', { repo, path });

export function openGitHubRepo(repo: GitHubRepo) {
  const panels = usePanelsStore.getState();
  const panelId = panels.focusedPanelId || Object.keys(panels.panels)[0];
  if (!panelId) return;
  const existing = panels.panels[panelId]?.tabs.find(t => t.github?.repo.full_name === repo.full_name);
  if (existing) {
    panels.updateTab(panelId, existing.id, { github: { ...existing.github!, repo, source: 'github' } });
    panels.setActiveTab(panelId, existing.id);
  } else panels.addTab(panelId, {
    id: crypto.randomUUID(), type: 'github', title: `GitHub / ${repo.name}`, pinned: false,
    github: { repo, branch: repo.default_branch, path: '', source: 'github' },
  });
}
