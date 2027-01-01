import crypto from 'crypto';
import { BOORU_USER_AGENT, BROWSER_USER_AGENT, SITES } from '../config/constants.js';
import { fetchSafe, safeJsonParse, discardResponse } from '../utils/network.js';
import { isDanbooruCredentialHost, hostnameMatches } from '../utils/hostPolicy.js';
import { decodeHtmlEntities } from '../utils/tagHelpers.js';
import { getKemonoAuthHeaders } from '../parsers/kemono.js';
import { logError } from '../utils/logger.js';

const MOEBOORU_PASSWORD_SALT = 'So-I-Heard-You-Like-Mupkids-?--';
const COMMENTS_CACHE_TTL_MS = 30_000;
const COMMENTS_CACHE_MAX = 120;
const COMMENT_BODY_MAX = 4000;
const FETCH_TIMEOUT_MS = 10_000;

const commentsCache = new Map();

export function clearCommentsCache() {
  commentsCache.clear();
}

function cacheKeyPrefix(site, postId) {
  return `${site}:${postId}:`;
}

function invalidatePostCommentsCache(site, postId) {
  const prefix = cacheKeyPrefix(site, postId);
  for (const key of commentsCache.keys()) {
    if (key.startsWith(prefix)) commentsCache.delete(key);
  }
}

function getCachedComments(key) {
  const entry = commentsCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    commentsCache.delete(key);
    return null;
  }
  commentsCache.delete(key);
  commentsCache.set(key, entry);
  return entry.value;
}

function setCachedComments(key, value) {
  if (commentsCache.size >= COMMENTS_CACHE_MAX && !commentsCache.has(key)) {
    commentsCache.delete(commentsCache.keys().next().value);
  }
  commentsCache.set(key, { value, expiresAt: Date.now() + COMMENTS_CACHE_TTL_MS });
}

function decodeEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return decodeHtmlEntities(
    str
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
  );
}

function stripTagsToText(html) {
  if (!html || typeof html !== 'string') return '';
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<\/?(?:p|div)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(withBreaks)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractXmlAttr(attrString, name) {
  const rx = new RegExp(`(?:^|\\s)${name}=(['"])([\\s\\S]*?)\\1`, 'i');
  const m = attrString.match(rx);
  return m ? decodeEntities(m[2]) : '';
}

function normalizeDateIso(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Match timezone-less YYYY-MM-DD HH:MM(:SS) as UTC first so timestamps don't drift by server TZ
  const mysqlMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)$/);
  if (mysqlMatch) {
    const parsedUtc = Date.parse(`${mysqlMatch[1]}T${mysqlMatch[2]}Z`);
    if (!Number.isNaN(parsedUtc)) return new Date(parsedUtc).toISOString();
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  return '';
}

function resolveAbsoluteUrl(rawUrl, baseUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = decodeEntities(rawUrl).trim();
  if (!trimmed || trimmed.startsWith('data:')) return '';
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') return resolved.href;
    return '';
  } catch {
    return '';
  }
}

function resolveEffectiveSite(site, { postId = '', postUrl = '', settings = {} } = {}) {
  const normalized = String(site || '').trim().toLowerCase();
  if (normalized === 'paheal') return 'paheal';
  if (normalized === 'rule34') {
    if (/^paheal_/i.test(String(postId || ''))) return 'paheal';
    if (postUrl) {
      try {
        if (hostnameMatches(new URL(postUrl).hostname, 'paheal.net')) return 'paheal';
      } catch {}
    }
    if (settings?.rule34Provider === 'paheal') return 'paheal';
  }
  return normalized;
}

function cleanPostIdForSite(site, rawId) {
  const str = String(rawId || '').trim();
  if (!str) return '';
  if (site === 'paheal') return str.replace(/^(?:paheal_|rule34_)/i, '').split('_')[0].trim();
  if (site === 'kemono' || site === 'pawchive') {
    return str.replace(/^(?:kemono_|pawchive_)/i, '').split('_')[0].trim();
  }
  const stripped = str.replace(new RegExp(`^${site}_`, 'i'), '').replace(/^[a-z0-9]+_/i, '');
  return stripped.split('_')[0].trim();
}

function buildAuthFingerprint(site, settings = {}) {
  let raw = '';
  if (site === 'danbooru') raw = `${settings.danbooruLogin || ''}:${settings.danbooruApiKey || ''}`;
  else if (site === 'yandere') raw = `${settings.yandereLogin || ''}:${settings.yanderePassword ? '1' : '0'}`;
  else if (site === 'konachan') raw = `${settings.konachanLogin || ''}:${settings.konachanPassword ? '1' : '0'}`;
  else if (site === 'rule34') raw = `${settings.rule34UserId || ''}:${settings.rule34ApiKey ? '1' : '0'}`;
  else if (site === 'gelbooru') raw = `${settings.gelbooruUserId || ''}:${settings.gelbooruApiKey ? '1' : '0'}`;
  else if (site === 'kemono') raw = `${settings.kemonoSession ? '1' : '0'}`;
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 10);
}

function buildDanbooruAuthHeaders(urlStr, settings = {}) {
  const headers = { 'User-Agent': BOORU_USER_AGENT, 'Accept': 'application/json' };
  const login = String(settings?.danbooruLogin || '').trim();
  const apiKey = String(settings?.danbooruApiKey || '').trim();
  if (!login || !apiKey) return headers;
  try {
    const parsed = new URL(urlStr);
    if (isDanbooruCredentialHost(parsed.hostname)) {
      headers.Authorization = `Basic ${Buffer.from(`${login}:${apiKey}`).toString('base64')}`;
    }
  } catch {}
  return headers;
}

