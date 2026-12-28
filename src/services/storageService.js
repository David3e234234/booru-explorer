import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
  DEFAULT_SETTINGS,
  SETTINGS_FILE,
  FAVORITES_FILE,
  FAVORITE_AUTHORS_FILE,
  LIKES_FILE,
  DISLIKES_FILE,
  AUTHOR_FEED_STATE_FILE,
  NOTIFICATIONS_FILE,
  BROWSER_USER_AGENT,
  DATA_DIR,
  SECRET_SETTING_FIELDS
} from '../config/constants.js';
import { logInfo, logError } from '../utils/logger.js';
import { fetchSafe, discardResponse } from '../utils/network.js';
import { resolveSiteSession } from './siteSessionService.js';
import { getUserDataDir, USERS_DIR, USERS_INDEX_FILE } from './userService.js';
import { compactStoredPost } from './storedPostSchema.js';
import {
  readJsonFile,
  writeJsonFile,
  writeJsonFileAsync,
  flushPendingWrites,
  flushPendingWritesSync,
  isCompressedJsonFile
} from './jsonFileStore.js';
import * as sqliteStore from './sqliteStore.js';

export { readJsonFile, writeJsonFile, writeJsonFileAsync, flushPendingWrites, flushPendingWritesSync };

const COLLECTION_FILENAMES = ['likes.json', 'favorites.json', 'dislikes.json', 'favorite_authors.json'];

function getUserFilePath(userId, defaultFile, filename) {
  if (!userId) return defaultFile;
  const userDir = getUserDataDir(userId);
  return path.join(userDir, filename);
}

// Every user-data document is keyed by scope: 'global' for the anonymous
// namespace, 'user:<id>' for registered accounts. Under the SQLite backend
// these live in booru.db; under the legacy backend they map back to files.
function scopeOf(userId) {
  return sqliteStore.scopeOf(userId);
}

function readCollection(file, kind, userId, fallback) {
  if (sqliteStore.isActive()) return sqliteStore.getCollection(scopeOf(userId), kind, fallback);
  return readJsonFile(file, fallback);
}

function writeCollection(file, kind, userId, value) {
  if (sqliteStore.isActive()) {
    sqliteStore.setCollection(scopeOf(userId), kind, value);
    return;
  }
  writeJsonFileAsync(file, value);
}

// Environment variables never change at runtime - read them once,
// not on every getSettings() call (it runs on every proxy request)
const ENV_OVERRIDES = (() => {
  const envOverrides = {};
  if (process.env.RULE34_API_KEY) envOverrides.rule34ApiKey = process.env.RULE34_API_KEY;
  if (process.env.RULE34_USER_ID) envOverrides.rule34UserId = process.env.RULE34_USER_ID;
  if (process.env.GELBOORU_API_KEY) envOverrides.gelbooruApiKey = process.env.GELBOORU_API_KEY;
  if (process.env.GELBOORU_USER_ID) envOverrides.gelbooruUserId = process.env.GELBOORU_USER_ID;
  if (process.env.DANBOORU_API_KEY) envOverrides.danbooruApiKey = process.env.DANBOORU_API_KEY;
  if (process.env.DANBOORU_LOGIN) envOverrides.danbooruLogin = process.env.DANBOORU_LOGIN;
  return Object.freeze(envOverrides);
})();

// On-disk settings, without the environment overlay. The global cache is
// keyed by the storage backend fingerprint: a backend or data-directory
// switch (tests, forced JSON mode) must never serve stale in-memory values.
let inMemorySettings = null;
let inMemorySettingsBackend = null;

// Raw stored settings document without DEFAULT_SETTINGS or ENV_OVERRIDES overlay.
function readSettingsDocumentRaw(userId = null) {
  const filePath = getUserFilePath(userId, SETTINGS_FILE, 'settings.json');
  const raw = sqliteStore.isActive()
    ? sqliteStore.kvGet(`settings:${scopeOf(userId)}`, {})
    : readJsonFile(filePath, {});
  return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
}

function parseCacheLimitMb(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null;
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isInteger(parsed) || parsed < -1 || parsed > 102400) return null;
  return parsed;
}

