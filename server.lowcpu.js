// Low-CPU entrypoint for constrained free-tier containers (e.g. Wispbyte / Pterodactyl
// panels where the startup "JS file" field is configurable but custom env vars are not).
// Set "JS file" to `server.lowcpu.js` instead of `server.js`.

if (process.env.BOORU_LOW_CPU === undefined) {
  process.env.BOORU_LOW_CPU = '1';
}
if (process.env.GOMAXPROCS === undefined) {
  process.env.GOMAXPROCS = '1';
}

await import('./src/config/loadEnv.js');
const { bootServer } = await import('./server.js');
await bootServer();
