import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GitHubBrowser } from '../src/components/github/GitHubBrowser';
import { usePanelsStore } from '../src/stores/panels';
import { useSettingsStore } from '../src/stores/settings';
import { useAppearanceStore } from '../src/stores/appearance';
import { FolderAppearancePanel } from '../src/components/settings/FolderAppearancePanel';
import { folderAppearanceKey, remapFolderIcons } from '../src/utils/folderAppearance';
import type { GitHubEntry } from '../src/api/github';
import type { Tab } from '../src/types';
import { useHotkeys } from '../src/hooks/useHotkeys';
import { CloudSources } from '../src/components/sidebar/CloudSources';

const mocks = vi.hoisted(() => ({ list: vi.fn(), branches: vi.fn(), blob: vi.fn(), download: vi.fn(), validate: vi.fn(), open: vi.fn(), save: vi.fn(), saveSettings: vi.fn() }));
vi.mock('../src/api/github', () => ({ githubListDirectory: mocks.list, githubListBranches: mocks.branches, githubReadBlob: mocks.blob, githubDownloadFile: mocks.download, githubValidateLocal: mocks.validate }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open, save: mocks.save }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (s: string) => s }));
vi.mock('../src/api/settings', () => ({ saveSettings: mocks.saveSettings, loadSettings: vi.fn() }));
vi.mock('../src/components/explorer/ExplorerTab', () => ({ ExplorerTab: ({ tab }: { tab: Tab }) => <div>Local explorer: {tab.path}</div> }));
vi.mock('../src/components/sidebar/Sidebar', () => ({ FolderTreeItem: () => null }));
vi.mock('../src/api/cloud', () => ({ detectCloudMounts: async () => [], githubListRepos: async () => [tab.github!.repo] }));
const folder: GitHubEntry = { name: 'docs', path: 'docs', sha: 'a'.repeat(40), size: 0, type: 'dir', submodule_git_url: null };
const file: GitHubEntry = { name: 'README.md', path: 'README.md', sha: 'b'.repeat(40), size: 12, type: 'file', submodule_git_url: null };
const tab: Tab = { id: 'remote-tab', type: 'github', title: 'GitHub / example', pinned: false, github: { repo: { name: 'example', full_name: 'owner/example', description: 'Project description', clone_url: 'https://github.com/owner/example.git', html_url: 'https://github.com/owner/example', ssh_url: '', is_private: false, default_branch: 'main', language: null, stargazers_count: 0, updated_at: '' }, path: '', branch: 'main', source: 'github' } };
function Harness() { const current = usePanelsStore(s => s.panels.main.tabs[0]); return <><GitHubBrowser tab={current} panelId="main" /><FolderAppearancePanel /></>; }

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue([folder, file]); mocks.branches.mockResolvedValue([{ name: 'main' }, { name: 'feature/new' }]);
  mocks.blob.mockResolvedValue(btoa('# Project overview\n\nA real file preview.'));
  mocks.download.mockResolvedValue(undefined); mocks.saveSettings.mockResolvedValue(undefined);
  mocks.validate.mockResolvedValue('D:\\projects\\example');
  usePanelsStore.setState({ panels: { main: { tabs: [structuredClone(tab)], activeTabId: tab.id } }, focusedPanelId: 'main' });
  useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, github_pat: 'test-token', github_repo_paths: {}, icon_pack: '', folder_style: 'classic', folder_color: '', folder_icons: {} }, saveError: null });
  useAppearanceStore.getState().close();
});

