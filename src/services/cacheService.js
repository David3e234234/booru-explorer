import fs from 'fs';
import path from 'path';
import { THUMBS_DIR, VIDEOS_DIR, ARCHIVES_DIR } from '../config/constants.js';
import { logInfo, logError } from '../utils/logger.js';

export class MemoryCache {
  constructor(maxItems = 300, defaultTtlMs = 6 * 60 * 1000) {
    this.cache = new Map();
    this.inflight = new Map();
    this.maxItems = maxItems;
    this.defaultTtlMs = defaultTtlMs;
  }

  get(key) {
    const meta = this.getWithMeta(key);
    if (!meta || meta.stale) return null;
    return meta.value;
  }

  /**
   * Returns `{ value, stale }` when within the hard SWR window, or `null` on miss/expiry.
   * Fresh window is `[0, ttlMs]`; stale-while-revalidate grace window is `(ttlMs, ttlMs * 2]`.
   */
  getWithMeta(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    const now = Date.now();
    const soft = entry.softExpiresAt ?? entry.expiresAt;
    const hard = entry.hardExpiresAt ?? soft;
    if (now > hard) {
      this.cache.delete(key);
      return null;
    }
    // LRU shift
    this.cache.delete(key);
    this.cache.set(key, entry);
    return {
      value: entry.value,
      stale: now > soft
    };
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxItems) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    const now = Date.now();
    const safeTtl = Math.max(0, Number(ttlMs) || 0);
    this.cache.set(key, {
      value,
      expiresAt: now + safeTtl,
      softExpiresAt: now + safeTtl,
      hardExpiresAt: now + safeTtl * 2
    });
  }

  /**
   * Single-flight coalescing: concurrent callers with the same key share one Promise.
   */
  dedupe(key, factoryFn) {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = Promise.resolve()
      .then(() => factoryFn())
      .finally(() => {
        if (this.inflight.get(key) === promise) {
          this.inflight.delete(key);
        }
      });
    this.inflight.set(key, promise);
    return promise;
  }

  delete(key) {
    this.cache.delete(key);
  }

  clear() {
    this.cache.clear();
  }

  size() {
    const now = Date.now();
    for (const [k, v] of this.cache.entries()) {
      const soft = v.softExpiresAt ?? v.expiresAt;
      if (now > soft) this.cache.delete(k);
    }
    return this.cache.size;
  }
}

export const apiPostsCache = new MemoryCache(400, 6 * 60 * 1000); // posts cached for 6 minutes
export const tagAutocompleteCache = new MemoryCache(600, 30 * 60 * 1000); // tags cached for 30 minutes

export async function getDirectoryStats(dirPath) {
  let totalBytes = 0;
  const fileList = [];
  try {
    const files = await fs.promises.readdir(dirPath).catch(() => []);
    const concurrency = 100;
    for (let offset = 0; offset < files.length; offset += concurrency) {
      const batch = files.slice(offset, offset + concurrency);
      const stats = await Promise.all(batch.map(async (file) => {
        const fullPath = path.join(dirPath, file);
        try {
          const itemStats = await fs.promises.stat(fullPath);
          return { path: fullPath, size: itemStats.size, mtime: itemStats.mtimeMs };
        } catch {
          return null;
        }
      }));
      for (const item of stats) {
        if (!item || !item.size) continue;
        totalBytes += item.size;
        fileList.push(item);
      }
    }
  } catch {}
  return { totalBytes, fileList };
}

import { getStoredServerCacheLimitMb } from './storageService.js';

const STALE_TEMP_AGE_MS = 30 * 60 * 1000;
const DISABLED_ARCHIVE_GRACE_MS = 60 * 1000;
const WRITE_CLEANUP_DEBOUNCE_MS = 300;
const PERIODIC_CACHE_CHECK_MS = 5 * 60 * 1000;
const IDLE_TEMP_SWEEP_MS = 30 * 60 * 1000;
const ARCHIVE_ENTRY_PATTERN = /^([a-f0-9]{32})_\d+\./;

