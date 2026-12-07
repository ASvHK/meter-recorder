// 写真と設定は別ストアに保存する。日付チェックと書き込みは同じトランザクション内。
let databasePromise;

export function localDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}

export function openDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open("meter-recorder", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("records");
        db.createObjectStore("settings");
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("別の画面を閉じてから再読み込みしてください。"));
    });
  }
  return databasePromise;
}

async function read(storeName, key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export const readRecord = () => read("records", "current");
export const readSettings = meter => read("settings", meter);

export async function writeSettings(meter, settings) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("settings", "readwrite");
    tx.objectStore("settings").put(settings, meter);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("設定を保存できませんでした。"));
  });
}

export async function savePhoto(meter, photo, expectedRevision) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("records", "readwrite");
    const store = tx.objectStore("records");
    const request = store.get("current");
    let next;
    let failure;
    request.onsuccess = () => {
      const current = request.result || null;
      if ((current?.revision || null) !== expectedRevision) {
        failure = new Error("別の画面で記録が変更されました。撮り直してください。");
        tx.abort();
        return;
      }
      if (current && current.date !== photo.date) {
        failure = new Error("別の日付の写真が残っています。上書きしません。");
        tx.abort();
        return;
      }
      // 確定時ではなくシャッター時の日付を使う。
      next = {
        date: current?.date || photo.date,
        revision: crypto.randomUUID(),
        photos: { ...current?.photos, [meter]: photo }
      };
      store.put(next, "current");
    };
    tx.oncomplete = () => resolve(next);
    tx.onabort = () => reject(failure || tx.error || new Error("写真を保存できませんでした。"));
  });
}

export async function discardRecord(expectedRevision) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("records", "readwrite");
    const store = tx.objectStore("records");
    const request = store.get("current");
    let failure;
    request.onsuccess = () => {
      if ((request.result?.revision || null) !== expectedRevision) {
        failure = new Error("記録が変更されました。内容を確認してから破棄してください。");
        tx.abort();
        return;
      }
      store.delete("current");
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(failure || tx.error || new Error("写真を破棄できませんでした。"));
  });
}
