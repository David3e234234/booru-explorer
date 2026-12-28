import express from 'express';
import fs from 'fs';
import crypto from 'crypto';
import { SITES, BROWSER_USER_AGENT } from '../config/constants.js';
import { getSettings } from '../services/storageService.js';
import { getPawchiveServices } from '../parsers/pawchive.js';
import { getKemonoServices } from '../parsers/kemono.js';
import { resolveAuthorCreators } from '../services/creatorResolverService.js';
import { fetchSafe, safeJsonParse, normalizeProxyUrl } from '../utils/network.js';
import { requireOwner } from '../services/userService.js';
import { sanitizeLogUrl } from '../utils/hostPolicy.js';
import { logInfo, logError } from '../utils/logger.js';
import { parseRequestAuth } from '../utils/settingsValidation.js';
import { extractSessionToken } from '../services/siteSessionService.js';

const router = express.Router();

const AUTH_TEST_TIMEOUT_MS = 8000;
const MOEBOORU_PASSWORD_SALT = 'So-I-Heard-You-Like-Mupkids-?--';

const sitesPayloadJson = JSON.stringify({ sites: Object.values(SITES) });
const sitesEtag = `W/"${crypto.createHash('sha1').update(sitesPayloadJson).digest('hex').slice(0, 16)}"`;

let packageVersion = '0.2.0';
try {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  if (pkg.version) packageVersion = pkg.version;
} catch {}

function hasOwnSite(id) {
  return Object.prototype.hasOwnProperty.call(SITES, id);
}

async function readJsonSafe(res) {
  try {
    return safeJsonParse(await res.text(), null);
  } catch {
    return null;
  }
}

