import { state, isPostFavorite, isPostLiked, isPostDisliked, toggleLikeLocally, toggleDislikeLocally, toggleFavoriteLocally, markPostViewed, recordPostHistory, recordSessionInteraction } from '../state.js';
import { getProxiedUrl, shouldProxyMedia, toggleFavoritePost, toggleLikePost, toggleDislikeApi } from '../api.js';
import { showToast, haptic, getPostSiteUrl, copyToClipboard } from '../modules/uiUtils.js';
import { setupImageZoom } from './imageZoom.js';
import { createVideoPlayer } from './videoPlayer.js';
import { renderSidebarTags, renderSidebarInfo } from './viewerSidebar.js';
import { notifyViewerOpened, notifyViewerMoved, notifyViewerClosed } from '../router.js';
import { t } from '../i18n.js';

import { resolvePostMetadata, renderAuthorInfo, handleAuthorFavToggle } from './viewerMetadata.js';
import { renderSidebarArchives, renderArchivePostCard, cancelAllArchiveDownloads, flushArchiveSubscriptions } from './viewerArchives.js';
import { isArchiveInspectModalOpen, closeArchiveInspectModal, setArchiveInspectContext } from './viewerArchiveInspect.js';
import { closeCreatorResolverModal } from './viewerCreatorResolver.js';
import { ensureViewerMarkup } from '../modules/viewerMarkup.js';
import { renderSidebarCloudLinks, renderSidebarContent } from './viewerCloudLinks.js';
import { renderSidebarSimilarPosts, configureSimilar, initSimilarEvents } from './viewerSimilar.js';
import { createCommentsController, isSiteCommentsSupported } from './viewerComments.js';
import { getCurrentMediaItem, renderAlbumFilmstrip, switchAlbumSlide, preloadAdjacentMedia, loadFullAlbumForPost, downloadFullAlbum, downloadSingleMedia, configureAlbum } from './viewerAlbum.js';
import { setupViewerGestures } from './viewerGestures.js';
import { lockBodyScroll, unlockBodyScroll } from '../modules/scrollLock.js';