// On-disk settings, without the environment overlay
function readSettingsRaw(userId) {
  const backendKey = sqliteStore.backendFingerprint();
  if (!userId && inMemorySettings && inMemorySettingsBackend === backendKey) return inMemorySettings;
  const raw = readSettingsDocumentRaw(userId);
  const settings = { ...DEFAULT_SETTINGS, ...raw };
  if (!userId) {
    inMemorySettings = settings;
    inMemorySettingsBackend = backendKey;
  }
  return settings;
}

// Resolve the effective server-wide disk cache limit (MB) from persisted state.
// Historically POST /api/settings wrote maxServerCacheMb only into the owner's
// user scope while cacheService read the global scope (still at default 1500).
// Prefer an explicit non-default global value, then the owner's stored value.
export function getStoredServerCacheLimitMb() {
  const rawGlobal = readSettingsDocumentRaw(null);
  const globalVal = parseCacheLimitMb(rawGlobal.maxServerCacheMb);
  const owner = getUsersIndex()[0];
  const ownerVal = owner?.id ? parseCacheLimitMb(readSettingsDocumentRaw(owner.id).maxServerCacheMb) : null;

  if (globalVal !== null && globalVal !== DEFAULT_SETTINGS.maxServerCacheMb) {
    return globalVal;
  }
  if (ownerVal !== null) {
    return ownerVal;
  }
  if (globalVal !== null) {
    return globalVal;
  }
  return DEFAULT_SETTINGS.maxServerCacheMb;
}

// Persist maxServerCacheMb to global scope and keep the acting/owner scopes in sync.
export function syncServerCacheLimitMb(maxServerCacheMb, actingUserId = null) {
  const cleanVal = parseCacheLimitMb(maxServerCacheMb);
  if (cleanVal === null) return null;
  updateSettings({ maxServerCacheMb: cleanVal }, null);
  if (actingUserId) {
    updateSettings({ maxServerCacheMb: cleanVal }, actingUserId);
  }
  const owner = getUsersIndex()[0];
  if (owner?.id && owner.id !== actingUserId) {
    updateSettings({ maxServerCacheMb: cleanVal }, owner.id);
  }
  return cleanVal;
}

// Settings without the environment overlay, for flows that must not leak
// env-provided credentials into responses (login, account export).
export function readRawUserSettings(userId) {
  return { ...readSettingsRaw(userId) };
}

export function getSettings(userId = null) {
  return { ...readSettingsRaw(userId), ...ENV_OVERRIDES };
}

export function updateSettings(partial, userId = null) {
  // Merge over the persisted values only. Overlaying ENV_OVERRIDES here used to
  // write env-provided secrets straight into settings.json on the first save,
  // from where they leaked into Telegram backups and account exports.
  const updated = { ...readSettingsRaw(userId), ...(partial || {}) };
  const filePath = getUserFilePath(userId, SETTINGS_FILE, 'settings.json');
  if (!userId) {
    inMemorySettings = updated;
    inMemorySettingsBackend = sqliteStore.backendFingerprint();
  }
  if (sqliteStore.isActive()) {
    sqliteStore.kvSet(`settings:${scopeOf(userId)}`, updated);
  } else {
    writeJsonFileAsync(filePath, updated);
  }
  return { ...updated, ...ENV_OVERRIDES };
}

// Returns a copy of settings with every credential removed. Used for anonymous
// API responses and for backups, both of which can end up somewhere we do not
// control. A logged-out browser does not need this half: it keeps its own copy
// and sends the keys per request in the x-booru-auth header.
export function stripSecretSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings;
  const safe = { ...settings };
  for (const field of SECRET_SETTING_FIELDS) delete safe[field];
  return safe;
}

export function getFavorites(userId = null) {
  return readCollection(getUserFilePath(userId, FAVORITES_FILE, 'favorites.json'), 'favorites', userId, []);
}

export function saveFavorites(favorites, userId = null) {
  writeCollection(getUserFilePath(userId, FAVORITES_FILE, 'favorites.json'), 'favorites', userId, favorites);
}

export function getFavoriteAuthors(userId = null) {
  return readCollection(getUserFilePath(userId, FAVORITE_AUTHORS_FILE, 'favorite_authors.json'), 'favorite_authors', userId, []);
}

export function saveFavoriteAuthors(authors, userId = null) {
  writeCollection(getUserFilePath(userId, FAVORITE_AUTHORS_FILE, 'favorite_authors.json'), 'favorite_authors', userId, authors);
}

export function getLikes(userId = null) {
  return readCollection(getUserFilePath(userId, LIKES_FILE, 'likes.json'), 'likes', userId, []);
}

