import { invoke } from '@tauri-apps/api/core';

// In-memory cache for captured video frames (keyed by filePath:roundedSeconds)
const frameCache = new Map<string, string>();
const fileTimestampIndex = new Map<string, Set<number>>();
const MAX_FRAME_CACHE_ENTRIES = 400;

function indexCachedTimestamp(filePath: string, roundedTime: number): void {
  let set = fileTimestampIndex.get(filePath);
  if (!set) {
    set = new Set<number>();
    fileTimestampIndex.set(filePath, set);
  }
  set.add(roundedTime);
}

function unindexCacheKey(cacheKey: string): void {
  const sep = cacheKey.lastIndexOf(':');
  if (sep <= 0) return;
  const filePath = cacheKey.slice(0, sep);
  const ts = Number(cacheKey.slice(sep + 1));
  const set = fileTimestampIndex.get(filePath);
  if (set && Number.isFinite(ts)) {
    set.delete(ts);
    if (set.size === 0) {
      fileTimestampIndex.delete(filePath);
    }
  }
}

function setCachedFrame(cacheKey: string, dataUrl: string): void {
  if (frameCache.has(cacheKey)) {
    frameCache.delete(cacheKey);
  } else if (frameCache.size >= MAX_FRAME_CACHE_ENTRIES) {
    const oldestKey = frameCache.keys().next().value;
    if (oldestKey !== undefined) {
      frameCache.delete(oldestKey);
      unindexCacheKey(oldestKey);
    }
  }
  frameCache.set(cacheKey, dataUrl);
  const sep = cacheKey.lastIndexOf(':');
  if (sep > 0) {
    const filePath = cacheKey.slice(0, sep);
    const ts = Number(cacheKey.slice(sep + 1));
    if (Number.isFinite(ts)) {
      indexCachedTimestamp(filePath, ts);
    }
  }
}

/**
 * Returns a cached frame if available synchronously, otherwise null.
 */
export function getCachedVideoFrame(filePath?: string, positionSeconds?: number): string | null {
  if (!filePath || positionSeconds === undefined || positionSeconds < 0) return null;
  const roundedTime = Math.floor(positionSeconds);
  return frameCache.get(`${filePath}:${roundedTime}`) || null;
}

/**
 * Returns the nearest cached frame within maxDeltaSeconds, or null if none exists.
 */
export function getNearestCachedVideoFrame(
  filePath?: string,
  positionSeconds?: number,
  maxDeltaSeconds = 15
): string | null {
  if (!filePath || positionSeconds === undefined || !Number.isFinite(positionSeconds) || positionSeconds < 0) {
    return null;
  }
  const exact = getCachedVideoFrame(filePath, positionSeconds);
  if (exact) return exact;

  const timestamps = fileTimestampIndex.get(filePath);
  if (!timestamps || timestamps.size === 0) return null;

  const target = Math.floor(positionSeconds);
  let bestTs: number | null = null;
  let bestDelta = Infinity;
  for (const ts of timestamps) {
    const delta = Math.abs(ts - target);
    if (delta <= maxDeltaSeconds && delta < bestDelta) {
      bestDelta = delta;
      bestTs = ts;
    }
  }
  if (bestTs === null) return null;
  return frameCache.get(`${filePath}:${bestTs}`) || null;
}

function buildPrewarmSchedule(duration: number, bucketCount = 48): number[] {
  if (!Number.isFinite(duration) || duration <= 1) return [];
  const count = Math.min(bucketCount, Math.max(4, Math.floor(duration)));
  const rawPoints = Array.from({ length: count }, (_, i) =>
    Math.min(duration - 0.5, Math.max(0, Math.floor(((i + 0.5) / count) * duration)))
  );
  const scheduled: number[] = [];
  const seen = new Set<number>();

  // Coarse-to-fine passes so the entire seekbar is covered quickly before filling gaps
  for (const stride of [6, 3, 2, 1]) {
    for (let i = 0; i < rawPoints.length; i += stride) {
      const ts = rawPoints[i];
      if (!seen.has(ts)) {
        seen.add(ts);
        scheduled.push(ts);
      }
    }
  }
  return scheduled;
}

