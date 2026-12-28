import express from 'express';
import { ah } from '../utils/asyncHandler.js';
import fs from 'fs';
import { spawn } from 'child_process';
import { THUMBS_DIR, VIDEOS_DIR, ARCHIVES_DIR, SITES } from '../config/constants.js';
import { getRuntimePort } from '../utils/runtimeState.js';
import { 
  getSettings, 
  updateSettings, 
  getFavorites, 
  saveFavorites, 
  getFavoriteAuthors, 
  saveFavoriteAuthors, 
  getLikes, 
  saveLikes, 
  getDislikes, 
  saveDislikes, 
  clearDislikes, 
  sendBooruLike,
  sendBooruFavorite,
  sendBooruAuthorFollow,
  stripSecretSettings,
  syncServerCacheLimitMb
} from '../services/storageService.js';
import { 
  apiPostsCache, 
  tagAutocompleteCache, 
  getDirectoryStats,
  cleanDiskCacheIfNeeded,
  getServerCachePolicy,
  resetCacheTracker
} from '../services/cacheService.js';
import { getLocalIpAddress } from '../utils/network.js';
import { logInfo, logError } from '../utils/logger.js';
import { authMiddleware, requireAuth, requireOwner, isOwnerRequest } from '../services/userService.js';
import { testTelegramBot, performTelegramBackup } from '../services/backupService.js';
import { sanitizeStoredPost } from '../services/storedPostSchema.js';
import { sanitizeSettingsPatch, parseRequestAuth, resolveRequestSettings } from '../utils/settingsValidation.js';

const router = express.Router();

// Soft auth for all user routes: attaches req.user when a token is present, but
// lets anonymous callers through - a logged-out client keeps its data in the
// browser. Routes that must not be reachable anonymously add requireAuth below.
router.use(authMiddleware);

// GET /api/settings
router.get('/settings', (req, res) => {
  const userId = req.user?.id || null;
  const settings = { ...getSettings(userId), maxServerCacheMb: getServerCachePolicy().maxMb };
  // An anonymous caller gets the non-secret half only. A logged-out browser does
  // not need the keys - it keeps its own copy and sends them per request in the
  // x-booru-auth header - but anyone on the LAN used to be able to read every
  // API key and the Telegram bot token straight out of here.
  res.json({ success: true, settings: userId ? settings : stripSecretSettings(settings) });
});

// POST /api/settings
router.post('/settings', ah(async (req, res) => {
  const userId = req.user?.id || null;
  const isOwner = isOwnerRequest(req);
  const incoming = sanitizeSettingsPatch(req.body || {}, { anonymous: !userId });
  const cachePolicy = getServerCachePolicy();

  let requestedMaxCacheMb = null;
  if (isOwner && req.body && req.body.maxServerCacheMb !== undefined) {
    const ownerCandidate = sanitizeSettingsPatch({ maxServerCacheMb: req.body.maxServerCacheMb });
    if (ownerCandidate.maxServerCacheMb !== undefined) {
      requestedMaxCacheMb = ownerCandidate.maxServerCacheMb;
    }
  }

  // Only the owner (or admin-token operator) can change the server-wide cache limit.
  delete incoming.maxServerCacheMb;

  const updated = updateSettings(incoming, userId);
  if (isOwner && !cachePolicy.lockedByEnv && requestedMaxCacheMb !== null) {
    syncServerCacheLimitMb(requestedMaxCacheMb, userId);
    await cleanDiskCacheIfNeeded(null, { force: true });
  }
  const effectiveSettings = { ...updated, maxServerCacheMb: getServerCachePolicy().maxMb };
  res.json({ success: true, settings: userId ? effectiveSettings : stripSecretSettings(effectiveSettings) });
}));

// GET /api/favorites
router.get('/favorites', (req, res) => {
  const userId = req.user?.id || null;
  if (!userId) {
    return res.json({ success: true, favorites: [] });
  }
  const favorites = getFavorites(userId);
  res.json({ success: true, favorites });
});

