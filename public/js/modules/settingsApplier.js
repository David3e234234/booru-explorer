// Lightweight DOM-safe settings applier that never imports settingsModal or settingsMarkup.
import { state, invalidateInterestCache } from '../state.js';
import { markAuthHeadersDirty } from '../api.js';
import { syncThemeColor } from './uiUtils.js';
import {
  updatePostSortUI,
  updateAiFilterUI,
  updateRatingFilterUI,
  updateTypeFilterUI,
  updateAgeFilterUI,
  updatePawchiveServiceUI,
  updateKemonoServiceUI
} from './filtersUI.js';
import { applyCurrentSiteUi } from './siteSelectionUI.js';

export const LOCKED_THEME = 'gruvbox-olive';

export function applyCoreSettings(s) {
  if (!s || typeof s !== 'object') return;
  const next = { ...state.settings, ...s, theme: LOCKED_THEME };
  state.settings = next;
  document.documentElement.setAttribute('data-theme', LOCKED_THEME);
  syncThemeColor();
  invalidateInterestCache();
  markAuthHeadersDirty();

  const savedSite = s.defaultSite || (typeof localStorage !== 'undefined' ? localStorage.getItem('booru_selected_site') : null);
  const siteChanged = Boolean(savedSite) && savedSite !== state.currentSite;
  if (savedSite) {
    state.currentSite = savedSite;
  }
  if (siteChanged) {
    applyCurrentSiteUi();
  }

  if (s.itemsPerPage) {
    state.limit = s.itemsPerPage;
  }
  if (s.postSort) {
    state.postSort = s.postSort;
    updatePostSortUI();
  }
  if (s.aiFilter) {
    state.aiFilter = s.aiFilter;
    updateAiFilterUI();
  }
  if (s.ratingFilter) {
    state.ratingFilter = s.ratingFilter;
    updateRatingFilterUI();
  }
  if (s.typeFilter) {
    state.typeFilter = s.typeFilter;
    updateTypeFilterUI();
  }
  if (s.ageFilter) {
    state.ageFilter = s.ageFilter;
    updateAgeFilterUI();
  }
  if (s.pawchiveService) {
    state.pawchiveService = s.pawchiveService;
    updatePawchiveServiceUI();
  }
  if (s.kemonoService) {
    state.kemonoService = s.kemonoService;
    updateKemonoServiceUI();
  }

  const checkHideFurry = document.getElementById('checkHideFurry');
  if (typeof s.hideFurry === 'boolean') {
    state.hideFurry = s.hideFurry;
    if (checkHideFurry) checkHideFurry.checked = state.hideFurry;
  }
  const checkHidePregnant = document.getElementById('checkHidePregnant');
  if (typeof s.hidePregnant === 'boolean') {
    state.hidePregnant = s.hidePregnant;
    if (checkHidePregnant) checkHidePregnant.checked = state.hidePregnant;
  }
  const checkHideLgbt = document.getElementById('checkHideLgbt');
  if (typeof s.hideLgbt === 'boolean') {
    state.hideLgbt = s.hideLgbt;
    if (checkHideLgbt) checkHideLgbt.checked = state.hideLgbt;
  }
}