export function getSiteCommentCapabilities(site, settings = {}, context = {}) {
  const effectiveSite = resolveEffectiveSite(site, { ...context, settings });
  const siteMeta = SITES[effectiveSite] || (effectiveSite === 'paheal' ? { name: 'Rule34 Paheal' } : null);
  const siteName = siteMeta?.name || effectiveSite;

  if (effectiveSite === 'danbooru') {
    const hasCredentials = Boolean(String(settings?.danbooruLogin || '').trim() && String(settings?.danbooruApiKey || '').trim());
    return {
      site: effectiveSite,
      siteName,
      supported: true,
      canRead: true,
      canPost: true,
      canReply: true,
      canVote: true,
      canDeleteOwn: true,
      hasCredentials,
      authHint: hasCredentials ? '' : 'Укажите логин и API ключ Danbooru в Настройках → Ключи.'
    };
  }

  if (effectiveSite === 'yandere' || effectiveSite === 'konachan') {
    const login = effectiveSite === 'yandere' ? settings?.yandereLogin : settings?.konachanLogin;
    const password = effectiveSite === 'yandere' ? settings?.yanderePassword : settings?.konachanPassword;
    const hasCredentials = Boolean(String(login || '').trim() && String(password || '').trim());
    return {
      site: effectiveSite,
      siteName,
      supported: true,
      canRead: true,
      canPost: true,
      canReply: true,
      canVote: false,
      canDeleteOwn: false,
      hasCredentials,
      authHint: hasCredentials ? '' : `Укажите логин и пароль ${siteName} в Настройках → Ключи.`
    };
  }

  if (effectiveSite === 'rule34') {
    const hasCredentials = Boolean(String(settings?.rule34ApiKey || '').trim() && String(settings?.rule34UserId || '').trim());
    return {
      site: effectiveSite,
      siteName: 'Rule34.xxx',
      supported: true,
      canRead: true,
      canPost: false,
      canReply: false,
      canVote: false,
      canDeleteOwn: false,
      hasCredentials,
      authHint: hasCredentials ? '' : 'Для чтения комментариев Rule34.xxx нужны API ключ и User ID в Настройках → Ключи.'
    };
  }

  if (['paheal', 'gelbooru', 'safebooru', 'xbooru', 'hypnohub', 'rule34video', 'kemono'].includes(effectiveSite)) {
    return {
      site: effectiveSite,
      siteName,
      supported: true,
      canRead: true,
      canPost: false,
      canReply: false,
      canVote: false,
      canDeleteOwn: false,
      hasCredentials: true,
      authHint: ''
    };
  }

  return {
    site: effectiveSite,
    siteName,
    supported: false,
    canRead: false,
    canPost: false,
    canReply: false,
    canVote: false,
    canDeleteOwn: false,
    hasCredentials: false,
    authHint: ''
  };
}

// ── Pure parsers (exported for offline unit tests) ───────────────────────────

export function parseDapiXmlComments(xmlText) {
  if (!xmlText || typeof xmlText !== 'string') return [];
  const comments = [];
  const tagRegex = /<comment\b([^>]*?)\/?>/gi;
  let match;
  while ((match = tagRegex.exec(xmlText)) !== null) {
    const attrs = match[1];
    const id = extractXmlAttr(attrs, 'id');
    const body = extractXmlAttr(attrs, 'body').replace(/\r\n/g, '\n').trim();
    if (!id || !body) continue;
    const rawDate = extractXmlAttr(attrs, 'created_at');
    comments.push({
      id: String(id),
      postId: extractXmlAttr(attrs, 'post_id'),
      author: extractXmlAttr(attrs, 'creator') || 'Anonymous',
      authorId: extractXmlAttr(attrs, 'creator_id') || '',
      authorLevel: '',
      avatarUrl: '',
      body,
      createdAt: normalizeDateIso(rawDate),
      createdAtRaw: rawDate,
      score: null,
      userVote: 0,
      isSticky: false,
      isOwn: false,
      replies: []
    });
  }
  return comments;
}

