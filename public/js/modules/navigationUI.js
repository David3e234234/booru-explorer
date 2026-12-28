import { state } from '../state.js';
import { closeAllDrawers } from './drawers.js';
import { fetchSites } from '../api.js';
import { persistSettings } from './settingsPersist.js';
import { showToast, escapeHtml, toSafeCssColor } from './uiUtils.js';
import { t } from '../i18n.js';

let customSourcesCallbacks = null;

// Every caller passes the same click handler (app.js owns selectSite), but the
// handler itself is not importable from here without a cycle. Remembering the
// last one lets any module refresh the panel without owning the wiring.
let onSelectSiteHandler = null;

function rememberSelectHandler(fn) {
  if (typeof fn === 'function') onSelectSiteHandler = fn;
  return onSelectSiteHandler;
}

// Built-in mix used when the user has not configured custom sources yet, and the target
// of the "select all / reset" toggle in the custom sources modal.
const DEFAULT_CUSTOM_SOURCES = ['danbooru', 'gelbooru', 'rule34', 'yandere'];

const GEAR_ICON_SVG = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6l1.5 1.5m9.8 9.8l1.5 1.5M18.4 5.6l-1.5 1.5M7.1 16.9l-1.5 1.5"/><rect x="7" y="7" width="10" height="10" rx="1"/><rect x="10" y="10" width="4" height="4" fill="currentColor" stroke="none"/></svg>`;

export function getCustomSourcesList() {
  const custom = state.settings?.customSources;
  if (Array.isArray(custom) && custom.length > 0) {
    return custom;
  }
  return [...DEFAULT_CUSTOM_SOURCES];
}

export function updateCurrentSiteLabel() {
  const currentSiteLabel = document.getElementById('currentSiteLabel');
  if (!currentSiteLabel) return;

  if (state.currentSite === 'all') {
    currentSiteLabel.textContent = t('navui.allSites', 'Все сразу');
  } else if (state.currentSite === 'custom') {
    const list = getCustomSourcesList();
    currentSiteLabel.textContent = t('navui.customCount', 'Своя ({n})').replace('{n}', list.length);
  } else {
    const siteObj = (state.sites || []).find(s => s.id === state.currentSite);
    currentSiteLabel.textContent = siteObj ? siteObj.name : state.currentSite;
  }
}

// Every place that mutates state.currentSite must call this instead of
// re-rendering four widgets by hand. Keeping the list in one function is what
// stops a partial update: the source panel used to keep its old highlight when
// only state and the capabilities changed (author search, preset apply).
//
// The three surfaces are also compared against what was last painted: a call
// that would repaint identical markup (the common "author on the site already
// selected" case) is skipped, so the sources list does not lose its scroll
// position for nothing. Pass `{ force: true }` after a language change.
let paintedSourcesSignature = '';

function sourcesSignature() {
  const siteIds = (state.sites || [])
    .map(site => site && site.id ? `${site.id}:${site.name || ''}` : '')
    .filter(Boolean)
    .join(',');
  return `${state.currentSite}|${siteIds}|${getCustomSourcesList().join(',')}`;
}

// First paint: remembers the click handler (owned by app.js) and renders both
// containers. Every later state-driven repaint goes through
// syncSourceSelectionUI(), which reuses the remembered handler.
export function initSourcePanel({ onSelectSite, force = true } = {}) {
  rememberSelectHandler(onSelectSite);
  syncSourceSelectionUI({ force });
}

export function syncSourceSelectionUI({ force = false } = {}) {
  const signature = sourcesSignature();
  updateCurrentSiteLabel();
  if (!force && signature === paintedSourcesSignature) return;
  renderSitesBar();
  renderMobileSourcesSheet();
  renderHeaderSourcesDropdown();
  // Only record the paint when a container actually existed; otherwise a later
  // call would skip the repaint for markup that never got rendered.
  if (document.getElementById('sourcesList') || document.getElementById('sourcesListMobile') || document.getElementById('headerSourcesList')) {
    paintedSourcesSignature = signature;
  }
}

