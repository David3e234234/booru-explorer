import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getRuntimeCpuProfile, isLowCpuMode } from '../../src/config/runtimeProfile.js';
import { parseEnvContent, loadEnvFile } from '../../src/config/loadEnv.js';
import { buildFfmpegThumbnailArgs, buildFfmpegTranscodeArgs } from '../../src/services/videoService.js';
import { runMediaJob, resetMediaJobBudgetsForTests } from '../../src/services/mediaJobSupervisor.js';
import { getEffectiveNotificationIntervalMs } from '../../src/services/notificationService.js';
import { isPostMatchingFilters, matchesTagBoundary } from '../../src/utils/tagHelpers.js';

const ENV_KEYS = [
  'BOORU_LOW_CPU',
  'BOORU_FFMPEG_THREADS',
  'BOORU_FFMPEG_THUMBNAIL_THREADS',
  'BOORU_TRANSCODE_CONCURRENCY',
  'BOORU_THUMBNAIL_CONCURRENCY',
  'BOORU_DISABLE_TRANSCODE',
  'BOORU_DISABLE_BACKGROUND_SCAN',
  'BOORU_NOTIFICATIONS_INTERVAL_MIN',
  'BOORU_BROTLI_QUALITY',
  'BOORU_COMPRESSION',
  'BOORU_DISABLE_PREFETCH',
  'BOORU_MAX_DEEP_FETCH_PAGES',
  'BOORU_MAX_PROXY_FALLBACKS'
];

const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  resetMediaJobBudgetsForTests();
}

