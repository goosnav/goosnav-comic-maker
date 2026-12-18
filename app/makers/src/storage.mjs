/**
 * PURPOSE    Persist named browser records in IndexedDB.
 * KIND       SHELL
 * CONTRACT   IN: key string, structured-clone value; OUT: awaited stored value or undefined.
 *            RAISES IndexedDB errors propagated for visible recovery.
 * GUARANTEES No network or silent fallback that misrepresents persistence.
 * TUNING     Database name/version.
 * DECISIONS  D1: IndexedDB rather than localStorage accommodates image capacity.
 *            Alternative: filesystem files. Revisit if: browser filesystem access becomes universal.
 * LIMITS     Browser storage can be cleared by the user; persistence is requested but the browser may refuse.
 * TESTBENCH  tests/storage.browser.mjs -- run with: node --test tests/storage.browser.mjs
 */
let opening;
function database() {
  return (opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("goosnav-center", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("records");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  }));
}
export async function readRecord(key) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const r = db.transaction("records").objectStore("records").get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
let persistence;
function writableDatabase() {
  // Once there is work worth keeping, ask the browser to exempt it from automatic eviction.
  persistence ??= navigator.storage?.persist?.().catch(() => false);
  return database();
}
export async function writeRecord(key, value) {
  const db = await writableDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("records", "readwrite");
    tx.objectStore("records").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? Error("Storage write cancelled"));
  });
}

/** Apply a change and its related records together after checking the most recent value. */
export async function updateRecord(key, change, {writes = [], removals = []} = {}) {
  const db = await writableDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("records", "readwrite");
    const store = tx.objectStore("records");
    const read = store.get(key);
    let next;
    read.onsuccess = () => {
      try {
        next = change(read.result);
        store.put(next, key);
        for (const [name, value] of writes) store.put(value, name);
        for (const name of removals) store.delete(name);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
    tx.oncomplete = () => resolve(next);
    tx.onabort = () => reject(tx.error ?? Error("Storage update cancelled"));
    tx.onerror = () => reject(tx.error ?? read.error ?? Error("Storage update failed"));
  });
}