function drawThumbnailFromVideo(video: HTMLVideoElement, maxWidth?: number): string | null {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  if (vw <= 0 || vh <= 0) return null;

  let width = vw;
  let height = vh;
  if (maxWidth && vw > maxWidth) {
    width = maxWidth;
    height = Math.max(1, Math.round((vh * maxWidth) / vw));
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', maxWidth ? 0.78 : 0.85);
}

export interface VideoFramePreviewSession {
  requestFrame: (positionSeconds: number) => Promise<string | null>;
  requestFrames: (
    positions: number[],
    onFrame?: (positionSeconds: number, frame: string | null) => void
  ) => Promise<void>;
  dispose: () => void;
}

export interface VideoFramePreviewOptions {
  prewarm?: boolean;
  lazyLoad?: boolean;
}

/**
 * Creates a reusable, latest-wins video frame extractor for progress-bar hover and seek previews.
 */
export function createVideoFramePreviewSession(
  sourceUrl: string,
  filePath: string,
  options?: VideoFramePreviewOptions
): VideoFramePreviewSession {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !sourceUrl) {
    return {
      requestFrame: async () => null,
      requestFrames: async () => {},
      dispose: () => {}
    };
  }

  const enablePrewarm = options?.prewarm !== false;
  const lazyLoad = options?.lazyLoad === true;

  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.preload = 'metadata';
  video.playsInline = true;

  let disposed = false;
  let hasError = false;
  let sourceAssigned = false;
  let metadataLoaded = false;
  let isProcessing = false;
  let prewarmStarted = false;
  let prewarmQueue: number[] = [];
  let batchVersion = 0;

  interface QueueItem {
    positionSeconds: number;
    roundedTime: number;
    version: number;
    onResolved: (frame: string | null) => void;
  }

  const readyWaiters: Array<() => void> = [];
  let pendingQueue: QueueItem[] = [];

  const ensureSourceAssigned = () => {
    if (sourceAssigned || disposed || hasError) return;
    sourceAssigned = true;
    video.src = sourceUrl;
  };

  const resolveReadyWaiters = () => {
    while (readyWaiters.length > 0) {
      const resolve = readyWaiters.shift();
      resolve?.();
    }
  };

  const onLoadedMetadata = () => {
    metadataLoaded = true;
    resolveReadyWaiters();
    if (enablePrewarm && !prewarmStarted && !disposed && !hasError && Number.isFinite(video.duration) && video.duration > 1) {
      prewarmStarted = true;
      prewarmQueue = buildPrewarmSchedule(video.duration).filter(
        ts => !frameCache.has(`${filePath}:${ts}`)
      );
      if (prewarmQueue.length > 0) {
        void processQueue();
      }
    }
  };

  const onError = () => {
    hasError = true;
    resolveReadyWaiters();
    if (pendingQueue.length > 0) {
      const items = pendingQueue;
      pendingQueue = [];
      items.forEach(item => item.onResolved(null));
    }
  };

  video.addEventListener('loadedmetadata', onLoadedMetadata);
  video.addEventListener('error', onError);
  if (!lazyLoad) {
    ensureSourceAssigned();
  }

  const waitForMetadata = (): Promise<boolean> => {
    if (disposed || hasError) return Promise.resolve(false);
    if (metadataLoaded) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const timeoutId = setTimeout(() => {
        resolve(metadataLoaded && !disposed && !hasError);
      }, 4000);
      readyWaiters.push(() => {
        clearTimeout(timeoutId);
        resolve(metadataLoaded && !disposed && !hasError);
      });
    });
  };

  const seekAndCapture = (targetSeconds: number): Promise<string | null> => {
    if (disposed || hasError) return Promise.resolve(null);
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetSeconds;
    const clampedTarget = Math.min(Math.max(0, targetSeconds), Math.max(0, dur - 0.05));

    const captureCurrent = (): string | null => {
      try {
        return drawThumbnailFromVideo(video, 480);
      } catch (err) {
        console.warn('[videoFrameCapture] Failed to draw hover preview frame:', err);
        return null;
      }
    };

    if (Math.abs(video.currentTime - clampedTarget) < 0.05 && video.readyState >= 2) {
      return Promise.resolve(captureCurrent());
    }

    return new Promise<string | null>((resolve) => {
      let settled = false;
      const finish = (result: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        video.removeEventListener('seeked', handleSeeked);
        video.removeEventListener('error', handleSeekError);
        resolve(result);
      };

      const handleSeeked = () => finish(captureCurrent());
      const handleSeekError = () => {
        hasError = true;
        finish(null);
      };

      const timeoutId = setTimeout(() => finish(null), 2500);
      video.addEventListener('seeked', handleSeeked, { once: true });
      video.addEventListener('error', handleSeekError, { once: true });

      try {
        const fastSeekVideo = video as HTMLVideoElement & { fastSeek?: (time: number) => void };
        if (typeof fastSeekVideo.fastSeek === 'function') {
          fastSeekVideo.fastSeek(clampedTarget);
        } else {
          video.currentTime = clampedTarget;
        }
      } catch {
        finish(null);
      }
    });
  };

  const processQueue = async () => {
    if (isProcessing) return;
    isProcessing = true;
    try {
      while ((pendingQueue.length > 0 || prewarmQueue.length > 0) && !disposed && !hasError) {
        if (pendingQueue.length > 0) {
          const current = pendingQueue.shift()!;
          if (current.version !== batchVersion) {
            current.onResolved(null);
            continue;
          }

          const cacheKey = `${filePath}:${current.roundedTime}`;
          const cached = frameCache.get(cacheKey);
          if (cached) {
            current.onResolved(cached);
            continue;
          }

          const ready = await waitForMetadata();
          if (!ready || disposed || hasError || current.version !== batchVersion) {
            current.onResolved(null);
            continue;
          }

          const frame = await seekAndCapture(current.positionSeconds);
          if (frame) {
            setCachedFrame(cacheKey, frame);
          }
          current.onResolved(current.version === batchVersion ? frame : null);
          continue;
        }

        const nextPrewarmTs = prewarmQueue.shift();
        if (nextPrewarmTs === undefined) continue;
        const prewarmKey = `${filePath}:${nextPrewarmTs}`;
        if (frameCache.has(prewarmKey)) continue;

        const ready = await waitForMetadata();
        if (!ready || disposed || hasError) break;
        if (pendingQueue.length > 0) {
          prewarmQueue.unshift(nextPrewarmTs);
          continue;
        }

        const frame = await seekAndCapture(nextPrewarmTs);
        if (frame) {
          setCachedFrame(prewarmKey, frame);
        }
      }
    } finally {
      isProcessing = false;
    }
  };

  const replacePendingQueue = (items: QueueItem[]) => {
    batchVersion += 1;
    const version = batchVersion;
    const stale = pendingQueue;
    pendingQueue = items.map(item => ({ ...item, version }));
    stale.forEach(item => item.onResolved(null));
    ensureSourceAssigned();
    void processQueue();
  };

  return {
    requestFrame: (positionSeconds: number) => {
      if (disposed || hasError || !Number.isFinite(positionSeconds) || positionSeconds < 0) {
        return Promise.resolve(null);
      }

      const roundedTime = Math.floor(positionSeconds);
      const cacheKey = `${filePath}:${roundedTime}`;
      const cached = frameCache.get(cacheKey);
      if (cached) {
        return Promise.resolve(cached);
      }

      return new Promise<string | null>((resolve) => {
        replacePendingQueue([
          {
            positionSeconds,
            roundedTime,
            version: batchVersion + 1,
            onResolved: resolve
          }
        ]);
      });
    },
    requestFrames: (positions: number[], onFrame?: (positionSeconds: number, frame: string | null) => void) => {
      if (disposed || hasError || positions.length === 0) {
        return Promise.resolve();
      }

      const validPositions = positions.filter(pos => Number.isFinite(pos) && pos >= 0);
      if (validPositions.length === 0) {
        return Promise.resolve();
      }

      const uncached: number[] = [];
      for (const pos of validPositions) {
        const roundedTime = Math.floor(pos);
        const cached = frameCache.get(`${filePath}:${roundedTime}`);
        if (cached) {
          onFrame?.(pos, cached);
        } else {
          uncached.push(pos);
        }
      }

      if (uncached.length === 0) {
        return Promise.resolve();
      }

      return new Promise<void>((resolve) => {
        let remaining = uncached.length;
        const finishOne = () => {
          remaining -= 1;
          if (remaining <= 0) {
            resolve();
          }
        };

        replacePendingQueue(
          uncached.map(pos => ({
            positionSeconds: pos,
            roundedTime: Math.floor(pos),
            version: batchVersion + 1,
            onResolved: (frame) => {
              if (frame !== null) {
                onFrame?.(pos, frame);
              }
              finishOne();
            }
          }))
        );
      });
    },
    dispose: () => {
      disposed = true;
      batchVersion += 1;
      prewarmQueue = [];
      resolveReadyWaiters();
      if (pendingQueue.length > 0) {
        const items = pendingQueue;
        pendingQueue = [];
        items.forEach(item => item.onResolved(null));
      }
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('error', onError);
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  };
}

