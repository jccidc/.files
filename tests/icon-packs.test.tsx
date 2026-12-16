import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useSettingsStore } from '../src/stores/settings';
import { FolderIcon } from '../src/components/common/FolderIcon';
import { FileIcon } from '../src/components/common/FileIcon';
import { IconPackControls } from '../src/components/settings/IconPackControls';
import { ICON_PACKS, filePackRole, folderPackRole, iconPackAsset } from '../src/theme/iconPacks';
import manifest from '../src/assets/icon-packs/files-icons/manifest.json';
import type { AppSettings, FileEntry } from '../src/types';
import { FolderAppearancePanel } from '../src/components/settings/FolderAppearancePanel';
import { useAppearanceStore } from '../src/stores/appearance';
import { loadSettings, saveSettings } from '../src/api/settings';

vi.mock('../src/api/settings', () => ({ saveSettings: vi.fn().mockResolvedValue(undefined), loadSettings: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(null), convertFileSrc: (value: string) => value }));
const entry: FileEntry = { name: 'message.MSG', extension: 'MSG', path: 'D:\\message.MSG', is_dir: false, is_hidden: false, is_symlink: false, size: 50, modified: '', created: '', accessed: '', readonly: false, children_count: null };
beforeEach(() => useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, icon_pack: '', folder_icons: {} }, saveError: null }));

describe('bundled icon packs', () => {
  it('defaults new or missing preferences to Material filled while preserving saved choices', async () => {
    await useSettingsStore.getState().reset();
    expect(useSettingsStore.getState().settings.icon_pack).toBe('material-filled');
    vi.mocked(loadSettings).mockResolvedValue({} as AppSettings);
    await useSettingsStore.getState().load();
    expect(useSettingsStore.getState().settings.icon_pack).toBe('material-filled');
    for (const icon_pack of ['', 'sticker']) {
      vi.mocked(loadSettings).mockResolvedValue({ icon_pack } as AppSettings);
      await useSettingsStore.getState().load();
      expect(useSettingsStore.getState().settings.icon_pack).toBe(icon_pack);
    }
  });
  it('applies a theme icon to one folder, retains it across global pack changes, and resets it', async () => {
    useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, icon_pack: 'material-filled' } });
    useAppearanceStore.getState().customize('D:/docs', 'docs');
    render(<><FolderAppearancePanel /><div data-testid="custom"><FolderIcon path="D:/docs" name="docs" /></div><div data-testid="other"><FolderIcon path="D:/other" name="other" /></div></>);
    expect(screen.getAllByRole('button', { name: /^Material filled:/ })).toHaveLength(25);
    fireEvent.click(screen.getByRole('button', { name: 'Material filled: folder favorites' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply icon' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const choice = { pack_id: 'material-filled', pack_role: 'folder-favorites' };
    expect(useSettingsStore.getState().settings.folder_icons['d:/docs']).toEqual(choice);
    expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ folder_icons: { 'd:/docs': choice } }));
    expect(screen.getByTestId('custom').querySelector('[data-icon-role=folder-favorites]')).toBeTruthy();
    expect(screen.getByTestId('other').querySelector('[data-icon-role=folder-default]')).toBeTruthy();
    act(() => useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, icon_pack: 'sticker' } }));
    expect(screen.getByTestId('custom').querySelector('[data-icon-pack=material-filled]')).toBeTruthy();
    expect(screen.getByTestId('other').querySelector('[data-icon-pack=sticker]')).toBeTruthy();
    act(() => useAppearanceStore.getState().customize('D:/docs', 'docs'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to theme' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('custom').querySelector('[data-icon-pack=sticker][data-icon-role=folder-documents]')).toBeTruthy();
  });
  it('cancels theme choices and falls back when a saved theme asset is unavailable', () => {
    useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, icon_pack: 'material-filled', folder_icons: { 'd:/docs': { pack_id: 'removed', pack_role: 'folder-code' } } } });
    useAppearanceStore.getState().customize('D:/docs', 'docs');
    render(<><FolderAppearancePanel /><div data-testid="custom"><FolderIcon path="D:/docs" name="docs" /></div></>);
    expect(screen.getByTestId('custom').querySelector('svg')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Material filled: file email' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
    expect(useSettingsStore.getState().settings.folder_icons['d:/docs']).toEqual({ pack_id: 'removed', pack_role: 'folder-code' });
  });
  it('includes every declared asset in all four themes and falls back for unknown names', () => {
    expect(ICON_PACKS).toHaveLength(4);
    for (const pack of ICON_PACKS) for (const icon of manifest.icons) expect(iconPackAsset(pack.id, icon.name)).toBeTruthy();
    expect(iconPackAsset('missing-pack', 'folder-default')).toBeUndefined();
    expect(iconPackAsset('fluent', 'missing-role')).toBeUndefined();
    expect(iconPackAsset('material-filled', 'missing-role')).toBeUndefined();
    expect(iconPackAsset('material-filled', 'file-email')).toMatch(/data:image\/svg|\.svg/);
  });
  it('maps email, code, compound extensions, and unknown files without confusing folders', () => {
    expect(filePackRole('message.MSG')).toBe('file-email');
    expect(filePackRole('script.gpc')).toBe('file-code');
    expect(filePackRole('archive.tar.gz')).toBe('file-zip');
    expect(filePackRole('report', '.PDF')).toBe('file-pdf');
    expect(filePackRole('unknown.abc')).toBe('file-generic');
    expect(folderPackRole('Documents')).toBe('folder-documents');
    expect(folderPackRole('docs-other')).toBe('folder-default');
  });
  it('switches all shared icon types live and restores built-in rendering', () => {
    const { container } = render(<><IconPackControls /><div data-testid="icons"><FolderIcon path="D:/docs" name="docs" /><FolderIcon path="github://owner/repo" name="repo" variant="repository" /><FileIcon entry={entry} /></div></>);
    for (const pack of ICON_PACKS) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(pack.name, 'i') }));
      expect(useSettingsStore.getState().settings.icon_pack).toBe(pack.id);
      expect(container.querySelectorAll(`[data-testid=icons] [data-icon-pack="${pack.id}"]`)).toHaveLength(3);
      expect(screen.getByTestId('icons').querySelector('[data-icon-role=file-email]')).toBeTruthy();
      expect(screen.getByText(pack.credit)).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: /Built-in/ }));
    expect(screen.getByTestId('icons').querySelector('[data-icon-pack]')).toBeNull();
  });
  it('retains explicit custom icons and falls back if a pack image fails', () => {
    useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, icon_pack: 'fluent', folder_icons: { 'd:/custom': { symbol: 'code', color: '#123456' }, 'd:/image': { image_path: 'custom.svg' } } } });
    const { container } = render(<><FolderIcon path="D:/custom" name="custom" /><FolderIcon path="D:/image" name="image" /><FileIcon entry={entry} /></>);
    expect(container.querySelector('path[fill="#123456"]')).toBeTruthy();
    expect(container.querySelector('img[src="custom.svg"]')).toBeTruthy();
    const image = container.querySelector('[data-icon-role=file-email]')!;
    fireEvent.error(image);
    expect(container.querySelector('[data-icon-role=file-email]')).toBeNull();
    expect(container.querySelector('svg')).toBeTruthy();
  });
});
