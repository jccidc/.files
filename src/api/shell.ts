import { invoke } from '@tauri-apps/api/core';

export async function deleteToTrash(paths: string[]): Promise<void> {
  return invoke('delete_to_trash', { paths });
}

export async function openInExplorer(path: string): Promise<void> {
  return invoke('open_in_explorer', { path });
}

export async function openFile(path: string): Promise<void> {
  return invoke('open_file', { path });
}

export async function copyFiles(sources: string[], dest: string): Promise<void> {
  return transferPaths(sources,dest,'copy');
}

export async function moveFiles(sources: string[], dest: string): Promise<void> {
  return transferPaths(sources,dest,'move');
}

export async function renameFile(path: string, newName: string): Promise<string> {
  const renamed = await invoke<string>('rename_file', { path, newName });
  const [{ useSettingsStore }, { remapFolderIcons }] = await Promise.all([
    import('../stores/settings'), import('../utils/folderAppearance'),
  ]);
  const settings = useSettingsStore.getState();
  if (Object.keys(settings.settings.folder_icons || {}).length) {
    await settings.update({ folder_icons: remapFolderIcons(settings.settings.folder_icons, path, renamed) });
  }
  return renamed;
}

/** Friendly Explorer-style type names per extension (e.g. pdf -> "Adobe Acrobat Document") */
export async function fileTypeNames(extensions: string[]): Promise<Record<string, string>> {
  return invoke('file_type_names', { extensions });
}

export async function resolveShortcut(path: string): Promise<string | null> {
  return invoke('resolve_shortcut', { path });
}

export async function showProperties(path: string): Promise<void> {
  return invoke('show_properties', { path });
}

export async function transferPaths(sources:string[],dest:string,type:'copy'|'move'){
  const {copyFilesWithProgress,moveFilesWithProgress}=await import('./fileOps');
  const run=type==='copy'?copyFilesWithProgress:moveFilesWithProgress;
  const id=crypto.randomUUID();
  const result=await run(id,sources,dest,'rename_all');
  if(result.cancelled)throw new Error('Transfer cancelled. Completed items retained.');
  if(result.undo_safe&&result.created_paths.length){
    const {useUndoStore}=await import('../stores/undo');
    useUndoStore.getState().push({id,type,description:type+' '+sources.length+' items',createdPaths:result.created_paths,
      originalSources:result.completed_sources,dest,timestamp:Date.now()});
  }
}