describe('GitHub explorer', () => {
  it('changes repository icons from the sidebar and resets to the ticket default', async () => {
    render(<><CloudSources /><FolderAppearancePanel /></>);
    const repository = await screen.findByRole('button', { name: /example.*owner.*Public/i });
    const ticket = repository.querySelector('svg path')?.getAttribute('d');
    fireEvent.contextMenu(repository, { clientX: 30, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Change icon/ }));
    expect(screen.getByRole('dialog', { name: 'Change repository icon' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Code', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Blue', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply icon' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useSettingsStore.getState().settings.folder_icons['github://owner/example']).toEqual({ symbol: 'code', color: '#5c92d1' });
    expect(repository.querySelector('svg path')?.getAttribute('d')).not.toBe(ticket);
    expect(repository.querySelector('svg')?.getAttribute('stroke')).toBe('#5c92d1');
    fireEvent.contextMenu(repository);
    fireEvent.click(screen.getByRole('menuitem', { name: /Change icon/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(repository.querySelector('svg path')?.getAttribute('d')).toBe(ticket);
    expect(useSettingsStore.getState().settings.folder_icons['github://owner/example']).toBeUndefined();
  });

  it('switches details/columns and hides preview without losing explicit file saves', async () => {
    const nested = { ...file, name: 'notes.txt', path: 'docs/notes.txt' };
    mocks.list.mockImplementation((_pat, _repo, path) => Promise.resolve(path === 'docs' ? [nested] : [folder, file]));
    render(<Harness />);
    await screen.findByText('Project overview');
    fireEvent.change(screen.getByRole('combobox', { name: 'GitHub view' }), { target: { value: 'columns' } });
    fireEvent.click(await screen.findByRole('option', { name: /docs/ }));
    fireEvent.click(await screen.findByRole('option', { name: /notes.txt/ }));
    expect(screen.getAllByRole('listbox')).toHaveLength(2);
    expect(usePanelsStore.getState().panels.main.tabs[0].github?.path).toBe('docs');
    fireEvent.click(screen.getByRole('button', { name: 'Toggle GitHub preview' }));
    expect(screen.queryByRole('complementary', { name: 'GitHub file preview' })).toBeNull();
    expect(screen.getByRole('button', { name: /Save file as/ })).toBeTruthy();
    expect(usePanelsStore.getState().panels.main.tabs[0].github?.previewVisible).toBe(false);
    // Selecting a file in an ancestor column trims descendants, retaining that file selection.
    fireEvent.click(await screen.findByRole('option', { name: /README.md/ }));
    await waitFor(() => expect(screen.getAllByRole('listbox')).toHaveLength(1));
    expect(usePanelsStore.getState().panels.main.tabs[0].github?.path).toBe('');
    fireEvent.change(screen.getByRole('combobox', { name: 'GitHub view' }), { target: { value: 'details' } });
    expect(screen.getByRole('table')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle GitHub preview' }));
    expect(screen.getByRole('complementary', { name: 'GitHub file preview' })).toBeTruthy();
  });

  it('browses folders, previews files, selects branches, and offers no cloning', async () => {
    render(<Harness />);
    await screen.findByText('Project overview');
    expect(mocks.blob).toHaveBeenCalledWith('test-token', 'owner/example', file.sha);
    expect(screen.queryByRole('button', { name: /clone/i })).toBeNull();
    fireEvent.doubleClick(screen.getByText('docs'));
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith('test-token', 'owner/example', 'docs', 'main'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Branch' }), { target: { value: 'feature/new' } });
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith('test-token', 'owner/example', '', 'feature/new'));
  });

  it('does not publish a late response from the previous branch', async () => {
    let finish!: (items: GitHubEntry[]) => void;
    mocks.list.mockImplementation((_pat, _repo, _path, branch) => branch === 'main' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve([{ ...file, name: 'new.md', path: 'new.md' }]));
    render(<Harness />);
    await screen.findByRole('option', { name: /feature\/new/ });
    fireEvent.change(screen.getByRole('combobox', { name: 'Branch' }), { target: { value: 'feature/new' } });
    await screen.findAllByText('new.md');
    await act(async () => finish([folder, file]));
    expect(screen.queryByText('docs')).toBeNull();
    expect(screen.getAllByText('new.md').length).toBeGreaterThan(0);
  });

  it('keeps the newly selected preview when the old file finishes loading late', async () => {
    let finish!: (text: string) => void;
    mocks.list.mockResolvedValue([file, { ...file, name: 'second.txt', path: 'second.txt', sha: 'c'.repeat(40) }]);
    mocks.blob.mockImplementation((_pat, _repo, sha) => sha === file.sha ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(btoa('NEW CONTENT')));
    render(<Harness />);
    fireEvent.click(await screen.findByText('second.txt'));
    await screen.findByText('NEW CONTENT');
    await act(async () => finish(btoa('OLD CONTENT')));
    expect(screen.queryByText('OLD CONTENT')).toBeNull();
    expect(screen.getByText('NEW CONTENT')).toBeTruthy();
  });

  it('links only after origin verification, persists the mapping, and opens that local copy', async () => {
    mocks.open.mockResolvedValue('D:\\projects\\example');
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Local copy' }));
    await screen.findByText('No local folder linked');
    fireEvent.click(screen.getAllByRole('button', { name: 'Link existing folder' })[0]);
    await screen.findByText('Local explorer: D:\\projects\\example');
    expect(mocks.validate).toHaveBeenCalledWith('owner/example', 'D:\\projects\\example');
    expect(useSettingsStore.getState().settings.github_repo_paths['owner/example']).toBe('D:\\projects\\example');
    expect(mocks.saveSettings).toHaveBeenCalled();
  });

  it('keeps a mismatched local folder unlinked and shows the error', async () => {
    mocks.open.mockResolvedValue('D:\\wrong'); mocks.validate.mockRejectedValue('Origin does not match');
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Link existing folder' }));
    await screen.findByText('Origin does not match');
    expect(useSettingsStore.getState().settings.github_repo_paths).toEqual({});
  });

  it('saves only the selected immutable file revision to an explicitly chosen path', async () => {
    mocks.save.mockResolvedValue('D:\\saved-readme.md');
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: '↓ Save file as…' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith('test-token', 'owner/example', file.sha, 'D:\\saved-readme.md'));
    await screen.findByText('Saved README.md to D:\\saved-readme.md');
  });

  it('opens the folder icon picker from right-click and persists a per-folder override', async () => {
    render(<Harness />);
    fireEvent.contextMenu(await screen.findByText('docs'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change icon…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Docs', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Blue', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply icon' }));
    await waitFor(() => expect(useSettingsStore.getState().settings.folder_icons['github://owner/example/docs']).toEqual({ symbol: 'book', color: '#5c92d1' }));
  });
});

it('leaves disabled local-file shortcuts untouched while a remote view owns focus', () => {
  const handler = vi.fn();
  let local = false;
  function Keys() { useHotkeys([{ key: 'a', ctrl: true, enabled: () => local, handler }]); return null; }
  render(<Keys />);
  const remoteEvent = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true });
  window.dispatchEvent(remoteEvent);
  expect(remoteEvent.defaultPrevented).toBe(false);
  expect(handler).not.toHaveBeenCalled();
  local = true;
  const localEvent = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true });
  window.dispatchEvent(localEvent);
  expect(localEvent.defaultPrevented).toBe(true);
  expect(handler).toHaveBeenCalledOnce();
});

describe('folder appearance keys', () => {
  it('matches Windows paths case-insensitively while preserving GitHub filename case', () => {
    expect(folderAppearanceKey('D:\\Docs\\')).toBe(folderAppearanceKey('d:/docs'));
    expect(folderAppearanceKey('github://owner/repo/Docs')).not.toBe(folderAppearanceKey('github://owner/repo/docs'));
  });
  it('moves folder and child overrides on rename without matching similarly named siblings', () => {
    const icons = { 'd:/docs': { symbol: 'book' }, 'd:/docs/child': { symbol: 'code' }, 'd:/docs-old': { symbol: 'star' } };
    expect(remapFolderIcons(icons, 'D:\\Docs', 'D:\\Guides')).toEqual({ 'd:/guides': { symbol: 'book' }, 'd:/guides/child': { symbol: 'code' }, 'd:/docs-old': { symbol: 'star' } });
  });
});
