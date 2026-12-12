import { invoke, isTauri } from '@tauri-apps/api/core';
import { isAndroidFilePicker } from '../services/LocalFileAccess';

interface AndroidFileUri {
  uri: string;
  documentTopTreeUri: string | null;
}

export interface CustomBackdropResult {
  dataUrl: string;
  width: number;
  height: number;
}

const MAX_BACKDROP_WIDTH = 1920;
const MAX_BACKDROP_HEIGHT = 1080;
const MAX_RAW_DATA_URL_LENGTH = 550_000;

function pickImageViaHtmlInput(): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';

    let settled = false;
    const cleanup = () => {
      window.removeEventListener('focus', handleWindowFocus);
      input.remove();
    };

    const handleWindowFocus = () => {
      // Allow change event to fire before treating focus return as cancel.
      setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          settled = true;
          cleanup();
          resolve(null);
        }
      }, 300);
    };

    input.onchange = () => {
      settled = true;
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        resolve(typeof reader.result === 'string' ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    };

    window.addEventListener('focus', handleWindowFocus, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

export function optimizeBackdropDataUrl(rawDataUrl: string): Promise<CustomBackdropResult> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || typeof document === 'undefined') {
      resolve({ dataUrl: rawDataUrl, width: MAX_BACKDROP_WIDTH, height: MAX_BACKDROP_HEIGHT });
      return;
    }

    const img = new Image();
    img.onload = () => {
      const naturalWidth = img.naturalWidth || MAX_BACKDROP_WIDTH;
      const naturalHeight = img.naturalHeight || MAX_BACKDROP_HEIGHT;

      const scale = Math.min(
        1,
        MAX_BACKDROP_WIDTH / naturalWidth,
        MAX_BACKDROP_HEIGHT / naturalHeight
      );
      const targetWidth = Math.max(1, Math.round(naturalWidth * scale));
      const targetHeight = Math.max(1, Math.round(naturalHeight * scale));

      const needsResize = scale < 1;
      const needsCompression = rawDataUrl.length > MAX_RAW_DATA_URL_LENGTH;

      if (!needsResize && !needsCompression) {
        resolve({ dataUrl: rawDataUrl, width: targetWidth, height: targetHeight });
        return;
      }

      try {
        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl: rawDataUrl, width: naturalWidth, height: naturalHeight });
          return;
        }
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

        const webpUrl = canvas.toDataURL('image/webp', 0.88);
        const encodedUrl = webpUrl.startsWith('data:image/webp')
          ? webpUrl
          : canvas.toDataURL('image/jpeg', 0.88);

        resolve({
          dataUrl: encodedUrl.length < rawDataUrl.length || needsResize ? encodedUrl : rawDataUrl,
          width: targetWidth,
          height: targetHeight,
        });
      } catch {
        resolve({ dataUrl: rawDataUrl, width: naturalWidth, height: naturalHeight });
      }
    };

    img.onerror = () => {
      resolve({ dataUrl: rawDataUrl, width: MAX_BACKDROP_WIDTH, height: MAX_BACKDROP_HEIGHT });
    };

    img.src = rawDataUrl;
  });
}

/**
 * Opens the platform-appropriate file picker (Windows File Explorer on desktop,
 * Android SAF document picker on Android / Android TV, or HTML file input on web)
 * and returns an optimized data URL ready to persist as a custom backdrop.
 */
export async function pickCustomBackdropImage(): Promise<CustomBackdropResult | null> {
  let rawDataUrl: string | null = null;

  if (isTauri()) {
    if (isAndroidFilePicker()) {
      const selected = await invoke<AndroidFileUri[]>('plugin:android-fs|show_open_file_picker', {
        mimeTypes: ['image/*'],
        multiple: false,
        pickerType: 'FilePicker',
        needWritePermission: false,
        localOnly: true,
        initialLocation: null,
      });
      if (!selected || selected.length === 0) {
        return null;
      }
      rawDataUrl = await invoke<string>('read_local_image_data_url', {
        path: selected[0].uri,
      });
    } else {
      const selectedPath = await invoke<string | null>('select_image_file');
      if (!selectedPath) {
        return null;
      }
      rawDataUrl = await invoke<string>('read_local_image_data_url', {
        path: selectedPath,
      });
    }
  } else {
    rawDataUrl = await pickImageViaHtmlInput();
  }

  if (!rawDataUrl) {
    return null;
  }

  return optimizeBackdropDataUrl(rawDataUrl);
}