// POST /api/favorites
router.post('/favorites', (req, res) => {
  const post = req.body;
  if (!post || !post.id) return res.status(400).json({ success: false, message: 'Некорректные данные' });

  const userId = req.user?.id || null;
  const favorites = getFavorites(userId);
  const existsIndex = favorites.findIndex(f => f.id === post.id);
  const clientAuth = parseRequestAuth(req);
  const settings = resolveRequestSettings(getSettings(userId), clientAuth);
  const desiredState = typeof post.desiredState === 'boolean' ? post.desiredState : null;
  let isFavorite;

  if (existsIndex >= 0 && (desiredState === false || desiredState === null)) {
    favorites.splice(existsIndex, 1);
    saveFavorites(favorites, userId);
    isFavorite = false;
  } else if (existsIndex === -1 && (desiredState === true || desiredState === null)) {
    favorites.unshift({ ...sanitizeStoredPost(post), savedAt: new Date().toISOString() });
    saveFavorites(favorites, userId);
    isFavorite = true;
  } else {
    isFavorite = existsIndex !== -1;
  }

  // Background push to the Booru API
  sendBooruFavorite(post.site || 'danbooru', post, isFavorite, settings).catch(() => {});

  return res.json({ success: true, isFavorite, count: favorites.length });
});

const MAX_SYNC_BATCH = 5000;

// POST /api/favorites/sync
router.post('/favorites/sync', (req, res) => {
  const { favorites } = req.body || {};
  if (!Array.isArray(favorites) || favorites.length > MAX_SYNC_BATCH) {
    return res.status(400).json({ success: false, message: `Ожидается массив избранного (макс. ${MAX_SYNC_BATCH})` });
  }
  const userId = req.user?.id || null;
  const current = getFavorites(userId);
  const map = new Map();
  current.forEach(f => { if (f && f.id) map.set(f.id, f); });
  favorites.forEach(f => { if (f && f.id) map.set(f.id, sanitizeStoredPost(f)); });
  const merged = Array.from(map.values());

  saveFavorites(merged, userId);
  res.json({ success: true, count: merged.length, favorites: merged });
});

// DELETE /api/favorites/:id
router.delete('/favorites/:id', (req, res) => {
  const id = req.params.id;
  const userId = req.user?.id || null;
  const favorites = getFavorites(userId);
  const target = favorites.find(f => f.id === id);
  const filtered = favorites.filter(f => f.id !== id);
  saveFavorites(filtered, userId);

  if (target) {
    const clientAuth = parseRequestAuth(req);
    const settings = { ...getSettings(userId), ...clientAuth };
    sendBooruFavorite(target.site || 'danbooru', target, false, settings).catch(() => {});
  }

  res.json({ success: true, count: filtered.length });
});

// GET /api/favorite-authors
router.get('/favorite-authors', (req, res) => {
  const userId = req.user?.id || null;
  if (!userId) {
    return res.json({ success: true, authors: [] });
  }
  const authors = getFavoriteAuthors(userId);
  res.json({ success: true, authors });
});

// POST /api/favorite-authors
router.post('/favorite-authors', (req, res) => {
  const body = req.body;
  if (!body || !body.name || !body.name.trim()) {
    return res.status(400).json({ success: false, message: 'Имя автора не указано' });
  }

  const rawName = body.name.trim();
  const cleanName = rawName.replace(/^@/, '').replace(/^pixiv:/i, '').replace(/\s+/g, '_').toLowerCase();
  const displayName = body.displayName ? body.displayName.trim() : rawName;
  const previewUrl = body.previewUrl || '';
  const site = body.site || 'danbooru';
  const service = body.service || '';
  const user = body.user ? String(body.user) : '';
  const notificationSites = Array.isArray(body.notificationSites)
    ? body.notificationSites.filter(s => typeof s === 'string' && SITES[s.toLowerCase()]).map(s => s.toLowerCase())
    : [site];

  const userId = req.user?.id || null;
  const authors = getFavoriteAuthors(userId);
  const existsIndex = authors.findIndex(a => (a.name || '').toLowerCase() === cleanName);
  const clientAuth = parseRequestAuth(req);
  const settings = { ...getSettings(userId), ...clientAuth, ...(req.body?.settings || {}) };

  if (existsIndex >= 0) {
    const removedAuthor = authors[existsIndex];
    authors.splice(existsIndex, 1);
    saveFavoriteAuthors(authors, userId);
    sendBooruAuthorFollow(site, removedAuthor || cleanName, false, settings).catch(() => {});
    return res.json({ success: true, isFavorite: false, count: authors.length, authors });
  } else {
    const newAuthor = {
      id: cleanName,
      name: cleanName,
      displayName: displayName,
      previewUrl: previewUrl,
      site: site,
      service: service,
      user: user,
      notificationSites: notificationSites.length > 0 ? notificationSites : [site],
      createdAt: new Date().toISOString()
    };
    authors.unshift(newAuthor);
    saveFavoriteAuthors(authors, userId);
    sendBooruAuthorFollow(site, newAuthor, true, settings).catch(() => {});
    return res.json({ success: true, isFavorite: true, count: authors.length, authors, author: newAuthor });
  }
});

