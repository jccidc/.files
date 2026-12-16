import { invoke } from '@tauri-apps/api/core';
import { singleFlight } from '../utils/singleFlight';
import type { DirListing, DirStats, DriveInfo, FileEntry } from '../types';

export const nameOrder = new Intl.Collator(undefined, {numeric:true, sensitivity:'base'});
export async function readDir(path: string, showHidden: boolean, raw = false): Promise<DirListing> {
  const listing = await invoke<DirListing>('read_dir', { path, showHidden });
  if (!raw) listing.entries.sort((a,b) => Number(b.is_dir)-Number(a.is_dir) || nameOrder.compare(a.name,b.name));
  return listing;
}

export async function statFile(path: string): Promise<FileEntry> {
  return invoke('stat_file', { path });
}

export const getDrives = singleFlight(() => invoke<DriveInfo[]>('get_drives'));

export async function readTextFile(path: string, maxBytes: number = 524288): Promise<string> {
  return invoke('read_text_file', { path, maxBytes });
}

export function readTextPreview(path: string, maxBytes = 524288): Promise<{ content: string; truncated: boolean }> {
  return invoke('read_text_preview', { path, maxBytes });
}

export async function dirStats(path: string): Promise<DirStats> {
  return invoke('dir_stats', { path });
}

export async function getKnownFolderPaths(): Promise<[string, string][]> {
  return invoke('get_known_folder_paths');
}

export async function readFileBytes(path: string): Promise<string> {
  return invoke('read_file_bytes', { path });
}

export async function createFolder(parent: string, name: string): Promise<string> {
  return invoke('create_folder', { parent, name });
}

export async function createFile(parent: string, name: string): Promise<string> {
  return invoke('create_file', { parent, name });
}

export async function batchFolderSizes(paths: string[]): Promise<[string, number][]> {
  return invoke('batch_folder_sizes', { paths });
}

export function folderSummary(path:string,withSize:boolean){
  return invoke<[number|null,number|null]>('folder_summary',{path,withSize});
}