/**
 * Extracts a frame from a local video file at the specified timestamp in seconds.
 * Returns a data URL (image/jpeg) or null if extraction fails.
 */
export async function captureVideoFrameAtTime(
  filePath: string,
  positionSeconds: number
): Promise<string | null> {
  if (!filePath || positionSeconds <= 0) return null;

  const roundedTime = Math.floor(positionSeconds);
  const cacheKey = `${filePath}:${roundedTime}`;
  const cached = frameCache.get(cacheKey);
  if (cached) return cached;

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }

  let streamUrl: string;
  try {
    // Only available in Tauri runtime
    if (!(window as any).__TAURI_INTERNALS__) {
      return null;
    }
    streamUrl = await invoke<string>('get_video_stream_url', { filePath });
  } catch (error) {
    console.warn('[videoFrameCapture] Failed to get video stream URL:', error);
    return null;
  }

  return new Promise<string | null>((resolve) => {
    let hasResolved = false;
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.preload = 'auto';

    const cleanup = () => {
      clearTimeout(timeoutId);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    const done = (result: string | null) => {
      if (hasResolved) return;
      hasResolved = true;
      cleanup();
      resolve(result);
    };

    // Safety timeout: 4 seconds maximum
    const timeoutId = setTimeout(() => {
      done(null);
    }, 4000);

    const onSeeked = () => {
      try {
        const dataUrl = drawThumbnailFromVideo(video);
        if (dataUrl) {
          setCachedFrame(cacheKey, dataUrl);
        }
        done(dataUrl);
      } catch (err) {
        console.warn('[videoFrameCapture] Failed to draw frame to canvas:', err);
        done(null);
      }
    };

    const onLoadedMetadata = () => {
      try {
        const targetTime = Math.min(positionSeconds, Math.max(0, (video.duration || positionSeconds) - 0.5));
        video.currentTime = targetTime;
      } catch {
        done(null);
      }
    };

    const onError = () => {
      done(null);
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });

    video.src = streamUrl;
  });
}

/**
 * Clears the video frame cache (useful during library rescans or memory cleanup).
 */
export function clearVideoFrameCache(): void {
  frameCache.clear();
  fileTimestampIndex.clear();
}
