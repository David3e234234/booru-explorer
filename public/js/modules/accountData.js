// Account data loaders: settings, favorites, likes, dislikes and followed
// authors. Every loader takes a generation token so responses from a previous
// login session cannot commit into the next account.
import {
  state,
  SECRET_SETTING_FIELDS,
  loadLocalSettings,
  saveLocalSettings,
  loadLocalPresets,
  loadLocalFavorites,
  loadLocalFavoriteAuthors,
  loadLocalLikes,
  loadLocalDislikes,
  setFavorites,
  setFavoriteAuthors,
  setLikes,
  setDislikes,
  setPresets,
  setAuthorAliases,
  saveLocalAuth,
  clearLocalAuth
} from '../state.js';
import {
  fetchBootstrap,
  fetchSettings,
  saveSettings,
  fetchFavorites,
  fetchFavoriteAuthors,
  fetchLikes,
  fetchDislikes,
  fetchAliasesMap
} from '../api.js';
import { renderPresetsList, updatePresetActiveState } from './searchPresetsUI.js';
import { updateHeaderAuthUI } from './headerAuth.js';
import { syncSourceSelectionUI } from './navigationUI.js';

// Monotonic token: account data responses from a superseded session are discarded
let accountGeneration = 0;

export function bumpAccountGeneration() {
  accountGeneration += 1;
}

let deps = {
  applySettingsToUIAndState: async () => {},
  updateFavoritesBadge: () => {},
  getProfileUI: () => null
};

export function initAccountData(d) {
  deps = { ...deps, ...d };
}

async function mergeAndApplyServerSettings(serverSettings) {
  const local = loadLocalSettings() || {};
  let merged;
  let shouldSyncToServer = false;

  if (state.currentUser) {
    merged = { ...state.settings, ...serverSettings };
    for (const field of SECRET_SETTING_FIELDS) {
      const serverVal = serverSettings[field];
      const localVal = local[field];
      if (serverVal && String(serverVal).trim() !== '') {
        merged[field] = serverVal;
      } else if (localVal && String(localVal).trim() !== '') {
        merged[field] = localVal;
        shouldSyncToServer = true;
      }
    }

    const proxyFields = SECRET_SETTING_FIELDS.filter(f => f.endsWith('Proxy'));
    for (const field of proxyFields) {
      const serverVal = serverSettings[field];
      const localVal = local[field];
      if (serverVal && String(serverVal).trim() !== '') {
        merged[field] = serverVal;
      } else if (localVal && String(localVal).trim() !== '') {
        merged[field] = localVal;
        shouldSyncToServer = true;
      }
    }

    const serverPresets = Array.isArray(serverSettings.searchPresets) ? serverSettings.searchPresets : null;
    const localPresets = loadLocalPresets() || [];
    if (serverPresets && serverPresets.length > 0) {
      merged.searchPresets = serverPresets;
      setPresets(serverPresets);
    } else if (localPresets.length > 0 && (!serverPresets || serverPresets.length === 0)) {
      merged.searchPresets = localPresets;
      setPresets(localPresets);
      shouldSyncToServer = true;
    } else if (serverPresets && serverPresets.length === 0) {
      merged.searchPresets = [];
      setPresets([]);
    }
  } else {
    merged = { ...serverSettings, ...local };
    const localPresets = loadLocalPresets() || [];
    if (localPresets.length > 0) {
      merged.searchPresets = localPresets;
      setPresets(localPresets);
    }
  }

  await deps.applySettingsToUIAndState(merged);
  saveLocalSettings(merged);
  renderPresetsList();
  updatePresetActiveState();

  if (shouldSyncToServer && state.currentUser) {
    saveSettings(merged).catch(() => {});
  }
}

export async function hydrateFromBootstrap(data, generation = accountGeneration) {
  if (!data || !data.success || generation !== accountGeneration) return false;

  if (Array.isArray(data.sites) && data.sites.length > 0) {
    state.sites = data.sites;
    syncSourceSelectionUI({ force: true });
  }

  if (data.aliasesMap && typeof data.aliasesMap === 'object') {
    setAuthorAliases(data.aliasesMap);
  }

  if (data.serverProfile && typeof data.serverProfile === 'object') {
    state.serverProfile = {
      lowCpu: Boolean(data.serverProfile.lowCpu),
      disablePrefetch: Boolean(data.serverProfile.disablePrefetch),
      disableTranscode: Boolean(data.serverProfile.disableTranscode)
    };
  }

  if (data.user && data.user.id) {
    state.currentUser = data.user;
    if (state.authToken) saveLocalAuth(state.authToken, data.user);
    document.dispatchEvent(new CustomEvent('booru:user-changed'));
  } else if (state.authToken) {
    // Token was rejected or expired
    clearLocalAuth();
    document.dispatchEvent(new CustomEvent('booru:user-changed'));
  }
  updateHeaderAuthUI();

  if (data.settings && typeof data.settings === 'object') {
    await mergeAndApplyServerSettings(data.settings);
  }

  if (state.currentUser) {
    setFavorites(Array.isArray(data.favorites) ? data.favorites : []);
    setFavoriteAuthors(Array.isArray(data.favoriteAuthors) ? data.favoriteAuthors : []);
    setLikes(Array.isArray(data.likes) ? data.likes : []);
    setDislikes(Array.isArray(data.dislikes) ? data.dislikes : []);
  } else {
    setFavorites(loadLocalFavorites() || []);
    setFavoriteAuthors(loadLocalFavoriteAuthors() || []);
    setLikes(loadLocalLikes() || []);
    setDislikes(loadLocalDislikes() || []);
  }
  deps.updateFavoritesBadge();
  return true;
}

