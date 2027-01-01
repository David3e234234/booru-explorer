import express from 'express';
import { SITES } from '../config/constants.js';
import { authMiddleware } from '../services/userService.js';
import { getSettings } from '../services/storageService.js';
import { parseRequestAuth, resolveRequestSettings } from '../utils/settingsValidation.js';
import { isSafeExternalUrlResolved } from '../utils/network.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { logError } from '../utils/logger.js';
import {
  fetchPostComments,
  createPostComment,
  votePostComment,
  deletePostComment
} from '../services/commentsService.js';

const router = express.Router();
router.use(authMiddleware);

const commentsReadLimiter = createRateLimiter({
  windowMs: 60000,
  max: 120,
  message: 'Слишком много запросов комментариев. Подождите немного.'
});

const commentsWriteLimiter = createRateLimiter({
  windowMs: 60000,
  max: 30,
  message: 'Слишком много действий с комментариями. Подождите немного.'
});

const SAFE_ID_RE = /^[a-z0-9_:-]{1,128}$/i;

function isValidSite(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return s === 'paheal' || Object.prototype.hasOwnProperty.call(SITES, s);
}

function getEffectiveSettings(req) {
  const userId = req.user?.id || null;
  return resolveRequestSettings(getSettings(userId), parseRequestAuth(req));
}

// GET /api/comments?site=&postId=&seriesKey=&postUrl=&service=&user=&refresh=
router.get('/comments', commentsReadLimiter, async (req, res) => {
  try {
    const site = String(req.query.site || '').trim().toLowerCase();
    const postId = String(req.query.postId || req.query.id || '').trim();
    const seriesKey = String(req.query.seriesKey || '').trim().slice(0, 200);
    const postUrl = String(req.query.postUrl || '').trim().slice(0, 600);
    const service = String(req.query.service || '').trim().slice(0, 64);
    const user = String(req.query.user || '').trim().slice(0, 64);
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';

    if (!isValidSite(site)) {
      return res.status(400).json({ success: false, message: 'Неизвестный источник' });
    }
    if (!SAFE_ID_RE.test(postId)) {
      return res.status(400).json({ success: false, message: 'Некорректный ID поста' });
    }
    if (postUrl && !(await isSafeExternalUrlResolved(postUrl))) {
      return res.status(400).json({ success: false, message: 'Недопустимый URL поста' });
    }

    const settings = getEffectiveSettings(req);
    const payload = await fetchPostComments({
      site,
      postId,
      seriesKey,
      postUrl,
      service,
      user,
      refresh,
      settings
    });
    return res.json(payload);
  } catch (err) {
    logError('Comments', 'Ошибка загрузки комментариев', err);
    return res.status(502).json({
      success: false,
      message: err?.message || 'Не удалось загрузить комментарии'
    });
  }
});

// POST /api/comments
router.post('/comments', commentsWriteLimiter, async (req, res) => {
  try {
    const site = String(req.body?.site || '').trim().toLowerCase();
    const postId = String(req.body?.postId || '').trim();
    const body = typeof req.body?.body === 'string' ? req.body.body : '';

    if (!isValidSite(site)) {
      return res.status(400).json({ success: false, message: 'Неизвестный источник' });
    }
    if (!SAFE_ID_RE.test(postId)) {
      return res.status(400).json({ success: false, message: 'Некорректный ID поста' });
    }

    const result = await createPostComment({
      site,
      postId,
      body,
      settings: getEffectiveSettings(req)
    });
    return res.status(result.success ? 200 : (result.status || 400)).json(result);
  } catch (err) {
    logError('Comments', 'Ошибка отправки комментария', err);
    return res.status(502).json({ success: false, message: 'Не удалось отправить комментарий' });
  }
});

// POST /api/comments/vote
router.post('/comments/vote', commentsWriteLimiter, async (req, res) => {
  try {
    const site = String(req.body?.site || '').trim().toLowerCase();
    const postId = String(req.body?.postId || '').trim();
    const commentId = String(req.body?.commentId || '').trim();
    const score = req.body?.score;

    if (!isValidSite(site)) {
      return res.status(400).json({ success: false, message: 'Неизвестный источник' });
    }
    if (!SAFE_ID_RE.test(postId) || !SAFE_ID_RE.test(commentId)) {
      return res.status(400).json({ success: false, message: 'Некорректный ID поста или комментария' });
    }

    const result = await votePostComment({
      site,
      postId,
      commentId,
      score,
      settings: getEffectiveSettings(req)
    });
    return res.status(result.success ? 200 : (result.status || 400)).json(result);
  } catch (err) {
    logError('Comments', 'Ошибка голосования за комментарий', err);
    return res.status(502).json({ success: false, message: 'Не удалось сохранить голос' });
  }
});

// DELETE /api/comments/:commentId?site=&postId=
router.delete('/comments/:commentId', commentsWriteLimiter, async (req, res) => {
  try {
    const site = String(req.query.site || req.body?.site || '').trim().toLowerCase();
    const postId = String(req.query.postId || req.body?.postId || '').trim();
    const commentId = String(req.params.commentId || '').trim();

    if (!isValidSite(site)) {
      return res.status(400).json({ success: false, message: 'Неизвестный источник' });
    }
    if (!SAFE_ID_RE.test(postId) || !SAFE_ID_RE.test(commentId)) {
      return res.status(400).json({ success: false, message: 'Некорректный ID поста или комментария' });
    }

    const result = await deletePostComment({
      site,
      postId,
      commentId,
      settings: getEffectiveSettings(req)
    });
    return res.status(result.success ? 200 : (result.status || 400)).json(result);
  } catch (err) {
    logError('Comments', 'Ошибка удаления комментария', err);
    return res.status(502).json({ success: false, message: 'Не удалось удалить комментарий' });
  }
});

export default router;