// POST /api/favorite-authors/notification-sites
router.post('/favorite-authors/notification-sites', (req, res) => {
  const { name, sites } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ success: false, message: 'Имя автора не указано' });
  }
  if (!Array.isArray(sites)) {
    return res.status(400).json({ success: false, message: 'Ожидается массив сайтов' });
  }

  const rawName = name.trim();
  const cleanName = rawName.replace(/^@/, '').replace(/^pixiv:/i, '').replace(/\s+/g, '_').toLowerCase();
  const validSites = sites
    .filter(s => typeof s === 'string')
    .map(s => s.trim().toLowerCase())
    .filter(s => Boolean(SITES[s]))
    .slice(0, 20);

  const userId = req.user?.id || null;
  const authors = getFavoriteAuthors(userId);
  const target = authors.find(a => 
    (a.name || '').toLowerCase() === cleanName || 
    (a.id || '').toLowerCase() === cleanName ||
    (a.displayName || '').toLowerCase() === cleanName
  );

  if (!target) {
    return res.status(404).json({ success: false, message: 'Автор не найден в избранном' });
  }

  target.notificationSites = validSites.length > 0 ? validSites : [target.site || 'danbooru'];
  saveFavoriteAuthors(authors, userId);
  return res.json({ success: true, author: target, authors });
});

// POST /api/favorite-authors/sync
router.post('/favorite-authors/sync', (req, res) => {
  const { authors } = req.body || {};
  if (!Array.isArray(authors)) {
    return res.status(400).json({ success: false, message: 'Ожидается массив авторов' });
  }
  if (authors.length > MAX_SYNC_BATCH) {
    return res.status(400).json({ success: false, message: `Ожидается массив авторов (макс. ${MAX_SYNC_BATCH})` });
  }
  const userId = req.user?.id || null;
  const current = getFavoriteAuthors(userId);
  const map = new Map();
  current.forEach(a => { if (a && a.name) map.set((a.name || '').toLowerCase(), a); });
  authors.forEach(a => {
    if (a && a.name) {
      const key = (a.name || '').toLowerCase();
      const existing = map.get(key);
      if (existing) {
        map.set(key, { ...existing, ...a, notificationSites: a.notificationSites || existing.notificationSites });
      } else {
        map.set(key, a);
      }
    }
  });
  const merged = Array.from(map.values());

  saveFavoriteAuthors(merged, userId);
  res.json({ success: true, count: merged.length, authors: merged });
});

// DELETE /api/favorite-authors/:name
router.delete('/favorite-authors/:name', (req, res) => {
  const rawName = (req.params.name || '').trim().replace(/^@/, '').replace(/^pixiv:/i, '').replace(/\s+/g, '_').toLowerCase();
  const userId = req.user?.id || null;
  const authors = getFavoriteAuthors(userId);
  const target = authors.find(a => (a.name || '').toLowerCase() === rawName);
  const filtered = authors.filter(a => (a.name || '').toLowerCase() !== rawName);
  saveFavoriteAuthors(filtered, userId);

  const clientAuth = parseRequestAuth(req);
  const settings = { ...getSettings(userId), ...clientAuth };
  sendBooruAuthorFollow(target?.site || 'danbooru', target || rawName, false, settings).catch(() => {});

  res.json({ success: true, count: filtered.length, authors: filtered });
});