export function saveLikes(likes, userId = null) {
  writeCollection(getUserFilePath(userId, LIKES_FILE, 'likes.json'), 'likes', userId, likes);
}

export function getDislikes(userId = null) {
  return readCollection(getUserFilePath(userId, DISLIKES_FILE, 'dislikes.json'), 'dislikes', userId, []);
}

export function saveDislikes(dislikes, userId = null) {
  writeCollection(getUserFilePath(userId, DISLIKES_FILE, 'dislikes.json'), 'dislikes', userId, dislikes);
}

// Rewrite collections that predate the compact schema. Under the SQLite
// backend the import already stores records in the compact form, so this only
// makes sure the legacy JSON import has run, then reports nothing to do.
export async function compactStoredCollections() {
  if (sqliteStore.isActive()) {
    sqliteStore.migrateLegacyJson();
    return { compacted: 0 };
  }

  const targets = [];

  const addTargets = (filePrefix, userId) => {
    for (const filename of COLLECTION_FILENAMES) {
      targets.push(userId ? path.join(filePrefix, userId, filename) : path.join(filePrefix, filename));
    }
  };

  addTargets(DATA_DIR, null);
  try {
    for (const entry of fs.readdirSync(USERS_DIR, { withFileTypes: true })) {
      if (entry.isDirectory()) addTargets(USERS_DIR, entry.name);
    }
  } catch (err) {
    logError('Storage', 'Не удалось прочитать каталог пользователей при компактизации', err);
  }

  let compacted = 0;
  let beforeTotal = 0;
  let afterTotal = 0;

  for (const filePath of targets) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const records = readJsonFile(filePath, []);
      if (!Array.isArray(records) || records.length === 0) continue;

      const compactedRecords = records.map((record) => compactStoredPost(record));
      if (JSON.stringify(compactedRecords) === JSON.stringify(records) && isCompressedJsonFile(filePath)) continue;

      const before = Buffer.byteLength(JSON.stringify(records, null, 2));
      await writeJsonFile(filePath, compactedRecords);
      const after = fs.statSync(filePath).size;

      beforeTotal += before;
      afterTotal += after;
      compacted += 1;
    } catch (err) {
      logError('Storage', `Не удалось компактизировать ${filePath}`, err);
    }
  }

  if (compacted > 0) {
    logInfo('Storage', `Коллекции приведены к компактной схеме: файлов ${compacted}, ${(beforeTotal / 1024).toFixed(0)} КБ -> ${(afterTotal / 1024).toFixed(0)} КБ`);
  }
  return { compacted };
}

export function clearDislikes(userId = null) {
  writeCollection(getUserFilePath(userId, DISLIKES_FILE, 'dislikes.json'), 'dislikes', userId, []);
}

