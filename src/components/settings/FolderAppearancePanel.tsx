import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderIcon, FOLDER_COLORS, FOLDER_SYMBOLS, REPOSITORY_SYMBOLS } from '../common/FolderIcon';
import { useAppearanceStore } from '../../stores/appearance';
import { useSettingsStore } from '../../stores/settings';
import { folderAppearanceKey } from '../../utils/folderAppearance';
import { useModalScope } from '../../hooks/useModalScope';
import { BackgroundImagePreview } from './BackgroundImagePreview';
import type { FolderAppearance } from '../../types';
import './FolderAppearance.css';
import { THEMES } from '../../theme/themes';
import { IconPackControls } from './IconPackControls';
import { ICON_PACKS, ICON_PACK_ROLES, iconPackAsset, folderPackRole } from '../../theme/iconPacks';

function Palette({ value, onChange }: { value?: string; onChange: (value: string) => void }) {
  return <div className="appearance-palette">{FOLDER_COLORS.map(([name, color]) => <button key={color} title={name} aria-label={name} aria-pressed={value === color} style={{ background: color }} onClick={() => onChange(color)} />)}</div>;
}

export function FolderAppearanceControls() {
  const settings = useSettingsStore(s => s.settings);
  const update = useSettingsStore(s => s.update);
  return <>
    <IconPackControls />
    {!ICON_PACKS.some(pack => pack.id === settings.icon_pack) && <>
    <div className="appearance-label">Folder style</div>
    <div className="appearance-styles">{['classic', 'material', 'outline'].map(style => <button key={style} aria-pressed={settings.folder_style === style} onClick={() => update({ folder_style: style })}>
      <FolderIcon path="" name="Preview" size={42} style={style} appearance={{ color: settings.folder_color || '#d4a23b' }} />
      {style === 'material' ? 'Material-style' : style[0].toUpperCase() + style.slice(1)}
    </button>)}</div>
    <div className="appearance-label">Default folder color</div>
    <Palette value={settings.folder_color} onChange={folder_color => update({ folder_color, rainbow_folders: false })} />
    <button className="appearance-text" onClick={() => update({ folder_color: '', rainbow_folders: false })}>Use theme color</button>
    </>}
    <p className="appearance-help">Right-click a folder → Change icon for its own symbol, color, or image. Custom appearances apply inside .files.</p>
  </>;
}