export function initViewer({ onFavoriteToggle, onFavoriteAuthorToggle, onTagSelect, onAuthorSelect, onDislikeToggle, onFindSimilar, onSwitchSiteAndSearch, onOpenKeysSettings } = {}) {
  ensureViewerMarkup();
  const modal = document.getElementById('viewerModal');
  const backdrop = document.getElementById('viewerBackdrop');
  const btnClose = document.getElementById('btnCloseViewer');
  const btnPrev = document.getElementById('btnViewerPrev');
  const btnNext = document.getElementById('btnViewerNext');

  const viewerContent = document.querySelector('.viewer-content');
  const mediaWrapper = document.getElementById('viewerMediaWrapper');
  const siteBadge = document.getElementById('viewerSiteBadge');
  const resBadge = document.getElementById('viewerResolution');
  const extBadge = document.getElementById('viewerExtBadge');
  const btnDislikeModal = document.getElementById('btnDislikeModal');
  const btnLikeModal = document.getElementById('btnLikeModal');
  const btnFavModal = document.getElementById('btnFavModal');
  const btnDownload = document.getElementById('btnDownload');
  const btnDownloadAlbum = document.getElementById('btnDownloadAlbum');
  const btnCopyLink = document.getElementById('btnCopyLink');
  const btnCopyImage = document.getElementById('btnCopyImage');
  const btnViewerTagsToggle = document.getElementById('btnViewerTagsToggle');
  const btnCloseViewerTags = document.getElementById('btnCloseViewerTags');
  const viewerSidebar = document.getElementById('viewerSidebar');

  const viewerFavAuthorBtn = document.getElementById('viewerFavAuthorBtn');
  const btnFavAuthorSidebar = document.getElementById('btnFavAuthorSidebar');
  const btnFetchFullAlbum = document.getElementById('btnFetchFullAlbum');
  const btnDownloadAlbumSidebar = document.getElementById('btnDownloadAlbumSidebar');
  const btnDislikeSidebar = document.getElementById('btnDislikeSidebar');
  const btnDislikeSidebarText = document.getElementById('btnDislikeSidebarText');
  const btnCopyAllTags = document.getElementById('btnCopyAllTags');
  const btnCloseArchiveInspectModal = document.getElementById('btnCloseArchiveInspectModal');
  const archiveInspectBackdrop = document.getElementById('archiveInspectBackdrop');

  const viewerSimilarFilmstrip = document.getElementById('viewerSimilarFilmstrip');
  const similarFilmstripInner = document.getElementById('similarFilmstripInner');
  const viewerMainColumn = document.getElementById('viewerMainColumn');
  const viewerBelowDeck = document.getElementById('viewerBelowDeck');
  const viewerCommentsSection = document.getElementById('viewerCommentsSection');
  const viewerCommentsRoot = document.getElementById('viewerCommentsRoot');
  const tabBtnViewerSimilar = document.getElementById('tabBtnViewerSimilar');
  const tabBtnViewerComments = document.getElementById('tabBtnViewerComments');
  const viewerCommentsTabCount = document.getElementById('viewerCommentsTabCount');
  const btnViewerCommentsToggle = document.getElementById('btnViewerCommentsToggle');
  const viewerCommentsBadge = document.getElementById('viewerCommentsBadge');

  let currentPost = null;
  let currentAlbumIndex = 0;
  let directPostRef = null;
  let activeAbortController = null;
  let activeBlobUrl = null;
  let currentZoomInstance = null;
  const pendingViewerMutations = new Set();
  let currentVideoInstance = null;
  let activeResolvePromise = null;
  let preferredBelowTab = 'similar';
  let hasSimilarAvailable = false;
  let hasCommentsAvailable = false;
  let lastCommentsPostKey = '';

  function syncBelowDeckVisibility() {
    if (!viewerBelowDeck) return;
    const showSimilarTab = hasSimilarAvailable && state.settings?.enableSimilarPosts !== false;
    const showCommentsTab = hasCommentsAvailable;

    if (tabBtnViewerSimilar) tabBtnViewerSimilar.style.display = showSimilarTab ? '' : 'none';
    if (tabBtnViewerComments) tabBtnViewerComments.style.display = showCommentsTab ? '' : 'none';
    if (btnViewerCommentsToggle) btnViewerCommentsToggle.style.display = showCommentsTab ? '' : 'none';

    if (!showSimilarTab && !showCommentsTab) {
      viewerBelowDeck.style.display = 'none';
      if (viewerSimilarFilmstrip) viewerSimilarFilmstrip.style.display = 'none';
      if (viewerCommentsSection) viewerCommentsSection.style.display = 'none';
      return;
    }

    viewerBelowDeck.style.display = 'flex';
    const activeTab = (preferredBelowTab === 'comments' && showCommentsTab)
      ? 'comments'
      : (showSimilarTab ? 'similar' : 'comments');

    if (tabBtnViewerSimilar) {
      const isSim = activeTab === 'similar';
      tabBtnViewerSimilar.classList.toggle('active', isSim);
      tabBtnViewerSimilar.setAttribute('aria-selected', isSim ? 'true' : 'false');
      tabBtnViewerSimilar.tabIndex = isSim ? 0 : -1;
    }
    if (tabBtnViewerComments) {
      const isCom = activeTab === 'comments';
      tabBtnViewerComments.classList.toggle('active', isCom);
      tabBtnViewerComments.setAttribute('aria-selected', isCom ? 'true' : 'false');
      tabBtnViewerComments.tabIndex = isCom ? 0 : -1;
    }
    if (viewerSimilarFilmstrip) {
      viewerSimilarFilmstrip.style.display = activeTab === 'similar' ? 'flex' : 'none';
    }
    if (viewerCommentsSection) {
      viewerCommentsSection.style.display = activeTab === 'comments' ? 'block' : 'none';
    }
  }

  function setBelowTab(tabId) {
    if (tabId !== 'similar' && tabId !== 'comments') return;
    preferredBelowTab = tabId;
    syncBelowDeckVisibility();
  }

  const commentsController = createCommentsController({
    containerEl: viewerCommentsRoot,
    showHeader: true,
    onOpenKeysSettings: () => {
      onOpenKeysSettings?.();
    },
    onTagSelect: (tag) => {
      closeViewer({ skipHistoryBack: true });
      onTagSelect?.(tag);
    },
    onCountChange: (count, meta) => {
      hasCommentsAvailable = Boolean(meta?.supported || (currentPost && isSiteCommentsSupported(currentPost.site)));
      const label = (count === null || count === undefined) ? '' : String(count);
      if (viewerCommentsTabCount) viewerCommentsTabCount.textContent = label;
      if (viewerCommentsBadge) {
        if (count !== null && count > 0) {
          viewerCommentsBadge.textContent = count > 99 ? '99+' : String(count);
          viewerCommentsBadge.style.display = '';
        } else {
          viewerCommentsBadge.style.display = 'none';
        }
      }
      syncBelowDeckVisibility();
    }
  });

  // Posts opened directly (e.g. from the "similar" strip) have no feed neighbours, so
  // the unavailable arrow is hidden instead of shown greyed out as a dead control.
  function setDirectNavButton(btn, isAvailable) {
    btn.style.display = isAvailable ? '' : 'none';
    btn.disabled = !isAvailable;
    btn.classList.toggle('is-disabled', !isAvailable);
  }

  function updateNavButtons() {
    if (!btnPrev || !btnNext) return;

    const hasAlbumPrev = Boolean(currentPost?.isAlbum && Array.isArray(currentPost.albumItems) && currentAlbumIndex > 0);
    const hasAlbumNext = Boolean(currentPost?.isAlbum && Array.isArray(currentPost.albumItems) && currentAlbumIndex < currentPost.albumItems.length - 1);

    if (directPostRef) {
      setDirectNavButton(btnPrev, hasAlbumPrev);
      setDirectNavButton(btnNext, hasAlbumNext);
      return;
    }

    btnPrev.style.display = '';
    btnNext.style.display = '';

    const list = (state.displayedPosts && state.displayedPosts.length > 0) ? state.displayedPosts : state.posts;
    const canPrev = hasAlbumPrev || (state.currentViewerIndex > 0);
    const canNext = hasAlbumNext || (state.currentViewerIndex >= 0 && state.currentViewerIndex < list.length - 1);

    btnPrev.disabled = !canPrev;
    btnPrev.classList.toggle('is-disabled', !canPrev);
    btnNext.disabled = !canNext;
    btnNext.classList.toggle('is-disabled', !canNext);
  }

  function loadMediaItem(item) {
    if (activeAbortController) { activeAbortController.abort(); activeAbortController = null; }
    if (activeBlobUrl) { URL.revokeObjectURL(activeBlobUrl); activeBlobUrl = null; }
    if (currentZoomInstance) { currentZoomInstance.destroy(); currentZoomInstance = null; }
    if (currentVideoInstance) { currentVideoInstance.destroy(); currentVideoInstance = null; }

    const isGifMedia = Boolean(item.isGif || item.fileExt === 'gif' || (typeof item.fileUrl === 'string' && item.fileUrl.toLowerCase().split(/[?#]/)[0].endsWith('.gif')));
    const directMedia = (isGifMedia ? (item.fileUrl || item.sampleUrl) : (item.sampleUrl || item.fileUrl)) || item.previewUrl || '';
    if (!directMedia) {
      showToast(t('vw.mediaUnavailable', 'Ссылка на медиа недоступна'));
      return;
    }

    if (!mediaWrapper) return;
    mediaWrapper.innerHTML = '';
    const abortRef = {
      get current() { return activeAbortController; },
      set current(val) { activeAbortController = val; }
    };
    const blobRef = {
      get current() { return activeBlobUrl; },
      set current(val) { activeBlobUrl = val; }
    };

    if (item.isVideo) {
      currentVideoInstance = createVideoPlayer(item, {
        state,
        getProxiedUrl,
        abortRef,
        blobRef,
        resolvedVideoPromise: activeResolvePromise
      });
      mediaWrapper.appendChild(currentVideoInstance.videoContainer);
      mediaWrapper.appendChild(currentVideoInstance.statusBanner);
    } else {
      const container = document.createElement('div');
      container.className = 'viewer-image-container';

      const thumbMedia = item.previewUrl || item.thumb360 || item.thumb180 || item.sampleUrl || '';
      const needsThumbProxy = shouldProxyMedia({ site: item.site, url: thumbMedia, type: 'thumbnail' });
      const placeholderSrc = thumbMedia ? (thumbMedia.startsWith('/api/') ? thumbMedia : (needsThumbProxy ? getProxiedUrl(thumbMedia) : thumbMedia)) : '';

      let placeholderImg = null;
      if (placeholderSrc) {
        placeholderImg = document.createElement('img');
        placeholderImg.className = 'viewer-image-placeholder';
        placeholderImg.src = placeholderSrc;
        placeholderImg.referrerPolicy = 'no-referrer';
        placeholderImg.alt = '';
        container.appendChild(placeholderImg);
      }

      const spinner = document.createElement('div');
      spinner.className = 'viewer-media-spinner';
      container.appendChild(spinner);

      const img = document.createElement('img');
      img.className = 'viewer-image';
      const needsImgProxy = shouldProxyMedia({ site: item.site, url: directMedia, type: 'image' });
      const targetSrc = (directMedia.startsWith('/api/') || !needsImgProxy) ? directMedia : getProxiedUrl(directMedia);
      img.referrerPolicy = 'no-referrer';
      img.alt = 'Full View';

      const onImageReady = () => {
        img.classList.add('is-loaded');
        if (placeholderImg) {
          placeholderImg.classList.add('is-hidden');
          setTimeout(() => {
            if (placeholderImg && placeholderImg.parentElement) placeholderImg.remove();
          }, 300);
        }
        if (spinner && spinner.parentElement) {
          spinner.remove();
        }
      };

      img.addEventListener('load', onImageReady);
      let errorAttempt = 0;
      img.addEventListener('error', function () {
        errorAttempt++;
        const fallbackCandidate = isGifMedia ? (item.sampleUrl || item.previewUrl) : item.fileUrl;
        if (errorAttempt === 1 && !this.src.startsWith('/api/proxy') && directMedia) {
          console.warn('[Viewer Image Fallback] Переключение на прокси');
          this.src = getProxiedUrl(directMedia);
        } else if (errorAttempt <= 2 && fallbackCandidate && this.src !== fallbackCandidate && this.src !== getProxiedUrl(fallbackCandidate)) {
          console.warn('[Viewer Image Fallback] Переключение на резервный источник');
          this.src = getProxiedUrl(fallbackCandidate);
        } else if (errorAttempt <= 3 && item.previewUrl && this.src !== item.previewUrl && this.src !== getProxiedUrl(item.previewUrl)) {
          console.warn('[Viewer Image Fallback] Переключение на previewUrl');
          this.src = getProxiedUrl(item.previewUrl);
        } else {
          if (spinner && spinner.parentElement) spinner.remove();
          showToast(t('vw.fullImgFailed', 'Не удалось загрузить полноразмерное фото'));
        }
      });

      img.src = targetSrc;
      if (img.complete && img.naturalWidth > 0) onImageReady();

      container.appendChild(img);
      currentZoomInstance = setupImageZoom(img, { showToast });
      mediaWrapper.appendChild(container);

      preloadAdjacentMedia(currentPost, currentAlbumIndex);
    }
  }

  // Wire dependencies to submodules
  setArchiveInspectContext({
    getCurrentPost: () => currentPost,
    onUnpacked: () => {
      currentAlbumIndex = 0;
      renderViewerPost(false);
    }
  });

  configureSimilar({
    openViewer: (idx, opts) => openViewer(idx, opts),
    onAvailabilityChange: (available) => {
      hasSimilarAvailable = Boolean(available);
      syncBelowDeckVisibility();
    }
  });

  initSimilarEvents({
    getCurrentPost: () => currentPost,
    scrollContainer: viewerMainColumn
  });

  configureAlbum({
    getCurrentPost: () => currentPost,
    getAlbumIndex: () => currentAlbumIndex,
    setAlbumIndex: (idx) => { currentAlbumIndex = idx; },
    loadMediaItem: (item) => {
      if (viewerMainColumn) viewerMainColumn.scrollTop = 0;
      loadMediaItem(item);
    },
    renderSidebarContent: (post) => renderSidebarContent(post),
    updateNavButtons
  });

  function updateInteractionStates(post) {
    const isFav = isPostFavorite(post.id);
    btnFavModal?.classList.toggle('active', isFav);
    btnFavModal?.querySelector('svg')?.setAttribute('fill', isFav ? 'currentColor' : 'none');

    const isLiked = isPostLiked(post.id);
    btnLikeModal?.classList.toggle('active', isLiked);
    btnLikeModal?.querySelector('svg')?.setAttribute('fill', isLiked ? 'currentColor' : 'none');

    const isDisliked = isPostDisliked(post.id);
    btnDislikeModal?.classList.toggle('active', isDisliked);
    btnDislikeSidebar?.classList.toggle('active', isDisliked);
    if (btnDislikeSidebarText) {
      btnDislikeSidebarText.textContent = isDisliked ? t('vw.hiddenFromFeed', 'Скрыто из ленты') : t('viewer.hideFromFeed', 'Скрыть из ленты');
    }
  }

  function renderViewerPost(skipMediaLoad = false) {
    if (!currentPost) return;

    // Re-renders recreate the archive cards: release the previous cards'
    // download/job subscriptions so they don't accumulate on detached DOM
    flushArchiveSubscriptions();

    if (currentPost.id) {
      markPostViewed(currentPost.id);
      recordPostHistory(currentPost);
      recordSessionInteraction(currentPost, 'view');
    }

    if (siteBadge) siteBadge.textContent = currentPost.siteName || currentPost.site;
    if (resBadge) resBadge.textContent = (currentPost.width && currentPost.height) ? `${currentPost.width} × ${currentPost.height}` : t('vw.original', 'Оригинал');
    if (extBadge) extBadge.textContent = (currentPost.fileExt || 'JPG').toUpperCase();

    renderAuthorInfo(currentPost, {
      closeViewer,
      onTagSelect: (tag) => onTagSelect?.(tag),
      onAuthorSelect: (author) => onAuthorSelect?.(author),
      onFavoriteAuthorToggle,
      onSwitchSiteAndSearch
    });

    updateInteractionStates(currentPost);
    renderSidebarInfo(currentPost);

    renderSidebarTags(currentPost, {
      onTagSelect: (tag) => onTagSelect?.(tag),
      onAuthorSelect: (author) => onAuthorSelect?.(author),
      closeViewer
    });

    renderSidebarArchives(currentPost);
    const cloudLinks = renderSidebarCloudLinks(currentPost);
    renderSidebarContent(currentPost, (cloudLinks || []).map(l => l.url));
    hasSimilarAvailable = false;
    hasCommentsAvailable = isSiteCommentsSupported(currentPost.site);
    syncBelowDeckVisibility();
    renderSidebarSimilarPosts(currentPost);
    const postKey = `${String(currentPost.site || '').toLowerCase()}:${String(currentPost.originalId || currentPost.id || '')}`;
    if (!skipMediaLoad || postKey !== lastCommentsPostKey) {
      lastCommentsPostKey = postKey;
      if (hasCommentsAvailable) {
        commentsController.loadForPost(currentPost);
      } else {
        commentsController.clear();
        if (viewerCommentsTabCount) viewerCommentsTabCount.textContent = '';
        if (viewerCommentsBadge) viewerCommentsBadge.style.display = 'none';
      }
    }
    renderAlbumFilmstrip(currentPost, currentAlbumIndex);
    updateNavButtons();

    if (!skipMediaLoad) {
      const hasVisibleMedia = (Array.isArray(currentPost.albumItems) && currentPost.albumItems.length > 0) ||
        Boolean(currentPost.fileUrl || currentPost.sampleUrl || currentPost.previewUrl);

      if (hasVisibleMedia) {
        const activeMediaItem = getCurrentMediaItem(currentPost, currentAlbumIndex);
        loadMediaItem(activeMediaItem);
      } else if (currentPost.isArchive) {
        renderArchivePostCard(currentPost, mediaWrapper);
      } else {
        const activeMediaItem = getCurrentMediaItem(currentPost, currentAlbumIndex);
        loadMediaItem(activeMediaItem);
      }
    }

    if (state.settings?.groupAlbums !== false && !currentPost._albumFullyFetched && currentPost.site !== 'pawchive' && currentPost.site !== 'kemono' && (currentPost.hasChildren || currentPost.parentId || (currentPost.seriesKey && !currentPost.seriesKey.startsWith('pawchive:') && !currentPost.seriesKey.startsWith('kemono:')) || currentPost.pixiv_id)) {
      loadFullAlbumForPost(currentPost, false);
    }
  }

  function openViewer(index, opts = {}) {
    const list = (state.displayedPosts && state.displayedPosts.length > 0) ? state.displayedPosts : state.posts;

    if (opts.directPost) {
      directPostRef = opts.directPost;
      state.currentViewerIndex = -1;
      currentPost = opts.directPost;
    } else {
      if (index < 0 || index >= list.length) return;
      directPostRef = null;
      state.currentViewerIndex = index;
      currentPost = list[index];
    }
    currentAlbumIndex = opts.initialAlbumIndex || 0;
    if (viewerSidebar) viewerSidebar.classList.remove('open');
    if (viewerContent) viewerContent.classList.remove('ui-hidden');

    activeResolvePromise = resolvePostMetadata(currentPost, {
      getCurrentPost: () => currentPost,
      onPostUpdated: () => {
        renderViewerPost(true);
      }
    });

    renderViewerPost();
    if (viewerMainColumn) viewerMainColumn.scrollTop = 0;
    const wasHidden = !modal || modal.style.display === 'none';
    if (modal) modal.style.display = 'flex';
    if (wasHidden) lockBodyScroll();

    if (currentPost && currentPost.originalId != null) {
      if (opts.move) {
        notifyViewerMoved(currentPost.originalId);
      } else {
        notifyViewerOpened(currentPost.originalId);
      }
    }
  }

  function closeViewer(options = {}) {
    if (!modal || modal.style.display === 'none') return;
    if (modal) modal.style.display = 'none';
    closeArchiveInspectModal();
    closeCreatorResolverModal();
    unlockBodyScroll();
    if (viewerSidebar) viewerSidebar.classList.remove('open');
    if (viewerContent) {
      viewerContent.classList.remove('ui-hidden');
      viewerContent.classList.remove('has-album');
      viewerContent.classList.remove('has-similar');
    }

    if (activeAbortController) { activeAbortController.abort(); activeAbortController = null; }
    if (activeBlobUrl) { URL.revokeObjectURL(activeBlobUrl); activeBlobUrl = null; }
    activeResolvePromise = null;
    if (currentZoomInstance) { currentZoomInstance.destroy(); currentZoomInstance = null; }
    if (currentVideoInstance) { currentVideoInstance.destroy(); currentVideoInstance = null; }

    cancelAllArchiveDownloads();

    if (mediaWrapper) mediaWrapper.innerHTML = '';
    if (viewerBelowDeck) viewerBelowDeck.style.display = 'none';
    if (viewerSimilarFilmstrip) viewerSimilarFilmstrip.style.display = 'none';
    if (viewerCommentsSection) viewerCommentsSection.style.display = 'none';
    if (similarFilmstripInner) similarFilmstripInner.innerHTML = '';
    commentsController.clear();
    hasSimilarAvailable = false;
    hasCommentsAvailable = false;
    lastCommentsPostKey = '';
    if (viewerCommentsTabCount) viewerCommentsTabCount.textContent = '';
    if (viewerCommentsBadge) viewerCommentsBadge.style.display = 'none';
    if (btnViewerCommentsToggle) btnViewerCommentsToggle.style.display = 'none';

    currentPost = null;
    currentAlbumIndex = 0;
    directPostRef = null;
    state.currentViewerIndex = -1;
    notifyViewerClosed(options);
  }

  async function handleDislikeToggle() {
    if (!currentPost) return;
    const key = `dislike:${currentPost.id}`;
    if (pendingViewerMutations.has(key)) return;
    pendingViewerMutations.add(key);
    haptic(20);
    const targetPost = currentPost;
    const isDislikedNow = toggleDislikeLocally(targetPost);
    btnDislikeModal?.classList.toggle('active', isDislikedNow);
    btnDislikeSidebar?.classList.toggle('active', isDislikedNow);
    if (btnDislikeSidebarText) {
      btnDislikeSidebarText.textContent = isDislikedNow ? t('vw.hiddenFromFeed', 'Скрыто из ленты') : t('viewer.hideFromFeed', 'Скрыть из ленты');
    }
    const optimisticToast = showToast(isDislikedNow ? t('vw.postHiddenToast', 'Пост скрыт (рекомендации обновлены)') : t('vw.unhiddenToast', 'Скрытие отменено'));

    if (isDislikedNow) {
      state.posts = (state.posts || []).filter(p => p && p.id !== targetPost.id);
    }
    if (typeof onDislikeToggle === 'function') {
      onDislikeToggle(targetPost, isDislikedNow);
    }

    try {
      if (state.currentUser) {
        const result = await toggleDislikeApi(targetPost, isDislikedNow);
        if (!result?.success) throw new Error(result?.message || 'Не удалось сохранить скрытие');
      }
    } catch (e) {
      toggleDislikeLocally(targetPost);
      if (currentPost?.id === targetPost.id) {
        btnDislikeModal?.classList.toggle('active', !isDislikedNow);
        btnDislikeSidebar?.classList.toggle('active', !isDislikedNow);
      }
      if (isDislikedNow && !state.posts.some(p => p.id === targetPost.id)) state.posts.unshift(targetPost);
      optimisticToast?.dismiss?.();
      showToast(t('vw.hideFailed', 'Не удалось скрыть пост'), 'error');
    } finally {
      pendingViewerMutations.delete(key);
    }
  }

  async function handleLikeToggle() {
    if (!currentPost) return;
    const key = `like:${currentPost.id}`;
    if (pendingViewerMutations.has(key)) return;
    pendingViewerMutations.add(key);
    const targetPost = currentPost;
    haptic([15, 20]);
    const isLikedNow = toggleLikeLocally(targetPost);
    if (currentPost?.id === targetPost.id) {
      btnLikeModal?.classList.toggle('active', isLikedNow);
      btnLikeModal?.querySelector('svg')?.setAttribute('fill', isLikedNow ? 'currentColor' : 'none');
    }
    const optimisticToast = showToast(isLikedNow ? t('vw.likedToast', 'Понравилось (рекомендации обновлены)') : t('vw.likeRemovedToast', 'Лайк удален'));
    try {
      if (state.currentUser) {
        const result = await toggleLikePost(targetPost, isLikedNow);
        if (!result?.success) throw new Error(result?.message || 'Не удалось сохранить лайк');
      }
    } catch (e) {
      toggleLikeLocally(targetPost);
      if (currentPost?.id === targetPost.id) {
        btnLikeModal?.classList.toggle('active', !isLikedNow);
        btnLikeModal?.querySelector('svg')?.setAttribute('fill', isLikedNow ? 'none' : 'currentColor');
      }
      optimisticToast?.dismiss?.();
      showToast(t('vw.likeFailed', 'Не удалось сохранить лайк'), 'error');
    } finally {
      pendingViewerMutations.delete(key);
    }
    if (onFavoriteToggle) onFavoriteToggle();
  }

  async function handleFavToggle() {
    if (!currentPost) return;
    const key = `favorite:${currentPost.id}`;
    if (pendingViewerMutations.has(key)) return;
    pendingViewerMutations.add(key);
    const targetPost = currentPost;
    haptic([15, 25, 15]);
    const wasFavorite = isPostFavorite(targetPost.id);
    const isFavoriteNow = toggleFavoriteLocally(targetPost);
    if (currentPost?.id === targetPost.id) {
      btnFavModal?.classList.toggle('active', isFavoriteNow);
      btnFavModal?.querySelector('svg')?.setAttribute('fill', isFavoriteNow ? 'currentColor' : 'none');
    }
    showToast(isFavoriteNow ? t('vw.savedToFavs', 'Сохранено в закладки') : t('vw.removedFromFavs', 'Удалено из закладок'));
    if (onFavoriteToggle) onFavoriteToggle();
    try {
      if (state.currentUser) {
        const res = await toggleFavoritePost(targetPost, isFavoriteNow);
        if (!res?.success) throw new Error(res?.message || 'Не удалось изменить закладки');
      }
    } catch (err) {
      toggleFavoriteLocally(targetPost);
      if (currentPost?.id === targetPost.id) {
        btnFavModal?.classList.toggle('active', wasFavorite);
        btnFavModal?.querySelector('svg')?.setAttribute('fill', wasFavorite ? 'currentColor' : 'none');
      }
      if (onFavoriteToggle) onFavoriteToggle();
      showToast(t('vw.favoriteFailed', 'Не удалось изменить закладки'), 'error');
      console.error(err);
    } finally {
      pendingViewerMutations.delete(key);
    }
  }

  function goToNext(skipAlbum = false) {
    if (!skipAlbum && currentPost?.isAlbum && Array.isArray(currentPost.albumItems) && currentAlbumIndex < currentPost.albumItems.length - 1) {
      haptic(10);
      switchAlbumSlide(currentAlbumIndex + 1);
      return;
    }
    if (directPostRef) return;

    const list = (state.displayedPosts && state.displayedPosts.length > 0) ? state.displayedPosts : state.posts;
    if (state.currentViewerIndex < list.length - 1) {
      haptic(15);
      openViewer(state.currentViewerIndex + 1, { move: true });
    }
  }

  function goToPrev(skipAlbum = false) {
    if (!skipAlbum && currentPost?.isAlbum && Array.isArray(currentPost.albumItems) && currentAlbumIndex > 0) {
      haptic(10);
      switchAlbumSlide(currentAlbumIndex - 1);
      return;
    }
    if (directPostRef) return;

    const list = (state.displayedPosts && state.displayedPosts.length > 0) ? state.displayedPosts : state.posts;
    if (state.currentViewerIndex > 0) {
      haptic(15);
      openViewer(state.currentViewerIndex - 1, { move: true });
    }
  }

  // Bind toolbar and modal events
  btnDownloadAlbum?.addEventListener('click', (e) => { e.preventDefault(); downloadFullAlbum(currentPost); });
  btnDownloadAlbumSidebar?.addEventListener('click', (e) => { e.preventDefault(); downloadFullAlbum(currentPost); });
  btnViewerTagsToggle?.addEventListener('click', (e) => { e.stopPropagation(); viewerSidebar?.classList.toggle('open'); });
  btnCloseViewerTags?.addEventListener('click', (e) => { e.stopPropagation(); viewerSidebar?.classList.remove('open'); });
  btnCloseArchiveInspectModal?.addEventListener('click', (e) => { e.stopPropagation(); closeArchiveInspectModal(); });
  archiveInspectBackdrop?.addEventListener('click', (e) => { e.stopPropagation(); closeArchiveInspectModal(); });

  btnDislikeModal?.addEventListener('click', handleDislikeToggle);
  btnDislikeSidebar?.addEventListener('click', handleDislikeToggle);
  btnLikeModal?.addEventListener('click', handleLikeToggle);
  btnFavModal?.addEventListener('click', handleFavToggle);

  btnViewerCommentsToggle?.addEventListener('click', () => {
    if (!currentPost || !isSiteCommentsSupported(currentPost.site)) return;
    haptic(12);
    setBelowTab('comments');
    viewerBelowDeck?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  const belowTabsBar = viewerBelowDeck?.querySelector('.viewer-below-tabs');
  belowTabsBar?.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-below-tab]');
    if (!tabBtn) return;
    haptic(10);
    setBelowTab(tabBtn.dataset.belowTab);
  });
  belowTabsBar?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const visibleTabs = Array.from(belowTabsBar.querySelectorAll('[data-below-tab]')).filter(el => el.style.display !== 'none');
    if (visibleTabs.length < 2) return;
    e.preventDefault();
    e.stopPropagation();
    const curIdx = Math.max(0, visibleTabs.indexOf(document.activeElement));
    const nextIdx = (curIdx + (e.key === 'ArrowRight' ? 1 : -1) + visibleTabs.length) % visibleTabs.length;
    const nextTab = visibleTabs[nextIdx];
    setBelowTab(nextTab.dataset.belowTab);
    nextTab.focus();
  });

  btnCopyLink?.addEventListener('click', async () => {
    if (!currentPost) return;
    const activeItem = (currentPost.isAlbum && currentPost.albumItems?.[currentAlbumIndex]) ? currentPost.albumItems[currentAlbumIndex] : currentPost;
    const siteUrl = getPostSiteUrl(activeItem) || getPostSiteUrl(currentPost);
    const urlToCopy = siteUrl || activeItem.fileUrl || activeItem.sampleUrl || currentPost.fileUrl || currentPost.sampleUrl;

    if (!urlToCopy) {
      showToast(t('vw.linkUnavailable', 'Ссылка недоступна'));
      return;
    }

    haptic(15);
    const success = await copyToClipboard(urlToCopy);
    showToast(success ? t('vw.linkCopied', 'Ссылка на пост скопирована') : t('vw.linkCopyFailed', 'Не удалось скопировать ссылку'));
  });

  btnCopyImage?.addEventListener('click', async () => {
    if (!currentPost) return;
    const activeItem = (currentPost.isAlbum && currentPost.albumItems?.[currentAlbumIndex]) ? currentPost.albumItems[currentAlbumIndex] : currentPost;
    if (activeItem.isVideo || currentPost.isVideo) {
      showToast(t('viewer.copyVideoUnsupported', 'Копирование видео в буфер не поддерживается'));
      return;
    }

    const imgUrl = activeItem.fileUrl || activeItem.sampleUrl || activeItem.previewUrl || currentPost.fileUrl || currentPost.sampleUrl;
    if (!imgUrl) {
      showToast(t('viewer.copyImageFailed', 'Не удалось скопировать изображение'));
      return;
    }

    haptic(15);
    showToast(t('viewer.copyingImage', 'Копирование изображения...'));

    try {
      const shouldUseProxy = shouldProxyMedia({ site: activeItem.site || currentPost.site, url: imgUrl, type: 'image' });
      const targetUrl = shouldUseProxy ? getProxiedUrl(imgUrl, activeItem.site || currentPost.site) : imgUrl;
      const resp = await fetch(targetUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();

      let pngBlob = blob;
      if (blob.type !== 'image/png') {
        const imgBitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = imgBitmap.width;
        canvas.height = imgBitmap.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(imgBitmap, 0, 0);
        pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      }

      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': pngBlob })
      ]);
      showToast(t('viewer.imageCopied', 'Изображение скопировано в буфер обмена ✓'));
    } catch (err) {
      console.warn('[Copy image failed]', err);
      showToast(t('viewer.copyImageFailed', 'Не удалось скопировать изображение'));
    }
  });

  btnDownload?.addEventListener('click', (e) => {
    e.preventDefault();
    if (!currentPost) return;
    const activeItem = (currentPost.isAlbum && currentPost.albumItems?.[currentAlbumIndex]) ? currentPost.albumItems[currentAlbumIndex] : currentPost;
    downloadSingleMedia(activeItem, currentPost);
  });

  btnPrev?.addEventListener('click', () => goToPrev(false));
  btnNext?.addEventListener('click', () => goToNext(false));

  btnCopyAllTags?.addEventListener('click', async () => {
    if (!currentPost || !Array.isArray(currentPost.tags)) return;
    haptic(15);
    const success = await copyToClipboard(currentPost.tags.join(' '));
    showToast(success ? t('vw.tagsCopied', 'Все теги поста скопированы') : t('vw.tagsCopyFailed', 'Не удалось скопировать теги'));
  });

  viewerFavAuthorBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const targetPostId = currentPost?.id;
    handleAuthorFavToggle(currentPost, { onFavoriteAuthorToggle, isCurrentPost: () => currentPost?.id === targetPostId });
  });

  btnFavAuthorSidebar?.addEventListener('click', (e) => {
    e.stopPropagation();
    const targetPostId = currentPost?.id;
    handleAuthorFavToggle(currentPost, { onFavoriteAuthorToggle, isCurrentPost: () => currentPost?.id === targetPostId });
  });

  btnFetchFullAlbum?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!currentPost) return;
    haptic(15);
    loadFullAlbumForPost(currentPost, true);
  });

  btnClose?.addEventListener('click', closeViewer);
  backdrop?.addEventListener('click', closeViewer);

  setupViewerGestures({
    mediaWrapper,
    viewerContent,
    backdrop,
    viewerSidebar,
    scrollContainer: viewerMainColumn,
    getZoomInstance: () => currentZoomInstance,
    goToNext,
    goToPrev,
    closeViewer
  });

  window.addEventListener('keydown', (e) => {
    if (!modal || modal.style.display !== 'flex') return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    // Do not hijack browser shortcuts (Ctrl+F find, Ctrl+L address bar, Alt+arrows history)
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      if (isArchiveInspectModalOpen()) {
        closeArchiveInspectModal();
        return;
      }
      if (viewerSidebar && viewerSidebar.classList.contains('open')) {
        viewerSidebar.classList.remove('open');
        return;
      }
      closeViewer();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goToPrev(e.shiftKey);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      goToNext(e.shiftKey);
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      btnFavModal?.click();
    } else if (e.key.toLowerCase() === 'l') {
      e.preventDefault();
      btnLikeModal?.click();
    }
  });

  function refreshSimilarState() {
    if (state.settings?.enableSimilarPosts === false) {
      hasSimilarAvailable = false;
      if (viewerSimilarFilmstrip) viewerSimilarFilmstrip.style.display = 'none';
      if (viewerContent) viewerContent.classList.remove('has-similar');
      syncBelowDeckVisibility();
    } else if (currentPost) {
      renderSidebarSimilarPosts(currentPost);
    }
  }

  function refreshCommentsState() {
    if (currentPost && isSiteCommentsSupported(currentPost.site)) {
      commentsController.refresh();
    }
  }

  return {
    openViewer,
    closeViewer,
    refreshSimilarState,
    refreshCommentsState
  };
}