export function parseGelbooruHtmlComments(htmlText, postId = '') {
  if (!htmlText || typeof htmlText !== 'string') return [];
  const comments = [];
  const blocks = htmlText.split(/<div\s+class="commentBody[^"]*">/i);
  for (let i = 1; i < blocks.length; i++) {
    const prevChunk = blocks[i - 1];
    const block = blocks[i];

    const idMatch = block.match(/&raquo;\s*#(\d+)/i) || block.match(/id="sc(\d+)"/i) || block.match(/cflag\('(\d+)'\)/i);
    if (!idMatch) continue;
    const id = idMatch[1];

    const authorMatch = block.match(/<b[^>]*>([\s\S]*?)<\/b>/i);
    const author = authorMatch ? stripTagsToText(authorMatch[1]) || 'Anonymous' : 'Anonymous';

    const dateMatch = block.match(/commented\s+at\s+([0-9]{4}-[0-9]{2}-[0-9]{2}\s+[0-9]{2}:[0-9]{2}(?::[0-9]{2})?)/i);
    const rawDate = dateMatch ? dateMatch[1] : '';

    // Extract body between the header break and the voting/footer span
    const afterHeaderIdx = block.search(/#\d+\s*<br\s*\/?>\s*<br\s*\/?>/i);
    let bodyHtml = '';
    if (afterHeaderIdx !== -1) {
      const startSlice = block.slice(afterHeaderIdx).replace(/^#\d+\s*<br\s*\/?>\s*<br\s*\/?>/i, '');
      const footerIdx = startSlice.search(/<br\s*\/?>\s*<br\s*\/?>\s*<span\s+style="font-size:\s*\.9em;"|<span\s+class="info">/i);
      bodyHtml = footerIdx !== -1 ? startSlice.slice(0, footerIdx) : startSlice.split(/<\/div>/i)[0];
    }
    const body = stripTagsToText(bodyHtml);
    if (!body) continue;

    const scoreMatch = block.match(new RegExp(`id="sc${id}"[^>]*>\\s*(-?\\d+)\\s*<`, 'i'));
    const score = scoreMatch ? Number.parseInt(scoreMatch[1], 10) : null;

    // Look back immediately before this commentBody for profileAvatar
    const avatarTail = prevChunk.slice(-450);
    const avatarMatch = avatarTail.match(/background:\s*#?[a-f0-9]*\s*url\(['"]?([^'")]+)['"]?\)/i);
    const avatarUrl = avatarMatch ? resolveAbsoluteUrl(avatarMatch[1], 'https://gelbooru.com/') : '';

    const authorIdMatch = block.match(/page=account&amp;s=profile&amp;id=(\d+)/i) || block.match(/page=account&s=profile&id=(\d+)/i);

    comments.push({
      id: String(id),
      postId: String(postId || ''),
      author,
      authorId: authorIdMatch ? authorIdMatch[1] : '',
      authorLevel: '',
      avatarUrl,
      body,
      createdAt: normalizeDateIso(rawDate),
      createdAtRaw: rawDate,
      score: Number.isFinite(score) ? score : null,
      userVote: 0,
      isSticky: false,
      isOwn: false,
      replies: []
    });
  }
  return comments;
}

function convertHtmlBlockquotesToBBCode(html) {
  let out = String(html || '');
  let prev;
  let guard = 0;
  do {
    prev = out;
    out = out.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
      return `\n[quote]\n${inner}\n[/quote]\n`;
    });
    guard++;
  } while (out !== prev && guard < 5);
  return out;
}

export function parseMoebooruHtmlComments(htmlText, postId = '', baseUrl = 'https://yande.re') {
  if (!htmlText || typeof htmlText !== 'string') return [];
  const comments = [];
  const startRegex = /<div\s+class="comment\b[^"]*"\s+id="c(\d+)"[^>]*>/gi;
  const starts = [];
  let m;
  while ((m = startRegex.exec(htmlText)) !== null) {
    starts.push({ id: m[1], index: m.index });
  }

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const endIdx = i + 1 < starts.length ? starts[i + 1].index : Math.min(htmlText.length, start.index + 12_000);
    const chunk = htmlText.slice(start.index, endIdx);

    const authorMatch = chunk.match(/<h6[^>]*>([\s\S]*?)<\/h6>/i);
    const author = authorMatch ? stripTagsToText(authorMatch[1]) || 'Anonymous' : 'Anonymous';

    const authorIdMatch = chunk.match(/<h6[^>]*>\s*<a[^>]*href="\/user\/show\/(\d+)"/i);

    const dateTitleMatch = chunk.match(/class="date"[^>]*title="Posted at ([^"]+)"/i);
    const dateLinkMatch = chunk.match(/class="date"[^>]*>([\s\S]*?)<\/span>/i);
    const rawDate = dateTitleMatch ? decodeEntities(dateTitleMatch[1]) : (dateLinkMatch ? stripTagsToText(dateLinkMatch[1]) : '');

    const avatarMatch = chunk.match(/<img[^>]*class="avatar"[^>]*src="([^"]+)"/i);
    const avatarUrl = avatarMatch ? resolveAbsoluteUrl(avatarMatch[1], baseUrl) : '';

    const bodyStart = chunk.search(/<div\s+class="body"[^>]*>/i);
    if (bodyStart === -1) continue;
    const afterBodyOpen = chunk.slice(bodyStart).replace(/^<div\s+class="body"[^>]*>/i, '');
    const footerCut = afterBodyOpen.search(/<div\s+class="post-footer"/i);
    let bodyHtml = footerCut !== -1 ? afterBodyOpen.slice(0, footerCut) : afterBodyOpen;
    bodyHtml = bodyHtml.replace(/<\/div>\s*$/i, '');
    bodyHtml = convertHtmlBlockquotesToBBCode(bodyHtml);
    const body = stripTagsToText(bodyHtml);
    if (!body) continue;

    comments.push({
      id: String(start.id),
      postId: String(postId || ''),
      author,
      authorId: authorIdMatch ? authorIdMatch[1] : '',
      authorLevel: '',
      avatarUrl,
      body,
      createdAt: normalizeDateIso(rawDate),
      createdAtRaw: rawDate,
      score: null,
      userVote: 0,
      isSticky: false,
      isOwn: false,
      replies: []
    });
  }
  return comments;
}

