import { Capacitor, registerPlugin } from '@capacitor/core';

export const native = Capacitor.isNativePlatform();
export const deviceStorage = registerPlugin('CalenderStorage');
const deviceAppearance = registerPlugin('CalenderAppearance');

export async function setSystemBarMode(mode) {
  if (!native) return;
  try { await deviceAppearance.setMode({ mode }); } catch {}
}

export async function setNativeAppearance({ mode, background } = {}) {
  if (!native) return;
  try {
    if (typeof deviceAppearance.setAppearance === 'function') {
      await deviceAppearance.setAppearance({ mode, background });
    } else {
      await deviceAppearance.setMode({ mode });
    }
  } catch {}
}

// Browser preview uses IndexedDB transactions. Android always uses native SQLite.
export function createStorage() {
  if (native) return deviceStorage;
  let database;
  const open = () => database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('calender-mobile', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('无法打开本地数据库，请检查浏览器存储权限。'));
  });
  return {
    async read() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction('state').objectStore('state').get('snapshot');
        request.onsuccess = () => resolve(request.result ?? { data: null, revision: 0 });
        request.onerror = () => reject(new Error('无法读取本地数据，原数据已保留。'));
      });
    },
    async commit({ data, expectedRevision }) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction('state', 'readwrite');
        const store = transaction.objectStore('state');
        const request = store.get('snapshot');
        let conflict = false;
        request.onsuccess = () => {
          if ((request.result?.revision ?? 0) !== expectedRevision) {
            conflict = true;
            transaction.abort();
          } else store.put({ data, revision: expectedRevision + 1 }, 'snapshot');
        };
        transaction.oncomplete = () => resolve({ revision: expectedRevision + 1 });
        transaction.onabort = transaction.onerror = () => reject(new Error(conflict
          ? '数据已被另一个窗口修改，请重新打开应用后重试。'
          : '保存失败，可能是存储空间不足。原数据已保留。'));
      });
    },
  };
}

export async function saveBackup(backup, requestedName) {
  const name = requestedName || `Calender-${new Date().toISOString().slice(0, 10)}.json`;
  const data = JSON.stringify(backup);
  if (native) return deviceStorage.exportBackup({ name, data });
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { saved: true };
}
