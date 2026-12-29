import express from 'express';
import { SITES } from '../config/constants.js';
import {
  getSettings,
  getFavorites,
  getFavoriteAuthors,
  getLikes,
  getDislikes,
  stripSecretSettings
} from '../services/storageService.js';
import { getServerCachePolicy } from '../services/cacheService.js';
import { getRuntimeCpuProfile } from '../config/runtimeProfile.js';
import { getAllKnownAliasesMap } from '../services/aliasService.js';
import { authMiddleware, getUserProfile } from '../services/userService.js';
import { parseRequestAuth } from '../utils/settingsValidation.js';

const router = express.Router();

// GET /api/bootstrap - consolidates startup metadata and user state into one request
router.get('/bootstrap', authMiddleware, (req, res) => {
  const userId = req.user?.id || null;
  const userProfile = userId ? getUserProfile(userId) : null;
  const isAuthenticated = Boolean(userId && userProfile);
  const effectiveUserId = isAuthenticated ? userId : null;

  const clientAuth = parseRequestAuth(req);
  const ignoredAliases = Array.isArray(clientAuth?.ignoredAliases) ? clientAuth.ignoredAliases : [];
  const cachePolicy = getServerCachePolicy();
  const cpuProfile = getRuntimeCpuProfile();
  const rawSettings = { ...getSettings(effectiveUserId), maxServerCacheMb: cachePolicy.maxMb };
  const settings = effectiveUserId ? rawSettings : stripSecretSettings(rawSettings);

  res.json({
    success: true,
    user: userProfile || null,
    settings,
    sites: Object.values(SITES),
    aliasesMap: getAllKnownAliasesMap(ignoredAliases),
    favorites: effectiveUserId ? getFavorites(effectiveUserId) : [],
    favoriteAuthors: effectiveUserId ? getFavoriteAuthors(effectiveUserId) : [],
    likes: effectiveUserId ? getLikes(effectiveUserId) : [],
    dislikes: effectiveUserId ? getDislikes(effectiveUserId) : [],
    cachePolicy,
    serverProfile: {
      lowCpu: cpuProfile.lowCpu,
      disablePrefetch: cpuProfile.disablePrefetch,
      disableTranscode: cpuProfile.disableTranscode
    }
  });
});

export default router;
