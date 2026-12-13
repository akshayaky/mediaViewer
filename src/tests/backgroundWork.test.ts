import { afterEach, describe, expect, it, vi } from 'vitest';
import { isWindowActive, subscribeWindowActivity } from '../hooks/useWindowActive';
import { sampleArtwork } from '../helper/useDominantColour';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('background UI work', () => {
  it('requires visibility and focus and detaches listeners after the last subscriber', () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    const changes: boolean[] = [];
    const remove = subscribeWindowActivity(() => changes.push(isWindowActive()));
    const other = subscribeWindowActivity(vi.fn());
    expect(isWindowActive()).toBe(true);
    win.dispatchEvent(new Event('blur'));
    other();
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('focus'));
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    remove();
    win.dispatchEvent(new Event('blur'));
    expect(changes).toEqual([false, false, false, true]);
  });
});

describe('artwork sampling', () => {
  function mockArtwork() {
    const fetch = vi.fn(async () => new Response(new Blob(['image'])));
    const decode = vi.fn(async () => {});
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('Image', class { decode = decode; });
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray([4, 8, 12, 255, 255, 255, 255, 0]) })
      })
    }) });
    return { fetch, decode, revoke };
  }

  it('shares work across slides, releases the blob and reuses only the sampled result', async () => {
    const { fetch, decode, revoke } = mockArtwork();
    const src = 'https://example.test/hero.jpg';
    const first = sampleArtwork(src, false);
    expect(sampleArtwork(src, false)).toBe(first);
    expect(await first).toEqual([4, 8, 12]);
    expect(await sampleArtwork(src, false)).toEqual([4, 8, 12]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(await sampleArtwork(src, true)).toBe(true);
  });

  it('releases failed decodes and allows retries', async () => {
    const { decode, revoke } = mockArtwork();
    const src = 'https://example.test/retry.jpg';
    decode.mockRejectedValueOnce(new Error('decode'));
    await expect(sampleArtwork(src, false)).rejects.toThrow('decode');
    expect(await sampleArtwork(src, false)).toEqual([4, 8, 12]);
    expect(revoke).toHaveBeenCalledTimes(2);
  });
});