// Author-check state: { "site:name": { lastCheckedAt, knownIds, newIds } }
export function getAuthorFeedState(userId = null) {
  if (sqliteStore.isActive()) {
    const data = sqliteStore.kvGet(`feed_state:${scopeOf(userId)}`, {});
    return (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
  }
  const filePath = getUserFilePath(userId, AUTHOR_FEED_STATE_FILE, 'author_feed_state.json');
  const data = readJsonFile(filePath, {});
  return (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
}

export function saveAuthorFeedState(state, userId = null) {
  if (sqliteStore.isActive()) {
    sqliteStore.kvSet(`feed_state:${scopeOf(userId)}`, state || {});
    return;
  }
  const filePath = getUserFilePath(userId, AUTHOR_FEED_STATE_FILE, 'author_feed_state.json');
  writeJsonFileAsync(filePath, state);
}

const MAX_NOTIFICATIONS = 100;

export function getNotifications(userId = null) {
  if (sqliteStore.isActive()) return sqliteStore.getNotifications(scopeOf(userId), []);
  const filePath = getUserFilePath(userId, NOTIFICATIONS_FILE, 'notifications.json');
  const data = readJsonFile(filePath, []);
  return Array.isArray(data) ? data : [];
}

export function saveNotifications(notifications, userId = null) {
  const list = Array.isArray(notifications) ? notifications.slice(0, MAX_NOTIFICATIONS) : [];
  if (sqliteStore.isActive()) {
    sqliteStore.setNotifications(scopeOf(userId), list);
    return;
  }
  const filePath = getUserFilePath(userId, NOTIFICATIONS_FILE, 'notifications.json');
  writeJsonFileAsync(filePath, list);
}

export function addNotification(notification, userId = null) {
  if (!notification || !notification.id) return;
  const list = getNotifications(userId);
  const notifPost = notification.post || {};
  const notifAuthor = (notification.author?.name || '').toLowerCase();
  const notifIds = new Set();
  if (notifPost.id) notifIds.add(String(notifPost.id));
  if (notifPost.originalId) notifIds.add(String(notifPost.originalId));
  if (Array.isArray(notifPost.albumItems)) {
    notifPost.albumItems.forEach(it => {
      if (it?.id) notifIds.add(String(it.id));
      if (it?.originalId) notifIds.add(String(it.originalId));
    });
  }

  const exists = list.some(n => {
    if (n.id === notification.id) return true;
    const authorMatches = (n.author?.name || '').toLowerCase() === notifAuthor;
    if (!authorMatches) return false;
    const p = n.post || {};
    if (p.id && notifIds.has(String(p.id))) return true;
    if (p.originalId && notifIds.has(String(p.originalId))) return true;
    if (p.seriesKey && notifPost.seriesKey && p.seriesKey === notifPost.seriesKey) return true;
    if (Array.isArray(p.albumItems)) {
      return p.albumItems.some(it => (it?.id && notifIds.has(String(it.id))) || (it?.originalId && notifIds.has(String(it.originalId))));
    }
    return false;
  });

  if (exists) return;
  list.unshift(notification);
  saveNotifications(list, userId);
}

export function markNotificationRead(notificationId, userId = null) {
  const list = getNotifications(userId);
  let changed = false;
  for (const item of list) {
    if (item.id === notificationId && !item.read) {
      item.read = true;
      changed = true;
      break;
    }
  }
  if (changed) saveNotifications(list, userId);
  return list;
}

export function markAllNotificationsRead(userId = null) {
  const list = getNotifications(userId);
  let changed = false;
  for (const item of list) {
    if (!item.read) {
      item.read = true;
      changed = true;
    }
  }
  if (changed) saveNotifications(list, userId);
  return list;
}

export function deleteNotification(notificationId, userId = null) {
  const list = getNotifications(userId);
  const filtered = list.filter(item => item.id !== notificationId);
  if (filtered.length !== list.length) {
    saveNotifications(filtered, userId);
  }
  return filtered;
}

export function clearNotifications(userId = null) {
  saveNotifications([], userId);
  return [];
}

// --- users index and cross-scope enumeration ---

let usersIndexCache = null;
let usersIndexCacheBackend = null;

// The users index is read on every authenticated request, so the SQLite
// branch keeps it in memory (the database is not hand-editable, unlike the
// legacy users.json, where every call re-reads the file). Keyed by the
// backend fingerprint so a backend switch never serves a stale index.
export function getUsersIndex() {
  if (sqliteStore.isActive()) {
    const backendKey = sqliteStore.backendFingerprint();
    if (!usersIndexCache || usersIndexCacheBackend !== backendKey) {
      usersIndexCache = sqliteStore.kvGet('users_index', []);
      usersIndexCacheBackend = backendKey;
    }
    return [...usersIndexCache];
  }
  return readJsonFile(USERS_INDEX_FILE, []);
}

export function saveUsersIndex(users) {
  if (sqliteStore.isActive()) {
    usersIndexCache = Array.isArray(users) ? users : [];
    usersIndexCacheBackend = sqliteStore.backendFingerprint();
    sqliteStore.kvSet('users_index', usersIndexCache);
    return;
  }
  return writeJsonFile(USERS_INDEX_FILE, users);
}

// Every scope's favorite author list, e.g. to seed tag classification.
export function listFavoriteAuthorCollections() {
  if (sqliteStore.isActive()) return sqliteStore.listCollections('favorite_authors');
  const result = [];
  const candidateFiles = [FAVORITE_AUTHORS_FILE];
  try {
    for (const entry of fs.readdirSync(USERS_DIR, { withFileTypes: true })) {
      if (entry.isDirectory()) candidateFiles.push(path.join(USERS_DIR, entry.name, 'favorite_authors.json'));
    }
  } catch {}
  for (const file of candidateFiles) {
    if (!fs.existsSync(file)) continue;
    const list = readJsonFile(file, []);
    if (Array.isArray(list) && list.length) result.push({ scope: path.basename(path.dirname(file)), items: list });
  }
  return result;
}


const MOEBOORU_PASSWORD_SALT = 'So-I-Heard-You-Like-Mupkids-?--';

export async function sendBooruLike(site, postOrId, isLike, settings) {
  try {
    const postObj = (postOrId && typeof postOrId === 'object') ? postOrId : { id: postOrId };
    const rawId = postObj.originalId || postObj.id || '';
    const cleanId = String(rawId).replace(/^[a-z0-9]+_/i, '').trim();
    const effectiveSite = postObj.site || site || 'danbooru';

    // 1. Danbooru
    if (effectiveSite === 'danbooru') {
      if (!settings.danbooruLogin || !settings.danbooruApiKey) {
        return { success: false, site: 'danbooru', message: 'Не указаны логин или API ключ Danbooru' };
      }
      if (!cleanId) {
        return { success: false, site: 'danbooru', message: 'Не указан ID поста Danbooru' };
      }
      const login = encodeURIComponent(settings.danbooruLogin);
      const apiKey = encodeURIComponent(settings.danbooruApiKey);
      const auth = Buffer.from(`${settings.danbooruLogin}:${settings.danbooruApiKey}`).toString('base64');
      const authHeaders = {
        'Authorization': `Basic ${auth}`,
        'User-Agent': BROWSER_USER_AGENT
      };

      if (isLike) {
        const favUrl = `https://danbooru.donmai.us/favorites.json?post_id=${encodeURIComponent(cleanId)}&login=${login}&api_key=${apiKey}`;
        const favRes = await fetchSafe(favUrl, {
          method: 'POST',
          headers: authHeaders,
          settings,
          site: 'danbooru'
        }).catch(err => ({ ok: false, status: 'network_error', error: err.message }));

        const voteUrl = `https://danbooru.donmai.us/posts/${encodeURIComponent(cleanId)}/votes.json?score=1&login=${login}&api_key=${apiKey}`;
        const voteRes = await fetchSafe(voteUrl, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ score: 1 }),
          settings,
          site: 'danbooru'
        }).catch(err => ({ ok: false, status: 'network_error', error: err.message }));

        // Nothing here needs the response body, but leaving it unread keeps the
        // undici socket checked out - likes fire in bursts from the gallery
        await discardResponse(favRes);
        await discardResponse(voteRes);

        const isFavOk = favRes?.ok || favRes?.status === 200 || favRes?.status === 201 || favRes?.status === 422;
        const isVoteOk = voteRes?.ok || voteRes?.status === 200 || voteRes?.status === 201 || voteRes?.status === 422;

        logInfo('Sync', `Danbooru like [${cleanId}]: fav status=${favRes?.status || 'err'}, vote status=${voteRes?.status || 'err'}`);

        if (isFavOk || isVoteOk) {
          return { success: true, site: 'danbooru', id: cleanId, status: favRes?.status || voteRes?.status };
        }
        return { 
          success: false, 
          site: 'danbooru', 
          id: cleanId, 
          status: favRes?.status || voteRes?.status, 
          message: `Danbooru вернул статус ${favRes?.status || voteRes?.status || 'network_error'}` 
        };
      } else {
        const delUrl = `https://danbooru.donmai.us/favorites/${encodeURIComponent(cleanId)}.json?login=${login}&api_key=${apiKey}`;
        const delRes = await fetchSafe(delUrl, {
          method: 'DELETE',
          headers: authHeaders,
          settings,
          site: 'danbooru'
        }).catch(err => ({ ok: false, error: err.message }));
        await discardResponse(delRes);
        return { success: delRes?.ok || delRes?.status === 200 || delRes?.status === 204, site: 'danbooru', id: cleanId };
      }
    } 
    // 2. Yande.re & Konachan (Moebooru)
    else if (effectiveSite === 'yandere' || effectiveSite === 'konachan') {
      const isYandere = effectiveSite === 'yandere';
      const baseUrl = isYandere ? 'https://yande.re' : 'https://konachan.com';
      const login = String(isYandere ? (settings.yandereLogin || '') : (settings.konachanLogin || '')).trim();
      const pass = String(isYandere ? (settings.yanderePassword || '') : (settings.konachanPassword || '')).trim();

      if (!login || !pass) {
        return { success: false, site: effectiveSite, message: `Не указан логин или пароль ${effectiveSite}` };
      }
      if (!cleanId) {
        return { success: false, site: effectiveSite, message: `Не указан ID поста ${effectiveSite}` };
      }

      const passHash = crypto.createHash('sha1').update(`${MOEBOORU_PASSWORD_SALT}${pass}--`).digest('hex');
      const score = isLike ? 3 : 0;
      const voteUrl = `${baseUrl}/post/vote.json?id=${encodeURIComponent(cleanId)}&score=${score}&login=${encodeURIComponent(login)}&password_hash=${passHash}`;
      const voteRes = await fetchSafe(voteUrl, {
        method: 'POST',
        headers: { 'User-Agent': BROWSER_USER_AGENT },
        settings,
        site: effectiveSite
      }).catch(err => ({ ok: false, error: err.message }));

      logInfo('Sync', `${effectiveSite} vote [${cleanId}]: status=${voteRes?.status || (voteRes?.ok ? 200 : 'err')}`);
      await discardResponse(voteRes);
      const isOk = voteRes?.ok || voteRes?.status === 200;
      return { success: isOk, site: effectiveSite, id: cleanId, status: voteRes?.status };
    }
    // 3. Pawchive
    else if (effectiveSite === 'pawchive') {
      const { token } = await resolveSiteSession('pawchive', settings);
      if (!token) {
        return { success: false, site: 'pawchive', message: 'Не указан Session Token или логин Pawchive' };
      }
      let service = postObj.service || null;
      let creatorId = postObj.user || null;
      let realPostId = cleanId.split('_')[0];

      if (String(rawId).includes(':')) {
        const parts = String(rawId).split(':');
        if (parts.length === 4 && parts[0] === 'pawchive') {
          service = parts[1];
          creatorId = parts[2];
          realPostId = parts[3];
        }
      }
      if (service && creatorId && realPostId) {
        const method = isLike ? 'POST' : 'DELETE';
        const pawRes = await fetchSafe(`https://pawchive.pw/api/v1/favorites/post/${service}/${creatorId}/${realPostId}`, {
          method,
          headers: {
            'Cookie': `session=${token}`,
            'User-Agent': BROWSER_USER_AGENT
          },
          settings,
          site: 'pawchive'
        }).catch(err => ({ ok: false, error: err.message }));
        logInfo('Sync', `Pawchive like [${realPostId}]: status=${pawRes?.status || (pawRes?.ok ? 200 : 'err')}`);
        await discardResponse(pawRes);
        const isOk = pawRes?.ok || pawRes?.status === 200 || pawRes?.status === 201;
        return { success: isOk, site: 'pawchive', id: realPostId, status: pawRes?.status };
      }
      return { success: false, site: 'pawchive', message: 'Недостаточно данных поста Pawchive' };
    }

    // 4. Kemono
    else if (effectiveSite === 'kemono') {
      const { token } = await resolveSiteSession('kemono', settings);
      if (!token) {
        return { success: false, site: 'kemono', message: 'Не указан Session Token или логин Kemono' };
      }

      let service = postObj.service || null;
      let creatorId = postObj.user || null;
      let realPostId = cleanId.split('_')[0];

      if (String(rawId).includes(':')) {
        const parts = String(rawId).split(':');
        if (parts.length === 4 && parts[0] === 'kemono') {
          service = parts[1];
          creatorId = parts[2];
          realPostId = parts[3];
        }
      }
      if (service && creatorId && realPostId) {
        const method = isLike ? 'POST' : 'DELETE';
        const kemRes = await fetchSafe(`https://kemono.cr/api/v1/favorites/post/${service}/${creatorId}/${realPostId}`, {
          method,
          headers: {
            'Cookie': `session=${token}`,
            'Accept': 'text/css',
            'User-Agent': BROWSER_USER_AGENT
          },
          settings,
          site: 'kemono'
        }).catch(err => ({ ok: false, error: err.message }));
        logInfo('Sync', `Kemono like [${realPostId}]: status=${kemRes?.status || (kemRes?.ok ? 200 : 'err')}`);
        await discardResponse(kemRes);
        const isOk = kemRes?.ok || kemRes?.status === 200 || kemRes?.status === 201;
        return { success: isOk, site: 'kemono', id: realPostId, status: kemRes?.status };
      }
      return { success: false, site: 'kemono', message: 'Недостаточно данных поста Kemono' };
    }

    return { success: false, site: effectiveSite, message: `Сайт ${effectiveSite} не поддерживает синхронизацию` };
  } catch (err) {
    logError('LikeSync', `Ошибка отправки лайка на ${site}:`, err);
    return { success: false, site, error: err.message };
  }
}

