import {
  CURRENT_SETTINGS_VERSION,
  DEFAULT_SETTINGS,
  DEPRECATED_GEMINI_MODELS,
  SETTINGS_STORAGE_KEY,
} from './constants';
import type {
  BrokerAudit,
  ExtensionSettings,
  FrozenHtmlBlobRecord,
  FrozenPdfBlobRecord,
  QueueItem,
} from './types';

const DB_NAME = 'dsar_policy_auditor_db';
const DB_VERSION = 2;

const STORE_AUDITS = 'audits';
const STORE_FROZEN_HTML = 'frozen_html';
const STORE_FROZEN_PDF = 'frozen_pdf';
const STORE_QUEUE = 'queue';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_AUDITS)) {
        const auditStore = db.createObjectStore(STORE_AUDITS, { keyPath: 'id' });
        auditStore.createIndex('primaryDomain', 'primaryDomain', { unique: false });
        auditStore.createIndex('updatedAtUtc', 'updatedAtUtc', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FROZEN_HTML)) {
        const htmlStore = db.createObjectStore(STORE_FROZEN_HTML, { keyPath: 'pageId' });
        htmlStore.createIndex('auditId', 'auditId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FROZEN_PDF)) {
        const pdfStore = db.createObjectStore(STORE_FROZEN_PDF, { keyPath: 'pdfId' });
        pdfStore.createIndex('auditId', 'auditId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        const queueStore = db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
        queueStore.createIndex('status', 'status', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB.'));
  });
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

// ---------- Audits ----------

export async function saveAudit(audit: BrokerAudit): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_AUDITS, 'readwrite');
  tx.objectStore(STORE_AUDITS).put(audit);
  await txDone(tx);
  db.close();
}

export async function getAuditById(id: string): Promise<BrokerAudit | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_AUDITS, 'readonly');
  const result = await txRequest<BrokerAudit | undefined>(tx.objectStore(STORE_AUDITS).get(id));
  db.close();
  return result;
}

export async function getLatestAuditByDomain(primaryDomain: string): Promise<BrokerAudit | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_AUDITS, 'readonly');
  const index = tx.objectStore(STORE_AUDITS).index('primaryDomain');
  const matches = await txRequest<BrokerAudit[]>(index.getAll(primaryDomain));
  db.close();
  if (!matches.length) return undefined;
  matches.sort((a, b) => b.updatedAtUtc.localeCompare(a.updatedAtUtc));
  return matches[0];
}

export async function listAudits(): Promise<BrokerAudit[]> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_AUDITS, 'readonly');
  const audits = await txRequest<BrokerAudit[]>(tx.objectStore(STORE_AUDITS).getAll());
  db.close();
  audits.sort((a, b) => b.updatedAtUtc.localeCompare(a.updatedAtUtc));
  return audits;
}

export async function deleteAudit(auditId: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction([STORE_AUDITS, STORE_FROZEN_HTML, STORE_FROZEN_PDF], 'readwrite');
  tx.objectStore(STORE_AUDITS).delete(auditId);

  const htmlStore = tx.objectStore(STORE_FROZEN_HTML);
  const htmlKeys = await txRequest<IDBValidKey[]>(htmlStore.index('auditId').getAllKeys(auditId));
  for (const key of htmlKeys) {
    htmlStore.delete(key);
  }

  const pdfStore = tx.objectStore(STORE_FROZEN_PDF);
  const pdfKeys = await txRequest<IDBValidKey[]>(pdfStore.index('auditId').getAllKeys(auditId));
  for (const key of pdfKeys) {
    pdfStore.delete(key);
  }

  await txDone(tx);
  db.close();
}

// ---------- Frozen HTML Proofs ----------

export async function saveFrozenHtml(record: FrozenHtmlBlobRecord): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_FROZEN_HTML, 'readwrite');
  tx.objectStore(STORE_FROZEN_HTML).put(record);
  await txDone(tx);
  db.close();
}

export async function getFrozenHtml(pageId: string): Promise<FrozenHtmlBlobRecord | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_FROZEN_HTML, 'readonly');
  const record = await txRequest<FrozenHtmlBlobRecord | undefined>(
    tx.objectStore(STORE_FROZEN_HTML).get(pageId),
  );
  db.close();
  return record;
}

export async function deleteFrozenHtml(pageId: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_FROZEN_HTML, 'readwrite');
  tx.objectStore(STORE_FROZEN_HTML).delete(pageId);
  await txDone(tx);
  db.close();
}

// ---------- Frozen PDF Proofs ----------

export async function saveFrozenPdf(record: FrozenPdfBlobRecord): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_FROZEN_PDF, 'readwrite');
  tx.objectStore(STORE_FROZEN_PDF).put(record);
  await txDone(tx);
  db.close();
}

export async function getFrozenPdf(pdfId: string): Promise<FrozenPdfBlobRecord | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_FROZEN_PDF, 'readonly');
  const record = await txRequest<FrozenPdfBlobRecord | undefined>(
    tx.objectStore(STORE_FROZEN_PDF).get(pdfId),
  );
  db.close();
  return record;
}

export async function deleteQueueItem(queueItemId: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUEUE, 'readwrite');
  tx.objectStore(STORE_QUEUE).delete(queueItemId);
  await txDone(tx);
  db.close();
}

// ---------- Queue ----------

export async function saveQueueItems(items: QueueItem[]): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUEUE, 'readwrite');
  const store = tx.objectStore(STORE_QUEUE);
  for (const item of items) {
    store.put(item);
  }
  await txDone(tx);
  db.close();
}

export async function saveQueueItem(item: QueueItem): Promise<void> {
  return saveQueueItems([item]);
}

export async function listQueueItems(): Promise<QueueItem[]> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUEUE, 'readonly');
  const items = await txRequest<QueueItem[]>(tx.objectStore(STORE_QUEUE).getAll());
  db.close();
  items.sort((a, b) => a.addedAtUtc.localeCompare(b.addedAtUtc));
  return items;
}

export async function clearQueueItems(): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_QUEUE, 'readwrite');
  tx.objectStore(STORE_QUEUE).clear();
  await txDone(tx);
  db.close();
}

// ---------- Settings ----------

export async function loadSettings(): Promise<ExtensionSettings> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const result = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
    const saved = (result[SETTINGS_STORAGE_KEY] || {}) as Partial<ExtensionSettings>;
    const merged: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      ...saved,
    };
    let dirty = false;

    const migratedModel = DEPRECATED_GEMINI_MODELS[merged.geminiModel];
    if (migratedModel) {
      merged.geminiModel = migratedModel;
      dirty = true;
    }

    // One-time migration to settingsVersion 2: bump old default maxPagesPerBroker (4) to 12 for Depth-1 + Depth-2 BFS
    if ((saved.settingsVersion ?? 1) < CURRENT_SETTINGS_VERSION) {
      if (merged.maxPagesPerBroker === 4) {
        merged.maxPagesPerBroker = 12;
      }
      merged.settingsVersion = CURRENT_SETTINGS_VERSION;
      dirty = true;
    }

    if (merged.localServerUrl === 'http://127.0.0.1:8765') {
      merged.localServerUrl = 'http://127.0.0.1:8787';
      dirty = true;
    }

    if (dirty) {
      await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: merged });
    }
    return merged;
  }
  return { ...DEFAULT_SETTINGS };
}

export async function saveSettings(partial: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const next = { ...current, ...partial };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  }
  return next;
}
