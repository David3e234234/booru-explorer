import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import AdmZip from 'adm-zip';
import {
  SITES,
  DEFAULT_AI_TAGS,
  ROOT_DIR
} from '../config/constants.js';
import { apiPostsCache } from '../services/cacheService.js';
import { getSettings } from '../services/storageService.js';
import { fetchPosts } from '../parsers/index.js';
import { fetchPawchivePostById } from '../parsers/pawchive.js';
import { fetchKemonoPostById } from '../parsers/kemono.js';
import { fetchRule34PostById } from '../parsers/rule34.js';
import { fetchXbooruPostById, fetchHypnohubPostById, fetchTbibPostById } from '../parsers/dapi.js';
import { fetchDanbooruPostById } from '../parsers/danbooru.js';
import { fetchGelbooruPostById } from '../parsers/gelbooru.js';
import { fetchSafebooruPostById } from '../parsers/safebooru.js';
import { fetchMoebooruPostById } from '../parsers/moebooru.js';
import { groupPostsIntoAlbums, sortAlbumItems, extractAllSeriesKeys, arePostsAlbumCompatible } from '../utils/albumHelper.js';
import { fetchSafe, isSafeExternalUrlResolved } from '../utils/network.js';
import { requireOwner } from '../services/userService.js';
import { sanitizeLogUrl } from '../utils/hostPolicy.js';
import { logInfo, logError } from '../utils/logger.js';
import { parseRequestAuth, buildAuthCacheKey } from '../utils/settingsValidation.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

const router = express.Router();

// Hard ceiling for /api/posts?limit=. The frontend asks for 40; anything above this
// is either a mistake or an attempt to make the server fan out on purpose
const MAX_POSTS_LIMIT = 200;
// Deep pagination multiplies upstream requests just like a large limit does.
// Real browsing stays far below this; a synthetic page=1e9 must not reach the
// boards at all.
const MAX_POSTS_PAGE = 1000;

// Search is the most expensive public endpoint: each call can fan out to every
// source and deep-fetch several pages. A per-IP budget keeps one client from
// consuming the shared upstream rate limits.
const searchLimiter = createRateLimiter({
  windowMs: 60000,
  max: 60,
  message: 'Слишком много поисковых запросов. Подождите немного.'
});

function hasOwnSite(id) {
  return Object.prototype.hasOwnProperty.call(SITES, id);
}

// Accepts a single site, `all`, `custom`, or a comma-separated list of known
// sites. Unknown values used to flow into fetchPosts() and silently answer an
// empty success page; they are a client error instead.
function resolveRequestedSite(rawSite) {
  const raw = Array.isArray(rawSite) ? rawSite.join(',') : String(rawSite ?? 'danbooru');
  const site = raw.trim().toLowerCase();
  if (!site) return '';
  if (site === 'all' || site === 'custom') return site;
  const parts = site.split(',').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 32) return '';
  if (!parts.every(hasOwnSite)) return '';
  return [...new Set(parts)].join(',');
}

function parsePageNumber(rawPage) {
  const value = Array.isArray(rawPage) ? rawPage[0] : rawPage;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, MAX_POSTS_PAGE);
}

