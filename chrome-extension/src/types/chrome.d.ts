declare namespace chrome {
  namespace runtime {
    const lastError: { message?: string } | undefined;
    function getURL(path: string): string;
    function sendMessage<T = any>(message: any): Promise<T>;
    const onMessage: {
      addListener(
        callback: (
          message: any,
          sender: { tab?: chrome.tabs.Tab },
          sendResponse: (response?: any) => void
        ) => boolean | void
      ): void;
    };
    const onInstalled: {
      addListener(callback: (details: { reason: string }) => void): void;
    };
  }

  namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      title?: string;
      active?: boolean;
    }
    function query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<Tab[]>;
    function sendMessage<T = any>(tabId: number, message: any): Promise<T>;
  }

  namespace storage {
    interface StorageArea {
      get(keys?: string | string[] | Record<string, any>): Promise<Record<string, any>>;
      set(items: Record<string, any>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const local: StorageArea;
  }

  namespace contextMenus {
    function create(createProperties: {
      id: string;
      title: string;
      contexts?: string[];
    }, callback?: () => void): void;
    function removeAll(callback?: () => void): void;
    const onClicked: {
      addListener(callback: (info: { menuItemId: string | number; selectionText?: string; linkUrl?: string; pageUrl?: string }, tab?: chrome.tabs.Tab) => void): void;
    };
  }

  namespace scripting {
    function executeScript(injection: {
      target: { tabId: number };
      files: string[];
    }): Promise<unknown[]>;
  }

  namespace action {
    function setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
  }
}
