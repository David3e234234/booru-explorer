import { state, toggleFavoriteLocally, toggleLikeLocally, isPostFavorite, isPostLiked } from '../state.js';
import { toggleFavoritePost, toggleLikePost, getAuthHeaders } from '../api.js';
import { showToast, haptic, escapeHtml } from './uiUtils.js';
import { downloadManager } from './downloadManager.js';
import { resolveRule34VideoMedia } from './rule34VideoResolve.js';
import { t } from '../i18n.js';

class BatchSelectionManager {
  constructor() {
    this.isSelectionMode = false;
    this.selectedPostIds = new Set();
    this.selectedPostsMap = new Map();
    this.lastSelectedIdx = null;
    this.barEl = null;
    this.modalEl = null;
    this.onSelectionChangeCallbacks = new Set();
  }

  init() {
    this._ensureActionBar();
    this._attachGlobalEvents();
  }

  onSelectionChange(fn) {
    this.onSelectionChangeCallbacks.add(fn);
    return () => this.onSelectionChangeCallbacks.delete(fn);
  }

  _notifyChange() {
    for (const fn of this.onSelectionChangeCallbacks) {
      try { fn(this.getSelectedCount(), this.isSelectionMode); } catch (e) { console.warn(e); }
    }
    this._updateActionBar();
  }

  isSelectionModeActive() {
    return this.isSelectionMode;
  }

  isPostSelected(postId) {
    return this.selectedPostIds.has(postId);
  }

  getSelectedCount() {
    return this.selectedPostIds.size;
  }

  getSelectedPosts() {
    return Array.from(this.selectedPostsMap.values());
  }

  toggleSelectionMode(force) {
    const nextState = (typeof force === 'boolean') ? force : !this.isSelectionMode;
    if (this.isSelectionMode === nextState) return;

    this.isSelectionMode = nextState;
    document.body.classList.toggle('gallery-selection-mode', this.isSelectionMode);

    const btnDesktop = document.getElementById('btnToggleSelectMode');
    if (btnDesktop) btnDesktop.classList.toggle('active', this.isSelectionMode);

    const btnMobile = document.getElementById('btnMobileSelectMode');
    if (btnMobile) btnMobile.classList.toggle('active', this.isSelectionMode);

    if (!this.isSelectionMode) {
      this.clearSelection();
    } else {
      haptic(15);
      showToast(t('batch.modeActivated', 'Режим выбора включен. Нажимайте на посты для выбора.'));
    }

    this._syncAllCardsUI();
    this._notifyChange();
  }

  togglePostSelection(post, cardEl, isShiftKey = false, displayedPosts = null) {
    if (!post) return;
    const postId = post.id;
    const curIdx = cardEl ? parseInt(cardEl.dataset.index, 10) : -1;

    // Shift-click range selection on desktop
    if (isShiftKey && this.lastSelectedIdx !== null && curIdx >= 0 && Array.isArray(displayedPosts)) {
      const start = Math.min(this.lastSelectedIdx, curIdx);
      const end = Math.max(this.lastSelectedIdx, curIdx);
      const willSelect = !this.selectedPostIds.has(postId);

      for (let i = start; i <= end; i++) {
        const p = displayedPosts[i];
        if (p) {
          if (willSelect) {
            this.selectedPostIds.add(p.id);
            this.selectedPostsMap.set(p.id, p);
          } else {
            this.selectedPostIds.delete(p.id);
            this.selectedPostsMap.delete(p.id);
          }
        }
      }
      this.lastSelectedIdx = curIdx;
      haptic(20);
      this._syncAllCardsUI();
      this._notifyChange();
      return;
    }

    if (this.selectedPostIds.has(postId)) {
      this.selectedPostIds.delete(postId);
      this.selectedPostsMap.delete(postId);
    } else {
      this.selectedPostIds.add(postId);
      this.selectedPostsMap.set(postId, post);
    }

    if (curIdx >= 0) {
      this.lastSelectedIdx = curIdx;
    }

    haptic(10);
    this._syncCardElement(cardEl, this.selectedPostIds.has(postId));
    this._notifyChange();
  }

