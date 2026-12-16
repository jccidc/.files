import { useSettingsStore } from '../../stores/settings';
import { ICON_PACKS, iconPackAsset } from '../../theme/iconPacks';
import { FolderIcon } from '../common/FolderIcon';

export function IconPackControls() {
  const pack = useSettingsStore(s => s.settings.icon_pack);
  const update = useSettingsStore(s => s.update);
  const active = ICON_PACKS.some(item => item.id === pack) ? pack : '';
  return <>
    <div className="appearance-label">Icon pack</div>
    <div className="appearance-packs" role="group" aria-label="Icon pack">
      <button aria-pressed={!active} onClick={() => update({ icon_pack: '' })}>
        <span className="appearance-pack-samples"><FolderIcon path="" name="Preview" size={28} style="classic" appearance={{ color: '#d4a23b' }} /></span>
        <strong>Built-in</strong><small>Your folder styles and icon colors</small>
      </button>
      {ICON_PACKS.map(item => <button key={item.id} aria-pressed={active === item.id} onClick={() => update({ icon_pack: item.id })}>
        <span className="appearance-pack-samples">{['folder-default', 'folder-code', 'repository-ticket', 'file-email', 'file-code'].map(role => <img key={role} src={iconPackAsset(item.id, role)} alt="" width={25} height={25} />)}</span>
        <strong>{item.name}</strong><small>Folders, repositories &amp; files</small>
      </button>)}
    </div>
    <p className="appearance-help">Applies across local files and GitHub. Custom icons keep their own appearance. Pack artwork uses its original colors.</p>
    {active && <p className="appearance-pack-credit">{ICON_PACKS.find(item => item.id === active)?.credit}</p>}
  </>;
}