// POST /api/favorite-authors/preview
router.post('/favorite-authors/preview', (req, res) => {
  const { name, previewUrl, sampleUrl, fileUrl, thumb180, thumb360, thumb720, site } = req.body || {};
  if (!name || !previewUrl) {
    return res.status(400).json({ success: false, message: 'Не указано имя автора или ссылка на превью' });
  }

  const rawName = String(name).trim();
  const cleanName = rawName.replace(/^@/, '').replace(/^pixiv:/i, '').replace(/\s+/g, '_').toLowerCase();
  const userId = req.user?.id || null;
  const authors = getFavoriteAuthors(userId);

  // Match by name, id, or displayName
  let target = authors.find(a => 
    (a.name || '').toLowerCase() === cleanName ||
    (a.id || '').toLowerCase() === cleanName ||
    (a.displayName || '').toLowerCase() === rawName.toLowerCase()
  );

  if (target) {
    target.previewUrl = previewUrl;
    if (sampleUrl !== undefined) target.sampleUrl = sampleUrl;
    if (fileUrl !== undefined) target.fileUrl = fileUrl;
    if (thumb180 !== undefined) target.thumb180 = thumb180;
    if (thumb360 !== undefined) target.thumb360 = thumb360;
    if (thumb720 !== undefined) target.thumb720 = thumb720;
    if (site) target.site = site;
    if (req.body?.service) target.service = req.body.service;
    if (req.body?.user) target.user = String(req.body.user);
  } else {
    target = {
      id: cleanName,
      name: cleanName,
      displayName: rawName,
      previewUrl: previewUrl,
      sampleUrl: sampleUrl || '',
      fileUrl: fileUrl || '',
      thumb180: thumb180 || '',
      thumb360: thumb360 || '',
      thumb720: thumb720 || '',
      site: site || 'danbooru',
      service: req.body?.service || '',
      user: req.body?.user ? String(req.body.user) : '',
      notificationSites: [site || 'danbooru'],
      createdAt: new Date().toISOString()
    };
    authors.unshift(target);
  }

  saveFavoriteAuthors(authors, userId);
  res.json({ success: true, author: target, authors });
});

// GET /api/likes
router.get('/likes', (req, res) => {
  const userId = req.user?.id || null;
  if (!userId) {
    return res.json({ success: true, likes: [] });
  }
  const likes = getLikes(userId);
  res.json({ success: true, likes });
});

// POST /api/like
router.post('/like', ah(async (req, res) => {
  const post = req.body;
  if (!post || !post.id) return res.status(400).json({ success: false, message: 'Некорректные данные' });

  const userId = req.user?.id || null;
  const likes = getLikes(userId);
  const existsIndex = likes.findIndex(l => l.id === post.id);
  const clientAuth = parseRequestAuth(req);
  const settings = resolveRequestSettings(getSettings(userId), clientAuth);
  const desiredState = typeof post.desiredState === 'boolean' ? post.desiredState : null;
  let isLiked;

  if (existsIndex >= 0 && (desiredState === false || desiredState === null)) {
    likes.splice(existsIndex, 1);
    saveLikes(likes, userId);
    isLiked = false;
  } else if (existsIndex === -1 && (desiredState === true || desiredState === null)) {
    likes.unshift({ ...sanitizeStoredPost(post), likedAt: new Date().toISOString() });
    saveLikes(likes, userId);
    isLiked = true;
  } else {
    isLiked = existsIndex !== -1;
  }

  // Background push to the Booru API
  sendBooruLike(post.site || 'danbooru', post, isLiked, settings).catch(() => {});

  return res.json({ success: true, isLiked, count: likes.length });
}));

// POST /api/likes/sync
router.post('/likes/sync', (req, res) => {
  const { likes } = req.body || {};
  if (!Array.isArray(likes) || likes.length > MAX_SYNC_BATCH) {
    return res.status(400).json({ success: false, message: `Ожидается массив лайков (макс. ${MAX_SYNC_BATCH})` });
  }
  const userId = req.user?.id || null;
  const current = getLikes(userId);
  const map = new Map();
  current.forEach(l => { if (l && l.id) map.set(l.id, l); });
  likes.forEach(l => { if (l && l.id) map.set(l.id, sanitizeStoredPost(l)); });
  const merged = Array.from(map.values());

  saveLikes(merged, userId);
  res.json({ success: true, count: merged.length, likes: merged });
});

// GET /api/dislikes
router.get('/dislikes', (req, res) => {
  const userId = req.user?.id || null;
  if (!userId) {
    return res.json({ success: true, dislikes: [] });
  }
  const dislikes = getDislikes(userId);
  res.json({ success: true, dislikes });
});

