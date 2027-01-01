process.env.NODE_ENV = 'test';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const ownsDataDir = !process.env.BOORU_DATA_DIR;
const testDataDir = ownsDataDir
  ? await fs.mkdtemp(path.join(os.tmpdir(), 'booru-explorer-integration-'))
  : process.env.BOORU_DATA_DIR;
if (ownsDataDir) process.env.BOORU_DATA_DIR = testDataDir;
if (!process.env.BOORU_ADMIN_TOKEN) process.env.BOORU_ADMIN_TOKEN = 'integration-admin-token';

let app;
let flushPendingWrites;

describe('Express API Integration & Route Tests', () => {
  let server;
  let baseUrl;
  let authToken = null;
  const testUsername = `testuser_${Date.now()}`;
  const testPassword = 'Password123!';

  before(async () => {
    const serverModule = await import('../../server.js');
    const storageModule = await import('../../src/services/storageService.js');
    app = serverModule.default;
    flushPendingWrites = storageModule.flushPendingWrites;
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address();
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    try {
      await flushPendingWrites();
    } catch {}
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      server.unref();
    }
    if (ownsDataDir) {
      // Close the SQLite handle first: on Windows the rm fails with EBUSY
      // while the integration server's database connection is still open.
      const { closeDatabase } = await import('../../src/services/sqliteStore.js');
      closeDatabase();
      await fs.rm(testDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  describe('System & Info Routes', () => {
    it('GET /api/cache-info returns valid directory stats and cache size', async () => {
      const res = await fetch(`${baseUrl}/api/cache-info`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.ok(data.thumbsCount !== undefined);
      assert.ok(data.diskCacheMB !== undefined);
    });

    it('GET /api/version returns version from package.json', async () => {
      const res = await fetch(`${baseUrl}/api/version`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.ok(typeof data.version === 'string' && data.version.length > 0);
    });

    it('POST /api/cache-clear rejects anonymous callers (destructive server-side op)', async () => {
      const res = await fetch(`${baseUrl}/api/cache-clear`, { method: 'POST' });
      assert.strictEqual(res.status, 401);
      const data = await res.json();
      assert.strictEqual(data.success, false);
    });

    it('GET /non-existent SPA fallback serves index.html or 404 for API', async () => {
      const apiRes = await fetch(`${baseUrl}/api/non-existent-endpoint-12345`);
      assert.strictEqual(apiRes.status, 404);
      const apiData = await apiRes.json();
      assert.strictEqual(apiData.error, 'Endpoint not found');

      const spaRes = await fetch(`${baseUrl}/random-page-route`);
      assert.strictEqual(spaRes.status, 200);
    });
  });

  describe('Board auth test (/api/sites/auth-test)', () => {
    // Regression: runAuthTest() is token-only now, but its success branch still
    // interpolated a `username` local that the credential exchange used to
    // define. The ReferenceError was thrown at runtime only, so nothing caught
    // it until an operator pressed the button and saw
    // "Ошибка: username is not defined". These cases exercise the branches the
    // unit suites cannot reach: they need the assembled Express app.
    const callAuthTest = (payload) => fetch(`${baseUrl}/api/sites/auth-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then((res) => res.json());

    it('demands a session token when neither field is provided', async () => {
      const data = await callAuthTest({ site: 'kemono' });
      assert.strictEqual(data.success, false);
      assert.match(data.message, /Введите Session Token Kemono/);
    });

    it('no longer accepts a login and password', async () => {
      const data = await callAuthTest({ site: 'kemono', login: 'user', password: 'secret' });
      assert.strictEqual(data.success, false);
      assert.match(data.message, /Введите Session Token Kemono/);
      assert.doesNotMatch(data.message, /пароль/i);
    });

    it('reports a rejected token without a ReferenceError', async () => {
      // The upstream is unreachable from CI, so this lands on the network or
      // HTTP failure branch. Either way the route must answer with a message
      // instead of leaking a variable error to the operator.
      const data = await callAuthTest({ site: 'pawchive', session: 'definitely-not-valid' });
      assert.strictEqual(data.success, false);
      assert.ok(data.message, 'expected a human-readable message');
      assert.doesNotMatch(data.message, /is not defined/);
    });

    it('rejects prototype-key site names', async () => {
      const res = await fetch(`${baseUrl}/api/sites/auth-test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: '__proto__' })
      });
      assert.strictEqual(res.status, 400);
      const data = await res.json();
      assert.strictEqual(data.success, false);
      assert.match(data.message, /Неизвестный сайт/);
    });

    it('keeps the route free of removed credential fields', async () => {
      const source = await fs.readFile(
        new URL('../../src/routes/posts.routes.js', import.meta.url),
        'utf8'
      );
      // Guards the whole class of bug: a value the route can no longer produce
      // must not be referenced inside the board branch.
      const boardBranch = source.slice(source.indexOf("site === 'pawchive'"), source.indexOf('runAuthTest', source.indexOf("site === 'pawchive'") + 1) + 400);
      assert.doesNotMatch(boardBranch, /\$\{\s*username\s*\}/);
    });
  });

  describe('Search validation (/api/posts)', () => {
    it('rejects an unknown site instead of returning an empty success page', async () => {
      const res = await fetch(`${baseUrl}/api/posts?site=not-a-board&limit=5`);
      assert.strictEqual(res.status, 400);
      const data = await res.json();
      assert.strictEqual(data.success, false);
      assert.deepStrictEqual(data.posts, []);
    });

    it('rejects prototype keys as site ids', async () => {
      for (const site of ['__proto__', 'constructor']) {
        const res = await fetch(`${baseUrl}/api/posts?site=${encodeURIComponent(site)}&limit=5`);
        assert.strictEqual(res.status, 400, `${site} must not reach a parser`);
        const data = await res.json();
        assert.strictEqual(data.success, false);
      }
    });
  });

  describe('Auth Routes (/api/auth)', () => {
    it('POST /api/auth/register successfully registers a new user', async () => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: testUsername, password: testPassword })
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.ok(data.token);
      assert.strictEqual(data.user.username, testUsername);
      authToken = data.token;
    });

    it('POST /api/auth/login logs in with valid credentials', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: testUsername, password: testPassword })
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.ok(data.token);
    });

    it('POST /api/auth/login fails with invalid credentials', async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: testUsername, password: 'wrongpassword' })
      });
      assert.strictEqual(res.status, 401);
      const data = await res.json();
      assert.strictEqual(data.success, false);
    });

    it('GET /api/auth/me returns profile for authenticated user and 401 for anonymous', async () => {
      const unauthRes = await fetch(`${baseUrl}/api/auth/me`);
      assert.strictEqual(unauthRes.status, 401);

      const authRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      assert.strictEqual(authRes.status, 200);
      const authData = await authRes.json();
      assert.strictEqual(authData.success, true);
      assert.strictEqual(authData.user.username, testUsername);
    });

    it('account export never contains a reusable password verifier', async () => {
      const res = await fetch(`${baseUrl}/api/auth/export`, {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.account.username, testUsername);
      assert.strictEqual(data.account.passwordHash, undefined);
      assert.strictEqual(data.account.salt, undefined);

      const restoreRes = await fetch(`${baseUrl}/api/auth/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: data.account })
      });
      assert.strictEqual(restoreRes.status, 400);
    });

    it('POST /api/auth/logout revokes the issued token', async () => {
      const res = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` }
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);

      const revokedRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      assert.strictEqual(revokedRes.status, 401);

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: testUsername, password: testPassword })
      });
      const loginData = await loginRes.json();
      assert.strictEqual(loginData.success, true);
      authToken = loginData.token;
    });
  });

  describe('Settings Routes (/api/settings)', () => {
    it('GET /api/settings strips secrets for unauthenticated requests', async () => {
      const res = await fetch(`${baseUrl}/api/settings`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.settings.telegramBotToken, undefined);
    });

    it('POST /api/settings updates settings and returns sanitized payload', async () => {
      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ postsPerPage: 35, theme: 'dark' })
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.settings.postsPerPage, 35);
    });
  });

  describe('Cache Management (/api/cache-clear)', () => {
    it('POST /api/cache-clear is rejected without owner rights', async () => {
      const res = await fetch(`${baseUrl}/api/cache-clear`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      assert.strictEqual(res.status, 403);
    });

    it('POST /api/cache-clear clears RAM and disk cache for the operator token', async () => {
      const previousToken = process.env.BOORU_ADMIN_TOKEN;
      process.env.BOORU_ADMIN_TOKEN = 'integration-admin-token';
      try {
        const res = await fetch(`${baseUrl}/api/cache-clear`, {
          method: 'POST',
          headers: { 'x-booru-admin-token': 'integration-admin-token' }
        });
        assert.strictEqual(res.status, 200);
        const data = await res.json();
        assert.strictEqual(data.success, true);
      } finally {
        if (previousToken === undefined) delete process.env.BOORU_ADMIN_TOKEN;
        else process.env.BOORU_ADMIN_TOKEN = previousToken;
      }
    });

    it('POST /api/settings ignores maxServerCacheMb from non-owner callers', async () => {
      const beforeRes = await fetch(`${baseUrl}/api/cache-info`);
      const beforeData = await beforeRes.json();
      assert.strictEqual(beforeData.canChangeCacheLimit, false);

      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ maxServerCacheMb: 50 })
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.settings.maxServerCacheMb, beforeData.maxServerCacheMb);
    });

    it('POST /api/settings lets the owner set maxServerCacheMb and immediately trims disk cache', async () => {
      const thumbsDir = path.join(testDataDir, 'cache', 'thumbnails');
      await fs.mkdir(thumbsDir, { recursive: true });
      const oldThumb = path.join(thumbsDir, 'evict_old.img');
      const newThumb = path.join(thumbsDir, 'keep_new.img');
      await fs.writeFile(oldThumb, Buffer.alloc(700 * 1024, 0x42));
      await fs.writeFile(newThumb, Buffer.alloc(600 * 1024, 0x43));
      const now = Date.now();
      await fs.utimes(oldThumb, new Date(now - 20000), new Date(now - 20000));
      await fs.utimes(newThumb, new Date(now - 1000), new Date(now - 1000));

      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-booru-admin-token': 'integration-admin-token'
        },
        body: JSON.stringify({ maxServerCacheMb: 1 })
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.settings.maxServerCacheMb, 1);

      const infoRes = await fetch(`${baseUrl}/api/cache-info`, {
        headers: { 'x-booru-admin-token': 'integration-admin-token' }
      });
      const info = await infoRes.json();
      assert.strictEqual(info.maxServerCacheMb, 1);
      assert.strictEqual(info.canChangeCacheLimit, true);
      assert.strictEqual(info.cacheLimitLockedByEnv, false);

      const oldExists = await fs.access(oldThumb).then(() => true, () => false);
      const newExists = await fs.access(newThumb).then(() => true, () => false);
      assert.strictEqual(oldExists, false);
      assert.strictEqual(newExists, true);

      // Restore default limit for subsequent tests
      await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-booru-admin-token': 'integration-admin-token'
        },
        body: JSON.stringify({ maxServerCacheMb: 1500 })
      });
    });
  });

  describe('User Data & Sanitization Routes (/api/favorites, /api/likes, /api/dislikes)', () => {
    const heavyPost = {
      id: 'danbooru_999999',
      originalId: '999999',
      site: 'danbooru',
      fileUrl: 'https://example.com/large.jpg',
      previewUrl: 'https://example.com/thumb.jpg',
      tags: ['1girl', 'test'],
      rating: 'g',
      albumItems: [{ hugeData: 'bloat'.repeat(500) }],
      allSeriesKeys: ['danbooru_1', 'danbooru_2'],
      _archiveUnpacked: true
    };

    it('POST /api/favorites adds post and sanitizes heavy fields', async () => {
      const res = await fetch(`${baseUrl}/api/favorites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify(heavyPost)
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.isFavorite, true);

      // Verify sanitized post in GET /api/favorites
      const getRes = await fetch(`${baseUrl}/api/favorites`, {
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      const getData = await getRes.json();
      assert.strictEqual(getData.success, true);
      const saved = getData.favorites.find(f => f.id === heavyPost.id);
      assert.ok(saved);
      assert.strictEqual(saved.albumItems, undefined, 'albumItems must be stripped');
      assert.strictEqual(saved.allSeriesKeys, undefined, 'allSeriesKeys must be stripped');
      assert.strictEqual(saved._archiveUnpacked, undefined, '_archiveUnpacked must be stripped');
    });

    it('POST /api/favorites toggles off when sent again', async () => {
      const res = await fetch(`${baseUrl}/api/favorites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify(heavyPost)
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.isFavorite, false);
    });

    it('POST /api/like adds and toggles likes with post sanitization', async () => {
      const likeRes = await fetch(`${baseUrl}/api/like`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify(heavyPost)
      });
      assert.strictEqual(likeRes.status, 200);
      const likeData = await likeRes.json();
      assert.strictEqual(likeData.success, true);
      assert.strictEqual(likeData.isLiked, true);

      const getLikesRes = await fetch(`${baseUrl}/api/likes`, {
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      const getLikesData = await getLikesRes.json();
      assert.strictEqual(getLikesData.success, true);
      const savedLike = getLikesData.likes.find(l => l.id === heavyPost.id);
      assert.ok(savedLike);
      assert.strictEqual(savedLike.albumItems, undefined);
    });

    it('POST /api/dislike adds and clears dislikes', async () => {
      const dislikeRes = await fetch(`${baseUrl}/api/dislike`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify(heavyPost)
      });
      assert.strictEqual(dislikeRes.status, 200);
      const dislikeData = await dislikeRes.json();
      assert.strictEqual(dislikeData.success, true);
      assert.strictEqual(dislikeData.isDisliked, true);

      const clearRes = await fetch(`${baseUrl}/api/dislikes/clear`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      assert.strictEqual(clearRes.status, 200);
      const clearData = await clearRes.json();
      assert.strictEqual(clearData.success, true);
      assert.strictEqual(clearData.dislikes.length, 0);
    });

    it('POST /api/favorites/sync rejects oversized batches with 400 (F-38)', async () => {
      const oversized = new Array(5001).fill({ id: 'test_1' });
      const syncRes = await fetch(`${baseUrl}/api/favorites/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ favorites: oversized })
      });
      assert.strictEqual(syncRes.status, 400);
      const data = await syncRes.json();
      assert.strictEqual(data.success, false);
    });

    it('POST /api/favorite-authors/sync rejects oversized batches with 400', async () => {
      // This route was the only sync endpoint without a length check, so an
      // oversized author list could be merged straight into storage.
      const oversized = new Array(5001).fill(null).map((_, i) => ({ name: `artist_${i}` }));
      const syncRes = await fetch(`${baseUrl}/api/favorite-authors/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ authors: oversized })
      });
      assert.strictEqual(syncRes.status, 400);
      const data = await syncRes.json();
      assert.strictEqual(data.success, false);
    });

    it('stores a liked post without the similar-posts pool or unknown fields', async () => {
      // A like made in the viewer used to carry the whole similar-posts pool,
      // up to ~300 KB in a single record.
      const pool = Array.from({ length: 60 }, (_, i) => ({ post: { id: `sim_${i}`, tags: ['x'] }, score: 1 }));
      const leakyPost = {
        id: 'danbooru_pool_1',
        site: 'danbooru',
        author: 'some_artist',
        tags: ['1girl'],
        tagDetails: { artist: ['some_artist'] },
        previewUrl: 'https://example.com/p.jpg',
        fileUrl: 'https://example.com/f.jpg',
        _similarPosts: pool,
        _similarSession: { pool },
        someUnmappedFutureField: 'x',
        desiredState: true
      };

      const likeRes = await fetch(`${baseUrl}/api/like`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify(leakyPost)
      });
      assert.strictEqual(likeRes.status, 200);

      const getRes = await fetch(`${baseUrl}/api/likes`, {
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      const getData = await getRes.json();
      const saved = getData.likes.find(l => l.id === leakyPost.id);
      assert.ok(saved);
      assert.equal(saved._similarPosts, undefined);
      assert.equal(saved._similarSession, undefined);
      assert.equal(saved.someUnmappedFutureField, undefined);
      assert.equal(saved.desiredState, undefined);
      assert.deepStrictEqual(saved.tags, ['1girl']);
      assert.deepStrictEqual(saved.tagDetails, { artist: ['some_artist'] });

      await fetch(`${baseUrl}/api/likes`, { headers: { 'Authorization': `Bearer ${authToken}` } });
    });

    it('persists a like durably in the active storage backend', async () => {
      await fetch(`${baseUrl}/api/like`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ id: 'danbooru_gzip_1', site: 'danbooru', tags: ['a'] })
      });
      await flushPendingWrites();

      const { getUsersIndex } = await import('../../src/services/storageService.js');
      const usersIndex = getUsersIndex();
      const currentUser = usersIndex.find(u => u.username === testUsername);
      assert.ok(currentUser, 'registered test user must exist');

      const { isActive } = await import('../../src/services/sqliteStore.js');
      if (isActive()) {
        const { getLikes } = await import('../../src/services/storageService.js');
        const likes = getLikes(currentUser.id);
        assert.ok(likes.some(l => l.id === 'danbooru_gzip_1'), 'like must be stored in the SQLite database');
        return;
      }

      const likesPath = path.join(testDataDir, 'users', currentUser.id, 'likes.json');
      const raw = await fs.readFile(likesPath);
      assert.equal(raw[0], 0x1f, 'likes.json must start with the gzip magic byte');
      assert.equal(raw[1], 0x8b);
    });

    it('Favorite Authors: add, preview update, and delete', async () => {
      const addRes = await fetch(`${baseUrl}/api/favorite-authors`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ name: 'artist_test', displayName: 'Artist Test', site: 'danbooru' })
      });
      assert.strictEqual(addRes.status, 200);
      const addData = await addRes.json();
      assert.strictEqual(addData.success, true);
      assert.strictEqual(addData.isFavorite, true);

      // Preview update
      const previewRes = await fetch(`${baseUrl}/api/favorite-authors/preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ name: 'artist_test', previewUrl: 'https://cdn.example.com/artist.jpg' })
      });
      assert.strictEqual(previewRes.status, 200);
      const previewData = await previewRes.json();
      assert.strictEqual(previewData.success, true);
      assert.strictEqual(previewData.author.previewUrl, 'https://cdn.example.com/artist.jpg');

      // Update notification sources
      const notifSitesRes = await fetch(`${baseUrl}/api/favorite-authors/notification-sites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({ name: 'artist_test', sites: ['gelbooru', 'kemono', 'danbooru'] })
      });
      assert.strictEqual(notifSitesRes.status, 200);
      const notifSitesData = await notifSitesRes.json();
      assert.strictEqual(notifSitesData.success, true);
      assert.deepStrictEqual(notifSitesData.author.notificationSites, ['gelbooru', 'kemono', 'danbooru']);

      // Delete
      const delRes = await fetch(`${baseUrl}/api/favorite-authors/artist_test`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      assert.strictEqual(delRes.status, 200);
      const delData = await delRes.json();
      assert.strictEqual(delData.success, true);
    });

    it('unauthenticated GET on personal collections returns empty arrays without leaking server defaults', async () => {
      const endpoints = [
        { path: '/api/favorite-authors', prop: 'authors' },
        { path: '/api/favorites', prop: 'favorites' },
        { path: '/api/likes', prop: 'likes' },
        { path: '/api/dislikes', prop: 'dislikes' }
      ];

      for (const ep of endpoints) {
        const res = await fetch(`${baseUrl}${ep.path}`);
        assert.strictEqual(res.status, 200);
        const data = await res.json();
        assert.strictEqual(data.success, true);
        assert.ok(Array.isArray(data[ep.prop]), `${ep.path} must return an array`);
        assert.strictEqual(data[ep.prop].length, 0, `${ep.path} must not leak collections to anonymous callers`);
      }
    });
  });

  describe('Media & Resolve Video Routes (/api/media, /api/resolve-video)', () => {
    it('GET /api/proxy without url returns 400 Bad Request', async () => {
      const res = await fetch(`${baseUrl}/api/proxy`);
      assert.strictEqual(res.status, 400);
    });

    it('GET /api/resolve-video for non-matching returns success: false', async () => {
      const res = await fetch(`${baseUrl}/api/resolve-video?url=https://example.com/image.jpg`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, false);
    });

    // The client decides between a retry affordance and a silent fallback by this
    // reason, so an unsupported target must not look like a throttled request.
    it('GET /api/resolve-video reports why it could not resolve', async () => {
      const res = await fetch(`${baseUrl}/api/resolve-video?url=https://example.com/image.jpg`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, false);
      assert.strictEqual(data.reason, 'unsupported_target');
    });
  });

  describe('Album Series Routes (/api/posts/album)', () => {
    it('GET /api/posts/album returns success: false for non-existent or single post', async () => {
      const res = await fetch(`${baseUrl}/api/posts/album?site=danbooru&originalId=999999999`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, false);
      assert.strictEqual(data.albumCount, 0);
    });
  });

  describe('Tag Autocomplete Routes (/api/tags/autocomplete)', () => {
    it('GET /api/tags/autocomplete returns empty array for empty query', async () => {
      const res = await fetch(`${baseUrl}/api/tags/autocomplete?q=`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.deepStrictEqual(data, { tags: [] });
    });

    it('GET /api/tags/autocomplete normalizes repeated query values and malformed auth', async () => {
      const res = await fetch(`${baseUrl}/api/tags/autocomplete?q=test&q=other&site=unknown`, {
        headers: { 'x-booru-auth': 'null' }
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.ok(Array.isArray(data.tags));
    });
  });

  describe('Notifications Routes (/api/notifications)', () => {
    it('GET /api/notifications returns 200 with notifications array and unreadCount', async () => {
      const res = await fetch(`${baseUrl}/api/notifications`, {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {}
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.ok(Array.isArray(data.notifications));
      assert.strictEqual(typeof data.unreadCount, 'number');
    });

    it('POST /api/notifications/read validates request body', async () => {
      const res = await fetch(`${baseUrl}/api/notifications/read`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify({})
      });
      assert.strictEqual(res.status, 400);
      const data = await res.json();
      assert.strictEqual(data.success, false);
    });

    it('POST /api/notifications/read with all: true succeeds', async () => {
      const res = await fetch(`${baseUrl}/api/notifications/read`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify({ all: true })
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.unreadCount, 0);
    });

    it('DELETE /api/notifications clears notifications', async () => {
      const res = await fetch(`${baseUrl}/api/notifications`, {
        method: 'DELETE',
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {}
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.unreadCount, 0);
    });

    it('POST /api/notifications/check triggers check with rate limiting and bounds', async () => {
      const res = await fetch(`${baseUrl}/api/notifications/check`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify({ authors: [] })
      });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.newCount, 0);
    });
  });

  describe('Archive Bundle Routes (/api/archive/bundle)', () => {
    it('POST /api/archive/bundle rejects empty items array with 400', async () => {
      const res = await fetch(`${baseUrl}/api/archive/bundle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [] })
      });
      assert.strictEqual(res.status, 400);
      const data = await res.json();
      assert.strictEqual(data.success, false);
    });

    it('POST /api/archive/bundle rejects unsafe SSRF loopback URLs', async () => {
      const res = await fetch(`${baseUrl}/api/archive/bundle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'test_bundle',
          items: [
            { url: 'http://127.0.0.1:3000/api/settings', filename: 'settings.json' },
            { url: 'http://localhost/secret', filename: 'secret.txt' }
          ]
        })
      });
      // SSRF filter ignores unsafe URLs; with 0 valid items it returns 502
      assert.strictEqual(res.status, 502);
      const data = await res.json();
      assert.strictEqual(data.success, false);
    });

    it('POST /api/archive/bundle rejects malformed body or missing items with 400', async () => {
      const res = await fetch(`${baseUrl}/api/archive/bundle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'empty' })
      });
      assert.strictEqual(res.status, 400);
      const data = await res.json();
      assert.strictEqual(data.success, false);
      assert.strictEqual(data.error, 'Список файлов пуст');
    });
  });

  describe('Comments API Routes (/api/comments)', () => {
    it('GET /api/comments rejects unknown sites with 400', async () => {
      const res = await fetch(`${baseUrl}/api/comments?site=unknown&postId=1`);
      assert.strictEqual(res.status, 400);
    });

    it('GET /api/comments returns supported: false for tbib and pawchive', async () => {
      for (const site of ['tbib', 'pawchive']) {
        const res = await fetch(`${baseUrl}/api/comments?site=${site}&postId=1`);
        assert.strictEqual(res.status, 200);
        const data = await res.json();
        assert.strictEqual(data.supported, false);
        assert.deepStrictEqual(data.comments, []);
      }
    });

    it('GET /api/comments returns needsAuth for rule34 without credentials', async () => {
      const res = await fetch(`${baseUrl}/api/comments?site=rule34&postId=123`);
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.supported, true);
      assert.strictEqual(data.needsAuth, true);
    });

    it('GET /api/comments blocks SSRF postUrl values with 400', async () => {
      const res = await fetch(`${baseUrl}/api/comments?site=rule34video&postId=1&postUrl=${encodeURIComponent('http://127.0.0.1/evil')}`);
      assert.strictEqual(res.status, 400);
    });

    it('POST /api/comments validates body, unsupported site, and missing creds', async () => {
      const emptyRes = await fetch(`${baseUrl}/api/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: 'danbooru', postId: '1', body: '   ' })
      });
      assert.strictEqual(emptyRes.status, 400);

      const roRes = await fetch(`${baseUrl}/api/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: 'gelbooru', postId: '1', body: 'hi' })
      });
      assert.strictEqual(roRes.status, 400);

      const authRes = await fetch(`${baseUrl}/api/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: 'danbooru', postId: '1', body: 'hi' })
      });
      assert.strictEqual(authRes.status, 401);
    });

    it('POST /api/comments/vote rejects invalid score and unsupported sites', async () => {
      const badScore = await fetch(`${baseUrl}/api/comments/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: 'danbooru', postId: '1', commentId: '10', score: 2 })
      });
      assert.strictEqual(badScore.status, 400);

      const badSite = await fetch(`${baseUrl}/api/comments/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: 'rule34', postId: '1', commentId: '10', score: 1 })
      });
      assert.strictEqual(badSite.status, 400);
    });

    it('DELETE /api/comments/:commentId rejects unsupported sites with 400', async () => {
      const res = await fetch(`${baseUrl}/api/comments/123?site=rule34&postId=1`, { method: 'DELETE' });
      assert.strictEqual(res.status, 400);
    });
  });
});