// GET /api/resolve-post - resolves full metadata (content, complete attachments, tags) for a post
router.get('/resolve-post', async (req, res) => {
  try {
    const { site, id, postId, service, user, seriesKey, postUrl } = req.query;
    const clientAuth = parseRequestAuth(req);
    const settings = { ...getSettings(), ...clientAuth };
    const targetSite = site || 'pawchive';

    if (targetSite === 'pawchive') {
      let targetPostId = postId || id || '';
      let targetService = service || null;
      let targetUser = user || null;

      if (seriesKey) {
        const pawchiveMatch = String(seriesKey).match(/^pawchive:([^:]+):([^:]+):([^:]+)$/);
        if (pawchiveMatch) {
          targetService = targetService || pawchiveMatch[1];
          targetUser = targetUser || pawchiveMatch[2];
          targetPostId = targetPostId || pawchiveMatch[3];
        }
      }

      if (postUrl) {
        const urlMatch = String(postUrl).match(/pawchive\.pw\/([^/]+)\/user\/([^/]+)\/post\/([^/?#]+)/);
        if (urlMatch) {
          targetService = targetService || urlMatch[1];
          targetUser = targetUser || urlMatch[2];
          targetPostId = targetPostId || urlMatch[3];
        }
      }

      if (targetPostId) {
        targetPostId = String(targetPostId).replace(/^pawchive_/, '').split('_')[0];
      }

      if (!targetPostId) {
        return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      }

      const aiTagsList = settings.aiTags || [];
      const resolvedPost = await fetchPawchivePostById(targetPostId, targetService, targetUser, aiTagsList, settings);
      if (resolvedPost) {
        return res.json({ success: true, post: resolvedPost });
      }
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'kemono') {
      let targetPostId = postId || id || '';
      let targetService = service || null;
      let targetUser = user || null;

      if (seriesKey) {
        const kemonoMatch = String(seriesKey).match(/^kemono:([^:]+):([^:]+):([^:]+)$/);
        if (kemonoMatch) {
          targetService = targetService || kemonoMatch[1];
          targetUser = targetUser || kemonoMatch[2];
          targetPostId = targetPostId || kemonoMatch[3];
        }
      }

      if (postUrl) {
        const urlMatch = String(postUrl).match(/kemono\.(?:cr|su|party)\/([^/]+)\/user\/([^/]+)\/post\/([^/?#]+)/);
        if (urlMatch) {
          targetService = targetService || urlMatch[1];
          targetUser = targetUser || urlMatch[2];
          targetPostId = targetPostId || urlMatch[3];
        }
      }

      if (targetPostId) {
        targetPostId = String(targetPostId).replace(/^kemono_/, '').split('_')[0];
      }

      if (!targetPostId) {
        return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      }

      const aiTagsList = settings.aiTags || [];
      const resolvedPost = await fetchKemonoPostById(targetPostId, targetService, targetUser, aiTagsList, settings);
      if (resolvedPost) {
        return res.json({ success: true, post: resolvedPost });
      }
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'rule34' || targetSite === 'paheal') {
      let targetPostId = postId || id || '';
      if (targetPostId) {
        const isPaheal = String(targetPostId).startsWith('paheal_') || targetSite === 'paheal';
        const numId = String(targetPostId).replace(/^(?:rule34_|paheal_)/, '').split('_')[0].trim();
        targetPostId = isPaheal ? `paheal_${numId}` : numId;
      }
      if (!targetPostId) {
        return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      }
      const rawTags = req.query.tags
        ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean)
        : [];
      const aiTagsList = settings.aiTags || [];
      const resolvedPost = await fetchRule34PostById(targetPostId, aiTagsList, settings, rawTags);
      if (resolvedPost) {
        return res.json({ success: true, post: resolvedPost });
      }
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'xbooru') {
      let targetPostId = postId || id || '';
      if (targetPostId) {
        targetPostId = String(targetPostId).replace(/^xbooru_/, '').split('_')[0];
      }
      if (!targetPostId) {
        return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      }
      const rawTags = req.query.tags
        ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean)
        : [];
      const aiTagsList = settings.aiTags || [];
      const resolvedPost = await fetchXbooruPostById(targetPostId, aiTagsList, settings, rawTags);
      if (resolvedPost) {
        return res.json({ success: true, post: resolvedPost });
      }
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'danbooru') {
      let targetPostId = postId || id || '';
      if (targetPostId) targetPostId = String(targetPostId).replace(/^danbooru_/, '').split('_')[0];
      if (!targetPostId) return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      const rawTags = req.query.tags ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean) : [];
      const resolvedPost = await fetchDanbooruPostById(targetPostId, settings.aiTags || [], settings, rawTags);
      if (resolvedPost) return res.json({ success: true, post: resolvedPost });
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'gelbooru') {
      let targetPostId = postId || id || '';
      if (targetPostId) targetPostId = String(targetPostId).replace(/^gelbooru_/, '').split('_')[0];
      if (!targetPostId) return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      const rawTags = req.query.tags ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean) : [];
      const resolvedPost = await fetchGelbooruPostById(targetPostId, settings.aiTags || [], settings, rawTags);
      if (resolvedPost) return res.json({ success: true, post: resolvedPost });
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'safebooru') {
      let targetPostId = postId || id || '';
      if (targetPostId) targetPostId = String(targetPostId).replace(/^safebooru_/, '').split('_')[0];
      if (!targetPostId) return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      const rawTags = req.query.tags ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean) : [];
      const resolvedPost = await fetchSafebooruPostById(targetPostId, settings.aiTags || [], settings, rawTags);
      if (resolvedPost) return res.json({ success: true, post: resolvedPost });
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'hypnohub') {
      let targetPostId = postId || id || '';
      if (targetPostId) targetPostId = String(targetPostId).replace(/^hypnohub_/, '').split('_')[0];
      if (!targetPostId) return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      const rawTags = req.query.tags ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean) : [];
      const resolvedPost = await fetchHypnohubPostById(targetPostId, settings.aiTags || [], settings, rawTags);
      if (resolvedPost) return res.json({ success: true, post: resolvedPost });
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'tbib') {
      let targetPostId = postId || id || '';
      if (targetPostId) targetPostId = String(targetPostId).replace(/^tbib_/, '').split('_')[0];
      if (!targetPostId) return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      const rawTags = req.query.tags ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean) : [];
      const resolvedPost = await fetchTbibPostById(targetPostId, settings.aiTags || [], settings, rawTags);
      if (resolvedPost) return res.json({ success: true, post: resolvedPost });
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'yandere') {
      let targetPostId = postId || id || '';
      if (targetPostId) targetPostId = String(targetPostId).replace(/^yandere_/, '').split('_')[0];
      if (!targetPostId) return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      const rawTags = req.query.tags ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean) : [];
      const resolvedPost = await fetchMoebooruPostById('yandere', 'https://yande.re', 'Yande.re', targetPostId, settings.aiTags || [], settings, rawTags);
      if (resolvedPost) return res.json({ success: true, post: resolvedPost });
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    } else if (targetSite === 'konachan') {
      let targetPostId = postId || id || '';
      if (targetPostId) targetPostId = String(targetPostId).replace(/^konachan_/, '').split('_')[0];
      if (!targetPostId) return res.status(400).json({ success: false, message: 'Не указан ID поста' });
      const rawTags = req.query.tags ? (Array.isArray(req.query.tags) ? req.query.tags : String(req.query.tags).split(/[,\s]+/)).filter(Boolean) : [];
      const resolvedPost = await fetchMoebooruPostById('konachan', 'https://konachan.com', 'Konachan', targetPostId, settings.aiTags || [], settings, rawTags);
      if (resolvedPost) return res.json({ success: true, post: resolvedPost });
      return res.status(404).json({ success: false, message: 'Пост не найден' });
    }

    return res.status(400).json({ success: false, message: 'Сайт не поддерживается для resolve-post' });
  } catch (err) {
    logError('ResolvePost', 'Ошибка разрешения данных поста', err);
    res.status(500).json({ success: false, message: 'Ошибка разрешения данных поста' });
  }
});