async function runAuthTest(site, creds, settings = {}) {
  const login = String(creds.login || '').trim();
  const apiKey = String(creds.apiKey || '').trim();
  const userId = String(creds.userId || '').trim();
  const password = String(creds.password || '').trim();

  if (site === 'danbooru') {
    if (!login || !apiKey) return { success: false, message: 'Введите логин и API ключ Danbooru' };
    let res;
    try {
      res = await fetchSafe(`https://danbooru.donmai.us/profile.json?login=${encodeURIComponent(login)}&api_key=${encodeURIComponent(apiKey)}`, {
        timeout: AUTH_TEST_TIMEOUT_MS,
        settings,
        site: 'danbooru'
      });
    } catch {
      return { success: false, message: 'Danbooru недоступен' };
    }
    if (res.status === 401 || res.status === 403) return { success: false, message: 'Danbooru: неверный логин или API ключ' };
    if (res.ok) {
      const data = await readJsonSafe(res);
      if (data && data.name) return { success: true, message: `Danbooru: вход выполнен как ${data.name}` };
      return { success: false, message: 'Danbooru: неожиданный ответ сервера' };
    }
    return { success: false, message: `Danbooru: ошибка сайта (HTTP ${res.status})` };
  }

  if (site === 'konachan' || site === 'yandere') {
    const siteName = site === 'yandere' ? 'Yande.re' : 'Konachan';
    const base = site === 'yandere' ? 'https://yande.re' : 'https://konachan.com';
    if (!login || !password) return { success: false, message: `Введите логин и пароль ${siteName}` };
    const hash = crypto.createHash('sha1').update(`${MOEBOORU_PASSWORD_SALT}${password}--`).digest('hex');
    let res;
    try {
      res = await fetchSafe(`${base}/user/show.json?name=${encodeURIComponent(login)}&login=${encodeURIComponent(login)}&password_hash=${hash}`, {
        timeout: AUTH_TEST_TIMEOUT_MS,
        settings,
        site
      });
    } catch {
      return { success: false, message: `${siteName} недоступен` };
    }
    if (res.status === 401 || res.status === 403) return { success: false, message: `${siteName}: неверный логин или пароль` };
    if (res.ok) {
      const data = await readJsonSafe(res);
      if (data && data.name) return { success: true, message: `${siteName}: вход выполнен как ${data.name}` };
    }
    if (res.status === 406 || res.status === 404) return { success: true, message: `${siteName}: вход выполнен как ${login}` };
    return { success: false, message: `${siteName}: ошибка сайта (HTTP ${res.status})` };
  }

  if (site === 'gelbooru') {
    if (!apiKey || !userId) return { success: false, message: 'Введите API ключ и User ID Gelbooru' };
    let res;
    try {
      res = await fetchSafe(`https://gelbooru.com/index.php?page=dapi&s=post&q=index&json=1&limit=1&tags=1girl&api_key=${encodeURIComponent(apiKey)}&user_id=${encodeURIComponent(userId)}`, {
        timeout: AUTH_TEST_TIMEOUT_MS,
        headers: { 'Referer': 'https://gelbooru.com/' },
        settings,
        site: 'gelbooru'
      });
    } catch {
      return { success: false, message: 'Gelbooru недоступен' };
    }
    if (res.ok) {
      const data = await readJsonSafe(res);
      if (data && (data['@attributes'] || Array.isArray(data.posts))) return { success: true, message: 'Gelbooru: ключ принят' };
      return { success: false, message: 'Gelbooru: неверный API ключ или User ID' };
    }
    if (res.status === 401 || res.status === 403) return { success: false, message: 'Gelbooru: неверный API ключ или User ID' };
    return { success: false, message: `Gelbooru: ошибка сайта (HTTP ${res.status})` };
  }

  if (site === 'rule34') {
    if (!apiKey || !userId) return { success: false, message: 'Введите API ключ и User ID Rule34' };
    let res;
    try {
      res = await fetchSafe(`https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&limit=1&tags=1girl&api_key=${encodeURIComponent(apiKey)}&user_id=${encodeURIComponent(userId)}`, {
        timeout: AUTH_TEST_TIMEOUT_MS,
        headers: { 'Referer': 'https://rule34.xxx/' },
        settings,
        site: 'rule34'
      });
    } catch {
      return { success: false, message: 'Rule34 недоступен' };
    }
    if (res.ok) {
      const data = await readJsonSafe(res);
      if (Array.isArray(data)) return { success: true, message: 'Rule34: ключ принят' };
      return { success: false, message: 'Rule34: неверный API ключ или User ID' };
    }
    if (res.status === 401 || res.status === 403) return { success: false, message: 'Rule34: неверный API ключ или User ID' };
    return { success: false, message: `Rule34: ошибка сайта (HTTP ${res.status})` };
  }

  if (site === 'pawchive' || site === 'kemono') {
    const label = site === 'pawchive' ? 'Pawchive' : 'Kemono';
    const sessionToken = extractSessionToken(creds.session || settings[`${site}Session`]);
    if (!sessionToken) {
      return { success: false, message: `Введите Session Token ${label}` };
    }

    const base = site === 'pawchive' ? 'https://pawchive.pw' : 'https://kemono.cr';
    const headers = { 'Cookie': `session=${sessionToken}` };
    if (site === 'kemono') headers.Accept = 'text/css';

    let res;
    try {
      res = await fetchSafe(`${base}/api/v1/account/favorites`, {
        timeout: AUTH_TEST_TIMEOUT_MS,
        headers,
        settings,
        site
      });
    } catch (err) {
      return { success: false, message: `${label} недоступен (${err.message || 'сеть'})` };
    }
    if (res.status === 401) return { success: false, message: `${label}: неверные данные входа или сессия истекла` };
    if (res.status === 403) return { success: false, message: `${label}: доступ заблокирован (HTTP 403). Попробуйте прокси` };
    if (res.ok) {
      const data = await readJsonSafe(res);
      const count = Array.isArray(data) ? data.length : (Array.isArray(data?.posts) ? data.posts.length : 0);
      return { success: true, message: `${label}: сессия активна (в избранном постов: ${count})` };
    }
    if (res.status === 404 && site === 'kemono') {
      try {
        const accRes = await fetchSafe(`${base}/api/v1/account`, {
          timeout: AUTH_TEST_TIMEOUT_MS,
          headers,
          settings,
          site
        });
        if (accRes.ok) {
          const accData = await readJsonSafe(accRes);
          const name = accData?.username || accData?.name || '';
          return { success: true, message: name ? `${label}: вход выполнен как ${name}` : `${label}: сессия активна` };
        }
      } catch {}
    }
    return { success: false, message: `${label}: ошибка сайта (HTTP ${res.status})` };
  }

  return { success: false, message: 'Для этого сайта нет данных для проверки' };
}

// GET /api/sites - static registry with weak ETag support
router.get('/sites', (req, res) => {
  res.setHeader('ETag', sitesEtag);
  if (req.headers['if-none-match'] === sitesEtag) {
    return res.status(304).end();
  }
  res.type('application/json').send(sitesPayloadJson);
});

