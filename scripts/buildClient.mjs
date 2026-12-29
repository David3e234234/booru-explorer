// Bundles browser JS (ESM with code splitting) and CSS (core app + lazy overlays)
// into public/dist using esbuild. Cleans stale chunks before each build.
import '../src/config/loadEnv.js';
import fs from 'fs';
import path from 'path';
import { isLowCpuMode } from '../src/config/runtimeProfile.js';

const DIST_DIR = path.resolve('public/dist');

export async function buildClient({ minify = true, logLevel = 'silent' } = {}) {
  // Bound esbuild's Go runtime threads on low-CPU hosts before spawning its binary
  if (isLowCpuMode() && process.env.GOMAXPROCS === undefined) {
    process.env.GOMAXPROCS = '1';
  }
  const { build } = await import('esbuild');
  fs.rmSync(DIST_DIR, { recursive: true, force: true });

  // Run JS and CSS bundles sequentially to halve peak container CPU during startup/postinstall
  await build({
    entryPoints: ['public/js/app.js'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    splitting: true,
    minify,
    sourcemap: false,
    outdir: 'public/dist',
    chunkNames: 'chunks/[name]-[hash]',
    logLevel
  });

  await build({
    entryPoints: {
      app: 'public/css/app.entry.css',
      overlays: 'public/css/overlays.entry.css'
    },
    bundle: true,
    minify,
    sourcemap: false,
    outdir: 'public/dist',
    external: ['/icons/*', '../icons/*'],
    logLevel
  });
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  buildClient({ logLevel: 'info' }).catch((err) => {
    console.error('[build:client] failed:', err);
    process.exit(1);
  });
}
