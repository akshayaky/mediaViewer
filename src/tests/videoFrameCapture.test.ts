import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearVideoFrameCache,
  createVideoFramePreviewSession,
  getCachedVideoFrame,
  getNearestCachedVideoFrame
} from '../helper/videoFrameCapture';

describe('videoFrameCapture', () => {
  afterEach(() => {
    clearVideoFrameCache();
    vi.unstubAllGlobals();
  });

  it('returns null for missing or invalid cache queries', () => {
    expect(getCachedVideoFrame(undefined, 10)).toBeNull();
    expect(getCachedVideoFrame('C:\\Movies\\test.mkv', -1)).toBeNull();
    expect(getNearestCachedVideoFrame(undefined, 10)).toBeNull();
    expect(getNearestCachedVideoFrame('C:\\Movies\\test.mkv', Number.NaN)).toBeNull();
    expect(getNearestCachedVideoFrame('C:\\Movies\\test.mkv', 10)).toBeNull();
  });

  it('returns a safe no-op session when DOM globals are unavailable', async () => {
    const session = createVideoFramePreviewSession('http://127.0.0.1/video.mp4', 'C:\\Movies\\test.mkv');
    await expect(session.requestFrame(12)).resolves.toBeNull();
    expect(() => session.dispose()).not.toThrow();
  });

  it('captures frames using fastSeek, indexes timestamps for nearest lookup, and clears cleanly', async () => {
    const listeners = new Map<string, Set<EventListener>>();
    const fastSeekSpy = vi.fn((time: number) => {
      mockVideo.currentTime = time;
      queueMicrotask(() => {
        for (const cb of listeners.get('seeked') ?? []) {
          cb(new Event('seeked'));
        }
        listeners.delete('seeked');
      });
    });

    const mockVideo: Record<string, unknown> = {
      crossOrigin: '',
      muted: false,
      preload: 'auto',
      playsInline: false,
      duration: 120,
      videoWidth: 1280,
      videoHeight: 720,
      readyState: 4,
      currentTime: 0,
      fastSeek: fastSeekSpy,
      addEventListener: (event: string, cb: EventListener) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(cb);
      },
      removeEventListener: (event: string, cb: EventListener) => {
        listeners.get(event)?.delete(cb);
      },
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn()
    };

    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toDataURL: () => `data:image/jpeg;base64,frame-${Math.floor(mockVideo.currentTime as number)}`
    };

    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'video' ? mockVideo : mockCanvas)
    });

    const filePath = 'C:\\Videos\\Sample Movie (2025).mkv';
    const session = createVideoFramePreviewSession('http://127.0.0.1:9000/stream', filePath);

    // Trigger loadedmetadata
    for (const cb of listeners.get('loadedmetadata') ?? []) {
      cb(new Event('loadedmetadata'));
    }

    const frameAt30 = await session.requestFrame(30.4);
    expect(frameAt30).toBe('data:image/jpeg;base64,frame-30');
    expect(fastSeekSpy).toHaveBeenCalledWith(30.4);

    expect(getCachedVideoFrame(filePath, 30.9)).toBe('data:image/jpeg;base64,frame-30');
    expect(getNearestCachedVideoFrame(filePath, 36, 10)).toBe('data:image/jpeg;base64,frame-30');
    expect(getNearestCachedVideoFrame(filePath, 50, 10)).toBeNull();

    session.dispose();
    await expect(session.requestFrame(45)).resolves.toBeNull();

    clearVideoFrameCache();
    expect(getCachedVideoFrame(filePath, 30)).toBeNull();
    expect(getNearestCachedVideoFrame(filePath, 30, 15)).toBeNull();
  });

  it('supports lazyLoad, prewarm: false, and batch requestFrames for multi-seek thumbnails', async () => {
    const listeners = new Map<string, Set<EventListener>>();
    const fastSeekSpy = vi.fn((time: number) => {
      mockVideo.currentTime = time;
      queueMicrotask(() => {
        for (const cb of listeners.get('seeked') ?? []) {
          cb(new Event('seeked'));
        }
        listeners.delete('seeked');
      });
    });

    let assignedSrc: string | undefined;
    const mockVideo: Record<string, unknown> = {
      crossOrigin: '',
      muted: false,
      preload: 'auto',
      playsInline: false,
      duration: 200,
      videoWidth: 1280,
      videoHeight: 720,
      readyState: 4,
      currentTime: 0,
      fastSeek: fastSeekSpy,
      addEventListener: (event: string, cb: EventListener) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(cb);
      },
      removeEventListener: (event: string, cb: EventListener) => {
        listeners.get(event)?.delete(cb);
      },
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn()
    };
    Object.defineProperty(mockVideo, 'src', {
      get: () => assignedSrc,
      set: (val: string) => {
        assignedSrc = val;
        queueMicrotask(() => {
          for (const cb of listeners.get('loadedmetadata') ?? []) {
            cb(new Event('loadedmetadata'));
          }
        });
      }
    });

    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toDataURL: () => `data:image/jpeg;base64,frame-${Math.floor(mockVideo.currentTime as number)}`
    };

    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'video' ? mockVideo : mockCanvas)
    });

    const filePath = 'http://192.168.1.50:9000/stream.mkv';
    const session = createVideoFramePreviewSession(filePath, filePath, {
      prewarm: false,
      lazyLoad: true
    });

    // Should not assign video.src until a frame is requested
    expect(assignedSrc).toBeUndefined();

    const captured = new Map<number, string | null>();
    await session.requestFrames([60, 50, 70, 40, 80], (pos, frame) => {
      captured.set(pos, frame);
    });

    expect(assignedSrc).toBe(filePath);
    expect(fastSeekSpy).toHaveBeenCalledTimes(5);
    expect(captured.get(60)).toBe('data:image/jpeg;base64,frame-60');
    expect(captured.get(40)).toBe('data:image/jpeg;base64,frame-40');
    expect(captured.get(80)).toBe('data:image/jpeg;base64,frame-80');

    session.dispose();
  });
});