export function FolderAppearancePanel() {
  const { open: appearanceOpen, folder, close } = useAppearanceStore();
  const settings = useSettingsStore(s => s.settings);
  const saveError = useSettingsStore(s => s.saveError);
  const update = useSettingsStore(s => s.update);
  const visible = appearanceOpen || !!folder;
  const isRepository = folder?.kind === 'repository';
  const variant = isRepository ? 'repository' : 'folder';
  const symbols = isRepository ? REPOSITORY_SYMBOLS : FOLDER_SYMBOLS;
  const activePack = ICON_PACKS.find(pack => pack.id === settings.icon_pack);
  const [draft, setDraft] = useState<FolderAppearance>({});
  const [imageError, setImageError] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useModalScope(visible, () => { if (!busy) close(); });
  useEffect(() => {
    if (folder) setDraft({ ...(useSettingsStore.getState().settings.folder_icons?.[folderAppearanceKey(folder.path)] || (activePack ? { pack_id: activePack.id, pack_role: folder.kind === 'repository' ? 'repository-ticket' : folderPackRole(folder.name) } : folder.kind === 'repository' ? { symbol: 'repository' } : { symbol: 'folder', color: settings.folder_color || '#d4a23b' })) });
    setImageError('');
  }, [folder]);
  if (!visible) return null;
  const save = async (reset: boolean) => {
    if (!folder) return;
    const folder_icons = { ...useSettingsStore.getState().settings.folder_icons };
    const key = folderAppearanceKey(folder.path);
    if (reset) delete folder_icons[key]; else folder_icons[key] = draft;
    setBusy(true);
    await update({ folder_icons });
    setBusy(false);
    if (!useSettingsStore.getState().saveError) close();
  };
  const chooseImage = async () => {
    setImageError('');
    try {
      const file = await open({ multiple: false, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }] });
      if (typeof file !== 'string') return;
      setBusy(true);
      const image_path = await invoke<string>('import_folder_icon', { path: file });
      const image = new Image();
      image.src = convertFileSrc(image_path);
      await image.decode().catch(() => { throw new Error('That file could not be decoded as an image. Choose another image.'); });
      setDraft({ image_path });
    } catch (e) { setImageError(String(e)); }
    finally { setBusy(false); }
  };
  return createPortal(<div className="appearance-overlay" onMouseDown={e => { if (e.target === e.currentTarget && !busy) close(); }}>
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="appearance-title" className="appearance-dialog" tabIndex={-1}>
      <header><h2 id="appearance-title">{folder ? (isRepository ? 'Change repository icon' : 'Change folder icon') : 'Make your folders yours'}</h2><button onClick={close} disabled={busy} aria-label="Close appearance">×</button></header>
      <div className="appearance-body">
        {folder ? <>
          <div className="appearance-preview"><FolderIcon path={folder.path} name={folder.name} size={64} appearance={draft} variant={variant} /><div><strong>{folder.name}</strong><small>Custom appearance inside .files</small></div></div>
          {activePack && <section aria-label={`${activePack.name} theme icons`}>
            <div className="appearance-label">Icons from {activePack.name}</div>
            {(['folder', 'repository', 'file'] as const).map(category => <div key={category}>
              <div className="appearance-help">{category === 'folder' ? 'Folders' : category === 'repository' ? 'Repositories' : 'Files'}</div>
              <div className="appearance-symbols">{ICON_PACK_ROLES.filter(icon => icon.category === category).map(icon => <button key={icon.role}
                aria-label={`${activePack.name}: ${icon.role.replace(/-/g, ' ')}`}
                aria-pressed={draft.pack_id === activePack.id && draft.pack_role === icon.role && !draft.image_path}
                onClick={() => setDraft({ pack_id: activePack.id, pack_role: icon.role })}>
                <img draggable={false} src={iconPackAsset(activePack.id, icon.role)} alt="" width={32} height={32} />{icon.label}
              </button>)}</div>
            </div>)}
            <p className="appearance-help">This item keeps the icon you choose, even if you change the global theme. Reset restores automatic icons.</p>
          </section>}
          <div className="appearance-label">Built-in symbols</div>
          <div className="appearance-symbols">{Object.entries(symbols).map(([symbol, item]) => <button key={symbol} aria-pressed={draft.symbol === symbol && !draft.image_path && !draft.pack_role} onClick={() => setDraft({ color: draft.color, symbol })}><FolderIcon path="" name="Preview" size={32} appearance={{ color: draft.color, symbol }} variant={variant} />{item.label}</button>)}</div>
          {!draft.pack_role && !draft.image_path && <><div className="appearance-label">Choose a color</div><Palette value={draft.color} onChange={color => setDraft({ color, symbol: draft.symbol })} /></>}
          <button className="appearance-upload" disabled={busy} onClick={chooseImage}>Choose your own image…</button><p className="appearance-help">PNG, JPG, WebP or SVG · Up to 2 MB. An app-managed copy keeps the icon available if the original moves.</p>
        </> : <>
          <p className="appearance-help">Choose a folder style across .files. Individual custom icons keep their own look.</p>
          <label className="appearance-label" htmlFor="appearance-theme">App colors</label>
          <select id="appearance-theme" value={settings.theme} onChange={e => update({ theme: e.target.value, accent_color: THEMES[e.target.value]?.accent || '', gradient_accent: false })} style={{ width: '100%', padding: 9, color: 'var(--t1)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6 }}>
            {!THEMES[settings.theme] && <option value={settings.theme}>Current custom theme</option>}
            {Object.values(THEMES).map(theme => <option key={theme.id} value={theme.id}>{theme.name}</option>)}
          </select>
          <FolderAppearanceControls />
          <div className="appearance-wallpaper"><label className="appearance-label" htmlFor="appearance-background">Image background</label><input id="appearance-background" placeholder="Direct HTTPS image URL or Windows path" value={settings.bg_custom_url || ''} onChange={e => update({ bg_custom_url: e.target.value, bg_pattern: 'custom' })} />
            <BackgroundImagePreview value={settings.bg_pattern === 'custom' ? settings.bg_custom_url : ''} />
            <label className="appearance-range">Strength <input type="range" min="2" max="70" value={Math.round((settings.bg_opacity ?? .22) * 100)} onChange={e => update({ bg_opacity: +e.target.value / 100 })} />{Math.round((settings.bg_opacity ?? .22) * 100)}%</label>
            <button className="appearance-text" onClick={() => update({ bg_pattern: 'none' })}>Remove background image</button>
          </div>
        </>}
        {(imageError || saveError) && <p role="alert" className="appearance-error">{imageError || saveError}</p>}
      </div>
      <footer>{folder ? <><button className="appearance-reset" onClick={() => save(true)} disabled={busy}>{isRepository ? 'Reset to default' : 'Reset to theme'}</button><button onClick={close} disabled={busy}>Cancel</button><button className="appearance-primary" onClick={() => save(false)} disabled={busy}>Apply icon</button></> : <button className="appearance-primary" onClick={close}>Done</button>}</footer>
    </div>
  </div>, document.body);
}