export function renderSitesBar({ onSelectSite } = {}) {
  const selectHandler = rememberSelectHandler(onSelectSite);
  const sourcesList = document.getElementById('sourcesList');
  if (!sourcesList) return;
  sourcesList.innerHTML = '';

  // 1. All sites at once (ALL)
  const allItem = document.createElement('div');
  allItem.className = `source-item ${state.currentSite === 'all' ? 'active' : ''}`;
  allItem.innerHTML = `
    <span class="source-dot" style="background-color: var(--accent-primary)"></span>
    <span>${t('navui.allSites', 'Все сразу')}</span>
  `;
  allItem.addEventListener('click', () => selectHandler?.('all'));
  sourcesList.appendChild(allItem);

  // 2. Custom selection (CUSTOM)
  const customList = getCustomSourcesList();
  const customItem = document.createElement('div');
  customItem.className = `source-item source-item-custom ${state.currentSite === 'custom' ? 'active' : ''}`;
  customItem.innerHTML = `
    <div class="source-item-left">
      <span class="source-dot" style="background: linear-gradient(135deg, #f59e0b, #ec4899)"></span>
      <span>${t('navui.customChoice', 'Свой выбор')}</span>
      <span class="source-custom-badge">${customList.length}</span>
    </div>
    <button type="button" class="btn-source-gear" title="${t('navui.configureSources.title', 'Настроить выбранные сайты')}">
      ${GEAR_ICON_SVG(13)}
    </button>
  `;

  customItem.addEventListener('click', (e) => {
    if (e.target.closest('.btn-source-gear')) {
      e.stopPropagation();
      openCustomSourcesModal();
      return;
    }
    selectHandler?.('custom');
  });

  sourcesList.appendChild(customItem);

  // 3. Individual sites
  (state.sites || []).forEach(site => {
    const item = document.createElement('div');
    item.className = `source-item ${state.currentSite === site.id ? 'active' : ''}`;
    item.innerHTML = `
      <span class="source-dot" style="background-color: ${toSafeCssColor(site.accentColor)}"></span>
      <span>${escapeHtml(site.name)}</span>
    `;
    item.addEventListener('click', () => {
      selectHandler?.(site.id);
    });
    sourcesList.appendChild(item);
  });
}

export function renderMobileSourcesSheet({ onSelectSite } = {}) {
  const selectHandler = rememberSelectHandler(onSelectSite);
  const sourcesListMobile = document.getElementById('sourcesListMobile');
  if (!sourcesListMobile) return;
  sourcesListMobile.innerHTML = '';

  // 1. All sites at once
  const allCard = document.createElement('div');
  allCard.className = `source-mobile-card ${state.currentSite === 'all' ? 'active' : ''}`;
  allCard.innerHTML = `
    <div class="source-mobile-title-wrap">
      <span class="source-dot" style="background-color: var(--accent-primary)"></span>
      <span class="source-mobile-name">${t('navui.allSites', 'Все сразу')}</span>
    </div>
    <span class="source-mobile-badge">ALL</span>
  `;
  allCard.addEventListener('click', () => {
    selectHandler?.('all');
    closeAllDrawers();
  });
  sourcesListMobile.appendChild(allCard);

  // 2. Custom selection
  const customList = getCustomSourcesList();
  const customCard = document.createElement('div');
  customCard.className = `source-mobile-card source-mobile-card-custom ${state.currentSite === 'custom' ? 'active' : ''}`;
  customCard.innerHTML = `
    <div class="source-mobile-title-wrap">
      <span class="source-dot" style="background: linear-gradient(135deg, #f59e0b, #ec4899)"></span>
      <span class="source-mobile-name">${t('navui.customChoice', 'Свой выбор')}</span>
    </div>
    <div class="source-mobile-actions">
      <span class="source-custom-badge">${customList.length}</span>
      <button type="button" class="btn-source-gear-mobile" title="${t('navui.configureList.title', 'Настроить список')}">
        ${GEAR_ICON_SVG(14)}
      </button>
    </div>
  `;

  customCard.addEventListener('click', (e) => {
    if (e.target.closest('.btn-source-gear-mobile')) {
      e.stopPropagation();
      closeAllDrawers();
      openCustomSourcesModal();
      return;
    }
    selectHandler?.('custom');
    closeAllDrawers();
  });
  sourcesListMobile.appendChild(customCard);

  // 3. Individual sites
  (state.sites || []).forEach(site => {
    const card = document.createElement('div');
    card.className = `source-mobile-card ${state.currentSite === site.id ? 'active' : ''}`;
    card.innerHTML = `
      <div class="source-mobile-title-wrap">
        <span class="source-dot" style="background-color: ${toSafeCssColor(site.accentColor)}"></span>
        <span class="source-mobile-name" title="${escapeHtml(site.name)}">${escapeHtml(site.name)}</span>
      </div>
      <span class="source-mobile-badge">${escapeHtml((site.id || '').toUpperCase())}</span>
    `;
    card.addEventListener('click', () => {
      selectHandler?.(site.id);
      closeAllDrawers();
    });
    sourcesListMobile.appendChild(card);
  });
}