// GET /api/pawchive-services - active Pawchive platforms for the dropdown
router.get('/pawchive-services', async (req, res) => {
  try {
    const services = await getPawchiveServices();
    res.json({ success: true, services });
  } catch (err) {
    logError('Search', 'Ошибка получения списка платформ Pawchive', err);
    res.json({ success: false, services: [] });
  }
});

// GET /api/kemono-services - active Kemono platforms for the dropdown
router.get('/kemono-services', async (req, res) => {
  try {
    const services = await getKemonoServices();
    res.json({ success: true, services });
  } catch (err) {
    logError('Search', 'Ошибка получения списка платформ Kemono', err);
    res.json({ success: false, services: [] });
  }
});

// GET /api/version
router.get('/version', (req, res) => {
  res.json({
    version: packageVersion,
    buildTime: '2026-12-28',
    features: ['bootstrap-api', 'brotli-compression', 'swr-single-flight-cache', 'gruvbox-olive-ui', 'css-js-bundle']
  });
});

// GET /api/resolve-author-creators - searches Kemono and Pawchive directories for matching creators
router.get('/resolve-author-creators', async (req, res) => {
  try {
    const { author, source, site, originalId } = req.query;
    const clientAuth = parseRequestAuth(req);
    const settings = { ...getSettings(), ...clientAuth };

    const data = await resolveAuthorCreators({
      author: author || '',
      source: source || '',
      site: site || '',
      originalId: originalId || '',
      settings
    });

    res.json(data);
  } catch (err) {
    logError('ResolveAuthorCreators', 'Ошибка поиска автора на Kemono / Pawchive', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/sites/auth-test - validate board credentials typed in settings
router.post('/sites/auth-test', async (req, res) => {
  try {
    const { site } = req.body || {};
    if (!site || typeof site !== 'string' || !hasOwnSite(site)) {
      return res.status(400).json({ success: false, message: 'Неизвестный сайт' });
    }
    const settings = { ...getSettings(), ...parseRequestAuth(req) };
    const result = await runAuthTest(site, req.body || {}, settings);
    res.json(result);
  } catch (err) {
    logError('AuthTest', 'Ошибка проверки авторизации', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/proxy/test - test a proxy connection for a specific board or globally
router.post('/proxy/test', requireOwner, async (req, res) => {
  try {
    const { site, proxyUrl } = req.body || {};
    if (!proxyUrl || typeof proxyUrl !== 'string' || !proxyUrl.trim()) {
      return res.status(400).json({ success: false, message: 'Укажите URL прокси (например: http://127.0.0.1:8080 или socks5://127.0.0.1:1080)' });
    }

    const cleanProxy = normalizeProxyUrl(proxyUrl.trim());
    const siteConfig = typeof site === 'string' && hasOwnSite(site) ? SITES[site] : null;
    const testTargetUrl = siteConfig ? `${siteConfig.baseUrl}/` : 'https://danbooru.donmai.us/';
    const targetName = siteConfig ? siteConfig.name : 'интернет';

    logInfo('ProxyTest', `Проверка прокси ${sanitizeLogUrl(cleanProxy)} для ${site || 'общий'}: ${testTargetUrl}`);

    const response = await fetchSafe(testTargetUrl, {
      proxy: cleanProxy,
      timeout: 10000,
      headers: {
        'User-Agent': BROWSER_USER_AGENT
      }
    });

    if (response.ok || response.status === 403 || response.status === 401 || response.status === 406 || response.status === 302 || response.status === 301) {
      const note = response.status === 403 ? ' (Cloudflare)' : '';
      return res.json({
        success: true,
        status: response.status,
        message: `Прокси работает: получен ответ от ${targetName} (HTTP ${response.status}${note})`
      });
    }

    return res.json({
      success: false,
      status: response.status,
      message: `Сервер ${targetName} ответил кодом HTTP ${response.status}`
    });
  } catch (err) {
    const detail = err?.cause?.message || err?.message || String(err);
    logError('ProxyTest', `Ошибка проверки прокси ${sanitizeLogUrl(req.body?.proxyUrl || '')}: ${detail}`, err);
    return res.json({
      success: false,
      message: 'Не удалось подключиться через прокси (проверьте адрес, порт и тип прокси)'
    });
  }
});

export default router;
