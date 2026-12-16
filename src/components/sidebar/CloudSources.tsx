import { useLayoutEditor } from '../../stores/layoutEditor';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSettingsStore } from '../../stores/settings';
import { usePanelsStore } from '../../stores/panels';
import { githubListRepos, detectCloudMounts } from '../../api/cloud';
import { openGitHubRepo } from '../../api/github';
import { FolderTreeItem } from './Sidebar';
import type { GitHubRepo, CloudMount } from '../../api/cloud';
import { FolderIcon } from '../common/FolderIcon';
import { githubFolderPath } from '../../utils/folderAppearance';
import { useAppearanceStore } from '../../stores/appearance';

// ---- Icons ----

function IconCloud() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="var(--cyan)" strokeWidth="1.3">
      <path d="M4.5 12.5A3.5 3.5 0 013 5.8 4.5 4.5 0 0111.8 4a3 3 0 01.7 5.9" />
      <path d="M5 12h6a2.5 2.5 0 000-5h-.5" />
    </svg>
  );
}


function IconOneDrive() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="var(--accent)" strokeWidth="1.3">
      <path d="M3 11.5a2.5 2.5 0 01-.5-4.95 3.5 3.5 0 016.7-1.55A3 3 0 0113 8.5" />
      <path d="M4.5 11.5h8a2 2 0 000-4h-.5" />
    </svg>
  );
}

function IconGDrive() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" strokeWidth="1.3">
      <polygon points="2,13 5.5,7 9,13" stroke="var(--green)" />
      <polygon points="7,3 10.5,9 14,3" stroke="var(--yellow)" />
      <line x1="5.5" y1="10" x2="14" y2="10" stroke="var(--accent)" />
    </svg>
  );
}

function IconDropbox() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="var(--accent)" stroke="none">
      <polygon points="8,1 3,4 8,7" opacity="0.7" />
      <polygon points="8,1 13,4 8,7" opacity="0.9" />
      <polygon points="3,4 8,7 3,10" opacity="0.5" />
      <polygon points="13,4 8,7 13,10" opacity="0.7" />
      <polygon points="8,8.5 3,11.5 8,14.5" opacity="0.3" />
      <polygon points="8,8.5 13,11.5 8,14.5" opacity="0.5" />
    </svg>
  );
}


const providerIcon: Record<string, React.ReactNode> = { onedrive: <IconOneDrive />, gdrive: <IconGDrive />, dropbox: <IconDropbox /> };