  selectAll(posts) {
    if (!Array.isArray(posts) || posts.length === 0) return;
    for (const p of posts) {
      if (p && p.id) {
        this.selectedPostIds.add(p.id);
        this.selectedPostsMap.set(p.id, p);
      }
    }
    haptic(15);
    this._syncAllCardsUI();
    this._notifyChange();
    showToast(t('batch.allSelected', 'Выбраны все посты ({n})').replace('{n}', this.selectedPostIds.size));
  }

  clearSelection() {
    this.selectedPostIds.clear();
    this.selectedPostsMap.clear();
    this.lastSelectedIdx = null;
    this._syncAllCardsUI();
    this._notifyChange();
  }

  _syncCardElement(cardEl, isSelected) {
    if (!cardEl) return;
    cardEl.classList.toggle('is-selected', isSelected);
    const cb = cardEl.querySelector('.card-select-checkbox');
    if (cb) {
      cb.classList.toggle('is-checked', isSelected);
      cb.setAttribute('aria-checked', isSelected ? 'true' : 'false');
    }
  }

  _syncAllCardsUI() {
    const grid = document.getElementById('galleryGrid');
    if (!grid) return;
    const cards = grid.querySelectorAll('.media-card');
    cards.forEach(card => {
      const postId = card.dataset.postId;
      this._syncCardElement(card, Boolean(postId && this.selectedPostIds.has(postId)));
    });
  }

  async prepareDownloadItems() {
    const posts = this.getSelectedPosts();
    if (posts.length === 0) return [];

    const items = [];
    let fileOrder = 1;

    for (const post of posts) {
      // 1. If it's a pending Rule34Video stream, resolve it first
      if (post.hasFullMediaPending || (post.site === 'rule34video' && !post.fileUrl)) {
        try {
          const resolved = await resolveRule34VideoMedia(post);
          if (resolved?.fileUrl) {
            post.fileUrl = resolved.fileUrl;
            post.hasFullMediaPending = false;
          }
        } catch (e) {
          console.warn('[BatchDownload] Failed to resolve Rule34Video post:', e);
        }
      }

      // 2. Unroll album items if the post is an album
      if (post.isAlbum && Array.isArray(post.albumItems) && post.albumItems.length > 0) {
        post.albumItems.forEach((item, slideIdx) => {
          const url = item.fileUrl || item.sampleUrl || item.previewUrl;
          if (url) {
            const filename = this._buildFilename(post, slideIdx, item, fileOrder++);
            items.push({
              url,
              filename,
              site: item.site || post.site,
              size: item.size || 0,
              isZip: false,
              postId: post.id
            });
          }
        });
      } else {
        // 3. Regular single item (image, gif, video, archive)
        const targetUrl = post.fileUrl || post.sampleUrl || post.previewUrl;
        if (targetUrl) {
          const filename = this._buildFilename(post, null, post, fileOrder++);
          items.push({
            url: targetUrl,
            filename,
            site: post.site,
            size: post.size || 0,
            isZip: Boolean(post.isArchive),
            postId: post.id
          });
        }
      }
    }

    return items;
  }

  _buildFilename(post, slideIndex, itemObj, orderNumber) {
    const sanitize = (s) => String(s || '').trim().replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/\s+/g, '_').slice(0, 35);
    const site = sanitize(post.site || 'post');
    const id = sanitize(String(post.originalId || post.id || 'id').replace(/^[a-z0-9]+_/, ''));
    const author = sanitize(post.author || (post.tagDetails?.artist && post.tagDetails.artist[0]) || '');

    let ext = itemObj.fileExt;
    if (!ext) {
      const rawUrl = itemObj.fileUrl || itemObj.sampleUrl || '';
      const cleanUrl = rawUrl.split('?')[0];
      const match = cleanUrl.match(/\.([a-zA-Z0-9]{3,4})$/);
      ext = match ? match[1].toLowerCase() : (itemObj.isVideo ? 'mp4' : 'jpg');
    }