// POST /api/dislike
router.post('/dislike', ah(async (req, res) => {
  const post = req.body;
  if (!post || !post.id) return res.status(400).json({ success: false, message: 'Некорректные данные' });

  const userId = req.user?.id || null;
  const dislikes = getDislikes(userId);
  const existsIndex = dislikes.findIndex(d => d.id === post.id);
  const desiredState = typeof post.desiredState === 'boolean' ? post.desiredState : null;
  let isDisliked;

  if (existsIndex >= 0 && (desiredState === false || desiredState === null)) {
    dislikes.splice(existsIndex, 1);
    saveDislikes(dislikes, userId);
    isDisliked = false;
  } else if (existsIndex === -1 && (desiredState === true || desiredState === null)) {
    dislikes.unshift({ ...sanitizeStoredPost(post), dislikedAt: new Date().toISOString() });
    saveDislikes(dislikes, userId);
    isDisliked = true;
  } else {
    isDisliked = existsIndex !== -1;
  }

  return res.json({ success: true, isDisliked, count: dislikes.length });
}));

// POST /api/dislikes/clear
router.post('/dislikes/clear', (req, res) => {
  const userId = req.user?.id || null;
  clearDislikes(userId);
  res.json({ success: true, count: 0, dislikes: [] });
});

// POST /api/dislikes/sync
router.post('/dislikes/sync', (req, res) => {
  const { dislikes } = req.body || {};
  if (!Array.isArray(dislikes) || dislikes.length > MAX_SYNC_BATCH) {
    return res.status(400).json({ success: false, message: `Ожидается массив скрытых постов (макс. ${MAX_SYNC_BATCH})` });
  }
  const userId = req.user?.id || null;
  const current = getDislikes(userId);
  const map = new Map();
  current.forEach(d => { if (d && d.id) map.set(d.id, d); });
  dislikes.forEach(d => { if (d && d.id) map.set(d.id, sanitizeStoredPost(d)); });
  const merged = Array.from(map.values());

  saveDislikes(merged, userId);
  res.json({ success: true, count: merged.length, dislikes: merged });
});

// GET /api/cache-info
router.get('/cache-info', ah(async (req, res) => {
  const policy = getServerCachePolicy();
  const [thumbs, videos, archives] = await Promise.all([
    getDirectoryStats(THUMBS_DIR),
    getDirectoryStats(VIDEOS_DIR),
    getDirectoryStats(ARCHIVES_DIR)
  ]);
  const totalDiskBytes = thumbs.totalBytes + videos.totalBytes + archives.totalBytes;

  res.json({
    success: true,
    diskCacheBytes: totalDiskBytes,
    diskCacheMB: (totalDiskBytes / (1024 * 1024)).toFixed(1),
    maxServerCacheMb: policy.maxMb,
    cacheLimitLockedByEnv: policy.lockedByEnv,
    canChangeCacheLimit: isOwnerRequest(req),
    thumbsCount: thumbs.fileList.length,
    videosCount: videos.fileList.length,
    archivesCount: archives.fileList.length,
    ramCacheEntries: apiPostsCache.size() + tagAutocompleteCache.size()
  });
}));

