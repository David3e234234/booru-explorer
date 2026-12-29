import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import zlib from 'zlib';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Respect test/run-all.js shared temp directory so we never redirect BOORU_DATA_DIR mid-run
const createdOwnTempDir = !process.env.BOORU_DATA_DIR;
const tempDir = createdOwnTempDir ? fs.mkdtempSync(path.join(os.tmpdir(), 'booru-bootstrap-test-')) : process.env.BOORU_DATA_DIR;
if (createdOwnTempDir) process.env.BOORU_DATA_DIR = tempDir;
process.env.NODE_ENV = 'test';

const { default: app } = await import('../../server.js');

describe('Bootstrap, Compression & ETag Integration Tests', () => {
  let server;
  let baseUrl;
  let port;

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (createdOwnTempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }
  });

  test('GET /api/bootstrap returns public payload with 12 sites and empty anon collections', async () => {
    const res = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.user, null);
    assert.ok(Array.isArray(data.sites) && data.sites.length >= 12);
    assert.equal(typeof data.aliasesMap, 'object');
    assert.deepEqual(data.favorites, []);
    assert.deepEqual(data.favoriteAuthors, []);
    assert.deepEqual(data.likes, []);
    assert.deepEqual(data.dislikes, []);
    assert.ok(data.settings && typeof data.settings === 'object');
    assert.equal(data.settings.danbooruApiKey, undefined);
    assert.equal(data.settings.telegramBotToken, undefined);
    assert.ok(data.serverProfile && typeof data.serverProfile === 'object');
    assert.equal(typeof data.serverProfile.lowCpu, 'boolean');
    assert.equal(typeof data.serverProfile.disablePrefetch, 'boolean');
  });

  test('GET /api/bootstrap reflects BOORU_LOW_CPU and /api/transcode-video respects BOORU_DISABLE_TRANSCODE', async () => {
    const prevLow = process.env.BOORU_LOW_CPU;
    const prevDisable = process.env.BOORU_DISABLE_TRANSCODE;
    try {
      process.env.BOORU_LOW_CPU = '1';
      process.env.BOORU_DISABLE_TRANSCODE = '1';

      const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
      assert.equal(bootRes.status, 200);
      const boot = await bootRes.json();
      assert.equal(boot.serverProfile.lowCpu, true);
      assert.equal(boot.serverProfile.disablePrefetch, true);
      assert.equal(boot.serverProfile.disableTranscode, true);

      const trRes = await fetch(`${baseUrl}/api/transcode-video?url=${encodeURIComponent('https://cdn.example.com/clip.mp4')}`);
      assert.equal(trRes.status, 503);
    } finally {
      if (prevLow === undefined) delete process.env.BOORU_LOW_CPU;
      else process.env.BOORU_LOW_CPU = prevLow;
      if (prevDisable === undefined) delete process.env.BOORU_DISABLE_TRANSCODE;
      else process.env.BOORU_DISABLE_TRANSCODE = prevDisable;
    }
  });

  test('GET /api/bootstrap returns authenticated user state without passwordHash/salt', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'olivetester', password: 'strongpassword123' })
    });
    const regData = await regRes.json();
    assert.equal(regData.success, true);
    assert.ok(regData.token);

    await fetch(`${baseUrl}/api/favorites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regData.token}`
      },
      body: JSON.stringify({ id: 'danbooru_42', site: 'danbooru', fileUrl: 'https://cdn.example/42.jpg' })
    });

    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${regData.token}` }
    });
    assert.equal(bootRes.status, 200);
    const boot = await bootRes.json();
    assert.equal(boot.success, true);
    assert.equal(boot.user?.username, 'olivetester');
    assert.equal(boot.user?.passwordHash, undefined);
    assert.equal(boot.user?.salt, undefined);
    assert.equal(boot.favorites.length, 1);
    assert.equal(boot.favorites[0].id, 'danbooru_42');
  });

  test('GET /api/sites supports ETag 304 and Brotli compression when requested', async () => {
    const raw = await new Promise((resolve, reject) => {
      const req = http.get({
        hostname: '127.0.0.1',
        port,
        path: '/api/sites',
        headers: { 'Accept-Encoding': 'br, gzip' }
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ headers: res.headers, status: res.statusCode, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
    });

    assert.equal(raw.status, 200);
    assert.ok(raw.headers.etag, 'Expected weak ETag on /api/sites');
    assert.equal(raw.headers['content-encoding'], 'br');
    const json = JSON.parse(zlib.brotliDecompressSync(raw.body).toString('utf8'));
    assert.ok(Array.isArray(json.sites) && json.sites.length >= 12);

    const revalRes = await fetch(`${baseUrl}/api/sites`, {
      headers: { 'If-None-Match': raw.headers.etag }
    });
    assert.equal(revalRes.status, 304);
  });
});