    const orderStr = String(orderNumber).padStart(3, '0');
    const parts = [orderStr, site, id];
    if (author) parts.push(author);
    if (slideIndex !== null && slideIndex !== undefined) {
      parts.push(`p${String(slideIndex + 1).padStart(2, '0')}`);
    }
    return `${parts.join('_')}.${ext}`;
  }

  // Opens choice modal: ZIP archive or Individual files
  async promptDownloadOptions() {
    const count = this.getSelectedCount();
    if (count === 0) {
      showToast(t('batch.emptySelection', 'Сначала выберите хотя бы один пост'));
      return;
    }

    showToast(t('batch.preparingItems', 'Подготовка списка файлов...'));
    const items = await this.prepareDownloadItems();

    if (items.length === 0) {
      showToast(t('batch.noDownloadableItems', 'Не удалось найти ссылки для скачивания в выбранных постах'));
      return;
    }

    if (items.length === 1) {
      // Single file directly
      this.executeDownloadZip(items);
      return;
    }

    this._showDownloadModal(items);
  }

  _showDownloadModal(items) {
    this._closeDownloadModal();

    const totalFiles = items.length;
    const postsCount = this.getSelectedCount();

    const modal = document.createElement('div');
    modal.className = 'modal-backdrop batch-download-modal-backdrop active';
    modal.style.zIndex = '1200';

    modal.innerHTML = `
      <div class="modal-dialog batch-download-dialog" role="dialog" aria-modal="true" aria-labelledby="batchModalTitle">
        <div class="modal-header">
          <div class="modal-header-icon">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
          </div>
          <div class="modal-header-content">
            <h3 class="modal-title" id="batchModalTitle">${t('batch.modalTitle', 'Скачивание материалов')}</h3>
            <p class="modal-subtitle">${t('batch.modalSubtitle', 'Выбрано постов: {p} · Всего файлов: {f}').replace('{p}', postsCount).replace('{f}', totalFiles)}</p>
          </div>
          <button type="button" class="btn-icon modal-close-btn" id="btnBatchModalClose" aria-label="${t('modal.close', 'Закрыть')}">✕</button>
        </div>

        <div class="modal-body batch-modal-body">
          <div class="batch-download-options">
            <button type="button" class="batch-option-card active" id="btnOptDownloadZip">
              <div class="batch-option-icon">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
                  <polyline points="3.27 6.96 12 12.01 20.73 6.96"/>
                  <line x1="12" y1="22.08" x2="12" y2="12"/>
                </svg>
              </div>
              <div class="batch-option-info">
                <div class="batch-option-title">${t('batch.optZipTitle', 'Единый ZIP-архив (Рекомендуется)')}</div>
                <div class="batch-option-desc">${t('batch.optZipDesc', 'Сервер упакует все файлы в один архив. Быстрое скачивание без десятков диалогов браузера.')}</div>
              </div>
            </button>

            <button type="button" class="batch-option-card" id="btnOptDownloadIndividual">
              <div class="batch-option-icon">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                  <polyline points="14 2 14 8 20 8"/>
                  <line x1="16" y1="13" x2="8" y2="13"/>
                  <line x1="16" y1="17" x2="8" y2="17"/>
                  <polyline points="10 9 9 9 8 9"/>
                </svg>
              </div>
              <div class="batch-option-info">
                <div class="batch-option-title">${t('batch.optFilesTitle', 'Отдельными файлами')}</div>
                <div class="batch-option-desc">${t('batch.optFilesDesc', 'Файлы скачиваются по очереди через фоновый менеджер загрузок прямо в папку устройства.')}</div>
              </div>
            </button>
          </div>
        </div>

        <div class="modal-footer batch-modal-footer">
          <button type="button" class="btn-secondary" id="btnBatchModalCancel">${t('batch.cancel', 'Отмена')}</button>
          <button type="button" class="btn-primary" id="btnBatchModalConfirm">${t('batch.startDownload', 'Начать скачивание')}</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    this.modalEl = modal;

    let selectedMode = 'zip';

    const cardZip = modal.querySelector('#btnOptDownloadZip');
    const cardFiles = modal.querySelector('#btnOptDownloadIndividual');
    const btnConfirm = modal.querySelector('#btnBatchModalConfirm');
    const btnCancel = modal.querySelector('#btnBatchModalCancel');
    const btnClose = modal.querySelector('#btnBatchModalClose');

    cardZip.addEventListener('click', () => {
      selectedMode = 'zip';
      cardZip.classList.add('active');
      cardFiles.classList.remove('active');
    });

    cardFiles.addEventListener('click', () => {
      selectedMode = 'individual';
      cardFiles.classList.add('active');
      cardZip.classList.remove('active');
    });

    btnConfirm.addEventListener('click', () => {
      this._closeDownloadModal();
      if (selectedMode === 'zip') {
        this.executeDownloadZip(items);
      } else {
        this.executeDownloadIndividual(items);
      }
    });

    const closeHandler = () => this._closeDownloadModal();
    btnCancel.addEventListener('click', closeHandler);
    btnClose.addEventListener('click', closeHandler);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeHandler();
    });
  }

  _closeDownloadModal() {
    if (this.modalEl) {
      this.modalEl.remove();
      this.modalEl = null;
    }
  }

  async executeDownloadZip(items) {
    if (!items || items.length === 0) return;
    haptic(20);

    const zipTitle = `booru_${Date.now()}_${items.length}_files`;
    showToast(t('batch.bundlingZip', 'Сборка ZIP-архива ({n} файлов)...').replace('{n}', items.length));

    try {
      const resp = await fetch('/api/archive/bundle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({
          title: zipTitle,
          items: items.map(it => ({ url: it.url, filename: it.filename, site: it.site }))
        })
      });

      if (resp.ok) {
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = blobUrl;
        a.download = `${zipTitle}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
        showToast(t('batch.zipReady', 'Архив "{name}.zip" успешно сохранён').replace('{name}', zipTitle));
        haptic([15, 30]);
        return;
      }

      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${resp.status}`);
    } catch (err) {
      console.warn('[Batch zip bundle failed, falling back to individual download]', err);
      showToast(t('batch.zipFallback', 'Сборка архива не удалась, скачиваем файлы по очереди...'));
      this.executeDownloadIndividual(items);
    }
  }

  executeDownloadIndividual(items) {
    if (!items || items.length === 0) return;
    haptic(15);
    downloadManager.startBatchDownload(items);
  }

  async executeBatchFavorite() {
    const posts = this.getSelectedPosts();
    if (posts.length === 0) return;
    haptic(20);

    let added = 0;
    for (const post of posts) {
      if (!isPostFavorite(post.id)) {
        toggleFavoriteLocally(post);
        toggleFavoritePost(post).catch(() => {});
        added++;
      }
    }

    showToast(t('batch.favSuccess', 'Добавлено в закладки: {n}').replace('{n}', added));
    this._syncAllCardsUI();
  }

  async executeBatchLike() {
    const posts = this.getSelectedPosts();
    if (posts.length === 0) return;
    haptic(20);

    let added = 0;
    for (const post of posts) {
      if (!isPostLiked(post.id)) {
        toggleLikeLocally(post.id);
        toggleLikePost(post).catch(() => {});
        added++;
      }
    }

    showToast(t('batch.likeSuccess', 'Поставлен лайк для: {n} постов').replace('{n}', added));
    this._syncAllCardsUI();
  }

  _ensureActionBar() {
    if (document.getElementById('batchActionBar')) {
      this.barEl = document.getElementById('batchActionBar');
      return;
    }

    const bar = document.createElement('div');
    bar.id = 'batchActionBar';
    bar.className = 'batch-action-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', t('batch.barLabel', 'Панель действий с выбранными постами'));

    bar.innerHTML = `
      <div class="batch-bar-left">
        <button type="button" class="batch-btn-close" id="btnBatchCancel" title="${t('batch.cancel', 'Отмена')}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
        <div class="batch-counter-wrap">
          <span class="batch-counter-text" data-i18n="batch.selected">${t('batch.selected', 'Выбрано')}:</span>
          <span class="batch-counter-badge" id="batchCountBadge">0</span>
        </div>
        <button type="button" class="batch-btn-subtle" id="btnBatchSelectAll">
          <span id="btnBatchSelectAllText">${t('batch.selectAll', 'Выбрать все')}</span>
        </button>
      </div>

      <div class="batch-bar-right">
        <button type="button" class="batch-btn-action" id="btnBatchLike" title="${t('batch.like', 'Поставить лайк')}">
          <svg width="16" height="16" viewBox="0 0 24 24"><use href="#ic-heart"/></svg>
          <span class="desktop-only">${t('batch.like', 'Лайк')}</span>
        </button>

        <button type="button" class="batch-btn-action" id="btnBatchFav" title="${t('batch.favorite', 'В закладки')}">
          <svg width="16" height="16" viewBox="0 0 24 24"><use href="#ic-bookmark"/></svg>
          <span class="desktop-only">${t('batch.favorite', 'В закладки')}</span>
        </button>

        <button type="button" class="batch-btn-primary" id="btnBatchDownload" title="${t('batch.download', 'Скачать')}">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          <span>${t('batch.download', 'Скачать')}</span>
          <span class="batch-btn-count" id="batchDlCount">0</span>
        </button>
      </div>
    `;

    document.body.appendChild(bar);
    this.barEl = bar;

    // Attach bar actions
    bar.querySelector('#btnBatchCancel').addEventListener('click', () => {
      this.toggleSelectionMode(false);
    });

    bar.querySelector('#btnBatchSelectAll').addEventListener('click', () => {
      const posts = state.displayedPosts || state.posts || [];
      if (this.selectedPostIds.size >= posts.length && posts.length > 0) {
        this.clearSelection();
      } else {
        this.selectAll(posts);
      }
    });

    bar.querySelector('#btnBatchDownload').addEventListener('click', () => {
      this.promptDownloadOptions();
    });

    bar.querySelector('#btnBatchFav').addEventListener('click', () => {
      this.executeBatchFavorite();
    });

    bar.querySelector('#btnBatchLike').addEventListener('click', () => {
      this.executeBatchLike();
    });
  }

  _updateActionBar() {
    if (!this.barEl) return;
    const count = this.getSelectedCount();
    this.barEl.classList.toggle('active', this.isSelectionMode);

    const badge = this.barEl.querySelector('#batchCountBadge');
    if (badge) badge.textContent = String(count);

    const dlCount = this.barEl.querySelector('#batchDlCount');
    if (dlCount) {
      dlCount.textContent = String(count);
      dlCount.style.display = count > 0 ? 'inline-flex' : 'none';
    }

    const btnAllText = this.barEl.querySelector('#btnBatchSelectAllText');
    const posts = state.displayedPosts || state.posts || [];
    if (btnAllText) {
      const allSelected = posts.length > 0 && count >= posts.length;
      btnAllText.textContent = allSelected ? t('batch.deselectAll', 'Снять выбор') : t('batch.selectAll', 'Выбрать все');
    }

    const dlBtn = this.barEl.querySelector('#btnBatchDownload');
    if (dlBtn) {
      dlBtn.disabled = count === 0;
    }
  }

  _attachGlobalEvents() {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isSelectionMode) {
        this.toggleSelectionMode(false);
      }
    });

    document.addEventListener('booru:langchange', () => {
      this._updateActionBar();
    });
  }
}

export const batchSelection = new BatchSelectionManager();
export function initBatchSelection() {
  batchSelection.init();
}
