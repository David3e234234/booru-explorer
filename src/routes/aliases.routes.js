import express from 'express';
import crypto from 'crypto';
import {
  getAliasesInfo,
  clearDiscoveredAliases,
  getAllKnownAliasesMap,
  getDiscoveredAliasesList,
  updateDiscoveredAliasEntry,
  deleteDiscoveredAliasEntry
} from '../services/aliasService.js';
import { requireOwner } from '../services/userService.js';
import { parseRequestAuth } from '../utils/settingsValidation.js';

const router = express.Router();

function computeWeakEtag(payloadJson) {
  return `W/"${crypto.createHash('sha1').update(payloadJson).digest('hex').slice(0, 16)}"`;
}

// GET /api/aliases/info
router.get('/aliases/info', (req, res) => {
  res.json(getAliasesInfo());
});

// GET /api/aliases/discovered - list of discovered aliases
router.get('/aliases/discovered', (req, res) => {
  res.json({ success: true, list: getDiscoveredAliasesList() });
});

// PUT /api/aliases/discovered/:id - update a discovered alias entry
router.put('/aliases/discovered/:id', requireOwner, (req, res) => {
  const result = updateDiscoveredAliasEntry(req.params.id, req.body || {});
  if (!result.success) {
    return res.status(400).json(result);
  }
  res.json(result);
});

// DELETE /api/aliases/discovered/:id - delete a discovered alias entry
router.delete('/aliases/discovered/:id', requireOwner, (req, res) => {
  const result = deleteDiscoveredAliasEntry(req.params.id);
  if (!result.success) {
    return res.status(400).json(result);
  }
  res.json(result);
});

// GET /api/aliases/map - bidirectional alias map with weak ETag support
router.get('/aliases/map', (req, res) => {
  const clientAuth = parseRequestAuth(req);
  const ignored = Array.isArray(clientAuth?.ignoredAliases) ? clientAuth.ignoredAliases : [];
  const map = getAllKnownAliasesMap(ignored);
  const body = JSON.stringify(map);
  const etag = computeWeakEtag(body);
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) {
    return res.status(304).end();
  }
  res.type('application/json').send(body);
});

// POST /api/aliases/clear-discovered
router.post('/aliases/clear-discovered', requireOwner, (req, res) => {
  clearDiscoveredAliases();
  res.json({ success: true });
});

export default router;
