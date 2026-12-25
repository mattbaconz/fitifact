// The few extension APIs Fitifact uses, typed here instead of pulling in @types/chrome.
declare namespace chrome {
  namespace runtime {
    /** Gone from a page's content script once the extension is updated or removed. */
    const id: string | undefined;
    function getURL(path: string): string;
  }
  namespace action {
    function setBadgeText(details: { tabId: number; text: string }): Promise<void>;
  }
  namespace scripting {
    /** Answers with what the function returns, or with what the last file does. */
    function executeScript<Args extends unknown[], Result>(injection: {
      target: { tabId: number };
      func: (...args: Args) => Result;
      args?: Args;
      /** "MAIN" runs it as the page's own code, which is the only way to change what that sees. */
      world?: "MAIN";
    }): Promise<Array<{ result?: Awaited<Result> }>>;
    function executeScript(injection: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  }
  namespace storage {
    interface StorageChange {
      newValue?: unknown;
      oldValue?: unknown;
    }
    const local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
    const onChanged: {
      addListener(listener: (changes: Record<string, StorageChange>, area: string) => void): void;
    };
  }
  namespace tabs {
    function create(options: { url: string }): Promise<unknown>;
    function query(options: { active: true; currentWindow: true }): Promise<Array<{ id?: number }>>;
  }
}
