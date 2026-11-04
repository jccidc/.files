import { startDrag } from '@crabnebula/tauri-plugin-drag';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/**
 * Start a native OS drag operation with the given file paths.
 * This allows dragging files from .files to external apps (Explorer, email, etc.)
 */
export async function startNativeDrag(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  // startDrag requires an icon — use a 1x1 transparent PNG as fallback
  // The OS will show the default file drag cursor anyway
  await startDrag({ item: paths, icon: '' });
}

export interface DragDropPayload {
  paths: string[];
  token?: string | null;
  position: { x: number; y: number };
}

const receivers = new Set<(payload: DragDropPayload) => boolean>();
let registration: Promise<() => void> | null = null;
const showDropError = (error: unknown) => window.dispatchEvent(new CustomEvent('dotfiles:op-error', { detail: `Drop failed: ${String(error)}` }));

export function saveVirtualDrop(token: string, destination: string): Promise<string[]> {
  return invoke('save_virtual_drop', { token, destination });
}

/**
 * Listen for files being dragged INTO the app from external sources.
 * Returns an unlisten function.
 */
export async function onExternalDrop(
  callback: (payload: DragDropPayload) => boolean
): Promise<() => void> {
  receivers.add(callback);
  if (!registration) registration = (async () => {
    const stopDrop = await listen<DragDropPayload>('external-file-drop', ({ payload }) => {
      let claimed = false;
      try {
        for (const receiver of receivers) {
          if (receiver(payload)) { claimed = true; break; }
        }
      } catch (error) { showDropError(error); }
      if (!claimed) {
        if (payload.token) void invoke('discard_virtual_drop', { token: payload.token }).catch(showDropError);
        showDropError('Drop onto an open folder, outside dialogs and controls. Nothing was saved.');
      }
    });
    try {
      const stopError = await listen<string>('external-drop-error', ({ payload }) => showDropError(payload));
      return () => { stopDrop(); stopError(); };
    } catch (error) { stopDrop(); throw error; }
  })();
  const current = registration;
  try { await current; }
  catch (error) {
    receivers.delete(callback);
    if (registration === current) registration = null;
    throw error;
  }
  return () => {
    receivers.delete(callback);
    if (receivers.size === 0 && registration === current) {
      registration = null;
      void current.then(stop => stop());
    }
  };
}
