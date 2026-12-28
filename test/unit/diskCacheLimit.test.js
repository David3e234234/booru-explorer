import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const previousEnvMax = process.env.BOORU_MAX_CACHE_MB;

let tmpDir;
let constants;
let storage;
let cacheService;
let userService;
let sqliteStore;

async function writeSizedFile(filePath, sizeBytes, mtimeMs) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, Buffer.alloc(sizeBytes, 0x41));
  const mtime = new Date(mtimeMs);
  await fs.utimes(filePath, mtime, mtime);
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe('Disk cache limit enforcement', () => {
  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'booru-disk-cache-'));
    delete process.env.BOORU_MAX_CACHE_MB;

    constants = await import('../../src/config/constants.js');
    storage = await import('../../src/services/storageService.js');
    cacheService = await import('../../src/services/cacheService.js');
    userService = await import('../../src/services/userService.js');
    sqliteStore = await import('../../src/services/sqliteStore.js');

    sqliteStore.__configureForTests({ dataDir: tmpDir });

    await fs.mkdir(constants.THUMBS_DIR, { recursive: true });
    await fs.mkdir(constants.VIDEOS_DIR, { recursive: true });
    await fs.mkdir(constants.ARCHIVES_DIR, { recursive: true });
  });

  beforeEach(async () => {
    delete process.env.BOORU_MAX_CACHE_MB;
    cacheService.resetCacheTracker(0);
    for (const dir of [constants.THUMBS_DIR, constants.VIDEOS_DIR, constants.ARCHIVES_DIR]) {
      const files = await fs.readdir(dir).catch(() => []);
      await Promise.all(files.map(f => fs.rm(path.join(dir, f), { force: true })));
    }
    storage.updateSettings({ maxServerCacheMb: 1500 }, null);
    await storage.flushPendingWrites();
  });

  after(async () => {
    cacheService.stopCacheInterval();
    for (const dir of [constants.THUMBS_DIR, constants.VIDEOS_DIR, constants.ARCHIVES_DIR]) {
      const files = await fs.readdir(dir).catch(() => []);
      await Promise.all(files.map(f => fs.rm(path.join(dir, f), { force: true })));
    }
    await storage.flushPendingWrites().catch(() => {});
    sqliteStore.__configureForTests({});
    if (previousEnvMax === undefined) delete process.env.BOORU_MAX_CACHE_MB;
    else process.env.BOORU_MAX_CACHE_MB = previousEnvMax;
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('uses owner-saved maxServerCacheMb when global scope still holds default 1500', async () => {
    const owner = await userService.registerUser('cache_owner', 'Password123!');
    storage.updateSettings({ maxServerCacheMb: 1500 }, null);
    storage.updateSettings({ maxServerCacheMb: 1 }, owner.user.id);
    await storage.flushPendingWrites();

    const policy = cacheService.getServerCachePolicy();
    assert.strictEqual(policy.maxMb, 1);
    assert.strictEqual(policy.lockedByEnv, false);

    const oldFile = path.join(constants.THUMBS_DIR, 'old.img');
    const newFile = path.join(constants.THUMBS_DIR, 'new.img');
    const now = Date.now();
    await writeSizedFile(oldFile, 700 * 1024, now - 10000);
    await writeSizedFile(newFile, 600 * 1024, now - 1000);

    await cacheService.cleanDiskCacheIfNeeded(null, { force: true });

    assert.strictEqual(await fileExists(oldFile), false);
    assert.strictEqual(await fileExists(newFile), true);
  });

  it('supports BOORU_MAX_CACHE_MB env override for cap, disabled (-1), and unlimited (0)', () => {
    process.env.BOORU_MAX_CACHE_MB = '50';
    let policy = cacheService.getServerCachePolicy();
    assert.strictEqual(policy.maxMb, 50);
    assert.strictEqual(policy.maxBytes, 50 * 1024 * 1024);
    assert.strictEqual(policy.lockedByEnv, true);
    assert.strictEqual(policy.disabled, false);
    assert.strictEqual(policy.unlimited, false);

    process.env.BOORU_MAX_CACHE_MB = '-1';
    policy = cacheService.getServerCachePolicy();
    assert.strictEqual(policy.maxMb, -1);
    assert.strictEqual(policy.disabled, true);
    assert.strictEqual(policy.unlimited, false);
    assert.strictEqual(policy.lockedByEnv, true);

    process.env.BOORU_MAX_CACHE_MB = '0';
    policy = cacheService.getServerCachePolicy();
    assert.strictEqual(policy.maxMb, 0);
    assert.strictEqual(policy.disabled, false);
    assert.strictEqual(policy.unlimited, true);
    assert.strictEqual(policy.lockedByEnv, true);
  });

  it('evicts oldest files first and stops at 75% of the limit', async () => {
    const now = Date.now();
    const f1 = path.join(constants.THUMBS_DIR, '1.img');
    const f2 = path.join(constants.THUMBS_DIR, '2.img');
    const f3 = path.join(constants.THUMBS_DIR, '3.img');
    const f4 = path.join(constants.THUMBS_DIR, '4.img');
    await writeSizedFile(f1, 400 * 1024, now - 40000);
    await writeSizedFile(f2, 400 * 1024, now - 30000);
    await writeSizedFile(f3, 400 * 1024, now - 20000);
    await writeSizedFile(f4, 300 * 1024, now - 10000);

    // 1 MB cap -> target 75% = 768 KB; removing f1 (400KB) leaves 1100KB, removing f2 (400KB) leaves 700KB <= 768KB.
    await cacheService.cleanDiskCacheIfNeeded(1024 * 1024);

    assert.strictEqual(await fileExists(f1), false);
    assert.strictEqual(await fileExists(f2), false);
    assert.strictEqual(await fileExists(f3), true);
    assert.strictEqual(await fileExists(f4), true);
  });

  it('triggers debounced cleanup via notifyCacheWrite()', async () => {
    process.env.BOORU_MAX_CACHE_MB = '1';
    const now = Date.now();
    const f1 = path.join(constants.THUMBS_DIR, 'w1.img');
    const f2 = path.join(constants.THUMBS_DIR, 'w2.img');
    await writeSizedFile(f1, 700 * 1024, now - 10000);
    await writeSizedFile(f2, 600 * 1024, now - 1000);

    cacheService.notifyCacheWrite(1300 * 1024);
    await new Promise(resolve => setTimeout(resolve, 650));

    assert.strictEqual(await fileExists(f1), false);
    assert.strictEqual(await fileExists(f2), true);
  });

  it('removes stale temp files and respects cleanAllTemp', async () => {
    const now = Date.now();
    const staleTmp = path.join(constants.VIDEOS_DIR, 'stale.tmp');
    const freshTmp = path.join(constants.VIDEOS_DIR, 'fresh.tmp');
    const staleDownloading = path.join(constants.ARCHIVES_DIR, 'stale.zip.downloading');
    await writeSizedFile(staleTmp, 100 * 1024, now - 45 * 60 * 1000);
    await writeSizedFile(staleDownloading, 100 * 1024, now - 45 * 60 * 1000);
    await writeSizedFile(freshTmp, 100 * 1024, now - 1000);

    await cacheService.cleanDiskCacheIfNeeded(10 * 1024 * 1024);
    assert.strictEqual(await fileExists(staleTmp), false);
    assert.strictEqual(await fileExists(staleDownloading), false);
    assert.strictEqual(await fileExists(freshTmp), true);

    await cacheService.cleanDiskCacheIfNeeded(10 * 1024 * 1024, { cleanAllTemp: true });
    assert.strictEqual(await fileExists(freshTmp), false);
  });

  it('evicts all cached files when disabled (-1)', async () => {
    process.env.BOORU_MAX_CACHE_MB = '-1';
    const now = Date.now();
    const thumb = path.join(constants.THUMBS_DIR, 'a.img');
    const video = path.join(constants.VIDEOS_DIR, 'v.mp4');
    await writeSizedFile(thumb, 128 * 1024, now - 1000);
    await writeSizedFile(video, 256 * 1024, now - 500);

    await cacheService.cleanDiskCacheIfNeeded(null, { force: true });

    assert.strictEqual(await fileExists(thumb), false);
    assert.strictEqual(await fileExists(video), false);
  });

  it('removes sibling archive manifest when evicting extracted archive entries', async () => {
    const key = '0123456789abcdef0123456789abcdef';
    const now = Date.now();
    const entry1 = path.join(constants.ARCHIVES_DIR, `${key}_1.jpg`);
    const manifest = path.join(constants.ARCHIVES_DIR, `${key}.manifest.json`);
    const newerThumb = path.join(constants.THUMBS_DIR, 'keep.img');

    await writeSizedFile(entry1, 800 * 1024, now - 20000);
    await writeSizedFile(manifest, 1024, now - 1000);
    await writeSizedFile(newerThumb, 500 * 1024, now - 500);

    await cacheService.cleanDiskCacheIfNeeded(1024 * 1024);

    assert.strictEqual(await fileExists(entry1), false);
    assert.strictEqual(await fileExists(manifest), false);
    assert.strictEqual(await fileExists(newerThumb), true);
  });
});
