import express from 'express';
import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import { ARCHIVES_DIR } from '../config/constants.js';
import { getArchiveManifest, buildArchiveAlbumItems, isAllowedArchiveUrl, getArchiveJobStatus, inspectArchive, getArchiveKey, readManifest, downloadArchiveEntry, downloadFullArchive } from '../services/archiveService.js';
import { logError } from '../utils/logger.js';
import { sanitizeLogUrl } from '../utils/hostPolicy.js';
import { parseRequestAuth, resolveRequestSettings } from '../utils/settingsValidation.js';
import { getSettings } from '../services/storageService.js';
import { isSafeExternalUrlResolved, fetchSafe } from '../utils/network.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { touchCacheFile } from '../services/imageCacheService.js';

const router = express.Router();
// Download and extraction routes are expensive and get the normal budget. Status
// polling runs every ~300 ms while a job is alive, so it needs its own, larger
// bucket: sharing the 120/min one throttled the progress indicator after ~36 s
// and turned a running download into a stalled-looking dialog.
const archiveLimiter = createRateLimiter({ windowMs: 60000, max: 120 });
const statusLimiter = createRateLimiter({ windowMs: 60000, max: 600 });

function getRequestSettings(req) {
  return parseRequestAuth(req);
}


function isArchiveNetworkError(err) {
  if (!err) return false;
  const names = [err.name, err.cause?.name].filter(Boolean).join(' ').toLowerCase();
  const codes = [err.code, err.cause?.code].filter(Boolean).join(' ').toLowerCase();
  if (names.includes('abort') || names.includes('timeout')) return true;
  if (['econnreset','etimedout','enotfound','econnrefused','ehostunreach','enetunreach','epipe','und_err_'].some(c => codes.includes(c))) return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('fetch failed') || msg.includes('network') || msg.includes('не удалось связаться');
}

// GET /api/archive/inspect?url=<zip-url> - inspect zip file structure, list all files, and scan for cloud links/passwords
router.get('/inspect', archiveLimiter, async (req, res) => {
  const zipUrl = req.query.url;
  if (!zipUrl) return res.json({ success: false, error: 'URL не указан' });
  if (!isAllowedArchiveUrl(zipUrl)) {
    return res.json({ success: false, error: 'Недопустимый источник архива' });
  }

  const threads = Math.max(1, Math.min(16, parseInt(req.query.threads, 10) || 4));
  const settings = getRequestSettings(req);

  try {
    const inspection = await inspectArchive(zipUrl, { threads, settings });
    res.json(inspection);
  } catch (err) {
    const isNetworkErr = isArchiveNetworkError(err);
    const siteName = zipUrl.includes('pawchive') ? 'Pawchive' : 'Kemono';
    const userMsg = isNetworkErr
      ? `Сервер архивов недоступен. Проверьте подключение или настройте прокси для ${siteName} в настройках.`
      : 'Не удалось проверить архив';
    logError('Archive', `Ошибка инспекции архива: ${err.message}`, err);
    res.json({ success: false, error: userMsg });
  }
});

// GET /api/archive/list?url=<zip-url> - download, unpack (cached) and list media inside
router.get('/list', archiveLimiter, async (req, res) => {
  const zipUrl = req.query.url;
  if (!zipUrl) return res.json({ success: false, error: 'URL не указан' });
  if (!isAllowedArchiveUrl(zipUrl)) {
    return res.json({ success: false, error: 'Недопустимый источник архива' });
  }

  const threads = Math.max(1, Math.min(16, parseInt(req.query.threads, 10) || 4));
  const settings = getRequestSettings(req);

  try {
    const manifest = await getArchiveManifest(zipUrl, { threads, settings });
    const site = req.query.site || (zipUrl.includes('kemono') ? 'kemono' : 'pawchive');
    const albumItems = buildArchiveAlbumItems(manifest, site);
    res.json({ success: true, albumItems, albumCount: albumItems.length });
  } catch (err) {
    const isNetworkErr = isArchiveNetworkError(err);
    const siteName = zipUrl.includes('pawchive') ? 'Pawchive' : 'Kemono';
    const userMsg = isNetworkErr
      ? `Сервер архивов недоступен. Проверьте подключение или настройте прокси для ${siteName} в настройках.`
      : 'Не удалось распаковать архив';
    logError('Archive', `Ошибка обработки архива: ${err.message}`, err);
    res.json({ success: false, error: userMsg });
  }
});

