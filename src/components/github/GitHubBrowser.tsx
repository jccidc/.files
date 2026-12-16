import { useEffect, useRef, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Marked } from 'marked';
import { githubDownloadFile, githubListBranches, githubListDirectory, githubReadBlob, githubValidateLocal, type GitHubEntry } from '../../api/github';
import { usePanelsStore } from '../../stores/panels';
import { useSettingsStore } from '../../stores/settings';
import { useAppearanceStore } from '../../stores/appearance';
import { useExplorerStore } from '../../stores/explorer';
import { FolderIcon } from '../common/FolderIcon';
import { FileIcon } from '../common/FileIcon';
import { ExplorerTab } from '../explorer/ExplorerTab';
import { githubFolderPath } from '../../utils/folderAppearance';
import { sanitizePreviewHtml } from '../../utils/previewHtml';
import { isModalOpen } from '../../hooks/useModalScope';
import type { FileEntry, GitHubLocation, Tab } from '../../types';
import './GitHubBrowser.css';
import { GitHubColumns } from './GitHubColumns';

const markdown = new Marked({ gfm: true, breaks: true });
const PREVIEW_LIMIT = 2 * 1024 * 1024;
function sizeLabel(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`; }
function fileEntry(repo: string, entry: GitHubEntry): FileEntry {
  return { name: entry.name, path: githubFolderPath(repo, entry.path), is_dir: entry.type === 'dir', is_hidden: entry.name.startsWith('.'), is_symlink: entry.type === 'symlink', size: entry.size, modified: '', created: '', accessed: '', extension: entry.name.split('.').pop() || null, readonly: true, children_count: null };
}

function GitHubFilePreview({ entry, repo, pat }: { entry: GitHubEntry; repo: string; pat: string }) {
  const [content, setContent] = useState<{ text?: string; html?: string; image?: string; truncated?: boolean } | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [wrap, setWrap] = useState(true);
  useEffect(() => {
    let active = true;
    setContent(null); setError('');
    if (entry.size > PREVIEW_LIMIT) { setError('This file is larger than the 2 MB preview limit. Save it to your computer to open it.'); return; }
    githubReadBlob(pat, repo, entry.sha).then(async base64 => {
      const ext = entry.name.split('.').pop()?.toLowerCase();
      const imageTypes: Record<string, string> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', svg: 'svg+xml' };
      if (ext && imageTypes[ext]) { if (active) setContent({ image: `data:image/${imageTypes[ext]};base64,${base64}` }); return; }
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      if (bytes.includes(0)) throw new Error('Binary file. Save it to your computer to open it.');
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('This file is not UTF-8 text. Save it to your computer to open it.'); }
      const truncated = text.length > 512 * 1024;
      text = text.slice(0, 512 * 1024);
      const html = ext === 'md' || ext === 'markdown' ? sanitizePreviewHtml(await markdown.parse(text)) : undefined;
      if (active) setContent({ text, html, truncated });
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [entry.sha, repo, pat, retry]);
  if (error) return <div className="gh-empty" role="status"><p>{error}</p>{entry.size <= PREVIEW_LIMIT && <button onClick={() => setRetry(n => n + 1)}>Retry preview</button>}</div>;
  if (!content) return <div className="gh-empty" role="status">Loading preview…</div>;
  return <>
    {content.truncated && <div className="gh-notice">First 512 KiB of text shown</div>}
    {content.image ? <div className="gh-image"><img src={content.image} alt={entry.name} onError={() => setError('This image could not be decoded. Save it to your computer to inspect it.')} /></div>
      : content.html !== undefined ? <article className="gh-markdown" onClick={e => {
        const link = (e.target as Element).closest('a');
        if (!link) return;
        e.preventDefault();
        const href = link.getAttribute('href') || '';
        if (/^https:\/\//i.test(href)) openUrl(href).catch(err => setError(String(err)));
      }} dangerouslySetInnerHTML={{ __html: content.html }} />
      : <><div className="gh-code-controls"><button onClick={() => setWrap(!wrap)} aria-pressed={wrap}>Wrap</button><span>{entry.name.split('.').pop()?.toUpperCase()}</span></div><pre className="gh-code" style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }}>{content.text}</pre></>}
  </>;
}

export function GitHubBrowser({ tab, panelId }: { tab: Tab; panelId: string }) {
  const location = tab.github!;
  const { repo, branch, path, source } = location;
  const defaultView = useSettingsStore(s => s.settings.default_view);
  const viewMode = location.viewMode || (defaultView === 'columns' ? 'columns' : 'details');
  const previewVisible = location.previewVisible !== false;
  const pat = useSettingsStore(s => s.settings.github_pat);
  const linked = useSettingsStore(s => s.settings.github_repo_paths?.[repo.full_name]);
  const updateSettings = useSettingsStore(s => s.update);
  const [entries, setEntries] = useState<GitHubEntry[]>([]);
  const [selected, setSelected] = useState<GitHubEntry | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [revision, setRevision] = useState(0);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchPage, setBranchPage] = useState(1);
  const [moreBranches, setMoreBranches] = useState(false);
  const [branchLoading, setBranchLoading] = useState(false);
  const [branchError, setBranchError] = useState('');
  const [operation, setOperation] = useState('');
  const [busy, setBusy] = useState(false);
  const [localVerified, setLocalVerified] = useState('');
  const [localError, setLocalError] = useState('');
  const [menu, setMenu] = useState<{ entry: GitHubEntry; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const branchRequest = useRef(0);
  const currentRepo = useRef(repo.full_name);
  const pendingSelection = useRef<string | null>(null);
  currentRepo.current = repo.full_name;
  const updateLocation = (patch: Partial<GitHubLocation>) => {
    usePanelsStore.getState().updateTab(panelId, tab.id, { github: { ...location, ...patch } });
  };
  const navigate = (next: string, selection?: string) => { pendingSelection.current = selection || null; setFilter(''); setMenu(null); updateLocation({ path: next }); };

  useEffect(() => {
    let active = true;
    setEntries([]); setSelected(null); setError(''); setLoading(source === 'github');
    if (source === 'github') githubListDirectory(pat, repo.full_name, path, branch).then(items => {
      if (!active) return;
      setEntries(items);
      setSelected(items.find(item => item.path === pendingSelection.current) || items.find(item => /^readme\.(md|txt|markdown)$/i.test(item.name)) || items.find(item => item.type === 'file') || null);
      pendingSelection.current = null;
    }).catch(e => { if (active) setError(String(e)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [pat, repo.full_name, path, branch, revision, source]);

  useEffect(() => {
    const request = ++branchRequest.current;
    setBranches([]); setBranchPage(1); setMoreBranches(false); setBranchError(''); setBranchLoading(true);
    githubListBranches(pat, repo.full_name).then(items => {
      if (request !== branchRequest.current) return;
      setBranches(items.map(b => b.name)); setMoreBranches(items.length === 100);
    }).catch(e => { if (request === branchRequest.current) setBranchError(String(e)); })
      .finally(() => { if (request === branchRequest.current) setBranchLoading(false); });
    return () => { branchRequest.current++; };
  }, [pat, repo.full_name, revision]);

  const loadBranches = async () => {
    const request = ++branchRequest.current;
    setBranchLoading(true); setBranchError('');
    try {
      const items = await githubListBranches(pat, repo.full_name, branchPage + 1);
      if (request !== branchRequest.current) return;
      setBranches(old => [...new Set([...old, ...items.map(b => b.name)])]); setBranchPage(n => n + 1); setMoreBranches(items.length === 100);
    } catch (e) { if (request === branchRequest.current) setBranchError(String(e)); }
    finally { if (request === branchRequest.current) setBranchLoading(false); }
  };

  useEffect(() => {
    let active = true;
    setLocalVerified(''); setLocalError('');
    if (source === 'local' && linked) githubValidateLocal(repo.full_name, linked).then(root => { if (active) setLocalVerified(root); })
      .catch(e => { if (active) setLocalError(String(e)); });
    return () => { active = false; };
  }, [repo.full_name, linked, source, revision]);

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector('button')?.focus();
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenu(null); } };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [menu]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const panels = usePanelsStore.getState();
      if (source !== 'github' || panels.focusedPanelId !== panelId || panels.panels[panelId]?.activeTabId !== tab.id || isModalOpen()) return;
      if (e.key === 'F5') { e.preventDefault(); e.stopPropagation(); setRevision(n => n + 1); }
      if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); navigate(path.split('/').slice(0, -1).join('/')); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [source, panelId, tab.id, path]);

  const linkFolder = async () => {
    const fullName = repo.full_name;
    setOperation('');
    try {
      const chosen = await open({ directory: true, title: `Link an existing local copy of ${repo.name}` });
      if (typeof chosen !== 'string') return;
      setBusy(true);
      const root = await githubValidateLocal(fullName, chosen);
      const mapping = useSettingsStore.getState().settings.github_repo_paths || {};
      await updateSettings({ github_repo_paths: { ...mapping, [fullName]: root } });
      const saveError = useSettingsStore.getState().saveError;
      if (saveError) throw new Error(saveError);
      // A previous local tab state must not keep pointing at the folder that was replaced.
      setLocalVerified('');
      useExplorerStore.getState().removeTab(tab.id);
      usePanelsStore.getState().updateTab(panelId, tab.id, { path: root });
      if (currentRepo.current === fullName) { setOperation('Existing local folder linked.'); setRevision(n => n + 1); }
    } catch (e) { if (currentRepo.current === fullName) setOperation(String(e)); }
    finally { setBusy(false); }
  };

  const download = async () => {
    if (!selected || selected.type !== 'file') return;
    const entry = selected;
    try {
      const destination = await save({ defaultPath: entry.name, title: 'Save GitHub file as (choose a new filename)' });
      if (!destination) return;
      setBusy(true); setOperation(`Saving ${entry.name}…`);
      await githubDownloadFile(pat, repo.full_name, entry.sha, destination);
      setOperation(`Saved ${entry.name} to ${destination}`);
    } catch (e) { setOperation(String(e)); }
    finally { setBusy(false); }
  };

  const filtered = entries.filter(entry => entry.name.toLowerCase().includes(filter.toLowerCase()));
  const repoHeader = (
    <header className="gh-repo-header">
      <div className="gh-repo-title"><FolderIcon path={githubFolderPath(repo.full_name, '')} name={repo.name} size={26} variant="repository" /><h1>{repo.name}</h1><span className="gh-badge">{repo.is_private ? 'Private' : 'Public'}</span><span className="gh-owner">{repo.full_name.split('/')[0]}</span></div>
      {repo.description && <p>{repo.description}</p>}
      <div className="gh-repo-controls"><div className="gh-source"><button aria-pressed={source === 'github'} onClick={() => updateLocation({ source: 'github' })}>GitHub</button><button aria-pressed={source === 'local'} onClick={() => updateLocation({ source: 'local' })}>Local copy</button></div>
        <div className="gh-branch">{source === 'github' ? <><select aria-label="Branch" value={branch} onChange={e => { setFilter(''); updateLocation({ branch: e.target.value, path: '' }); }}>{[...new Set([branch, ...branches])].map(name => <option key={name} value={name}>⑂ {name}</option>)}</select>{moreBranches && <button disabled={branchLoading} onClick={loadBranches}>More branches</button>}</> : <span className="gh-badge">Local working copy</span>}</div>
      </div>
      <div className="gh-local-link"><span className={linked ? 'gh-linked-dot' : ''}>{linked ? '●' : '○'}</span><span title={linked}>{linked ? `Local copy linked · ${linked}` : 'GitHub only · Browse without downloading'}</span><button onClick={linkFolder} disabled={busy}>{linked ? 'Change linked folder' : 'Link existing folder'}</button></div>
      {branchError && <div className="gh-notice" role="status">Branches: {branchError}</div>}
    </header>
  );
  return <section className="gh-browser" aria-label={`GitHub repository ${repo.full_name}`}>
    {source === 'local' && repoHeader}
    {operation && <div className="gh-operation" role="status"><span>{operation}</span><button aria-label="Dismiss status" onClick={() => setOperation('')}>×</button></div>}
    {source === 'local' ? <div className="gh-local-content">
      {!linked ? <div className="gh-empty"><h2>No local folder linked</h2><p>Link a working copy that already exists on your computer. Nothing is downloaded automatically.</p><button disabled={busy} onClick={linkFolder}>Link existing folder</button></div>
        : localError ? <div className="gh-empty" role="alert"><p>{localError}</p><button onClick={linkFolder}>Choose another folder</button><button onClick={() => setRevision(n => n + 1)}>Retry</button></div>
        : !localVerified ? <div className="gh-empty" role="status">Checking linked folder…</div>
        : <><div className="gh-notice">Local working copy · Changes here are not automatically pushed to GitHub.</div><ExplorerTab key={`${tab.id}:${localVerified}`} tab={{ ...tab, type: 'explorer', path: tab.path || localVerified }} panelId={panelId} /></>}
    </div> : <div className={`gh-panes${previewVisible ? '' : ' gh-preview-hidden'}`}>
      <div className="gh-files-pane">{repoHeader}<div className="gh-toolbar"><button aria-label="Parent folder" disabled={!path} onClick={() => navigate(path.split('/').slice(0, -1).join('/'))}>↑</button><button aria-label="Refresh GitHub files" onClick={() => setRevision(n => n + 1)} disabled={loading}>↻</button><input type="search" aria-label="Filter this folder" placeholder="Filter this folder…" value={filter} onChange={e => setFilter(e.target.value)} /><select aria-label="GitHub view" value={viewMode} onChange={e => updateLocation({ viewMode: e.target.value as 'details' | 'columns' })}><option value="details">Details</option><option value="columns">Columns</option></select><button aria-label="Toggle GitHub preview" aria-pressed={previewVisible} onClick={() => updateLocation({ previewVisible: !previewVisible })}>Preview</button><button onClick={() => useAppearanceStore.getState().show()}>◈ Appearance</button></div>
        <nav className="gh-breadcrumb" aria-label="Repository path"><span>GitHub</span><span>›</span><button onClick={() => navigate('')}>{repo.name}</button>{path.split('/').filter(Boolean).map((part, i, parts) => <span key={i}>› <button onClick={() => navigate(parts.slice(0, i + 1).join('/'))}>{part}</button></span>)}</nav>
                {viewMode === 'columns' ? <GitHubColumns pat={pat} repo={repo.full_name} branch={branch} path={path} entries={entries} loading={loading} error={error} filter={filter} selected={selected} revision={revision}
          onSelect={(entry, parent) => { if (entry.type === 'dir') navigate(entry.path); else if (parent === path) setSelected(entry); else navigate(parent, entry.path); }}
          onContextMenu={(entry, x, y) => setMenu({ entry, x: Math.min(x, window.innerWidth - 220), y: Math.min(y, window.innerHeight - 110) })}
          onRetry={() => setRevision(n => n + 1)} /> : <div className="gh-file-list" aria-busy={loading}>
          {loading ? <div className="gh-empty" role="status">Loading files…</div> : error ? <div className="gh-empty" role="alert"><p>{error}</p><button onClick={() => setRevision(n => n + 1)}>Retry</button></div>
            : <><table><thead><tr><th>Name</th><th>Kind</th><th>Size</th></tr></thead><tbody>{filtered.map(entry => <tr key={entry.path} tabIndex={0} aria-selected={selected?.path === entry.path} onClick={() => setSelected(entry)} onDoubleClick={() => { if (entry.type === 'dir') navigate(entry.path); }} onContextMenu={e => {
              e.preventDefault(); setSelected(entry); if (entry.type === 'dir') setMenu({ entry, x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 110) });
            }} onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); entry.type === 'dir' ? navigate(entry.path) : setSelected(entry); }
              if (!e.altKey && !e.ctrlKey && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                e.preventDefault(); e.stopPropagation();
                const index = filtered.findIndex(item => item.path === entry.path);
                const next = e.key === 'Home' ? 0 : e.key === 'End' ? filtered.length - 1 : Math.max(0, Math.min(filtered.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)));
                setSelected(filtered[next]);
                (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
              }
              if (e.key === 'F10' && e.shiftKey && entry.type === 'dir') { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ entry, x: Math.min(r.left + 20, window.innerWidth - 220), y: Math.min(r.top, window.innerHeight - 110) }); }
            }}><td><span><FileIcon entry={fileEntry(repo.full_name, entry)} size={23} />{entry.name}</span></td><td>{entry.type === 'dir' ? 'Folder' : entry.type === 'file' ? entry.name.split('.').pop()?.toUpperCase() || 'File' : entry.type}</td><td>{entry.type === 'file' ? sizeLabel(entry.size) : '—'}</td></tr>)}</tbody></table>{!filtered.length && <div className="gh-empty">{filter ? 'No matching files.' : 'This folder is empty.'}</div>}</>}
          {entries.length >= 1000 && <div className="gh-notice">GitHub limits this listing to 1,000 entries. Some files may not appear.</div>}
        </div>}
        <footer className="gh-file-footer">{entries.filter(e => e.type === 'dir').length} folders · {entries.filter(e => e.type !== 'dir').length} files<span>{viewMode === 'columns' ? 'Click folders to expand' : 'Double-click folders'} · Right-click to change icon</span>{!previewVisible && selected?.type === 'file' && <button onClick={download} disabled={busy || selected.size > 100 * 1024 * 1024}>Save file as…</button>}</footer>
      </div>
      {previewVisible && <aside className="gh-preview" aria-label="GitHub file preview"><header><span>Preview</span><span className="gh-badge gh-source-badge" title={branch}>GitHub · {branch}</span></header>
        <div className="gh-preview-name">{selected?.name || 'Select a file'}<small>{selected?.type === 'dir' ? 'Folder' : selected ? sizeLabel(selected.size) : 'Browse files without a local copy'}</small></div>
        <div className="gh-preview-body">{selected?.type === 'file' ? <GitHubFilePreview key={`${repo.full_name}:${selected.sha}`} entry={selected} repo={repo.full_name} pat={pat} />
          : selected?.type === 'dir' ? <div className="gh-folder-preview"><FolderIcon path={githubFolderPath(repo.full_name, selected.path)} name={selected.name} size={70} /><h2>{selected.name}</h2><button onClick={() => navigate(selected.path)}>Open folder →</button><h3>Give it your own look</h3><p>Choose a color, a symbol, or an image you recognize at a glance.</p><button onClick={() => useAppearanceStore.getState().customize(githubFolderPath(repo.full_name, selected.path), selected.name)}>Change icon…</button></div>
          : <div className="gh-empty">{selected ? `${selected.type === 'submodule' ? 'Submodule' : 'Symbolic link'} · Preview is not available for this entry.` : 'Choose a file to preview its pushed version.'}</div>}</div>
        <footer><span>Read-only · Pushed version</span>{selected?.type === 'file' && <button onClick={download} disabled={busy || selected.size > 100 * 1024 * 1024} title={selected.size > 100 * 1024 * 1024 ? 'GitHub download limit is 100 MB' : 'Choose where to save this file'}>↓ Save file as…</button>}</footer>
      </aside>}
    </div>}
    {menu && <div ref={menuRef} className="gh-context" data-command-menu="true" role="menu" style={{ left: Math.max(0, menu.x), top: Math.max(0, menu.y) }}><button role="menuitem" onClick={() => navigate(menu.entry.path)}>Open folder</button><button role="menuitem" onClick={() => { useAppearanceStore.getState().customize(githubFolderPath(repo.full_name, menu.entry.path), menu.entry.name); setMenu(null); }}>Change icon…</button></div>}
  </section>;
}