export function CloudSources({ onContextMenu }: { onContextMenu?: (e: React.MouseEvent, path: string) => void }) {
  const pat = useSettingsStore(s => s.settings.github_pat);
  const savedHidden = useSettingsStore(s => s.settings.hidden_sidebar_sections?.includes('github'));
  const hidden = useLayoutEditor(s=>s.draft?.hiddenSidebar.includes('github')) ?? savedHidden;
  const linked = useSettingsStore(s => s.settings.github_repo_paths);
  const sources = useSettingsStore(s => s.settings.cloud_sources);
  const update = useSettingsStore(s => s.update);
  const activeRepo = usePanelsStore(s => {
    const panel = s.focusedPanelId ? s.panels[s.focusedPanelId] : undefined;
    return panel?.tabs.find(t => t.id === panel.activeTabId)?.github?.repo.full_name;
  });
  const [mounts, setMounts] = useState<CloudMount[]>([]);
  const [repos, setRepos] = useState<GitHubRepo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [connect, setConnect] = useState(false);
  const [token, setToken] = useState('');
  const [revision, setRevision] = useState(0);
  const [iconMenu, setIconMenu] = useState<{ repo: GitHubRepo; x: number; y: number } | null>(null);
  const iconMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!iconMenu) return;
    iconMenuRef.current?.querySelector('button')?.focus();
    const close = (e: MouseEvent) => { if (!iconMenuRef.current?.contains(e.target as Node)) setIconMenu(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === 'Tab') setIconMenu(null); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [iconMenu]);
  const generation = useRef(0);
  const current = useRef(pat);
  current.current = pat;
  useEffect(() => { let active = true; detectCloudMounts().then(m => { if (active) setMounts(m); }).catch(() => {}); return () => { active = false; }; }, []);
  useEffect(() => {
    const request = ++generation.current;
    setRepos([]); setPage(0); setMore(false); setError(''); setLoading(!!pat);
    if (pat) githubListRepos(pat, 1).then(items => {
      if (request !== generation.current) return;
      setRepos(items); setPage(1); setMore(items.length === 100);
    }).catch(e => { if (request === generation.current) setError(String(e)); })
      .finally(() => { if (request === generation.current) setLoading(false); });
    return () => { generation.current++; };
  }, [pat, revision]);
  const loadMore = async () => {
    if (loading || !pat) return;
    const request = ++generation.current;
    setLoading(true); setError('');
    try {
      const items = await githubListRepos(pat, page + 1);
      if (request !== generation.current || current.current !== pat) return;
      setRepos(previous => [...new Map([...previous, ...items].map(r => [r.full_name, r])).values()]);
      setPage(page + 1); setMore(items.length === 100);
    } catch (e) { if (request === generation.current) setError(String(e)); }
    finally { if (request === generation.current) setLoading(false); }
  };
  const navigate = (path: string) => {
    const panels = usePanelsStore.getState();
    const id = panels.focusedPanelId || Object.keys(panels.panels)[0];
    if (id) panels.addTab(id, { id: crypto.randomUUID(), type: 'explorer', title: path.split(/[\\/]/).pop() || path, path, pinned: false });
  };
  const saveToken = async () => {
    await update({ github_pat: token.trim() });
    const saveError = useSettingsStore.getState().saveError;
    if (saveError) { setError(saveError); return; }
    setToken(''); setConnect(false);
  };
  return <div>
    {iconMenu && createPortal(<div ref={iconMenuRef} className="gh-context gh-sidebar" role="menu" data-command-menu="true" style={{ left: iconMenu.x, top: iconMenu.y }}><button role="menuitem" onClick={() => { useAppearanceStore.getState().customize(githubFolderPath(iconMenu.repo.full_name, ''), iconMenu.repo.name, 'repository'); setIconMenu(null); }}>Change icon…</button></div>, document.body)}
    {mounts.map(m => <FolderTreeItem key={m.path} path={m.path} label={m.label} icon={providerIcon[m.provider] || <IconCloud />} depth={0} onNavigate={navigate} onContextMenu={onContextMenu} />)}
    {(sources || []).filter(s => s.enabled).map(s => <FolderTreeItem key={s.path} path={s.path} label={s.label} icon={providerIcon[s.provider] || <IconCloud />} depth={0} onNavigate={navigate} onContextMenu={onContextMenu} />)}
    {!hidden && <section className="gh-sidebar" aria-label="GitHub repositories">
      <div className="gh-sidebar-heading"><button onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed}>{collapsed ? '›' : '⌄'} GitHub</button><div><button onClick={() => setRevision(v => v + 1)} disabled={!pat || loading} title="Refresh repositories" aria-label="Refresh repositories">↻</button><button onClick={() => setConnect(!connect)} title="GitHub connection" aria-label="GitHub connection">⚙</button></div></div>
      {!collapsed && <>
        {connect && <div className="gh-connection"><label htmlFor="github-token">GitHub personal access token</label><input id="github-token" type="password" value={token} onChange={e => setToken(e.target.value)} placeholder={pat ? 'Replace saved token…' : 'Paste token…'} autoComplete="off" onKeyDown={e => { if (e.key === 'Enter' && token.trim()) saveToken(); }} /><small>Grant repository access and Contents: read. Stored in Windows Credential Manager.</small><div><button onClick={saveToken} disabled={!token.trim()}>Save connection</button>{pat && <button onClick={() => { update({ github_pat: '' }); setToken(''); }}>Disconnect</button>}</div></div>}
        {pat ? <>
          <input type="search" aria-label="Find a repository" placeholder="Find a repository…" value={search} onChange={e => setSearch(e.target.value)} />
          <div className="gh-repositories">{repos.filter(r => r.full_name.toLowerCase().includes(search.toLowerCase())).map(repo => <button className={`gh-repository${activeRepo === repo.full_name ? ' is-active' : ''}`} aria-current={activeRepo === repo.full_name ? 'page' : undefined} key={repo.full_name} onClick={() => openGitHubRepo(repo)} onContextMenu={e => { e.preventDefault(); setIconMenu({ repo, x: Math.max(0, Math.min(e.clientX, window.innerWidth - 220)), y: Math.max(0, Math.min(e.clientY, window.innerHeight - 60)) }); }} onKeyDown={e => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setIconMenu({ repo, x: Math.max(0, Math.min(r.left, window.innerWidth - 220)), y: Math.max(0, Math.min(r.bottom, window.innerHeight - 60)) }); } }} title={`${repo.full_name} - Right-click to change icon`}><FolderIcon path={githubFolderPath(repo.full_name, '')} name={repo.name} size={18} variant="repository" /><span><strong>{repo.name}</strong><small>{repo.full_name.split('/')[0]} · {repo.is_private ? 'Private' : 'Public'}</small></span>{linked?.[repo.full_name] && <i aria-label="Local copy linked" title="Local copy linked" />}</button>)}</div>
          {loading && <p role="status">Loading repositories…</p>}
          {!loading && !error && !repos.length && <p>No repositories available to this token.</p>}
          {!loading && repos.length > 0 && !repos.some(r => r.full_name.toLowerCase().includes(search.toLowerCase())) && <p>No matches in loaded repositories.</p>}
          {more && <button className="gh-load-more" disabled={loading} onClick={loadMore}>Load more repositories</button>}
          <small className="gh-count">{repos.length} loaded{more ? ' · More available' : ''}</small>
        </> : <button className="gh-connect" onClick={() => setConnect(true)}>Connect GitHub account…</button>}
        {error && <p role="alert" className="gh-error">{error}<button onClick={() => setRevision(v => v + 1)}>Retry</button></p>}
      </>}
    </section>}
  </div>;
}