// GET /api/posts
router.get('/posts', searchLimiter, async (req, res) => {
  try {
    const site = resolveRequestedSite(req.query.site);
    if (!site) {
      return res.status(400).json({
        success: false,
        site: '',
        page: 1,
        count: 0,
        posts: [],
        error: 'Неизвестный источник'
      });
    }
    const tags = req.query.tags || '';
    const page = parsePageNumber(req.query.page);
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = (Number.isFinite(requestedLimit) && requestedLimit > 0)
      ? Math.min(requestedLimit, MAX_POSTS_LIMIT)
      : 100;
    const category = req.query.category || 'new';
    const aiFilter = req.query.aiFilter || 'no-ai';
    const ratingFilter = req.query.ratingFilter || 'all';
    const typeFilter = req.query.typeFilter || 'all';
    const ageFilter = req.query.ageFilter || 'all';
    const hideFurry = req.query.hideFurry === 'true' || req.query.hideFurry === '1';
    const hidePregnant = req.query.hidePregnant === 'true' || req.query.hidePregnant === '1';
    const hideLgbt = req.query.hideLgbt === 'true' || req.query.hideLgbt === '1';
    const excludeSites = req.query.excludeSites || '';
    const customSites = req.query.customSites || '';
    const pawchiveServiceRaw = String(req.query.pawchiveService || '').trim().toLowerCase();
    const pawchiveService = /^[a-z0-9_-]+$/.test(pawchiveServiceRaw) ? pawchiveServiceRaw : '';
    const kemonoServiceRaw = String(req.query.kemonoService || '').trim().toLowerCase();
    const kemonoService = /^[a-z0-9_-]+$/.test(kemonoServiceRaw) ? kemonoServiceRaw : '';

    const clientAuth = parseRequestAuth(req);
    const baseSettings = getSettings();
    const settings = {
      ...baseSettings,
      ...clientAuth
    };

    const shouldGroupAlbums = req.query.groupAlbums !== 'false' && clientAuth.groupAlbums !== false && settings.groupAlbums !== false;
    const aiTagsList = settings.aiTags || DEFAULT_AI_TAGS;
    const cacheKey = `v5_persite_sort:${site}:${tags}:${page}:${limit}:${category}:${aiFilter}:${ratingFilter}:${typeFilter}:${ageFilter}:${hideFurry}:${hidePregnant}:${hideLgbt}:${excludeSites}:${customSites}:${pawchiveService}:${kemonoService}:albums=${req.query.groupAlbums !== 'false'}:${buildAuthCacheKey(clientAuth, settings)}`;
    const isCacheable = category !== 'random' && !req.query._t && !req.query._bust && !req.query._reload;

    const computeSearchPayload = async () => {
      logInfo('Search', `Запрос: site=${site}, tags="${tags}", page=${page}, category=${category}, rating=${ratingFilter}, type=${typeFilter}, ai=${aiFilter}, age=${ageFilter}`);

      const fetchParams = {
        tags,
        page,
        limit,
        category,
        aiFilter,
        ratingFilter,
        typeFilter,
        ageFilter,
        excludeSites,
        customSites,
        pawchiveService,
        kemonoService,
        hideFurry,
        hidePregnant,
        hideLgbt
      };
      let posts = await fetchPosts(site, fetchParams, aiTagsList, settings);

      if (category === 'top' && site !== 'all') {
        posts.sort((a, b) => (b.score || 0) - (a.score || 0));
      } else if (category === 'views' && site !== 'all') {
        posts.sort((a, b) => (b.views || b.score || 0) - (a.views || a.score || 0));
      }

      if (shouldGroupAlbums && posts.length > 0) {
        posts = groupPostsIntoAlbums(posts, { enabled: true });
      }

      if (posts.length > limit) {
        posts = posts.slice(0, limit);
      }

      logInfo('Search', `Успешно: найдено ${posts.length} постов для выдачи (лимит: ${limit}, альбомы: ${shouldGroupAlbums ? 'вкл' : 'выкл'})`);

      const responsePayload = {
        success: true,
        site,
        page,
        count: posts.length,
        posts
      };

      if (fetchParams.aliasMeta) {
        responsePayload.aliasInfo = {
          fallbackUsed: fetchParams.aliasMeta.fallbackUsed,
          substitutions: fetchParams.aliasMeta.substitutions
        };
      }

      if (category !== 'random' && posts.length > 0) {
        apiPostsCache.set(cacheKey, responsePayload);
      }

      return responsePayload;
    };

    if (isCacheable) {
      const cached = apiPostsCache.getWithMeta(cacheKey);
      if (cached && cached.value && Array.isArray(cached.value.posts) && cached.value.posts.length > 0) {
        if (!cached.stale) {
          res.setHeader('X-Cache', 'HIT');
          return res.json(cached.value);
        }
        // Serve stale immediately while coalescing one background refresh
        res.setHeader('X-Cache', 'STALE');
        void apiPostsCache.dedupe(cacheKey, computeSearchPayload).catch(() => {});
        return res.json(cached.value);
      }
    }

    const responsePayload = isCacheable
      ? await apiPostsCache.dedupe(cacheKey, computeSearchPayload)
      : await computeSearchPayload();

    res.setHeader('X-Cache', 'MISS');
    res.json(responsePayload);
  } catch (err) {
    logError('Search', `Ошибка при поиске`, err);
    if (!res.headersSent) {
      const statusCode = err?.isRateLimit ? 429 : 502;
      res.status(statusCode).json({
        success: false,
        site: resolveRequestedSite(req.query.site) || 'danbooru',
        page: parsePageNumber(req.query.page),
        count: 0,
        posts: [],
        error: err?.isRateLimit ? 'Превышен лимит запросов к источнику. Пожалуйста, подождите немного.' : 'Ошибка при загрузке постов',
        isRateLimit: Boolean(err?.isRateLimit)
      });
    }
  }
});

