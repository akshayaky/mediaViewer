import { ExtensionConfig } from '../types/media';

export const DEFAULT_VEYVIEW_PORT = 47891;
const STORAGE_KEY = 'veyview_extension_config';
const PENDING_SEARCH_KEY = 'veyview_pending_search';

export async function loadExtensionConfig(): Promise<ExtensionConfig> {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const raw = data?.[STORAGE_KEY] || {};
  return {
    port: typeof raw.port === 'number' && raw.port > 0 ? raw.port : DEFAULT_VEYVIEW_PORT,
    token: typeof raw.token === 'string' ? raw.token : '',
    lastAction: raw.lastAction === 'wishlist' ? 'wishlist' : 'library',
  };
}

export async function saveExtensionConfig(patch: Partial<ExtensionConfig>): Promise<ExtensionConfig> {
  const current = await loadExtensionConfig();
  const next: ExtensionConfig = {
    ...current,
    ...patch,
    port: typeof patch.port === 'number' && patch.port > 0 ? patch.port : current.port,
    token: typeof patch.token === 'string' ? patch.token.trim() : current.token,
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

export async function setPendingSearchQuery(query: string): Promise<void> {
  await chrome.storage.local.set({ [PENDING_SEARCH_KEY]: query.trim() });
}

export async function consumePendingSearchQuery(): Promise<string> {
  const data = await chrome.storage.local.get(PENDING_SEARCH_KEY);
  const query = typeof data?.[PENDING_SEARCH_KEY] === 'string' ? data[PENDING_SEARCH_KEY] : '';
  if (query) {
    await chrome.storage.local.remove(PENDING_SEARCH_KEY);
  }
  return query;
}