// POST /api/cache-clear - wipes the RAM cache and every cached file on disk.
// Destructive and server-wide, so it is gated the same way as /tunnel below:
// anyone on the LAN could otherwise drop the whole cache with one anonymous POST.
router.post('/cache-clear', requireOwner, async (req, res) => {
  try {
    apiPostsCache.clear();
    tagAutocompleteCache.clear();

    const [thumbs, videos, archives] = await Promise.all([
      getDirectoryStats(THUMBS_DIR),
      getDirectoryStats(VIDEOS_DIR),
      getDirectoryStats(ARCHIVES_DIR)
    ]);

    const allFiles = [...thumbs.fileList, ...videos.fileList, ...archives.fileList];
    await Promise.allSettled(allFiles.map(f => fs.promises.unlink(f.path).catch(() => {})));
    resetCacheTracker(0);

    logInfo('Cache', `Кэш полностью очищен по запросу пользователя (${allFiles.length} файлов)`);
    res.json({ success: true, message: 'Кэш успешно очищен', deletedCount: allFiles.length });
  } catch (err) {
    logError('Cache', 'Ошибка очистки кэша', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Localtunnel tunnel
let tunnelProcess = null;
let tunnelUrl = '';

export function stopActiveTunnel() {
  if (!tunnelProcess) return;
  try { tunnelProcess.kill('SIGTERM'); } catch {}
  tunnelProcess = null;
  tunnelUrl = '';
}

// Publishing the server to the public internet is not something an anonymous
// LAN peer gets to trigger
router.get('/tunnel', requireOwner, (req, res) => {
  const port = getRuntimePort() || Number(process.env.PORT || process.env.SERVER_PORT || 3000);
  const localIp = getLocalIpAddress();
  const localUrl = `http://${localIp}:${port}`;

  if (req.query.action === 'stop') {
    stopActiveTunnel();
    return res.json({ success: true, localUrl, tunnelUrl: null, isStartingTunnel: false });
  }

  if (req.query.action === 'start' && !tunnelProcess && !tunnelUrl) {
    logInfo('Tunnel', `Запуск Localtunnel для http://localhost:${port}...`);
    try {
      tunnelProcess = spawn(/^win/.test(process.platform) ? 'npx.cmd' : 'npx', ['-y', 'localtunnel', '--port', port.toString()], { shell: true });

      tunnelProcess.stdout.on('data', (data) => {
        const text = data.toString();
        const match = text.match(/your url is: (https:\/\/[a-z0-9-]+\.loca\.lt)/i);
        if (match && !tunnelUrl) {
          tunnelUrl = match[1];
          logInfo('Tunnel', `Туннель запущен: ${tunnelUrl}`);
        }
      });

      tunnelProcess.stderr.on('data', (data) => {
        console.error('[Tunnel Error]', data.toString());
      });

      tunnelProcess.on('close', () => {
        logInfo('Tunnel', 'Туннель закрыт.');
        tunnelProcess = null;
        tunnelUrl = '';
      });
      
      tunnelProcess.on('error', (err) => {
        logError('Tunnel', 'Ошибка туннеля', err);
        tunnelProcess = null;
        tunnelUrl = '';
      });
    } catch (err) {
      logError('Tunnel', 'Сбой запуска туннеля', err);
    }
  }

  res.json({
    success: true,
    localUrl,
    tunnelUrl: tunnelUrl || null,
    isStartingTunnel: !!tunnelProcess && !tunnelUrl
  });
});

// POST /api/backup/telegram/test - check bot connectivity
router.post('/backup/telegram/test', requireOwner, async (req, res) => {
  try {
    const { token, chatId } = req.body || {};
    const userId = req.user?.id || null;
    const settings = getSettings(userId);
    
    const botToken = token || settings.telegramBotToken;
    const targetChatId = chatId || settings.telegramChatId;

    if (!botToken || !targetChatId) {
      return res.status(400).json({ 
        success: false, 
        message: 'Укажите токен бота и Chat ID' 
      });
    }

    const result = await testTelegramBot(botToken, targetChatId);
    res.json({ success: true, message: `Связь установлена! Бот: ${result.botName}`, result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// POST /api/backup/telegram/send - send a backup to Telegram
router.post('/backup/telegram/send', requireOwner, async (req, res) => {
  try {
    const userId = req.user?.id || null;
    const result = await performTelegramBackup(userId, true);
    res.json({ 
      success: true, 
      message: 'Резервная копия успешно отправлена в Telegram!', 
      result 
    });
  } catch (err) {
    logError('Backup', 'Ошибка при ручной отправке бэкапа:', err);
    res.status(400).json({ success: false, message: err.message });
  }
});

// GET /api/backup/telegram/status - status of the last backup
router.get('/backup/telegram/status', (req, res) => {
  const userId = req.user?.id || null;
  const settings = getSettings(userId);
  res.json({
    success: true,
    enabled: !!settings.telegramBackupEnabled,
    hasToken: !!settings.telegramBotToken,
    hasChatId: !!settings.telegramChatId,
    interval: settings.telegramBackupInterval || 'daily',
    lastBackupAt: settings.telegramLastBackupAt || null
  });
});

// POST /api/sync-external - Batch sync existing likes, favorites, and favorite authors to remote services
router.post('/sync-external', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id || null;
    const clientAuth = parseRequestAuth(req);
    const bodySettings = (req.body && typeof req.body.settings === 'object') ? req.body.settings : {};
    const settings = { ...getSettings(userId), ...clientAuth, ...bodySettings };
    const { targetSite = 'all', syncLikes = true, syncFavorites = true, syncAuthors = true } = req.body || {};

    const likes = syncLikes ? getLikes(userId) : [];
    const favorites = syncFavorites ? getFavorites(userId) : [];
    const authors = syncAuthors ? getFavoriteAuthors(userId) : [];

    let syncedLikesCount = 0;
    let syncedFavoritesCount = 0;
    let syncedAuthorsCount = 0;
    let skippedCount = 0;
    const errorsList = [];

    logInfo('SyncExternal', `Запуск батч-синхронизации: likes=${likes.length}, favorites=${favorites.length}, authors=${authors.length}, targetSite=${targetSite}`);

    const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

    // 1. Sync Likes
    for (const item of likes) {
      if (!item || !item.id) continue;
      const site = item.site || 'danbooru';
      if (targetSite !== 'all' && site !== targetSite) {
        skippedCount++;
        continue;
      }
      try {
        const result = await sendBooruLike(site, item, true, settings);
        if (result && result.success) {
          syncedLikesCount++;
        } else {
          skippedCount++;
          if (result && result.message && !errorsList.includes(result.message)) {
            errorsList.push(`${site}: ${result.message}`);
          }
        }
        await delay(120); // rate-limit throttle
      } catch (err) {
        logError('SyncExternal', `Ошибка при синхронизации лайка [${item.id}]:`, err);
        skippedCount++;
      }
    }

    // 2. Sync Favorites
    for (const item of favorites) {
      if (!item || !item.id) continue;
      const site = item.site || 'danbooru';
      if (targetSite !== 'all' && site !== targetSite) {
        skippedCount++;
        continue;
      }
      try {
        const result = await sendBooruFavorite(site, item, true, settings);
        if (result && result.success) {
          syncedFavoritesCount++;
        } else {
          skippedCount++;
          if (result && result.message && !errorsList.includes(result.message)) {
            errorsList.push(`${site}: ${result.message}`);
          }
        }
        await delay(120);
      } catch (err) {
        logError('SyncExternal', `Ошибка при синхронизации закладки [${item.id}]:`, err);
        skippedCount++;
      }
    }

    // 3. Sync Authors
    for (const author of authors) {
      if (!author || (!author.name && !author.id)) continue;
      const site = author.site || 'danbooru';
      if (targetSite !== 'all' && site !== targetSite) {
        skippedCount++;
        continue;
      }
      try {
        const result = await sendBooruAuthorFollow(site, author, true, settings);
        if (result && result.success) {
          syncedAuthorsCount++;
        } else {
          skippedCount++;
          if (result && result.message && !errorsList.includes(result.message)) {
            errorsList.push(`${site}: ${result.message}`);
          }
        }
        await delay(120);
      } catch (err) {
        logError('SyncExternal', `Ошибка при синхронизации автора [${author.name || author.id}]:`, err);
        skippedCount++;
      }
    }

    logInfo('SyncExternal', `Итог синхронизации: likes=${syncedLikesCount}, favs=${syncedFavoritesCount}, authors=${syncedAuthorsCount}, skipped=${skippedCount}`);

    let summary = `Выгружено: ${syncedLikesCount} лайков, ${syncedFavoritesCount} закладок, ${syncedAuthorsCount} авторов`;
    if (errorsList.length > 0 && (syncedLikesCount + syncedFavoritesCount + syncedAuthorsCount === 0)) {
      summary = `Синхронизация не выполнена. ${errorsList.join('; ')}`;
    }

    res.json({
      success: (syncedLikesCount + syncedFavoritesCount + syncedAuthorsCount > 0) || skippedCount === 0,
      message: summary,
      stats: {
        syncedLikesCount,
        syncedFavoritesCount,
        syncedAuthorsCount,
        skippedCount,
        errors: errorsList,
        totalChecked: likes.length + favorites.length + authors.length
      }
    });
  } catch (err) {
    logError('SyncExternal', 'Ошибка ретроактивной синхронизации:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

export default router;

