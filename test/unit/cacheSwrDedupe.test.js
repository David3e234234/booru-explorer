import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryCache } from '../../src/services/cacheService.js';

test('MemoryCache SWR getWithMeta() and backward-compatible get()', async () => {
  const cache = new MemoryCache(10, 40);
  cache.set('k1', { items: [1, 2, 3] }, 40);

  assert.deepEqual(cache.get('k1'), { items: [1, 2, 3] });
  assert.deepEqual(cache.getWithMeta('k1'), { value: { items: [1, 2, 3] }, stale: false });

  await new Promise((r) => setTimeout(r, 55));

  // Past soft TTL (40ms) but inside hard SWR grace window (80ms)
  assert.equal(cache.get('k1'), null);
  const staleHit = cache.getWithMeta('k1');
  assert.equal(staleHit?.stale, true);
  assert.deepEqual(staleHit?.value, { items: [1, 2, 3] });

  await new Promise((r) => setTimeout(r, 40));

  // Past hard SWR window -> evicted
  assert.equal(cache.getWithMeta('k1'), null);
});

test('MemoryCache dedupe() coalesces concurrent calls and cleans up on error', async () => {
  const cache = new MemoryCache(10, 1000);
  let calls = 0;

  const [a, b, c] = await Promise.all([
    cache.dedupe('same', async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true, count: calls };
    }),
    cache.dedupe('same', async () => {
      calls += 1;
      return { ok: true, count: calls };
    }),
    cache.dedupe('same', async () => {
      calls += 1;
      return { ok: true, count: calls };
    })
  ]);

  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);

  // Rejection removes inflight entry so retry runs cleanly
  await assert.rejects(
    cache.dedupe('boom', async () => { throw new Error('upstream down'); }),
    /upstream down/
  );
  const recovered = await cache.dedupe('boom', async () => 'recovered');
  assert.equal(recovered, 'recovered');
});
