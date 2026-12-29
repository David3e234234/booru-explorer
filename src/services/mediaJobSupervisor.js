import { getRuntimeCpuProfile } from '../config/runtimeProfile.js';

// Thumbnails and transcodes share nothing but FFmpeg: a frame extraction is
// I/O-bound (one bounded download, cheap filter), a transcode burns CPU for
// minutes. One global budget let a pair of long transcodes stall every card
// thumbnail behind them, so each kind gets its own concurrency and queue.
function getBudget(kind) {
  const { mediaConcurrency } = getRuntimeCpuProfile();
  if (kind === 'thumbnail') {
    return { maxConcurrent: mediaConcurrency.thumbnail, maxQueued: 48 };
  }
  return { maxConcurrent: mediaConcurrency.transcode, maxQueued: 32 };
}

const budgets = new Map();

function release(kind) {
  const state = budgets.get(kind);
  if (!state) return;
  state.active = Math.max(0, state.active - 1);
  const budget = getBudget(kind);
  while (state.active < budget.maxConcurrent && state.queue.length > 0) {
    const next = state.queue.shift();
    if (!next) break;
    state.active += 1;
    next.start();
  }
}

export function acquireMediaJobSlot(kind = 'transcode') {
  const budget = getBudget(kind);
  if (!budgets.has(kind)) budgets.set(kind, { active: 0, queue: [] });
  const state = budgets.get(kind);
  if (state.active >= budget.maxConcurrent) {
    if (state.queue.length >= budget.maxQueued) {
      const error = new Error('Очередь обработки видео переполнена');
      error.statusCode = 503;
      return Promise.reject(error);
    }
    return new Promise((resolve) => {
      state.queue.push({
        start() {
          resolve(() => release(kind));
        }
      });
    });
  }
  state.active += 1;
  return Promise.resolve(() => release(kind));
}

export function runMediaJob(task, kind = 'transcode') {
  return acquireMediaJobSlot(kind).then((releaseSlot) => {
    return Promise.resolve()
      .then(task)
      .finally(releaseSlot);
  });
}

export function resetMediaJobBudgetsForTests() {
  budgets.clear();
}
