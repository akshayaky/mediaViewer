import { invoke, isTauri } from '@tauri-apps/api/core';
import { LocalFile, LocalFileStatus, MediaType } from '../types/media';

interface AndroidFileUri {
  uri: string;
  documentTopTreeUri: string | null;
}

export type FileInspection = {
  path: string;
  status: LocalFileStatus;
  filename?: string | null;
  size?: number | null;
  fingerprint?: string | null;
};

export const isAndroidFilePicker = () =>
  typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

export function mediaFileExtensions(type: MediaType): string[] {
  return type === 'VideoGame'
    ? ['exe', 'lnk', 'iso', 'bin', 'bat', 'cmd', 'url', 'html', 'zip']
    : ['mkv', 'mp4', 'avi', 'mov', 'm4v', 'webm', 'ts', 'm2ts', 'flv', 'wmv', 'mpg', 'mpeg'];
}

export function localFilePathKey(path: string): string {
  // SAF tree and single-file pickers can grant access to the same document.
  const document = /^(content:\/\/[^/]+)\/(?:tree\/[^/]+\/)?document\/([^/?#]+)$/.exec(path);
  if (document) {
    try { return `${document[1]}/document/${decodeURIComponent(document[2])}`; }
    catch { return path; }
  }
  if (path.includes('://')) return path;
  return /^[A-Za-z]:[\\/]|^\\\\|^\/\//.test(path) || navigatorIsWindows()
    ? path.replace(/\\/g, '/').toLowerCase()
    : path;
}

function navigatorIsWindows() {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
}

export function localFileStatus(file: Pick<LocalFile, 'availability' | 'exists'>): LocalFileStatus {
  return file.availability ?? (file.exists ? 'available' : 'missing');
}

export function localFileWarning(files?: Pick<LocalFile, 'availability' | 'exists'>[]) {
  if (files?.some(file => localFileStatus(file) === 'missing')) return 'missing';
  if (files?.some(file => localFileStatus(file) === 'disconnected')) return 'disconnected';
  if (files?.some(file => localFileStatus(file) === 'unavailable')) return 'unavailable';
  return undefined;
}

export const localFileStatusLabel: Record<LocalFileStatus, string> = {
  available: 'Available',
  missing: 'Missing',
  disconnected: 'Drive disconnected',
  unavailable: 'Access unavailable',
};

export const localFileAccess = {
  async inspect(paths: string[], fingerprint = false): Promise<FileInspection[]> {
    if (!isTauri() || paths.length === 0) return [];
    return invoke<FileInspection[]>('inspect_local_files', { paths, fingerprint });
  },

  async pickFiles(type: MediaType, multiple: boolean): Promise<string[]> {
    if (isAndroidFilePicker()) {
      const entries = await invoke<AndroidFileUri[]>('plugin:android-fs|show_open_file_picker', {
        mimeTypes: type === 'VideoGame' ? ['*/*'] : ['video/*'],
        multiple, pickerType: 'FilePicker', needWritePermission: false, localOnly: true, initialLocation: null,
      });
      for (const uri of entries) {
        await invoke('plugin:android-fs|persist_picker_uri_permission', { uri });
      }
      return entries.map(entry => entry.uri);
    }
    return invoke<string[]>('select_local_files', { multiple, extensions: mediaFileExtensions(type) });
  },

  async pickFolder(): Promise<AndroidFileUri | null> {
    if (!isAndroidFilePicker()) {
      const path = await invoke<string | null>('select_folder');
      return path ? { uri: path, documentTopTreeUri: null } : null;
    }
    const folder = await invoke<AndroidFileUri | null>('plugin:android-fs|show_open_dir_picker', {
      localOnly: true, initialLocation: null,
    });
    if (folder) await invoke('plugin:android-fs|persist_picker_uri_permission', { uri: folder });
    return folder;
  },
};