let tempCustomSources = [];

// The toggle label always names the next action, so it has to be recomputed both after a
// click and whenever the modal is reopened with a different selection.
function updateToggleAllLabel() {
  const btnToggleAll = document.getElementById('btnCustomSourcesToggleAll');
  if (!btnToggleAll) return;
  const allIds = (state.sites || []).map(s => s.id);
  const isAllSelected = allIds.length > 0 && allIds.every(id => tempCustomSources.includes(id));
  btnToggleAll.textContent = isAllSelected
    ? t('customSources.resetAll', 'Сбросить все')
    : t('customSources.selectAll', 'Выбрать все');
}

export function openCustomSourcesModal() {
  const modalBackdrop = document.getElementById('modalCustomSourcesBackdrop');
  const grid = document.getElementById('customSourcesCheckboxGrid');
  if (!modalBackdrop || !grid) return;

  tempCustomSources = [...getCustomSourcesList()];
  updateToggleAllLabel();
  renderCustomSourcesCheckboxes();

  modalBackdrop.style.display = 'flex';
}

export function closeCustomSourcesModal() {
  const modalBackdrop = document.getElementById('modalCustomSourcesBackdrop');
  if (modalBackdrop) modalBackdrop.style.display = 'none';
}

function renderCustomSourcesCheckboxes() {
  const grid = document.getElementById('customSourcesCheckboxGrid');
  if (!grid) return;
  grid.innerHTML = '';

  const sites = state.sites || [];
  sites.forEach(site => {
    const isChecked = tempCustomSources.includes(site.id);
    const card = document.createElement('label');
    card.className = `custom-source-choice ${isChecked ? 'selected' : ''}`;
    card.innerHTML = `
      <input type="checkbox" class="custom-source-checkbox" data-site="${escapeHtml(site.id)}" ${isChecked ? 'checked' : ''}>
      <div class="custom-source-choice-content">
        <div class="custom-source-choice-head">
          <span class="source-dot" style="background-color: ${toSafeCssColor(site.accentColor)}"></span>
          <span class="custom-source-name">${escapeHtml(site.name)}</span>
          <span class="custom-source-badge">${escapeHtml(site.rating === 'nsfw' ? '18+' : (site.rating === 'safe' ? 'SFW' : 'MIX'))}</span>
        </div>
        <p class="custom-source-desc">${escapeHtml(site.description || '')}</p>
      </div>
    `;

    const input = card.querySelector('input');
    input.addEventListener('change', () => {
      if (input.checked) {
        if (!tempCustomSources.includes(site.id)) tempCustomSources.push(site.id);
      } else {
        tempCustomSources = tempCustomSources.filter(id => id !== site.id);
      }
      card.classList.toggle('selected', input.checked);
    });

    grid.appendChild(card);
  });
}

export function initCustomSourcesModal({ onApply }) {
  customSourcesCallbacks = { onApply };

  const btnClose = document.getElementById('btnCloseCustomSourcesModal');
  const backdrop = document.getElementById('modalCustomSourcesBackdrop');
  const btnToggleAll = document.getElementById('btnCustomSourcesToggleAll');
  const btnApply = document.getElementById('btnApplyCustomSources');

  if (btnClose) btnClose.addEventListener('click', closeCustomSourcesModal);
  if (backdrop) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeCustomSourcesModal();
    });
  }

  if (btnToggleAll) {
    btnToggleAll.addEventListener('click', () => {
      const allIds = (state.sites || []).map(s => s.id);
      const isAllSelected = allIds.length > 0 && allIds.every(id => tempCustomSources.includes(id));
      if (isAllSelected) {
        tempCustomSources = [...DEFAULT_CUSTOM_SOURCES];
      } else {
        tempCustomSources = [...allIds];
      }
      updateToggleAllLabel();
      renderCustomSourcesCheckboxes();
    });
  }

  if (btnApply) {
    btnApply.addEventListener('click', () => {
      if (tempCustomSources.length === 0) {
        showToast(t('navui.selectAtLeastOne', 'Выберите хотя бы один источник'));
        return;
      }

      state.settings.customSources = [...tempCustomSources];
      persistSettings({ customSources: state.settings.customSources });

      closeCustomSourcesModal();
      showToast(t('navui.selectedCount', 'Выбрано источников: {n}').replace('{n}', tempCustomSources.length));

      if (customSourcesCallbacks && typeof customSourcesCallbacks.onApply === 'function') {
        customSourcesCallbacks.onApply(state.settings.customSources);
      }
    });
  }
}