describe('Runtime CPU profile & low-CPU safeguards', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('uses full-performance defaults when BOORU_LOW_CPU is unset', () => {
    for (const key of ENV_KEYS) delete process.env[key];
    assert.strictEqual(isLowCpuMode(), false);
    const p = getRuntimeCpuProfile();
    assert.strictEqual(p.lowCpu, false);
    assert.deepStrictEqual(p.ffmpegThreads, { transcode: 2, thumbnail: 1 });
    assert.deepStrictEqual(p.mediaConcurrency, { transcode: 2, thumbnail: 6 });
    assert.strictEqual(p.disableTranscode, false);
    assert.strictEqual(p.disableBackgroundScan, false);
    assert.strictEqual(p.notificationsStartupDelayMs, 20_000);
    assert.strictEqual(p.notificationsMinIntervalMin, 15);
    assert.strictEqual(p.notificationsAuthorDelayMs, 350);
    assert.strictEqual(p.brotliQuality, 2);
    assert.strictEqual(p.compressionMode, 'br');
    assert.strictEqual(p.disablePrefetch, false);
    assert.strictEqual(p.maxDeepFetchPages, 6);
    assert.strictEqual(p.maxProxy404Fallbacks, 8);
    assert.strictEqual(p.creatorsCacheTtlMs, 12 * 3600 * 1000);
  });

  it('applies balanced low-CPU defaults when BOORU_LOW_CPU=1 without disabling core features', () => {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.BOORU_LOW_CPU = '1';

    assert.strictEqual(isLowCpuMode(), true);
    const p = getRuntimeCpuProfile();
    assert.strictEqual(p.lowCpu, true);
    assert.deepStrictEqual(p.ffmpegThreads, { transcode: 1, thumbnail: 1 });
    assert.deepStrictEqual(p.mediaConcurrency, { transcode: 1, thumbnail: 1 });
    assert.strictEqual(p.disableTranscode, false);
    assert.strictEqual(p.disableBackgroundScan, false);
    assert.strictEqual(p.notificationsStartupDelayMs, 180_000);
    assert.strictEqual(p.notificationsMinIntervalMin, 60);
    assert.strictEqual(p.notificationsAuthorDelayMs, 1200);
    assert.strictEqual(p.brotliQuality, 1);
    assert.strictEqual(p.compressionMode, 'br');
    assert.strictEqual(p.disablePrefetch, true);
    assert.strictEqual(p.maxDeepFetchPages, 2);
    assert.strictEqual(p.maxProxy404Fallbacks, 4);
    assert.strictEqual(p.creatorsCacheTtlMs, 24 * 3600 * 1000);
  });

  it('honors explicit fine-grained overrides on top of BOORU_LOW_CPU', () => {
    process.env.BOORU_LOW_CPU = '1';
    process.env.BOORU_FFMPEG_THREADS = '3';
    process.env.BOORU_DISABLE_TRANSCODE = 'true';
    process.env.BOORU_DISABLE_BACKGROUND_SCAN = '1';
    process.env.BOORU_COMPRESSION = 'gzip';
    process.env.BOORU_DISABLE_PREFETCH = '0';
    process.env.BOORU_NOTIFICATIONS_INTERVAL_MIN = '90';

    const p = getRuntimeCpuProfile();
    assert.deepStrictEqual(p.ffmpegThreads, { transcode: 3, thumbnail: 3 });
    assert.strictEqual(p.disableTranscode, true);
    assert.strictEqual(p.disableBackgroundScan, true);
    assert.strictEqual(p.compressionMode, 'gzip');
    assert.strictEqual(p.disablePrefetch, false);
    assert.strictEqual(p.notificationsMinIntervalMin, 90);
  });

  it('passes explicit -threads and -filter_threads limits to FFmpeg args', () => {
    const thumbArgs = buildFfmpegThumbnailArgs({
      ssTime: '00:00:01',
      inputPath: '/tmp/in.mp4',
      scaleFilter: 'scale=480:-1',
      qScale: '2',
      outputPath: '/tmp/out.jpg',
      threads: 1
    });
    assert.ok(thumbArgs.includes('-threads'));
    assert.strictEqual(thumbArgs[thumbArgs.indexOf('-threads') + 1], '1');
    assert.strictEqual(thumbArgs[thumbArgs.indexOf('-filter_threads') + 1], '1');

    const transcodeArgs = buildFfmpegTranscodeArgs({
      inputPath: '/tmp/in.mp4',
      scaleFilter: 'scale=-2:480',
      targetCrf: '28',
      threads: 2
    });
    assert.ok(transcodeArgs.includes('-threads'));
    assert.strictEqual(transcodeArgs[transcodeArgs.indexOf('-threads') + 1], '2');
    assert.strictEqual(transcodeArgs[transcodeArgs.indexOf('-filter_threads') + 1], '1');
  });

  it('enforces single-slot concurrency under BOORU_LOW_CPU=1 without leaking slots across queued jobs', async () => {
    process.env.BOORU_LOW_CPU = '1';
    resetMediaJobBudgetsForTests();

    let running = 0;
    let maxRunning = 0;
    const jobs = [];
    for (let i = 0; i < 5; i++) {
      jobs.push(runMediaJob(async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 10));
        running -= 1;
      }, 'thumbnail'));
    }
    await Promise.all(jobs);
    assert.strictEqual(maxRunning, 1);

    // Run another batch to confirm active counter returned to 0 (no slot leak)
    let secondRan = false;
    await runMediaJob(async () => { secondRan = true; }, 'thumbnail');
    assert.strictEqual(secondRan, true);
  });

  it('computes notification scan interval from user setting and low-CPU floor', () => {
    delete process.env.BOORU_LOW_CPU;
    delete process.env.BOORU_NOTIFICATIONS_INTERVAL_MIN;
    assert.strictEqual(getEffectiveNotificationIntervalMs({ notificationsInterval: 30 }), 30 * 60 * 1000);
    assert.strictEqual(getEffectiveNotificationIntervalMs({ notificationsInterval: 5 }), 15 * 60 * 1000);

    process.env.BOORU_LOW_CPU = '1';
    assert.strictEqual(getEffectiveNotificationIntervalMs({ notificationsInterval: 15 }), 60 * 60 * 1000);
    assert.strictEqual(getEffectiveNotificationIntervalMs({ notificationsInterval: 120 }), 120 * 60 * 1000);
  });

  it('keeps precompiled boundary regex identical to matchesTagBoundary on regex metacharacters', () => {
    const customTags = ['c++', 'flux.1', 'artist_(test)', 'male_on_male'];
    const cases = [
      'c++',
      'cute_c++_art',
      'flux.1',
      'fluxX1',
      'artist_(test)',
      'my_artist_(test)_tag',
      'male on male',
      'solo_male_on_male_scene',
      'philanthropic'
    ];
    for (const tag of cases) {
      const expectedHidden = customTags.some((p) => matchesTagBoundary(tag, p));
      const post = { id: 'p1', previewUrl: 'https://cdn.example/1.jpg', tags: [tag] };
      const kept = isPostMatchingFilters(post, { hideFurry: true, activeFurryTags: customTags });
      assert.strictEqual(kept, !expectedHidden, `Mismatch for tag "${tag}"`);
    }
  });

  it('parses and loads .env without overwriting existing environment variables', () => {
    const parsed = parseEnvContent([
      '# comment',
      'BOORU_LOW_CPU=1',
      'export BOORU_MAX_CACHE_MB="100"',
      "BOORU_COMPRESSION='gzip'",
      'INLINE_COMMENT=hello # trailing comment',
      'INVALID LINE'
    ].join('\n'));
    assert.deepStrictEqual(parsed, {
      BOORU_LOW_CPU: '1',
      BOORU_MAX_CACHE_MB: '100',
      BOORU_COMPRESSION: 'gzip',
      INLINE_COMMENT: 'hello'
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'booru-env-test-'));
    try {
      const envPath = path.join(tmpDir, '.env');
      fs.writeFileSync(envPath, 'BOORU_LOW_CPU=1\nBOORU_MAX_CACHE_MB=100\n', 'utf8');
      const target = { BOORU_LOW_CPU: '0' };
      const loaded = loadEnvFile(envPath, target);
      assert.strictEqual(loaded, 1);
      assert.strictEqual(target.BOORU_LOW_CPU, '0');
      assert.strictEqual(target.BOORU_MAX_CACHE_MB, '100');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enables low-CPU mode via --low-cpu CLI flag when BOORU_LOW_CPU is unset', () => {
    delete process.env.BOORU_LOW_CPU;
    const prevArgv = process.argv;
    try {
      process.argv = [...prevArgv, '--low-cpu'];
      assert.strictEqual(isLowCpuMode(), true);
      process.env.BOORU_LOW_CPU = '0';
      assert.strictEqual(isLowCpuMode(), false);
    } finally {
      process.argv = prevArgv;
    }
  });
});
