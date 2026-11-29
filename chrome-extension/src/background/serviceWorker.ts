import { setPendingSearchQuery } from '../services/storage';

const CONTEXT_MENU_ID = 'veyview-search-selection';

chrome.runtime.onInstalled.addListener(() => {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: 'Search "%s" in Veyview',
        contexts: ['selection'],
      });
    });
  } catch {
    // Ignore if contextMenus is unavailable
  }
});

chrome.contextMenus.onClicked.addListener(info => {
  if (info.menuItemId === CONTEXT_MENU_ID && info.selectionText) {
    void setPendingSearchQuery(info.selectionText);
  }
});
