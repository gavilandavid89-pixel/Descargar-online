'use strict';

/*
 * Local metadata cache for MediaGrab Pro.
 * IndexedDB stores display metadata only: never provider URLs, signed URLs,
 * format IDs, download tokens, permission tokens, cookies or audio resources.
 */
(() => {
  const DB_NAME = 'mediagrab-local-cache';
  const DB_VERSION = 1;
  const STORE = 'videos';
  const MAX_ENTRIES = 120;
  const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

  function normalizeUrl(value) {
    try {
      const url = new URL(String(value || '').trim());
      url.hash = '';
      for (const key of [...url.searchParams.keys()]) {
        if (!['v', 'list', 'id', 'video_id'].includes(key.toLowerCase())) url.searchParams.delete(key);
      }
      url.searchParams.sort();
      return url.origin.toLowerCase() + url.pathname.replace(/\/$/, '') + (url.search ? url.search : '');
    } catch {
      return '';
    }
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('IndexedDB no disponible'));
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'key' });
          store.createIndex('savedAt', 'savedAt');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('No se pudo abrir IndexedDB'));
    });
  }

  function safeFormat(format) {
    const allowed = [
      'quality', 'resolution', 'formatNote', 'width', 'height', 'fps', 'ext',
      'vcodec', 'acodec', 'hasAudio', 'canCombineAudio', 'filesize',
      'filesizeApprox', 'filesizeExact', 'bitrateKbps', 'videoBitrateKbps',
      'rateBps', 'rateApproximate', 'totalBitrateKbps', 'sourceLabel', 'qualityUnverified', 'metadataVerified'
    ];
    const result = {};
    for (const key of allowed) {
      const value = format?.[key];
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) result[key] = value;
    }
    // Deliberately blank: a cached format is informational, not a valid download permission.
    result.formatId = '';
    result.directDownload = false;
    result.permissionExpiresAt = null;
    result.providerUrlExpiresAt = null;
    return result;
  }

  function safeDownloadOptions(options) {
    const result = {};
    for (const key of ['standard', 'hd', 'twoK']) {
      const format = options?.[key];
      if (!format || !Number.isFinite(Number(format.height)) || Number(format.height) <= 0) continue;
      result[key] = safeFormat(format);
    }
    return result;
  }

  function safeThumbnail(value) {
    try {
      const url = new URL(String(value || ''));
      if (url.protocol !== 'https:') return '';
      // Drop query/hash parameters: image CDNs sometimes append temporary signatures.
      url.search = '';
      url.hash = '';
      return url.toString().slice(0, 2000);
    } catch {
      return '';
    }
  }

  function safeRecord(url, data) {
    const key = normalizeUrl(url);
    if (!key || !data || typeof data !== 'object') return null;
    return {
      key,
      savedAt: Date.now(),
      title: String(data.title || 'Vídeo guardado').slice(0, 500),
      uploader: String(data.uploader || '').slice(0, 250),
      duration: Number.isFinite(Number(data.duration)) ? Number(data.duration) : null,
      views: Number.isFinite(Number(data.views)) ? Number(data.views) : null,
      likes: Number.isFinite(Number(data.likes)) ? Number(data.likes) : null,
      thumbnail: safeThumbnail(data.thumbnail),
      platform: String(data.platform || '').slice(0, 40),
      mediaType: data.mediaType === 'image' ? 'image' : 'video',
      formats: Array.isArray(data.formats) ? data.formats.slice(0, 80).map(safeFormat) : [],
      downloadOptions: safeDownloadOptions(data.downloadOptions),
      metadataVerificationIncomplete: Boolean(data.metadataVerificationIncomplete)
    };
  }

  async function prune(db) {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const request = store.getAll();
    request.onsuccess = () => {
      const now = Date.now();
      const records = (request.result || []).sort((a, b) => b.savedAt - a.savedAt);
      records.forEach((record, index) => {
        if (now - Number(record.savedAt || 0) > MAX_AGE_MS || index >= MAX_ENTRIES) store.delete(record.key);
      });
    };
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('No se pudo limpiar la caché'));
    });
  }

  async function save(url, data) {
    if (data?.cacheMode || data?.infoOnly || data?.metadataVerificationPending) return false;
    const record = safeRecord(url, data);
    if (!record) return false;
    let db;
    try {
      db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const previous = store.get(record.key);
        previous.onsuccess = () => {
          const oldRecord = previous.result;
          // A metadata-only/error response must not erase a previously useful format summary.
          if (record.mediaType === oldRecord?.mediaType &&
              record.formats.length === 0 && Array.isArray(oldRecord.formats) && oldRecord.formats.length) {
            record.formats = oldRecord.formats;
          }
          if (record.mediaType === oldRecord?.mediaType &&
              !Object.keys(record.downloadOptions || {}).length &&
              Object.keys(oldRecord.downloadOptions || {}).length) {
            record.downloadOptions = oldRecord.downloadOptions;
          }
          store.put(record);
        };
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('No se pudo guardar la caché'));
      });
      await prune(db);
      return true;
    } catch (error) {
      console.warn('[local-cache] No se pudo guardar:', error?.message || error);
      return false;
    } finally {
      db?.close();
    }
  }

  async function get(url) {
    const key = normalizeUrl(url);
    if (!key) return null;
    let db;
    try {
      db = await openDb();
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const request = tx.objectStore(STORE).get(key);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
      if (!record) return null;
      if (Date.now() - Number(record.savedAt || 0) > MAX_AGE_MS) {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(key);
        return null;
      }
      return {
        title: record.title,
        uploader: record.uploader,
        duration: record.duration,
        views: record.views,
        likes: record.likes,
        thumbnail: record.thumbnail,
        platform: record.platform,
        mediaType: record.mediaType,
        formats: record.formats,
        downloadOptions: record.downloadOptions || {},
        metadataVerificationIncomplete: Boolean(record.metadataVerificationIncomplete),
        audioFormats: [],
        cacheMode: true,
        cacheSavedAt: record.savedAt,
        notice: 'Mostrando datos guardados en este navegador. Para descargar, vuelve a conectar con el servicio y actualiza los enlaces.'
      };
    } catch (error) {
      console.warn('[local-cache] No se pudo leer:', error?.message || error);
      return null;
    } finally {
      db?.close();
    }
  }

  window.MediaGrabLocalCache = Object.freeze({ get, save, normalizeUrl });
})();
