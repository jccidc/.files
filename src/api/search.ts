import { invoke } from '@tauri-apps/api/core';

export interface SearchResult {
  name: string;
  path: string;
  is_dir: boolean;
  score: number;
}

export interface SearchResponse {
  results: SearchResult[];
  limited: boolean;
  index?: IndexStatus;
}

let requestSequence = 0;
function nextRequestId(): number {
  // Monotonic within this WebView and distinct across reloads, within JS's safe integer range.
  requestSequence = Math.max(requestSequence + 1, Date.now() * 1000);
  return requestSequence;
}

export async function cancelFuzzyFind(): Promise<void> {
  return invoke('cancel_fuzzy_find', { requestId: nextRequestId() });
}

export async function fuzzyFind(
  root: string,
  query: string,
  maxResults: number = 50,
): Promise<SearchResponse> {
  return invoke('fuzzy_find', { root, query, maxResults, requestId: nextRequestId() });
}

export type Scope = 'folder' | 'tree' | 'computer';
export interface IndexStatus {
  running: boolean;
  count: number;
  drives: string[];
  skipped: number;
  updated: number;
  revision?: number;
  error?: string;
}
export const indexStatus = () => invoke<IndexStatus>('index_status');
export const resetIndex = () => invoke<void>('reset_index');
export const scopedSearch = (root: string, query: string, scope: Scope, drive: string | null = null) =>
  invoke<SearchResponse>('scoped_search', { root, query, scope, drive, requestId: nextRequestId() });
