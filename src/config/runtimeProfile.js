// Centralized runtime CPU profile.
// Default behavior preserves full performance on local machines and standard hosts.
// Setting BOORU_LOW_CPU=1 (e.g. on free-tier containers with strict average-CPU caps
// like Wispbyte's 15% sustained limit) tunes concurrency, FFmpeg threads, background
// pacing, compression level, and speculative prefetch without disabling core features.

function isTruthyEnv(raw) {
  if (raw === undefined || raw === null) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function parseIntEnv(raw, min, max, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

export function isLowCpuMode() {
  if (process.env.BOORU_LOW_CPU !== undefined) {
    return isTruthyEnv(process.env.BOORU_LOW_CPU);
  }
  return Array.isArray(process.argv) && process.argv.includes('--low-cpu');
}

export function getCompressionMode() {
  const raw = String(process.env.BOORU_COMPRESSION || '').trim().toLowerCase();
  if (raw === 'off' || raw === 'none' || raw === 'false' || raw === '0') return 'off';
  if (raw === 'gzip') return 'gzip';
  return 'br';
}

export function getRuntimeCpuProfile() {
  const lowCpu = isLowCpuMode();
  const explicitThreads = process.env.BOORU_FFMPEG_THREADS;
  const transcodeThreads = parseIntEnv(explicitThreads, 1, 16, lowCpu ? 1 : 2);
  const thumbnailThreads = parseIntEnv(
    process.env.BOORU_FFMPEG_THUMBNAIL_THREADS ?? explicitThreads,
    1,
    16,
    1
  );

  const disablePrefetch = process.env.BOORU_DISABLE_PREFETCH !== undefined
    ? isTruthyEnv(process.env.BOORU_DISABLE_PREFETCH)
    : lowCpu;

  return {
    lowCpu,
    ffmpegThreads: {
      transcode: transcodeThreads,
      thumbnail: thumbnailThreads
    },
    mediaConcurrency: {
      transcode: parseIntEnv(process.env.BOORU_TRANSCODE_CONCURRENCY, 1, 8, lowCpu ? 1 : 2),
      thumbnail: parseIntEnv(process.env.BOORU_THUMBNAIL_CONCURRENCY, 1, 16, lowCpu ? 1 : 6)
    },
    disableTranscode: isTruthyEnv(process.env.BOORU_DISABLE_TRANSCODE),
    disableBackgroundScan: isTruthyEnv(process.env.BOORU_DISABLE_BACKGROUND_SCAN),
    notificationsStartupDelayMs: lowCpu ? 180_000 : 20_000,
    notificationsMinIntervalMin: parseIntEnv(
      process.env.BOORU_NOTIFICATIONS_INTERVAL_MIN,
      5,
      1440,
      lowCpu ? 60 : 15
    ),
    notificationsAuthorDelayMs: lowCpu ? 1200 : 350,
    brotliQuality: parseIntEnv(process.env.BOORU_BROTLI_QUALITY, 0, 11, lowCpu ? 1 : 2),
    compressionMode: getCompressionMode(),
    disablePrefetch,
    maxDeepFetchPages: parseIntEnv(process.env.BOORU_MAX_DEEP_FETCH_PAGES, 1, 6, lowCpu ? 2 : 6),
    maxProxy404Fallbacks: parseIntEnv(process.env.BOORU_MAX_PROXY_FALLBACKS, 1, 40, lowCpu ? 4 : 8),
    creatorsCacheTtlMs: lowCpu ? 24 * 3600 * 1000 : 12 * 3600 * 1000
  };
}