// GET /api/archive/status?url=<zip-url> - download/extract progress for the loading indicator
router.get('/status', statusLimiter, (req, res) => {
  const zipUrl = req.query.url;
  if (!zipUrl) {
    return res.status(400).json({ active: false, error: 'URL не указан' });
  }
  if (!isAllowedArchiveUrl(zipUrl)) {
    return res.status(400).json({ active: false, error: 'Недопустимый источник архива' });
  }
  const status = getArchiveJobStatus(zipUrl);
  if (!status) {
    const key = getArchiveKey(zipUrl);
    const hasManifest = Boolean(readManifest(key));
    const hasInspect = fs.existsSync(path.join(ARCHIVES_DIR, `${key}.inspect.json`));
    if (hasManifest || hasInspect) {
      return res.json({ active: false, completed: true, cached: true, percent: 100 });
    }
    return res.json({ active: false });
  }

  const percent = status.percent !== undefined
    ? status.percent
    : (status.total > 0 ? Math.min(100, Math.round((status.received / status.total) * 100)) : 0);

  res.json({
    active: status.phase !== 'completed',
    completed: status.phase === 'completed',
    phase: status.phase,
    received: status.received || 0,
    total: status.total || 0,
    percent,
    threads: status.threads || 1,
    extractedFiles: status.extractedFiles || 0,
    scannedFiles: status.scannedFiles || 0,
    totalFiles: status.totalFiles || 0,
    currentFile: status.currentFile || ''
  });
});

// GET /api/archive/file?key=<md5>&n=<idx> - serve one extracted file from cache
router.get('/file', archiveLimiter, async (req, res) => {
  const key = String(req.query.key || '');
  const n = parseInt(req.query.n, 10);

  if (!/^[a-f0-9]{32}$/.test(key) || !Number.isInteger(n) || n < 1 || n > 9999) {
    return res.status(400).send('Неверные параметры');
  }

  try {
    const manifestPath = path.join(ARCHIVES_DIR, `${key}.manifest.json`);
    const raw = await fs.promises.readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);
    const item = Array.isArray(manifest?.items) ? manifest.items.find(it => it.n === n) : null;
    if (!item) return res.status(404).send('Файл не найден в манифесте');

    // Key and extension come from the manifest entry, never from user input
    const filePath = path.join(ARCHIVES_DIR, `${key}_${item.n}.${item.ext}`);
    touchCacheFile(filePath);
    touchCacheFile(manifestPath);
    res.setHeader('Cache-Control', 'private, max-age=604800');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    const isDownload = req.query.download === '1' || req.query.download === 'true';
    if (isDownload) {
      const downloadName = item.name || `file_${item.n}.${item.ext}`;
      return res.download(filePath, downloadName);
    }
    res.sendFile(filePath, { acceptRanges: true });
  } catch (err) {
    res.status(404).send('Архив не найден в кэше');
  }
});

// GET /api/archive/download-file?url=<zip-url>&name=<entry-name>&threads=<threads> - download an individual file from archive
router.get('/download-file', archiveLimiter, async (req, res) => {
  const zipUrl = String(req.query.url || '');
  const targetName = String(req.query.name || req.query.path || req.query.file || '');
  const threads = Math.max(1, Math.min(16, parseInt(req.query.threads, 10) || 4));

  if (!zipUrl) return res.status(400).send('URL не указан');
  if (!isAllowedArchiveUrl(zipUrl)) {
    return res.status(403).send('Недопустимый источник архива');
  }
  if (!targetName) return res.status(400).send('Имя файла не указано');

  const settings = getRequestSettings(req);

  try {
    await downloadArchiveEntry(zipUrl, targetName, res, { threads, settings });
  } catch (err) {
    logError('Archive', `Ошибка скачивания файла ${targetName} из архива`, err);
    if (!res.headersSent) {
      res.status(500).send('Не удалось скачать файл из архива');
    }
  }
});

// GET /api/archive/download-archive?url=<zip-url>&name=<entry-name>&threads=<threads> - download full archive with multi-threaded acceleration
router.get('/download-archive', archiveLimiter, async (req, res) => {
  const zipUrl = String(req.query.url || '');
  const threads = Math.max(1, Math.min(16, parseInt(req.query.threads, 10) || 4));
  const name = String(req.query.name || '');
  const settings = getRequestSettings(req);

  if (!zipUrl) return res.status(400).send('URL не указан');
  if (!isAllowedArchiveUrl(zipUrl)) {
    return res.status(403).send('Недопустимый источник архива');
  }

  try {
    await downloadFullArchive(zipUrl, res, { threads, name, settings });
  } catch (err) {
    logError('Archive', `Ошибка скачивания архива ${sanitizeLogUrl(zipUrl)}`, err);
    if (!res.headersSent) {
      res.status(500).send('Не удалось скачать архив');
    }
  }
});