// GET /api/posts/album - find all parts of a series/album by parentId or Pixiv ID
router.get('/posts/album', async (req, res) => {
  try {
    const site = req.query.site || 'danbooru';
    const seriesKey = req.query.seriesKey || '';
    const parentId = req.query.parentId || '';
    const originalId = req.query.originalId || '';
    const postUrl = req.query.postUrl || '';

    const clientAuth = parseRequestAuth(req);
    const serverSettings = getSettings();
    const authKey = buildAuthCacheKey(clientAuth, serverSettings);

    const albumCacheKey = `album_v2:${site}:${seriesKey}:${parentId}:${originalId}:${postUrl}:${authKey}`;
    const cachedAlbum = apiPostsCache.get(albumCacheKey);
    if (cachedAlbum) {
      return res.json(cachedAlbum);
    }

    const responsePayload = await apiPostsCache.dedupe(albumCacheKey, async () => {
      const settings = {
        ...serverSettings,
        ...clientAuth
      };
      const aiTagsList = settings.aiTags || DEFAULT_AI_TAGS;

      let foundPostsMap = new Map();

      // Pawchive posts are self-contained archives; do not query Booru-style parent: or source: tags
      if (site === 'pawchive' || seriesKey.startsWith('pawchive:')) {
        const pawchiveMatch = seriesKey.match(/^pawchive:([^:]+):([^:]+):([^:]+)$/) ||
          (postUrl).match(/pawchive\.pw\/([^/]+)\/user\/([^/]+)\/post\/([^/?#]+)/);
        const targetPostId = pawchiveMatch ? pawchiveMatch[3] : (originalId || parentId || '').replace(/^pawchive_/, '').split('_')[0];
        const targetService = pawchiveMatch ? pawchiveMatch[1] : null;
        const targetUser = pawchiveMatch ? pawchiveMatch[2] : null;

        if (targetPostId) {
          const pPost = await fetchPawchivePostById(targetPostId, targetService, targetUser, aiTagsList, settings);
          if (pPost && Array.isArray(pPost.albumItems) && pPost.albumItems.length > 1) {
            pPost.albumItems.forEach(item => {
              if (item && item.id && !foundPostsMap.has(item.id)) {
                const clean = { ...item, content: item.content || pPost.content || '' };
                delete clean.albumItems;
                foundPostsMap.set(item.id, clean);
              }
            });
          }
        }

        const items = Array.from(foundPostsMap.values());
        const payload = {
          success: items.length > 0,
          count: items.length,
          albumItems: items
        };
        apiPostsCache.set(albumCacheKey, payload);
        return payload;
      }

      // Kemono posts are self-contained archives; do not query Booru-style parent: or source: tags
      if (site === 'kemono' || seriesKey.startsWith('kemono:')) {
        const kemonoMatch = seriesKey.match(/^kemono:([^:]+):([^:]+):([^:]+)$/) ||
          (postUrl).match(/kemono\.(?:cr|su|party)\/([^/]+)\/user\/([^/]+)\/post\/([^/?#]+)/);
        const targetPostId = kemonoMatch ? kemonoMatch[3] : (originalId || parentId || '').replace(/^kemono_/, '').split('_')[0];
        const targetService = kemonoMatch ? kemonoMatch[1] : null;
        const targetUser = kemonoMatch ? kemonoMatch[2] : null;

        if (targetPostId) {
          const kPost = await fetchKemonoPostById(targetPostId, targetService, targetUser, aiTagsList, settings);
          if (kPost && Array.isArray(kPost.albumItems) && kPost.albumItems.length > 1) {
            kPost.albumItems.forEach(item => {
              if (item && item.id && !foundPostsMap.has(item.id)) {
                const clean = { ...item, content: item.content || kPost.content || '' };
                delete clean.albumItems;
                foundPostsMap.set(item.id, clean);
              }
            });
          }
        }

        const items = Array.from(foundPostsMap.values());
        const payload = {
          success: items.length > 0,
          count: items.length,
          albumItems: items
        };
        apiPostsCache.set(albumCacheKey, payload);
        return payload;
      }

      const fetchAndCollect = async (tagQuery) => {
        if (!tagQuery) return;
        try {
          const list = await fetchPosts(site, { tags: tagQuery, page: 1, limit: 100, ratingFilter: 'all', typeFilter: 'all' }, aiTagsList, settings);
          list.forEach(p => {
            if (p && p.id && !foundPostsMap.has(p.id)) {
              const clean = { ...p };
              delete clean.albumItems;
              foundPostsMap.set(p.id, clean);
            }
          });
        } catch (err) {
          logError('AlbumSearch', `Ошибка при запросе tags="${tagQuery}"`, err);
        }
      };

      let targetPost = null;
      if (originalId && String(originalId) !== '0') {
        try {
          const targetPosts = await fetchPosts(site, { tags: `id:${originalId}`, page: 1, limit: 1, ratingFilter: 'all', typeFilter: 'all' }, aiTagsList, settings);
          if (targetPosts && targetPosts[0]) {
            targetPost = { ...targetPosts[0] };
            delete targetPost.albumItems;
            foundPostsMap.set(targetPost.id, targetPost);
          }
        } catch (err) {
          logError('AlbumSearch', `Не удалось загрузить целевой пост id:${originalId}`, err);
        }
      }

      // Run independent requests in parallel
      const pendingQueries = [];
      if (parentId && String(parentId) !== '0') {
        pendingQueries.push(fetchAndCollect(`parent:${parentId}`));
      }
      if (originalId && String(originalId) !== '0') {
        pendingQueries.push(fetchAndCollect(`parent:${originalId}`));
      }
      if (seriesKey.startsWith('pixiv:')) {
        pendingQueries.push(fetchAndCollect(seriesKey));
      } else if (seriesKey.startsWith('twitter:')) {
        const twId = seriesKey.replace('twitter:', '');
        pendingQueries.push(fetchAndCollect(`source:*status*${twId}*`));
        pendingQueries.push(fetchAndCollect(`twitter:${twId}`));
      } else if (seriesKey.startsWith('fanbox:')) {
        const fbId = seriesKey.replace('fanbox:', '');
        pendingQueries.push(fetchAndCollect(`source:*fanbox*${fbId}*`));
        pendingQueries.push(fetchAndCollect(`fanbox:${fbId}`));
      } else if (seriesKey.startsWith('fantia:')) {
        const ftId = seriesKey.replace('fantia:', '');
        pendingQueries.push(fetchAndCollect(`source:*fantia*${ftId}*`));
        pendingQueries.push(fetchAndCollect(`fantia:${ftId}`));
      } else if (seriesKey.startsWith('patreon:')) {
        const ptId = seriesKey.replace('patreon:', '');
        pendingQueries.push(fetchAndCollect(`source:*patreon*${ptId}*`));
        pendingQueries.push(fetchAndCollect(`patreon:${ptId}`));
      } else if (seriesKey.startsWith('pool:')) {
        const poolIdOnly = seriesKey.split(':').pop();
        pendingQueries.push(fetchAndCollect(`pool:${poolIdOnly}`));
      } else if (seriesKey.startsWith('cien:')) {
        const idOnly = seriesKey.replace('cien:', '');
        pendingQueries.push(fetchAndCollect(`source:*ci-en*${idOnly}*`));
      } else if (seriesKey.startsWith('gumroad:')) {
        const idOnly = seriesKey.replace('gumroad:', '');
        pendingQueries.push(fetchAndCollect(`source:*gumroad*${idOnly}*`));
      } else if (seriesKey.startsWith('boosty:')) {
        const idOnly = seriesKey.replace('boosty:', '');
        pendingQueries.push(fetchAndCollect(`source:*boosty*${idOnly}*`));
      } else if (seriesKey.startsWith('subscribestar:')) {
        const idOnly = seriesKey.replace('subscribestar:', '');
        pendingQueries.push(fetchAndCollect(`source:*subscribestar*${idOnly}*`));
      } else if (seriesKey.startsWith('aipictors:')) {
        const idOnly = seriesKey.replace('aipictors:', '');
        pendingQueries.push(fetchAndCollect(`source:*aipictors*${idOnly}*`));
      } else if (seriesKey.startsWith('weibo:')) {
        const idOnly = seriesKey.replace('weibo:', '');
        pendingQueries.push(fetchAndCollect(`source:*weibo*${idOnly}*`));
      } else if (seriesKey.startsWith('bilibili:')) {
        const idOnly = seriesKey.replace('bilibili:', '');
        pendingQueries.push(fetchAndCollect(`source:*bilibili*${idOnly}*`));
      } else if (seriesKey.startsWith('plurk:')) {
        const idOnly = seriesKey.replace('plurk:', '');
        pendingQueries.push(fetchAndCollect(`source:*plurk*${idOnly}*`));
      } else if (seriesKey.startsWith('bsky:')) {
        const idOnly = seriesKey.replace('bsky:', '');
        pendingQueries.push(fetchAndCollect(`source:*bsky*${idOnly}*`));
      }
      if (pendingQueries.length > 0) {
        await Promise.all(pendingQueries);
      }

      // Fallback requests that depend on the first results (sequential)
      if (seriesKey.startsWith('pixiv:') && foundPostsMap.size <= 1) {
        const pixivId = seriesKey.replace('pixiv:', '');
        await fetchAndCollect(`pixiv_id:${pixivId}`);
      } else if (seriesKey.startsWith('fanbox:') && foundPostsMap.size <= 1) {
        const fbId = seriesKey.replace('fanbox:', '');
        await fetchAndCollect(`fanbox_id:${fbId}`);
      } else if (seriesKey.startsWith('fantia:') && foundPostsMap.size <= 1) {
        const ftId = seriesKey.replace('fantia:', '');
        await fetchAndCollect(`fantia_id:${ftId}`);
      } else if (seriesKey.startsWith('patreon:') && foundPostsMap.size <= 1) {
        const ptId = seriesKey.replace('patreon:', '');
        await fetchAndCollect(`patreon_id:${ptId}`);
      }

      if (parentId && String(parentId) !== '0' && !foundPostsMap.has(`${site}_${parentId}`) && !foundPostsMap.has(parentId)) {
        try {
          const rootPost = await fetchPosts(site, { tags: `id:${parentId}`, page: 1, limit: 1, ratingFilter: 'all', typeFilter: 'all' }, aiTagsList, settings);
          if (rootPost && rootPost[0]) {
            const cleanRoot = { ...rootPost[0] };
            delete cleanRoot.albumItems;
            foundPostsMap.set(cleanRoot.id, cleanRoot);
            if (!targetPost) targetPost = cleanRoot;
          }
        } catch {}
      }

      if (!targetPost) {
        targetPost = foundPostsMap.get(`${site}_${originalId}`) ||
                     foundPostsMap.get(originalId) ||
                     Array.from(foundPostsMap.values())[0] || null;
      }

      const rawCandidates = Array.from(foundPostsMap.values());
      const validItems = [];

      const cleanTargetId = String(originalId || '').replace(/^[a-z0-9]+_/, '');
      const cleanParentId = String(parentId || '').replace(/^[a-z0-9]+_/, '');

      for (const p of rawCandidates) {
        const pOrigId = String(p.originalId || p.id || '').replace(/^[a-z0-9]+_/, '');
        const pParentId = p.parentId ? String(p.parentId).replace(/^[a-z0-9]+_/, '') : '';

        const isTargetPost = Boolean(cleanTargetId && pOrigId === cleanTargetId);
        const pKeys = extractAllSeriesKeys(p, site);
        const matchesSeries = Boolean(seriesKey && pKeys.includes(seriesKey));
        const isChildOfTarget = Boolean(cleanTargetId && pParentId && pParentId === cleanTargetId);
        const isParentOfTarget = Boolean(cleanParentId && pOrigId === cleanParentId);
        const isSiblingOfTarget = Boolean(cleanParentId && pParentId && pParentId === cleanParentId);

        const isRelationValid = matchesSeries || isChildOfTarget || isParentOfTarget || isSiblingOfTarget || isTargetPost;
        if (!isRelationValid) continue;

        if (targetPost && !arePostsAlbumCompatible(targetPost, p)) {
          continue;
        }

        validItems.push(p);
      }

      const compatibleItems = targetPost ? validItems.filter(p => arePostsAlbumCompatible(targetPost, p)) : validItems;
      const items = sortAlbumItems(compatibleItems);

      if (items.length > 1) {
        logInfo('AlbumSearch', `Успешно найдено ${items.length} частей серии для site=${site}`);
        const payload = {
          success: true,
          site,
          seriesKey,
          parentId,
          albumCount: items.length,
          albumItems: items
        };
        apiPostsCache.set(albumCacheKey, payload);
        return payload;
      }

      return {
        success: false,
        site,
        seriesKey,
        parentId,
        albumCount: 0,
        albumItems: []
      };
    });

    return res.json(responsePayload);
  } catch (err) {
    logError('AlbumSearch', `Ошибка при поиске альбома`, err);
    res.json({
      success: false,
      albumItems: [],
      albumCount: 0
    });
  }
});

// Extensions we are willing to write into <root>/downloads
const DOWNLOAD_EXT_ALLOWLIST = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'mp4', 'webm', 'mov', 'zip']);

// The name is rebuilt from validated pieces instead of trusting the body: joining
// raw site/id/ext let a caller walk out of downloads/ and overwrite any file the
// server process can write - including a .bat in the user's Startup folder.
function buildDownloadName(site, id, ext, isZip) {
  const rawSite = String(site ?? '');
  const rawId = String(id ?? '');
  const safeSite = /^[a-z0-9_-]{1,32}$/i.test(rawSite) ? rawSite : 'file';
  const safeId = /^[a-z0-9_-]{1,64}$/i.test(rawId) ? rawId : crypto.randomBytes(6).toString('hex');
  const rawExt = String(ext ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const safeExt = DOWNLOAD_EXT_ALLOWLIST.has(rawExt) ? rawExt : (isZip ? 'zip' : 'jpg');
  return `${safeSite}_${safeId}.${safeExt}`;
}

// POST /api/download - save a remote file to the server's downloads folder.
// Nothing in the web UI calls this (browser downloads stream straight to the
// device), so it stays behind a token.
router.post('/download', requireOwner, async (req, res) => {
  let partialPath = null;
  try {
    const { url, isZip, site, id, ext } = req.body || {};
    if (!url || typeof url !== 'string') return res.json({ success: false, error: 'URL не указан' });
    if (!(await isSafeExternalUrlResolved(url))) return res.json({ success: false, error: 'Недопустимый URL' });

    const downloadsDir = path.resolve(ROOT_DIR, 'downloads');
    if (!fs.existsSync(downloadsDir)) fs.mkdirSync(downloadsDir, { recursive: true });

    const filename = buildDownloadName(site, id, ext, isZip);
    const filePath = path.resolve(downloadsDir, filename);
    // Belt and braces: the name carries no separators any more, but confirm the
    // resolved path really landed inside downloads/
    if (path.dirname(filePath) !== downloadsDir) {
      return res.json({ success: false, error: 'Некорректное имя файла' });
    }
    partialPath = filePath;

    logInfo('Download', `Скачивание: ${sanitizeLogUrl(url)}`);
    const currentSettings = getSettings();
    // Streamed straight to disk: a large archive takes as long as it takes, so
    // only the headers get a deadline
    const response = await fetchSafe(url, {
      timeout: 60000,
      settings: currentSettings,
      site,
      streamBody: true
    });
    if (!response.ok) {
      // An unreleased response body keeps the undici socket checked out
      try { await response.body?.cancel(); } catch {}
      throw new Error(`HTTP ${response.status}`);
    }
    if (!response.body) throw new Error('Пустой ответ от источника');

    // Stream straight to disk - buffering the whole file in RAM and writing it
    // synchronously used to stall the entire event loop on big archives.
    // The transform caps the compressed size so a hostile source cannot fill
    // the disk; the partial file is removed when the limit trips.
    const maxBytes = 2 * 1024 * 1024 * 1024;
    let received = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > maxBytes) {
          cb(new Error('Файл превышает допустимый размер'));
          return;
        }
        cb(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), limiter, fs.createWriteStream(filePath));

    if (isZip) {
      logInfo('Download', `Распаковка ZIP: ${filePath}`);
      const zip = new AdmZip(filePath);
      const entries = zip.getEntries().filter(entry => !entry.isDirectory);
      const MAX_ZIP_ENTRIES = 500;
      const MAX_ZIP_TOTAL_BYTES = 1024 * 1024 * 1024;
      const MAX_ZIP_ENTRY_BYTES = 512 * 1024 * 1024;
      if (entries.length > MAX_ZIP_ENTRIES) throw new Error('Слишком много файлов в архиве');
      let uncompressed = 0;
      for (const entry of entries) {
        const size = entry.header?.size || 0;
        if (size > MAX_ZIP_ENTRY_BYTES) throw new Error('Файл в архиве превышает допустимый размер');
        uncompressed += size;
        if (uncompressed > MAX_ZIP_TOTAL_BYTES) throw new Error('Распакованный архив слишком большой');
      }
      const extractPath = path.join(downloadsDir, filename.replace(/\.[^.]+$/, '') + '_unzipped');
      for (const entry of entries) {
        const target = path.resolve(extractPath, entry.entryName);
        if (target !== path.resolve(extractPath) && !target.startsWith(path.resolve(extractPath) + path.sep)) {
          throw new Error('Архив содержит недопустимый путь');
        }
      }
      zip.extractAllTo(extractPath, true);
    }

    partialPath = null;
    res.json({ success: true, path: filePath });
  } catch (err) {
    if (partialPath) {
      try { await fs.promises.unlink(partialPath); } catch {}
    }
    logError('Download', 'Ошибка скачивания', err);
    res.json({ success: false, error: err.message });
  }
});

export default router;