let trackedBytes = null;
let writesSinceScanBytes = 0;
let lastDiskScanAt = 0;
let cleaningPromise = null;
let recheckPending = false;
let debounceTimer = null;

function parseEnvCacheLimitMb() {
  const raw = process.env.BOORU_MAX_CACHE_MB;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(parsed) || parsed < -1 || parsed > 102400) return null;
  return parsed;
}

export function getServerCachePolicy() {
  const envMb = parseEnvCacheLimitMb();
  const lockedByEnv = envMb !== null;
  const maxMb = lockedByEnv ? envMb : getStoredServerCacheLimitMb();
  const disabled = maxMb < 0;
  const unlimited = maxMb === 0;
  const maxBytes = disabled ? 0 : (unlimited ? Infinity : maxMb * 1024 * 1024);
  return { maxMb, maxBytes, disabled, unlimited, lockedByEnv };
}

export function resetCacheTracker(bytes = 0) {
  trackedBytes = Math.max(0, Number(bytes) || 0);
  writesSinceScanBytes = 0;
  lastDiskScanAt = 0;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function scheduleWriteCleanup() {
  if (debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void cleanDiskCacheIfNeeded(null, { fromWriteTrigger: true });
  }, WRITE_CLEANUP_DEBOUNCE_MS);
  if (debounceTimer && typeof debounceTimer.unref === 'function') {
    debounceTimer.unref();
  }
}

export function notifyCacheWrite(bytes = 0) {
  const policy = getServerCachePolicy();
  if (policy.unlimited) return;
  const delta = Math.max(0, Number(bytes) || 0);
  writesSinceScanBytes += delta;
  if (trackedBytes !== null) {
    trackedBytes += delta;
  }

  const unknownThreshold = Math.min(2 * 1024 * 1024, Math.max(256 * 1024, Math.floor(policy.maxBytes * 0.05)));
  const periodicWriteThreshold = Math.max(16 * 1024 * 1024, Math.floor(policy.maxBytes * 0.25));
  const shouldClean = policy.disabled
    || (trackedBytes === null && writesSinceScanBytes >= unknownThreshold)
    || (trackedBytes !== null && trackedBytes > policy.maxBytes)
    || writesSinceScanBytes >= periodicWriteThreshold;

  if (shouldClean) {
    scheduleWriteCleanup();
  }
}

function isTempCacheFile(filePath) {
  return filePath.endsWith('.tmp') || filePath.endsWith('.downloading');
}