// Formats already compressed on the wire: running synchronous zlib DEFLATE over
// JPEGs/PNGs/MP4s burns 100% CPU on the main thread for ~0% size reduction.
const PRECOMPRESSED_BUNDLE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif',
  'mp4', 'webm', 'mov', 'm4v', 'mkv',
  'mp3', 'aac', 'ogg', 'opus', 'm4a',
  'zip', 'rar', '7z', 'gz'
]);

// POST /api/archive/bundle - bundle multiple image/media URLs into a single zip archive
router.post('/bundle', archiveLimiter, async (req, res) => {
  const { title, items, site } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, error: 'Список файлов пуст' });
  }

  // Cap items to prevent resource exhaustion (max 120 items per bundle)
  const bundleItems = items.slice(0, 120);

  // Validate title to prevent header injection
  let rawTitle = typeof title === 'string' ? title.replace(/[^a-zA-Z0-9_\-\. ]/g, '_').trim() : '';
  if (!rawTitle) rawTitle = `bundle_${Date.now()}`;
  const zipFilename = rawTitle.endsWith('.zip') ? rawTitle : `${rawTitle}.zip`;

  const settings = resolveRequestSettings(getSettings(), parseRequestAuth(req));

  try {
    const zip = new AdmZip();
    let addedCount = 0;
    const CONCURRENCY = 4;
    let totalBundleBytes = 0;
    const MAX_BUNDLE_BYTES = 500 * 1024 * 1024;
    const results = new Array(bundleItems.length);

    let nextIdx = 0;
    const worker = async () => {
      while (nextIdx < bundleItems.length) {
        const i = nextIdx++;
        const item = bundleItems[i];
        const url = item?.url;
        if (typeof url !== 'string' || !url) continue;

        // SSRF validation: ensure URL is safe and resolved hostname is valid
        const isSafe = await isSafeExternalUrlResolved(url);
        if (!isSafe) {
          logError('ArchiveBundle', `Отклонен небезопасный URL: ${sanitizeLogUrl(url)}`);
          continue;
        }

        try {
          const resp = await fetchSafe(url, {
            timeout: 20000,
            settings,
            site: item.site || site || undefined
          });

          if (resp && resp.ok) {
            const arrayBuf = await resp.arrayBuffer();
            const buffer = Buffer.from(arrayBuf);
            if (buffer.length > 0 && buffer.length <= 50 * 1024 * 1024) {
              if (totalBundleBytes + buffer.length <= MAX_BUNDLE_BYTES) {
                totalBundleBytes += buffer.length;
                let filename = typeof item.filename === 'string' ? item.filename.replace(/[^a-zA-Z0-9_\-\. ]/g, '_').trim() : '';
                if (!filename) {
                  const ext = url.split('.').pop().split('?')[0].slice(0, 5) || 'jpg';
                  filename = `${String(i + 1).padStart(3, '0')}.${ext}`;
                }
                results[i] = { filename, buffer };
              } else {
                logError('ArchiveBundle', `Пропущен файл ${i + 1}: превышен общий лимит размера архива (500 МБ)`);
              }
            }
          }
        } catch (fetchErr) {
          logError('ArchiveBundle', `Не удалось загрузить файл ${i + 1}: ${fetchErr.message}`);
        }
      }
    };

    const workers = [];
    const workerCount = Math.min(CONCURRENCY, bundleItems.length);
    for (let w = 0; w < workerCount; w++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    for (let i = 0; i < results.length; i++) {
      const resItem = results[i];
      if (resItem) {
        zip.addFile(resItem.filename, resItem.buffer);
        const ext = resItem.filename.split('.').pop()?.toLowerCase() || '';
        if (PRECOMPRESSED_BUNDLE_EXTS.has(ext)) {
          const entry = zip.getEntry(resItem.filename);
          if (entry && entry.header) {
            entry.header.method = 0; // STORED (zero CPU recompression)
          }
        }
        addedCount++;
      }
    }

    if (addedCount === 0) {
      return res.status(502).json({ success: false, error: 'Не удалось загрузить ни одного файла для архива' });
    }

    const zipBuffer = zip.toBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipFilename}"`);
    res.setHeader('Content-Length', zipBuffer.length);
    res.setHeader('Cache-Control', 'no-cache');
    return res.end(zipBuffer);
  } catch (err) {
    logError('ArchiveBundle', `Ошибка сборки архива: ${err.message}`, err);
    return res.status(500).json({ success: false, error: 'Ошибка сборки ZIP-архива' });
  }
});

export default router;