export function closeHeaderSourcesDropdown() {
  const dropdown = document.getElementById('headerSourcesDropdown');
  const trigger = document.getElementById('headerStatusBox');
  if (dropdown) dropdown.style.display = 'none';
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
}

export function renderHeaderSourcesDropdown({ onSelectSite } = {}) {
  const selectHandler = rememberSelectHandler(onSelectSite);
  const listEl = document.getElementById('headerSourcesList');
  if (!listEl) return;

  const countEl = document.getElementById('headerSourcesCount');
  if (countEl) countEl.textContent = String((state.sites || []).length);

  listEl.innerHTML = '';

  const makeItem = ({ id, name, dotStyle, badgeText, isActive, extraBtn }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `header-source-item${isActive ? ' active' : ''}`;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    btn.innerHTML = `
      <span class="source-item-left">
        <span class="source-dot" style="${dotStyle}"></span>
        <span class="header-source-name">${escapeHtml(name)}</span>
      </span>
      <span class="header-source-right">
        ${badgeText ? `<span class="source-custom-badge">${escapeHtml(badgeText)}</span>` : ''}
        ${extraBtn || ''}
      </span>
    `;
    btn.addEventListener('click', (e) => {
      if (e.target.closest('.btn-source-gear')) {
        e.stopPropagation();
        closeHeaderSourcesDropdown();
        openCustomSourcesModal();
        return;
      }
      selectHandler?.(id);
      closeHeaderSourcesDropdown();
    });
    return btn;
  };

  listEl.appendChild(makeItem({
    id: 'all',
    name: t('navui.allSites', 'Все сразу'),
    dotStyle: 'background-color: var(--accent-primary)',
    badgeText: 'ALL',
    isActive: state.currentSite === 'all'
  }));

  const customList = getCustomSourcesList();
  listEl.appendChild(makeItem({
    id: 'custom',
    name: t('navui.customChoice', 'Свой выбор'),
    dotStyle: 'background: var(--accent-warm)',
    badgeText: String(customList.length),
    isActive: state.currentSite === 'custom',
    extraBtn: `<span class="btn-source-gear" title="${t('navui.configureSources.title', 'Настроить выбранные сайты')}">${GEAR_ICON_SVG(13)}</span>`
  }));

  (state.sites || []).forEach(site => {
    listEl.appendChild(makeItem({
      id: site.id,
      name: site.name,
      dotStyle: `background-color: ${toSafeCssColor(site.accentColor)}`,
      badgeText: site.rating === 'safe' ? 'SFW' : (site.rating === 'nsfw' ? '18+' : ''),
      isActive: state.currentSite === site.id
    }));
  });
}

export function toggleHeaderSourcesDropdown(anchorEl) {
  const dropdown = document.getElementById('headerSourcesDropdown');
  const trigger = anchorEl || document.getElementById('headerStatusBox');
  if (!dropdown || !trigger) return;

  const isOpen = dropdown.style.display === 'flex' || dropdown.style.display === 'block';
  if (isOpen) {
    closeHeaderSourcesDropdown();
    return;
  }

  renderHeaderSourcesDropdown();
  dropdown.style.display = 'flex';
  trigger.setAttribute('aria-expanded', 'true');

  const rect = trigger.getBoundingClientRect();
  const dropdownWidth = Math.min(dropdown.offsetWidth || 270, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - dropdownWidth - 8));
  dropdown.style.top = `${Math.round(rect.bottom + 8)}px`;
  dropdown.style.left = `${Math.round(left)}px`;
}

export async function loadBooruSites({ onSelectSite } = {}) {
  try {
    const data = await fetchSites();
    const sites = data.sites || [];
    state.sites = sites;
    // The registry just arrived: repaint even if the signature looks unchanged,
    // because the previous paint may have used the built-in DEFAULT_SITES list.
    updateCurrentSiteLabel();
    renderSitesBar({ onSelectSite });
    renderMobileSourcesSheet({ onSelectSite });
    renderHeaderSourcesDropdown({ onSelectSite });
    paintedSourcesSignature = sourcesSignature();
  } catch (err) {
    console.error('Ошибка загрузки сайтов:', err);
  }
}