export async function sendBooruFavorite(site, postOrId, isFavorite, settings) {
  // Synchronize favorites with remote boorus that support favorites
  return sendBooruLike(site, postOrId, isFavorite, settings);
}

export async function sendBooruAuthorFollow(site, authorOrName, isFollow, settings) {
  try {
    const rawName = typeof authorOrName === 'object' ? (authorOrName.name || authorOrName.id || '') : String(authorOrName || '');
    const cleanName = rawName.replace(/^@/, '').replace(/^pixiv:/i, '').replace(/\s+/g, '_').trim();
    if (!cleanName) return { success: false, message: 'Пустое имя автора' };

    const targetSite = (typeof authorOrName === 'object' && authorOrName.site) ? authorOrName.site : (site || 'danbooru');

    if (targetSite === 'pawchive') {
      const { token } = await resolveSiteSession('pawchive', settings);
      if (!token) {
        return { success: false, site: 'pawchive', message: 'Не указан Session Token или логин Pawchive' };
      }
      let service = (typeof authorOrName === 'object' && authorOrName.service) || '';
      let creatorId = cleanName;
      if (cleanName.includes(':')) {
        const parts = cleanName.split(':');
        if (parts.length >= 2) {
          service = parts[0];
          creatorId = parts[1];
        }
      }
      if (service && creatorId) {
        const method = isFollow ? 'POST' : 'DELETE';
        const res = await fetchSafe(`https://pawchive.pw/api/v1/favorites/creator/${encodeURIComponent(service)}/${encodeURIComponent(creatorId)}`, {
          method,
          headers: {
            'Cookie': `session=${token}`,
            'User-Agent': BROWSER_USER_AGENT
          },
          settings,
          site: 'pawchive'
        }).catch(err => ({ ok: false, error: err.message }));
        logInfo('Sync', `Pawchive follow [${service}:${creatorId}]: status=${res?.status || (res?.ok ? 200 : 'err')}`);
        const isOk = res?.ok || res?.status === 200 || res?.status === 201;
        // Follow requests are fire-and-forget, but undici holds the socket until the body is released
        await discardResponse(res);
        return { success: isOk, site: 'pawchive', service, creatorId, status: res?.status };
      }
      return { success: false, site: 'pawchive', message: 'Не указан сервис и автор Pawchive' };
    }

    if (targetSite === 'kemono') {
      const { token } = await resolveSiteSession('kemono', settings);
      if (!token) {
        return { success: false, site: 'kemono', message: 'Не указан Session Token или логин Kemono' };
      }

      let service = (typeof authorOrName === 'object' && authorOrName.service) || '';
      let creatorId = cleanName;
      if (cleanName.includes(':')) {
        const parts = cleanName.split(':');
        if (parts.length >= 2) {
          service = parts[0];
          creatorId = parts[1];
        }
      }
      if (service && creatorId) {
        const method = isFollow ? 'POST' : 'DELETE';
        const res = await fetchSafe(`https://kemono.cr/api/v1/favorites/creator/${encodeURIComponent(service)}/${encodeURIComponent(creatorId)}`, {
          method,
          headers: {
            'Cookie': `session=${token}`,
            'Accept': 'text/css',
            'User-Agent': BROWSER_USER_AGENT
          },
          settings,
          site: 'kemono'
        }).catch(err => ({ ok: false, error: err.message }));
        logInfo('Sync', `Kemono follow [${service}:${creatorId}]: status=${res?.status || (res?.ok ? 200 : 'err')}`);
        const isOk = res?.ok || res?.status === 200 || res?.status === 201;
        await discardResponse(res);
        return { success: isOk, site: 'kemono', service, creatorId, status: res?.status };
      }
      return { success: false, site: 'kemono', message: 'Не указан сервис и автор Kemono' };
    }

    return { success: false, site: targetSite, message: `Сайт ${targetSite} не поддерживает отслеживание авторов через API` };
  } catch (err) {
    logError('AuthorFollowSync', `Ошибка синхронизации автора на ${site}:`, err);
    return { success: false, site, error: err.message };
  }
}

