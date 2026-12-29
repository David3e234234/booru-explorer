import zlib from 'zlib';
import compression from 'compression';
import { getRuntimeCpuProfile } from '../config/runtimeProfile.js';

const SKIP_PREFIXES = [
  '/api/proxy',
  '/api/video-thumbnail',
  '/api/transcode-video',
  '/api/archive/download',
  '/api/archive/stream',
  '/api/archive/bundle'
];

const COMPRESSION_THRESHOLD_BYTES = 1024;

const gzipFallback = compression({
  level: 1,
  threshold: COMPRESSION_THRESHOLD_BYTES,
  filter(req, res) {
    if (shouldSkipPath(req)) return false;
    return compression.filter(req, res);
  }
});

function shouldSkipPath(req) {
  if (req.method === 'HEAD') return true;
  const rawUrl = req.originalUrl || req.url || '';
  const pathOnly = rawUrl.split('?')[0];
  return SKIP_PREFIXES.some((prefix) => pathOnly.startsWith(prefix));
}

function acceptsBrotli(req) {
  const header = String(req.headers['accept-encoding'] || '');
  return /\bbr\b/i.test(header);
}

function isCompressibleContentType(contentType) {
  if (!contentType) return false;
  const type = String(contentType).split(';')[0].trim().toLowerCase();
  if (!type) return false;
  if (type.startsWith('text/')) return true;
  if (type === 'application/json' || type.endsWith('+json')) return true;
  if (type === 'application/javascript' || type === 'text/javascript') return true;
  if (type === 'application/xml' || type.endsWith('+xml')) return true;
  if (type === 'image/svg+xml') return true;
  if (type === 'application/manifest+json') return true;
  return false;
}

function normalizeChunk(chunk, encoding) {
  if (chunk === undefined || chunk === null) return null;
  if (Buffer.isBuffer(chunk)) return chunk;
  return Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
}

/**
 * Smart compression middleware:
 * - Uses native Node.js Brotli (quality 4 — fast, ~20% smaller than gzip) when supported.
 * - Falls back to gzip via `compression` for older clients.
 * - Skips binary/media proxy/archive/video routes and responses under 1 KB.
 */
