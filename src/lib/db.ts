/**
 * 浏览器本地 IndexedDB 高速缓存层（LiteratureCacheDB v1）。
 */

export type ReadingStatus = 'unread' | 'reading' | 'archived';
export type ModelTier = 'fast' | 'deep';
export type LlmProviderType = 'gcp' | 'aistudio' | 'agnes';
export type ThinkingLevelType = 'auto' | 'minimal' | 'low' | 'medium' | 'high';
export type DocCategory = 'chinese_book' | 'english_book' | 'academic_paper';
export type ReaderLayoutMode = 'source' | 'split' | 'translation';

export interface TocItem {
  level: number;
  title: string;
  page: number;
}

export interface ClipItem {
  id: string;
  pageNumber: number;
  text: string;
  sourceText?: string;
  note?: string;
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface CachedPaperRecord {
  id: string;
  fingerprint: string;
  title: string;
  filename: string;
  docCategory?: DocCategory;
  authors: string[];
  abstract: string;
  sourceUrl: string;
  tags: string[];
  readingStatus: ReadingStatus;
  totalPages: number;
  lastReadPage: number;
  lastReadTime: number;
  toc: TocItem[];
  glossary: Record<string, string>;
  translatedPageCount: number;
  clipCount: number;
  createdAt: number;
  updatedAt: number;
  translations: Record<number, string>;
  ocrPages: Record<number, string>;
  clips: ClipItem[];
  lastSyncedAt?: number;
}

interface PdfFileEntry {
  id: string;
  fingerprint?: string;
  data: ArrayBuffer;
}

export function activeClips(clips?: ClipItem[]): ClipItem[] {
  return (clips || []).filter(c => !c.deletedAt);
}

const DB_NAME = 'LiteratureCacheDB';
const PAPERS_STORE = 'papers';
const PDF_STORE = 'pdfFiles';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function getDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('本地缓存库正被其他标签页升级占用，请刷新重试'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PAPERS_STORE)) {
        db.createObjectStore(PAPERS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(PDF_STORE)) {
        db.createObjectStore(PDF_STORE, { keyPath: 'id' });
      }
    };
  });
  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务已中止'));
  });
}

export async function getCachedPaper(id: string): Promise<CachedPaperRecord | undefined> {
  const db = await getDB();
  return requestToPromise<CachedPaperRecord | undefined>(
    db.transaction(PAPERS_STORE, 'readonly').objectStore(PAPERS_STORE).get(id)
  );
}

export async function getAllCachedPapers(): Promise<CachedPaperRecord[]> {
  const db = await getDB();
  const list = await requestToPromise<CachedPaperRecord[]>(
    db.transaction(PAPERS_STORE, 'readonly').objectStore(PAPERS_STORE).getAll()
  );
  return list.sort(
    (a, b) => Math.max(b.lastReadTime, b.updatedAt) - Math.max(a.lastReadTime, a.updatedAt)
  );
}

export async function saveCachedPaper(record: CachedPaperRecord): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(PAPERS_STORE, 'readwrite');
  tx.objectStore(PAPERS_STORE).put(record);
  await transactionDone(tx);
}

export async function updateCachedPaper(
  id: string,
  updater: (current: CachedPaperRecord) => CachedPaperRecord
): Promise<CachedPaperRecord | undefined> {
  const db = await getDB();
  const tx = db.transaction(PAPERS_STORE, 'readwrite');
  const store = tx.objectStore(PAPERS_STORE);
  let next: CachedPaperRecord | undefined;
  const req = store.get(id);
  req.onsuccess = () => {
    const cur = req.result as CachedPaperRecord | undefined;
    if (!cur) return;
    next = updater(cur);
    store.put(next);
  };
  await transactionDone(tx);
  return next;
}

export async function saveCachedPdf(
  id: string,
  data: ArrayBuffer,
  fingerprint?: string
): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(PDF_STORE, 'readwrite');
  tx.objectStore(PDF_STORE).put({ id, fingerprint, data } satisfies PdfFileEntry);
  await transactionDone(tx);
}

export async function getCachedPdf(id: string): Promise<ArrayBuffer | undefined> {
  const db = await getDB();
  const entry = await requestToPromise<PdfFileEntry | undefined>(
    db.transaction(PDF_STORE, 'readonly').objectStore(PDF_STORE).get(id)
  );
  return entry?.data;
}

export async function deleteCachedPaper(id: string): Promise<void> {
  const db = await getDB();
  const tx = db.transaction([PAPERS_STORE, PDF_STORE], 'readwrite');
  tx.objectStore(PAPERS_STORE).delete(id);
  tx.objectStore(PDF_STORE).delete(id);
  await transactionDone(tx);
}