export async function loadBootstrapData(generation = accountGeneration) {
  try {
    const data = await fetchBootstrap();
    return await hydrateFromBootstrap(data, generation);
  } catch (err) {
    console.warn('[Bootstrap] Fallback на раздельные запросы:', err?.message || err);
    await Promise.allSettled([
      loadUserSettings(generation),
      loadFavorites(generation),
      loadFavoriteAuthors(generation),
      loadLikes(generation),
      loadDislikes(generation),
      loadAuthorAliasesMap()
    ]);
    return false;
  }
}

export async function loadUserSettings(generation = accountGeneration) {
  try {
    const local = loadLocalSettings() || {};
    if (Object.keys(local).length > 0) {
      await deps.applySettingsToUIAndState(local);
    }
    const data = await fetchSettings();
    if (generation !== accountGeneration) return;
    await mergeAndApplyServerSettings(data?.settings || {});
  } catch (err) {
    console.error('Ошибка настроек:', err);
  }
}

export async function loadFavorites(generation = accountGeneration) {
  try {
    if (state.currentUser) {
      const data = await fetchFavorites();
      if (generation !== accountGeneration) return;
      const serverFavs = Array.isArray(data?.favorites) ? data.favorites : [];
      setFavorites(serverFavs);
      deps.updateFavoritesBadge();
    } else {
      const localFavs = loadLocalFavorites() || [];
      setFavorites(localFavs);
      deps.updateFavoritesBadge();
    }
  } catch (err) {
    console.error('Ошибка избранного:', err);
  }
}

export async function loadFavoriteAuthors(generation = accountGeneration) {
  try {
    if (state.currentUser) {
      const data = await fetchFavoriteAuthors();
      if (generation !== accountGeneration) return;
      const serverAuthors = Array.isArray(data?.authors) ? data.authors : [];
      setFavoriteAuthors(serverAuthors);
      deps.updateFavoritesBadge();
    } else {
      const localAuthors = loadLocalFavoriteAuthors() || [];
      setFavoriteAuthors(localAuthors);
      deps.updateFavoritesBadge();
    }
  } catch (err) {
    console.error('Ошибка любимых авторов:', err);
  }
}

export async function loadAuthorAliasesMap() {
  try {
    const map = await fetchAliasesMap();
    if (map && typeof map === 'object') {
      setAuthorAliases(map);
    }
  } catch (err) {
    console.warn('Не удалось загрузить карту алиасов авторов:', err);
  }
}

export async function loadLikes(generation = accountGeneration) {
  try {
    if (state.currentUser) {
      const data = await fetchLikes();
      if (generation !== accountGeneration) return;
      const serverLikes = Array.isArray(data?.likes) ? data.likes : [];
      setLikes(serverLikes);
    } else {
      const localLikes = loadLocalLikes() || [];
      setLikes(localLikes);
    }
  } catch (err) {
    console.error('Ошибка лайков:', err);
  }
}

export async function loadDislikes(generation = accountGeneration) {
  try {
    if (state.currentUser) {
      const data = await fetchDislikes();
      if (generation !== accountGeneration) return;
      const serverDislikes = Array.isArray(data?.dislikes) ? data.dislikes : [];
      setDislikes(serverDislikes);
    } else {
      const localDislikes = loadLocalDislikes() || [];
      setDislikes(localDislikes);
    }
  } catch (err) {
    console.error('Ошибка загрузки скрытых постов:', err);
  }
}

export async function refreshAllUserData() {
  const generation = accountGeneration;
  await Promise.allSettled([
    loadUserSettings(generation),
    loadFavorites(generation),
    loadFavoriteAuthors(generation),
    loadLikes(generation),
    loadDislikes(generation)
  ]);
  deps.updateFavoritesBadge();
  renderPresetsList();
  updatePresetActiveState();
  const profileUI = deps.getProfileUI();
  if (profileUI) profileUI.renderProfile();
  document.dispatchEvent(new CustomEvent('booru:user-changed'));
}