export function smartCompression() {
  const hasBrotli = typeof zlib.createBrotliCompress === 'function';

  return (req, res, next) => {
    if (shouldSkipPath(req)) return next();

    const { compressionMode, brotliQuality } = getRuntimeCpuProfile();
    if (compressionMode === 'off') return next();
    if (compressionMode === 'gzip' || !hasBrotli || !acceptsBrotli(req)) {
      return gzipFallback(req, res, next);
    }

    const origWrite = res.write;
    const origEnd = res.end;
    const origWriteHead = res.writeHead;

    let decided = false;
    let brotli = null;
    let bufferedChunks = [];
    let bufferedBytes = 0;

    const cleanupListeners = () => {
      if (brotli) {
        brotli.removeAllListeners();
        brotli.destroy();
        brotli = null;
      }
    };

    res.on('close', () => {
      if (!res.writableEnded) cleanupListeners();
    });

    function appendVary() {
      const existing = String(res.getHeader('Vary') || '').trim();
      if (!existing) {
        res.setHeader('Vary', 'Accept-Encoding');
      } else if (!/\baccept-encoding\b/i.test(existing)) {
        res.setHeader('Vary', `${existing}, Accept-Encoding`);
      }
    }

    function canCompressResponse() {
      if (res.statusCode === 204 || res.statusCode === 304) return false;
      if (res.getHeader('Content-Encoding')) return false;
      const cacheControl = String(res.getHeader('Cache-Control') || '');
      if (/no-transform/i.test(cacheControl)) return false;
      const contentType = res.getHeader('Content-Type');
      return isCompressibleContentType(contentType);
    }

    function flushPlain() {
      decided = true;
      res.write = origWrite;
      res.end = origEnd;
      res.writeHead = origWriteHead;
      for (const part of bufferedChunks) {
        origWrite.call(res, part);
      }
      bufferedChunks = [];
      bufferedBytes = 0;
    }

    function startBrotli() {
      decided = true;
      appendVary();
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'br');

      brotli = zlib.createBrotliCompress({
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality
        }
      });

      brotli.on('data', (compressed) => {
        if (!res.writableEnded && !res.destroyed) {
          origWrite.call(res, compressed);
        }
      });

      brotli.on('end', () => {
        if (!res.writableEnded && !res.destroyed) {
          origEnd.call(res);
        }
      });

      brotli.on('error', () => {
        cleanupListeners();
        if (!res.writableEnded && !res.destroyed) {
          origEnd.call(res);
        }
      });

      for (const part of bufferedChunks) {
        brotli.write(part);
      }
      bufferedChunks = [];
      bufferedBytes = 0;
    }

    res.writeHead = function patchedWriteHead(...args) {
      // Allow Express/sendFile to set status & headers before we inspect Content-Type
      const statusCode = typeof args[0] === 'number' ? args[0] : res.statusCode;
      res.statusCode = statusCode;
      const maybeHeaders = typeof args[1] === 'object' && args[1] !== null
        ? args[1]
        : (typeof args[2] === 'object' && args[2] !== null ? args[2] : null);
      if (maybeHeaders) {
        for (const [k, v] of Object.entries(maybeHeaders)) {
          if (v !== undefined) res.setHeader(k, v);
        }
      }

      if (!decided && canCompressResponse()) {
        const declaredLength = Number(res.getHeader('Content-Length'));
        if (Number.isFinite(declaredLength) && declaredLength >= COMPRESSION_THRESHOLD_BYTES) {
          startBrotli();
          return origWriteHead.call(res, statusCode);
        }
        if (Number.isFinite(declaredLength) && declaredLength > 0 && declaredLength < COMPRESSION_THRESHOLD_BYTES) {
          flushPlain();
          return origWriteHead.call(res, statusCode);
        }
        // Defer header commitment until we know the payload size on write/end
        return res;
      }

      if (!decided) flushPlain();
      return origWriteHead.apply(res, args);
    };

    res.write = function patchedWrite(chunk, encoding, cb) {
      if (typeof encoding === 'function') {
        cb = encoding;
        encoding = undefined;
      }

      if (brotli) {
        const buf = normalizeChunk(chunk, encoding);
        if (buf) brotli.write(buf, cb);
        else if (cb) cb();
        return true;
      }

      if (decided) {
        return origWrite.call(res, chunk, encoding, cb);
      }

      if (!canCompressResponse()) {
        flushPlain();
        return origWrite.call(res, chunk, encoding, cb);
      }

      const buf = normalizeChunk(chunk, encoding);
      if (buf && buf.length > 0) {
        bufferedChunks.push(buf);
        bufferedBytes += buf.length;
      }

      if (bufferedBytes >= COMPRESSION_THRESHOLD_BYTES) {
        startBrotli();
      }
      if (cb) cb();
      return true;
    };

    res.end = function patchedEnd(chunk, encoding, cb) {
      if (typeof chunk === 'function') {
        cb = chunk;
        chunk = undefined;
        encoding = undefined;
      } else if (typeof encoding === 'function') {
        cb = encoding;
        encoding = undefined;
      }

      if (brotli) {
        const buf = normalizeChunk(chunk, encoding);
        if (buf) brotli.write(buf);
        if (cb) brotli.once('end', cb);
        brotli.end();
        return res;
      }

      if (decided) {
        return origEnd.call(res, chunk, encoding, cb);
      }

      const buf = normalizeChunk(chunk, encoding);
      if (buf && buf.length > 0) {
        bufferedChunks.push(buf);
        bufferedBytes += buf.length;
      }

      if (canCompressResponse() && bufferedBytes >= COMPRESSION_THRESHOLD_BYTES) {
        startBrotli();
        if (cb) brotli.once('end', cb);
        brotli.end();
        return res;
      }

      flushPlain();
      return origEnd.call(res, undefined, undefined, cb);
    };

    next();
  };
}
