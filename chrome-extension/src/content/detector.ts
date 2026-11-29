import { extractMediaFromDocument } from '../utils/domExtractors';

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'DETECT_MEDIA') {
    try {
      const detected = extractMediaFromDocument(document, window.location.href);
      sendResponse({ ok: true, detected });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : 'Detection failed',
      });
    }
    return true;
  }
  return false;
});
