import type { OutboxEntry } from "./sendOutbox";

const DATABASE_NAME = "t3code:send-outbox";
const STORE_NAME = "messages";

/**
 * Where waiting messages survive a reload. IndexedDB, because it keeps files as they are and runs
 * one readwrite transaction at a time across tabs, which decides between a send and a removal.
 */
export interface SendOutboxStorage {
  readonly load: () => Promise<ReadonlyArray<OutboxEntry>>;
  readonly put: (entry: OutboxEntry) => Promise<void>;
  /**
   * Changes a stored entry, or deletes it when `change` returns null. Resolves to the entry before
   * and after, or undefined when another tab already removed it.
   */
  readonly change: (
    id: OutboxEntry["id"],
    change: (entry: OutboxEntry) => OutboxEntry | null,
  ) => Promise<OutboxChange | undefined>;
}

export interface OutboxChange {
  readonly before: OutboxEntry;
  readonly after: OutboxEntry | null;
}

export function createBrowserSendOutboxStorage(): SendOutboxStorage {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const forget = () => {
          opening = null;
        };
        database.onclose = forget;
        database.onversionchange = () => {
          forget();
          database.close();
        };
        resolve(database);
      };
    }).catch((error: unknown) => {
      opening = null;
      throw error;
    });
    return opening;
  };
  const transact = async <A>(
    mode: IDBTransactionMode,
    use: (store: IDBObjectStore, result: (value: A) => void) => void,
    initial: A,
  ) => {
    const database = await open();
    return new Promise<A>((resolve, reject) => {
      let result = initial;
      // Written through to disk: the composer lets go of the text once this resolves.
      const transaction = database.transaction(STORE_NAME, mode, { durability: "strict" });
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error);
      use(transaction.objectStore(STORE_NAME), (value) => {
        result = value;
      });
    });
  };
  return {
    load: () =>
      transact<ReadonlyArray<OutboxEntry>>(
        "readonly",
        (store, result) => {
          const request = store.getAll();
          request.onsuccess = () => result(request.result as ReadonlyArray<OutboxEntry>);
        },
        [],
      ),
    put: (entry) => transact<void>("readwrite", (store) => void store.put(entry), undefined),
    change: (id, change) =>
      transact<OutboxChange | undefined>(
        "readwrite",
        (store, result) => {
          const request = store.get(id);
          request.onsuccess = () => {
            const before = request.result as OutboxEntry | undefined;
            if (before === undefined) return;
            const after = change(before);
            result({ before, after });
            if (after === null) store.delete(id);
            else if (after !== before) store.put(after);
          };
        },
        undefined,
      ),
  };
}