export function parsePahealHtmlComments(htmlText, postId = '') {
  if (!htmlText || typeof htmlText !== 'string') return [];
  const comments = [];
  const startRegex = /<div\s+class=['"]comment['"]\s+id=['"]c(\d+)['"][^>]*>/gi;
  const starts = [];
  let m;
  while ((m = startRegex.exec(htmlText)) !== null) {
    starts.push({ id: m[1], index: m.index });
  }

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const endIdx = i + 1 < starts.length ? starts[i + 1].index : Math.min(htmlText.length, start.index + 8_000);
    const chunk = htmlText.slice(start.index, endIdx);

    const timeAttrMatch = chunk.match(/<time[^>]*datetime=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/time>/i);
    const rawDate = timeAttrMatch ? decodeEntities(timeAttrMatch[1]) : '';
    const dateLabel = timeAttrMatch ? stripTagsToText(timeAttrMatch[2]) : rawDate;

    const userMatch = chunk.match(/<(?:a|span)\s+class=['"]username['"][^>]*>([\s\S]*?)<\/(?:a|span)>/i);
    const author = userMatch ? stripTagsToText(userMatch[1]) || 'Anonymous' : 'Anonymous';

    const avatarMatch = chunk.match(/<img[^>]*class=['"][^'"]*avatar[^'"]*['"][^>]*src=['"]([^'"]+)['"]/i);
    const avatarUrl = avatarMatch ? resolveAbsoluteUrl(avatarMatch[1], 'https://rule34.paheal.net/') : '';

    const bodyMatch = chunk.match(/<span\s+class=['"]bbcode['"][^>]*>([\s\S]*?)<\/span>\s*<\/div>/i)
      || chunk.match(/<span\s+class=['"]bbcode['"][^>]*>([\s\S]*?)<\/span>/i);
    if (!bodyMatch) continue;
    const body = stripTagsToText(convertHtmlBlockquotesToBBCode(bodyMatch[1]));
    if (!body) continue;

    comments.push({
      id: String(start.id),
      postId: String(postId || ''),
      author,
      authorId: '',
      authorLevel: '',
      avatarUrl,
      body,
      createdAt: normalizeDateIso(rawDate),
      createdAtRaw: dateLabel,
      score: null,
      userVote: 0,
      isSticky: false,
      isOwn: false,
      replies: []
    });
  }
  return comments;
}

export function parseRule34VideoHtmlComments(htmlText, postId = '') {
  if (!htmlText || typeof htmlText !== 'string') return [];
  const comments = [];
  const startRegex = /<div\s+class="item\s+row[^"]*"\s+data-comment-id="(\d+)"[^>]*>/gi;
  const starts = [];
  let m;
  while ((m = startRegex.exec(htmlText)) !== null) {
    starts.push({ id: m[1], index: m.index });
  }

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const endIdx = i + 1 < starts.length ? starts[i + 1].index : Math.min(htmlText.length, start.index + 8_000);
    const chunk = htmlText.slice(start.index, endIdx);

    const authorMatch = chunk.match(/<div\s+class="inner"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i)
      || chunk.match(/<a[^>]*href="https?:\/\/(?:www\.)?rule34video\.com\/members\/\d+\/"[^>]*>([\s\S]*?)<\/a>/i);
    const author = authorMatch ? stripTagsToText(authorMatch[1]) || 'Anonymous' : 'Anonymous';

    const avatarMatch = chunk.match(/<div\s+class="user-logo"[\s\S]*?<img[^>]*src="([^"]+)"/i);
    const avatarUrl = avatarMatch ? resolveAbsoluteUrl(avatarMatch[1], 'https://rule34video.com/') : '';

    const dateMatch = chunk.match(/<div\s+class="date"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i);
    const rawDate = dateMatch ? stripTagsToText(dateMatch[1]) : '';

    // Note: live rule34video.com markup spells this class "coment-text" (single m).
    const bodyMatch = chunk.match(/<div\s+class="(?:coment|comment)-text"[^>]*>([\s\S]*?)<\/div>/i);
    if (!bodyMatch) continue;
    const body = stripTagsToText(bodyMatch[1]);
    if (!body) continue;

    comments.push({
      id: String(start.id),
      postId: String(postId || ''),
      author,
      authorId: '',
      authorLevel: '',
      avatarUrl,
      body,
      createdAt: normalizeDateIso(rawDate),
      createdAtRaw: rawDate,
      score: null,
      userVote: 0,
      isSticky: false,
      isOwn: false,
      replies: []
    });
  }
  return comments;
}

export function buildKemonoCommentTree(rawArray, postId = '') {
  if (!Array.isArray(rawArray) || rawArray.length === 0) return [];
  const byId = new Map();
  const nodes = [];

  for (const raw of rawArray) {
    if (!raw || raw.id == null) continue;
    const id = String(raw.id);
    const content = typeof raw.content === 'string' ? raw.content.replace(/\r\n/g, '\n').trim() : '';
    if (!content) continue;
    const node = {
      id,
      postId: String(postId || ''),
      parentId: raw.parent_id ? String(raw.parent_id) : null,
      author: raw.commenter_name || (raw.commenter ? `User ${raw.commenter}` : 'Anonymous'),
      authorId: raw.commenter ? String(raw.commenter) : '',
      authorLevel: '',
      avatarUrl: '',
      body: content,
      createdAt: normalizeDateIso(raw.published || ''),
      createdAtRaw: raw.published || '',
      score: null,
      userVote: 0,
      isSticky: false,
      isOwn: false,
      replies: []
    };
    byId.set(id, node);
    nodes.push(node);
  }

  const roots = [];
  for (const node of nodes) {
    if (node.parentId && node.parentId !== node.id && byId.has(node.parentId)) {
      byId.get(node.parentId).replies.push(node);
    } else {
      roots.push(node);
    }
  }

  // Clamp recursion depth and break any malformed cycles
  const sanitizeTree = (items, depth, visited) => {
    const out = [];
    for (const item of items) {
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      const clean = { ...item };
      delete clean.parentId;
      if (depth >= 6 || !Array.isArray(item.replies) || item.replies.length === 0) {
        clean.replies = [];
      } else {
        clean.replies = sanitizeTree(item.replies, depth + 1, visited);
      }
      out.push(clean);
    }
    return out;
  };

  return sanitizeTree(roots, 0, new Set());
}

export function normalizeDanbooruComments(rawArray, { votesByCommentId = null, login = '' } = {}) {
  if (!Array.isArray(rawArray)) return [];
  const loginLower = String(login || '').trim().toLowerCase();

  const list = rawArray
    .filter(c => c && c.id != null && !c.is_deleted)
    .map(c => {
      const id = String(c.id);
      const creatorName = c.creator?.name || c.creator_name || `user_${c.creator_id || 'unknown'}`;
      const level = c.creator?.level_string || '';
      const userVote = votesByCommentId?.get(id) ?? 0;
      return {
        id,
        postId: String(c.post_id || ''),
        author: creatorName,
        authorId: c.creator_id != null ? String(c.creator_id) : '',
        authorLevel: level && level !== 'Member' ? level : '',
        avatarUrl: '',
        body: String(c.body || '').replace(/\r\n/g, '\n').trim(),
        createdAt: normalizeDateIso(c.created_at || ''),
        createdAtRaw: c.created_at || '',
        score: Number.isFinite(Number(c.score)) ? Number(c.score) : 0,
        userVote,
        isSticky: Boolean(c.is_sticky),
        isOwn: Boolean(loginLower && creatorName.toLowerCase() === loginLower),
        replies: []
      };
    });

  list.sort((a, b) => {
    if (a.isSticky !== b.isSticky) return a.isSticky ? -1 : 1;
    const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
    const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
    if (ta !== tb) return ta - tb;
    return Number(a.id) - Number(b.id);
  });

  return list;
}

// ── Upstream helpers ─────────────────────────────────────────────────────────

async function resolveRule34VideoCanonicalUrl(postId, postUrl, settings) {
  if (postUrl) {
    try {
      const parsed = new URL(postUrl);
      if (hostnameMatches(parsed.hostname, 'rule34video.com')) {
        parsed.search = '';
        parsed.hash = '';
        return parsed.href;
      }
    } catch {}
  }
  // Rule34Video returns 404 on bare /video/<id>/ but 301-redirects /video/<id>/v/ to the canonical slug.
  const bareUrl = `https://rule34video.com/video/${encodeURIComponent(postId)}/v/`;
  const res = await fetchSafe(bareUrl, {
    method: 'GET',
    redirect: 'manual',
    timeout: FETCH_TIMEOUT_MS,
    headers: { 'User-Agent': BROWSER_USER_AGENT },
    settings,
    site: 'rule34video'
  });
  await discardResponse(res);
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location');
    if (location) {
      try {
        const target = new URL(location, bareUrl);
        if (hostnameMatches(target.hostname, 'rule34video.com')) {
          target.search = '';
          target.hash = '';
          return target.href;
        }
      } catch {}
    }
  }
  return bareUrl;
}

function parseKemonoTarget({ postId, seriesKey, postUrl, service, user }) {
  let targetService = service || '';
  let targetUser = user || '';
  let targetPostId = postId || '';

  if (seriesKey) {
    const m = String(seriesKey).match(/^kemono:([^:]+):([^:]+):([^:]+)$/);
    if (m) {
      targetService = targetService || m[1];
      targetUser = targetUser || m[2];
      targetPostId = targetPostId || m[3];
    }
  }
  if (postUrl) {
    const m = String(postUrl).match(/kemono\.(?:cr|su|party)\/([^/]+)\/user\/([^/]+)\/post\/([^/?#]+)/);
    if (m) {
      targetService = targetService || m[1];
      targetUser = targetUser || m[2];
      targetPostId = targetPostId || m[3];
    }
  }
  targetPostId = cleanPostIdForSite('kemono', targetPostId);
  return { service: targetService, user: targetUser, postId: targetPostId };
}

function countCommentsTree(list) {
  let total = 0;
  for (const item of list) {
    total += 1;
    if (Array.isArray(item.replies) && item.replies.length > 0) {
      total += countCommentsTree(item.replies);
    }
  }
  return total;
}

function extractDanbooruErrorMessage(rawText, fallback) {
  const data = safeJsonParse(rawText, null);
  if (data) {
    if (typeof data.message === 'string' && data.message.trim()) return data.message.trim();
    if (data.errors && typeof data.errors === 'object') {
      const first = Object.entries(data.errors)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
        .join('; ');
      if (first) return first;
    }
  }
  return fallback;
}

// ── Public service functions ─────────────────────────────────────────────────

export async function fetchPostComments({ site, postId, seriesKey = '', postUrl = '', service = '', user = '', refresh = false, settings = {} }) {
  const effectiveSite = resolveEffectiveSite(site, { postId, postUrl, settings });
  const capabilities = getSiteCommentCapabilities(effectiveSite, settings, { postId, postUrl });
  const cleanId = cleanPostIdForSite(effectiveSite, postId);

  if (!capabilities.supported) {
    return {
      success: true,
      supported: false,
      site: effectiveSite,
      postId: cleanId,
      comments: [],
      count: 0,
      needsAuth: false,
      authMessage: '',
      capabilities
    };
  }

  if (effectiveSite === 'rule34' && !capabilities.hasCredentials) {
    return {
      success: true,
      supported: true,
      site: effectiveSite,
      postId: cleanId,
      comments: [],
      count: 0,
      needsAuth: true,
      authMessage: capabilities.authHint,
      capabilities
    };
  }

  const authHash = buildAuthFingerprint(effectiveSite, settings);
  const cacheKey = `${cacheKeyPrefix(effectiveSite, cleanId)}${authHash}`;
  if (!refresh) {
    const cached = getCachedComments(cacheKey);
    if (cached) return cached;
  }

  let comments = [];

  if (effectiveSite === 'danbooru') {
    const url = `https://danbooru.donmai.us/comments.json?group_by=comment&search[post_id]=${encodeURIComponent(cleanId)}&search[is_deleted]=false&limit=100&only=id,created_at,updated_at,post_id,creator_id,body,score,is_deleted,is_sticky,creator[id,name,level_string]`;
    const res = await fetchSafe(url, {
      timeout: FETCH_TIMEOUT_MS,
      headers: buildDanbooruAuthHeaders(url, settings),
      settings,
      site: 'danbooru'
    });
    if (!res.ok) {
      await discardResponse(res);
      throw new Error(`Danbooru вернул HTTP ${res.status}`);
    }
    const raw = safeJsonParse(await res.text(), []);
    let votesByCommentId = null;
    const login = String(settings?.danbooruLogin || '').trim();
    const apiKey = String(settings?.danbooruApiKey || '').trim();
    const commentIds = Array.isArray(raw) ? raw.filter(c => c && c.id != null && !c.is_deleted).map(c => c.id) : [];

    if (login && apiKey && commentIds.length > 0) {
      try {
        const voteUrl = `https://danbooru.donmai.us/comment_votes.json?search[comment_id]=${commentIds.join(',')}&search[user_name]=${encodeURIComponent(login)}&search[is_deleted]=false&limit=100`;
        const voteRes = await fetchSafe(voteUrl, {
          timeout: FETCH_TIMEOUT_MS,
          headers: buildDanbooruAuthHeaders(voteUrl, settings),
          settings,
          site: 'danbooru'
        });
        if (voteRes.ok) {
          const votes = safeJsonParse(await voteRes.text(), []);
          if (Array.isArray(votes)) {
            votesByCommentId = new Map();
            for (const v of votes) {
              if (v && v.comment_id != null && Number.isFinite(Number(v.score))) {
                votesByCommentId.set(String(v.comment_id), Number(v.score) > 0 ? 1 : (Number(v.score) < 0 ? -1 : 0));
              }
            }
          }
        } else {
          await discardResponse(voteRes);
        }
      } catch (err) {
        logError('Comments', 'Не удалось загрузить голоса комментариев Danbooru', err);
      }
    }

    comments = normalizeDanbooruComments(raw, { votesByCommentId, login });
  } else if (effectiveSite === 'yandere' || effectiveSite === 'konachan') {
    const baseUrl = effectiveSite === 'yandere' ? 'https://yande.re' : 'https://konachan.com';
    const url = `${baseUrl}/post/show/${encodeURIComponent(cleanId)}`;
    const res = await fetchSafe(url, {
      timeout: FETCH_TIMEOUT_MS,
      headers: { 'User-Agent': BROWSER_USER_AGENT },
      settings,
      site: effectiveSite
    });
    if (res.status === 404) {
      await discardResponse(res);
      comments = [];
    } else if (!res.ok) {
      await discardResponse(res);
      throw new Error(`${capabilities.siteName} вернул HTTP ${res.status}`);
    } else {
      comments = parseMoebooruHtmlComments(await res.text(), cleanId, baseUrl);
    }
  } else if (effectiveSite === 'rule34') {
    const apiKey = encodeURIComponent(String(settings.rule34ApiKey).trim());
    const userId = encodeURIComponent(String(settings.rule34UserId).trim());
    const url = `https://api.rule34.xxx/index.php?page=dapi&s=comment&q=index&post_id=${encodeURIComponent(cleanId)}&api_key=${apiKey}&user_id=${userId}`;
    const res = await fetchSafe(url, {
      timeout: FETCH_TIMEOUT_MS,
      headers: { 'User-Agent': BROWSER_USER_AGENT, 'Referer': 'https://rule34.xxx/' },
      settings,
      site: 'rule34'
    });
    if (!res.ok) {
      await discardResponse(res);
      throw new Error(`Rule34.xxx вернул HTTP ${res.status}`);
    }
    const text = await res.text();
    if (/<error>/i.test(text)) {
      const msgMatch = text.match(/<error>([\s\S]*?)<\/error>/i);
      const authMessage = msgMatch ? decodeEntities(msgMatch[1]).trim() : capabilities.authHint;
      return {
        success: true,
        supported: true,
        site: effectiveSite,
        postId: cleanId,
        comments: [],
        count: 0,
        needsAuth: true,
        authMessage: authMessage || capabilities.authHint,
        capabilities: { ...capabilities, hasCredentials: false }
      };
    }
    comments = parseDapiXmlComments(text);
  } else if (effectiveSite === 'paheal') {
    const url = `https://rule34.paheal.net/post/view/${encodeURIComponent(cleanId)}`;
    const res = await fetchSafe(url, {
      timeout: FETCH_TIMEOUT_MS,
      headers: { 'User-Agent': BROWSER_USER_AGENT, 'Referer': 'https://rule34.paheal.net/' },
      settings,
      site: 'rule34'
    });
    if (res.status === 404) {
      await discardResponse(res);
      comments = [];
    } else if (!res.ok) {
      await discardResponse(res);
      throw new Error(`Rule34 Paheal вернул HTTP ${res.status}`);
    } else {
      comments = parsePahealHtmlComments(await res.text(), cleanId);
    }
  } else if (effectiveSite === 'gelbooru') {
    let loaded = false;
    if (settings?.gelbooruApiKey && settings?.gelbooruUserId) {
      try {
        const dapiUrl = `https://gelbooru.com/index.php?page=dapi&s=comment&q=index&post_id=${encodeURIComponent(cleanId)}&api_key=${encodeURIComponent(String(settings.gelbooruApiKey).trim())}&user_id=${encodeURIComponent(String(settings.gelbooruUserId).trim())}`;
        const dapiRes = await fetchSafe(dapiUrl, {
          timeout: FETCH_TIMEOUT_MS,
          headers: { 'User-Agent': BROWSER_USER_AGENT, 'Referer': 'https://gelbooru.com/' },
          settings,
          site: 'gelbooru'
        });
        if (dapiRes.ok) {
          const text = await dapiRes.text();
          if (!/<error>/i.test(text) && (text.includes('<comments') || text.includes('<comment'))) {
            comments = parseDapiXmlComments(text);
            loaded = true;
          }
        } else {
          await discardResponse(dapiRes);
        }
      } catch {}
    }
    if (!loaded) {
      const htmlUrl = `https://gelbooru.com/index.php?page=post&s=view&id=${encodeURIComponent(cleanId)}`;
      const htmlRes = await fetchSafe(htmlUrl, {
        timeout: FETCH_TIMEOUT_MS,
        headers: { 'User-Agent': BROWSER_USER_AGENT, 'Referer': 'https://gelbooru.com/' },
        settings,
        site: 'gelbooru'
      });
      if (!htmlRes.ok) {
        await discardResponse(htmlRes);
        throw new Error(`Gelbooru вернул HTTP ${htmlRes.status}`);
      }
      comments = parseGelbooruHtmlComments(await htmlRes.text(), cleanId);
    }
  } else if (effectiveSite === 'safebooru' || effectiveSite === 'xbooru' || effectiveSite === 'hypnohub') {
    const base = SITES[effectiveSite].baseUrl;
    const url = `${base}/index.php?page=dapi&s=comment&q=index&post_id=${encodeURIComponent(cleanId)}`;
    const res = await fetchSafe(url, {
      timeout: FETCH_TIMEOUT_MS,
      headers: { 'User-Agent': BROWSER_USER_AGENT },
      settings,
      site: effectiveSite
    });
    if (!res.ok) {
      await discardResponse(res);
      throw new Error(`${capabilities.siteName} вернул HTTP ${res.status}`);
    }
    comments = parseDapiXmlComments(await res.text());
  } else if (effectiveSite === 'rule34video') {
    const canonicalUrl = await resolveRule34VideoCanonicalUrl(cleanId, postUrl, settings);
    const urlObj = new URL(canonicalUrl);
    urlObj.searchParams.set('mode', 'async');
    urlObj.searchParams.set('function', 'get_block');
    urlObj.searchParams.set('block_id', 'video_comments_video_comments');
    urlObj.searchParams.set('from_comments', '1');
    const res = await fetchSafe(urlObj.href, {
      timeout: FETCH_TIMEOUT_MS,
      headers: { 'User-Agent': BROWSER_USER_AGENT, 'Referer': canonicalUrl },
      settings,
      site: 'rule34video'
    });
    if (res.status === 404) {
      await discardResponse(res);
      comments = [];
    } else if (!res.ok) {
      await discardResponse(res);
      throw new Error(`Rule34Video вернул HTTP ${res.status}`);
    } else {
      comments = parseRule34VideoHtmlComments(await res.text(), cleanId);
    }
  } else if (effectiveSite === 'kemono') {
    const target = parseKemonoTarget({ postId: cleanId, seriesKey, postUrl, service, user });
    if (!target.service || !target.user || !target.postId) {
      return {
        success: true,
        supported: true,
        site: effectiveSite,
        postId: cleanId,
        comments: [],
        count: 0,
        needsAuth: false,
        authMessage: '',
        capabilities
      };
    }
    const headers = await getKemonoAuthHeaders(settings);
    const url = `https://kemono.cr/api/v1/${encodeURIComponent(target.service)}/user/${encodeURIComponent(target.user)}/post/${encodeURIComponent(target.postId)}/comments`;
    const res = await fetchSafe(url, {
      timeout: FETCH_TIMEOUT_MS,
      headers,
      settings,
      site: 'kemono'
    });
    if (res.status === 404) {
      // Kemono returns 404 when a post has zero archived comments
      await discardResponse(res);
      comments = [];
    } else if (!res.ok) {
      await discardResponse(res);
      throw new Error(`Kemono вернул HTTP ${res.status}`);
    } else {
      const raw = safeJsonParse(await res.text(), []);
      comments = buildKemonoCommentTree(raw, target.postId);
    }
  }

  const payload = {
    success: true,
    supported: true,
    site: effectiveSite,
    postId: cleanId,
    comments,
    count: countCommentsTree(comments),
    needsAuth: false,
    authMessage: '',
    capabilities
  };

  setCachedComments(cacheKey, payload);
  return payload;
}

export async function createPostComment({ site, postId, body, settings = {} }) {
  const effectiveSite = resolveEffectiveSite(site, { postId, settings });
  const capabilities = getSiteCommentCapabilities(effectiveSite, settings, { postId });
  const cleanId = cleanPostIdForSite(effectiveSite, postId);
  const text = String(body || '').trim();

  if (!capabilities.supported || !capabilities.canPost) {
    return { success: false, status: 400, message: `Отправка комментариев не поддерживается для ${capabilities.siteName}` };
  }
  if (!text) {
    return { success: false, status: 400, message: 'Текст комментария не может быть пустым' };
  }
  if (text.length > COMMENT_BODY_MAX) {
    return { success: false, status: 400, message: `Комментарий слишком длинный (макс. ${COMMENT_BODY_MAX} символов)` };
  }

  if (effectiveSite === 'danbooru') {
    const login = String(settings?.danbooruLogin || '').trim();
    const apiKey = String(settings?.danbooruApiKey || '').trim();
    if (!login || !apiKey) {
      return { success: false, status: 401, message: 'Укажите логин и API ключ Danbooru в Настройках → Ключи.' };
    }
    const numericId = Number.parseInt(cleanId, 10);
    if (!Number.isFinite(numericId) || numericId <= 0) {
      return { success: false, status: 400, message: 'Некорректный ID поста Danbooru' };
    }

    const url = 'https://danbooru.donmai.us/comments.json';
    const res = await fetchSafe(url, {
      method: 'POST',
      timeout: FETCH_TIMEOUT_MS,
      headers: {
        ...buildDanbooruAuthHeaders(url, settings),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ comment: { post_id: numericId, body: text } }),
      settings,
      site: 'danbooru'
    });
    const rawText = await res.text();
    if (!res.ok) {
      const msg = extractDanbooruErrorMessage(rawText, `Danbooru вернул HTTP ${res.status}`);
      return { success: false, status: res.status === 401 ? 401 : (res.status === 403 ? 403 : 422), message: msg };
    }
    const created = safeJsonParse(rawText, null);
    invalidatePostCommentsCache('danbooru', cleanId);
    const normalized = created && created.id != null
      ? normalizeDanbooruComments([{ ...created, creator: created.creator || { name: login } }], { login })[0]
      : null;
    return { success: true, site: 'danbooru', postId: cleanId, comment: normalized };
  }

  if (effectiveSite === 'yandere' || effectiveSite === 'konachan') {
    const isYandere = effectiveSite === 'yandere';
    const baseUrl = isYandere ? 'https://yande.re' : 'https://konachan.com';
    const login = String(isYandere ? (settings?.yandereLogin || '') : (settings?.konachanLogin || '')).trim();
    const password = String(isYandere ? (settings?.yanderePassword || '') : (settings?.konachanPassword || '')).trim();
    if (!login || !password) {
      return { success: false, status: 401, message: `Укажите логин и пароль ${capabilities.siteName} в Настройках → Ключи.` };
    }
    const passHash = crypto.createHash('sha1').update(`${MOEBOORU_PASSWORD_SALT}${password}--`).digest('hex');
    const form = new URLSearchParams();
    form.set('comment[post_id]', cleanId);
    form.set('comment[body]', text);
    form.set('comment[anonymous]', '0');
    form.set('login', login);
    form.set('password_hash', passHash);

    const url = `${baseUrl}/comment/create.json`;
    const res = await fetchSafe(url, {
      method: 'POST',
      timeout: FETCH_TIMEOUT_MS,
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Accept': 'application/json'
      },
      body: form.toString(),
      settings,
      site: effectiveSite
    });
    const rawText = await res.text();
    const data = safeJsonParse(rawText, null);
    if (!res.ok || data?.success === false) {
      const reason = data?.reason || data?.message || `${capabilities.siteName} вернул HTTP ${res.status}`;
      return { success: false, status: res.status === 401 ? 401 : (res.status === 403 ? 403 : 422), message: reason };
    }
    invalidatePostCommentsCache(effectiveSite, cleanId);
    return {
      success: true,
      site: effectiveSite,
      postId: cleanId,
      comment: data?.comment ? {
        id: String(data.comment.id || Date.now()),
        postId: cleanId,
        author: login,
        authorId: '',
        authorLevel: '',
        avatarUrl: '',
        body: text,
        createdAt: new Date().toISOString(),
        createdAtRaw: new Date().toISOString(),
        score: null,
        userVote: 0,
        isSticky: false,
        isOwn: true,
        replies: []
      } : null
    };
  }

  return { success: false, status: 400, message: `Отправка комментариев не поддерживается для ${capabilities.siteName}` };
}

export async function votePostComment({ site, postId, commentId, score, settings = {} }) {
  const effectiveSite = resolveEffectiveSite(site, { postId, settings });
  const cleanId = cleanPostIdForSite(effectiveSite, postId);
  const cleanCommentId = String(commentId || '').trim();

  if (effectiveSite !== 'danbooru') {
    return { success: false, status: 400, message: 'Голосование за комментарии поддерживается только на Danbooru' };
  }
  if (!/^\d+$/.test(cleanCommentId)) {
    return { success: false, status: 400, message: 'Некорректный ID комментария' };
  }
  const numericScore = Number(score);
  if (![-1, 0, 1].includes(numericScore)) {
    return { success: false, status: 400, message: 'Оценка должна быть -1, 0 или 1' };
  }

  const login = String(settings?.danbooruLogin || '').trim();
  const apiKey = String(settings?.danbooruApiKey || '').trim();
  if (!login || !apiKey) {
    return { success: false, status: 401, message: 'Укажите логин и API ключ Danbooru в Настройках → Ключи.' };
  }

  const voteUrl = `https://danbooru.donmai.us/comments/${encodeURIComponent(cleanCommentId)}/votes.json`;
  const headers = buildDanbooruAuthHeaders(voteUrl, settings);

  if (numericScore === 0) {
    const res = await fetchSafe(voteUrl, {
      method: 'DELETE',
      timeout: FETCH_TIMEOUT_MS,
      headers,
      settings,
      site: 'danbooru'
    });
    const rawText = await res.text();
    if (!res.ok && res.status !== 204 && res.status !== 404) {
      return { success: false, status: res.status === 401 ? 401 : 422, message: extractDanbooruErrorMessage(rawText, `Danbooru вернул HTTP ${res.status}`) };
    }
    invalidatePostCommentsCache('danbooru', cleanId);
    return { success: true, commentId: cleanCommentId, userVote: 0 };
  }

  const sendVote = () => fetchSafe(voteUrl, {
    method: 'POST',
    timeout: FETCH_TIMEOUT_MS,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ score: numericScore }),
    settings,
    site: 'danbooru'
  });

  let res = await sendVote();
  if (res.status === 422) {
    await discardResponse(res);
    const delRes = await fetchSafe(voteUrl, {
      method: 'DELETE',
      timeout: FETCH_TIMEOUT_MS,
      headers,
      settings,
      site: 'danbooru'
    });
    await discardResponse(delRes);
    res = await sendVote();
  }

  const rawText = await res.text();
  if (!res.ok) {
    return { success: false, status: res.status === 401 ? 401 : (res.status === 403 ? 403 : 422), message: extractDanbooruErrorMessage(rawText, `Danbooru вернул HTTP ${res.status}`) };
  }
  invalidatePostCommentsCache('danbooru', cleanId);
  return { success: true, commentId: cleanCommentId, userVote: numericScore };
}

export async function deletePostComment({ site, postId, commentId, settings = {} }) {
  const effectiveSite = resolveEffectiveSite(site, { postId, settings });
  const cleanId = cleanPostIdForSite(effectiveSite, postId);
  const cleanCommentId = String(commentId || '').trim();

  if (effectiveSite !== 'danbooru') {
    return { success: false, status: 400, message: 'Удаление комментариев поддерживается только на Danbooru' };
  }
  if (!/^\d+$/.test(cleanCommentId)) {
    return { success: false, status: 400, message: 'Некорректный ID комментария' };
  }

  const login = String(settings?.danbooruLogin || '').trim();
  const apiKey = String(settings?.danbooruApiKey || '').trim();
  if (!login || !apiKey) {
    return { success: false, status: 401, message: 'Укажите логин и API ключ Danbooru в Настройках → Ключи.' };
  }

  const url = `https://danbooru.donmai.us/comments/${encodeURIComponent(cleanCommentId)}.json`;
  const res = await fetchSafe(url, {
    method: 'DELETE',
    timeout: FETCH_TIMEOUT_MS,
    headers: buildDanbooruAuthHeaders(url, settings),
    settings,
    site: 'danbooru'
  });
  const rawText = await res.text();
  if (!res.ok && res.status !== 204) {
    return { success: false, status: res.status === 401 ? 401 : (res.status === 403 ? 403 : 422), message: extractDanbooruErrorMessage(rawText, `Danbooru вернул HTTP ${res.status}`) };
  }
  invalidatePostCommentsCache('danbooru', cleanId);
  return { success: true, commentId: cleanCommentId };
}