async function runDiskCacheCleanup(explicitMaxBytes = null, options = {}) {
  try {
    let disabled;
    let unlimited;
    let maxBytes;

    if (explicitMaxBytes !== null && explicitMaxBytes !== undefined) {
      const numeric = Number(explicitMaxBytes);
      disabled = !Number.isFinite(numeric) || numeric <= 0;
      unlimited = false;
      maxBytes = disabled ? 0 : numeric;
    } else {
      const policy = getServerCachePolicy();
      disabled = policy.disabled;
      unlimited = policy.unlimited;
      maxBytes = policy.maxBytes;
    }

    const now = Date.now();
    const [thumbs, videos, archives] = await Promise.all([
      getDirectoryStats(THUMBS_DIR),
      getDirectoryStats(VIDEOS_DIR),
      getDirectoryStats(ARCHIVES_DIR)
    ]);

    let totalBytes = thumbs.totalBytes + videos.totalBytes + archives.totalBytes;
    const removedPaths = new Set();

    // Remove orphaned temp files from aborted downloads or crashed FFmpeg runs.
    const allWithDir = [
      ...thumbs.fileList.map(f => ({ ...f, dir: THUMBS_DIR })),
      ...videos.fileList.map(f => ({ ...f, dir: VIDEOS_DIR })),
      ...archives.fileList.map(f => ({ ...f, dir: ARCHIVES_DIR }))
    ];

    for (const file of allWithDir) {
      if (!isTempCacheFile(file.path)) continue;
      if (options.cleanAllTemp === true || (now - file.mtime > STALE_TEMP_AGE_MS)) {
        try {
          await fs.promises.unlink(file.path);
          totalBytes -= file.size;
          removedPaths.add(file.path);
        } catch {}
      }
    }

    if (!unlimited && (disabled || totalBytes > maxBytes)) {
      const targetBytes = disabled ? 0 : Math.floor(maxBytes * 0.75);
      const label = disabled ? 'отключён (0 MB)' : `${(maxBytes / 1024 / 1024).toFixed(1)} MB`;
      logInfo('Cache', `Превышен лимит кэша (${(totalBytes / 1024 / 1024).toFixed(1)} MB / ${label}). Автоочистка LRU...`);

      const archiveSizeByPath = new Map(archives.fileList.map(f => [f.path, f.size]));
      const candidates = allWithDir.filter((file) => {
        if (removedPaths.has(file.path)) return false;
        if (isTempCacheFile(file.path)) return false;
        if (disabled && options.fromWriteTrigger && file.dir === ARCHIVES_DIR && (now - file.mtime < DISABLED_ARCHIVE_GRACE_MS)) {
          return false;
        }
        return true;
      });
      candidates.sort((a, b) => a.mtime - b.mtime);

      for (const f of candidates) {
        if (totalBytes <= targetBytes) break;
        if (removedPaths.has(f.path)) continue;
        try {
          await fs.promises.unlink(f.path);
          totalBytes -= f.size;
          removedPaths.add(f.path);
        } catch {}

        // Avoid leaving half-evicted archive manifests pointing at missing files.
        if (f.dir === ARCHIVES_DIR) {
          const match = path.basename(f.path).match(ARCHIVE_ENTRY_PATTERN);
          if (match) {
            const manifestPath = path.join(ARCHIVES_DIR, `${match[1]}.manifest.json`);
            if (!removedPaths.has(manifestPath)) {
              const manifestSize = archiveSizeByPath.get(manifestPath) || 0;
              try {
                await fs.promises.unlink(manifestPath);
                totalBytes -= manifestSize;
                removedPaths.add(manifestPath);
              } catch {}
            }
          }
        }
      }
      logInfo('Cache', `Автоочистка завершена. Новый размер кэша: ${(Math.max(0, totalBytes) / 1024 / 1024).toFixed(1)} MB`);
    }

    trackedBytes = Math.max(0, totalBytes);
    writesSinceScanBytes = 0;
    lastDiskScanAt = Date.now();
  } catch (err) {
    logError('Cache', 'Ошибка очистки дискового кэша', err);
  }
}

export async function cleanDiskCacheIfNeeded(explicitMaxBytes = null, options = {}) {
  const mustRunFresh = explicitMaxBytes !== null && explicitMaxBytes !== undefined
    || Boolean(options.force)
    || Boolean(options.cleanAllTemp);

  if (cleaningPromise) {
    if (mustRunFresh) {
      await cleaningPromise.catch(() => {});
    } else {
      recheckPending = true;
      return cleaningPromise;
    }
  }

  cleaningPromise = (async () => {
    try {
      await runDiskCacheCleanup(explicitMaxBytes, options);
      while (recheckPending) {
        recheckPending = false;
        await runDiskCacheCleanup(null, { fromWriteTrigger: true });
      }
    } finally {
      cleaningPromise = null;
    }
  })();

  return cleaningPromise;
}

// Periodic check every 5 minutes (skips filesystem walks when idle and within budget)
const cacheInterval = setInterval(() => {
  const policy = getServerCachePolicy();
  const now = Date.now();
  const isIdleWithinBudget = trackedBytes !== null
    && writesSinceScanBytes === 0
    && (policy.unlimited || (policy.disabled ? trackedBytes === 0 : trackedBytes <= policy.maxBytes))
    && lastDiskScanAt > 0
    && (now - lastDiskScanAt) < IDLE_TEMP_SWEEP_MS;
  if (isIdleWithinBudget) return;
  void cleanDiskCacheIfNeeded();
}, PERIODIC_CACHE_CHECK_MS);
if (cacheInterval && typeof cacheInterval.unref === 'function') {
  cacheInterval.unref();
}

export function stopCacheInterval() {
  clearInterval(cacheInterval);
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}
