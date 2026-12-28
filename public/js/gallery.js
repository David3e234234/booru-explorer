import { 
  state, 
  isPostFavorite, 
  isAuthorFavorite, 
  isPostLiked, 
  toggleLikeLocally, 
  toggleDislikeLocally,
  toggleFavoriteLocally,
  isPostDisliked,
  recordPostImpressionSkip,
  excludeInterestTag,
  restoreInterestTag
} from './state.js';
import { getProxiedUrl, shouldProxyMedia, getMediaUrl, toggleFavoritePost, toggleLikePost, toggleDislikeApi } from './api.js';
import { showToast, showActionToast, haptic, isVideoMediaUrl, getCardPreviewVideoUrl, upsertCardDurationBadge, escapeHtml, toSafeImageUrl, toSafeHttpUrl } from './modules/uiUtils.js';
import { resolveRule34VideoMedia } from './modules/rule34VideoResolve.js';
import { batchSelection } from './modules/batchSelection.js';
import { t } from './i18n.js';

export function initGallery({ onOpenViewer, onFavoriteToggle, onTagClick, onTagSelect, onAuthorSelect, onLoadMore, onRefresh, onAddAuthor, onSelectSite, onFindSimilar, onCardLongPress }) {
  const galleryGrid = document.getElementById('galleryGrid');
  const loadingSpinner = document.getElementById('loadingSpinner');
  const emptyState = document.getElementById('emptyState');
  const resultsCount = document.getElementById('resultsCount');
  const currentSiteLabel = document.getElementById('currentSiteLabel');
  const infiniteScrollTrigger = document.getElementById('infiniteScrollTrigger');
  const scrollLoader = document.getElementById('scrollLoader');
  const mainContent = document.querySelector('.main-content');

  let observer = null;
  let mobileVideoObserver = null;
  let videoMetadataObserver = null;
  let recDwellObserver = null;
  const dwellingCards = new Map();
  let autoFillAttempts = 0;

  // Custom Pull-to-Refresh
  if (mainContent) {
    let touchStartPull = 0;
    let isPulling = false;
    let pullRefreshIndicator = null;
    
    // Create visual indicator
    pullRefreshIndicator = document.createElement('div');
    pullRefreshIndicator.className = 'pull-to-refresh-indicator';
    pullRefreshIndicator.innerHTML = '<div class="mini-spinner"></div>';
    pullRefreshIndicator.style.cssText = 'position: absolute; top: -40px; left: 50%; transform: translateX(-50%); opacity: 0; transition: transform 0.2s, opacity 0.2s; z-index: 100;';
    
    const galleryContainer = document.querySelector('.gallery-container');
    if (galleryContainer) {
      galleryContainer.style.position = 'relative';
      galleryContainer.prepend(pullRefreshIndicator);
    }

    mainContent.addEventListener('touchstart', (e) => {
      if (mainContent.scrollTop <= 0) {
        touchStartPull = e.touches[0].clientY;
        isPulling = true;
      } else {
        isPulling = false;
      }
    }, { passive: true });

    mainContent.addEventListener('touchmove', (e) => {
      if (!isPulling) return;
      const pullDist = e.touches[0].clientY - touchStartPull;
      if (pullDist > 0 && mainContent.scrollTop <= 0) {
        // We are pulling down at the very top
        if (pullRefreshIndicator) {
          const visualDist = Math.min(pullDist * 0.4, 60);
          pullRefreshIndicator.style.transform = `translate(-50%, ${visualDist}px)`;
          pullRefreshIndicator.style.opacity = Math.min(pullDist / 100, 1).toString();
        }
      }
    }, { passive: true });

    mainContent.addEventListener('touchend', (e) => {
      if (isPulling) {
        const touchEndPull = e.changedTouches[0].clientY;
        const pullDist = touchEndPull - touchStartPull;
        
        if (pullDist > 120 && mainContent.scrollTop <= 0) {
          // Trigger refresh
          if (pullRefreshIndicator) {
            pullRefreshIndicator.style.transform = `translate(-50%, 40px)`;
            pullRefreshIndicator.style.opacity = '1';
          }
          if (onRefresh && state.currentCategory !== 'favorites') {
             setTimeout(() => {
                onRefresh();
                resetPullIndicator();
             }, 400);
          } else {
             resetPullIndicator();
          }
        } else {
          resetPullIndicator();
        }
      }
      isPulling = false;
    });

    function resetPullIndicator() {
      if (pullRefreshIndicator) {
        pullRefreshIndicator.style.transform = 'translate(-50%, 0)';
        pullRefreshIndicator.style.opacity = '0';
      }
    }
  }

  // Seamless infinite scrolling
  function setupInfiniteObserver() {
    if (!('IntersectionObserver' in window) || !infiniteScrollTrigger) return;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    const isDesktop = window.innerWidth > 800 && mainContent && mainContent.clientHeight > 0;
    observer = new IntersectionObserver((entries) => {
      const first = entries[0];
      if (first && first.isIntersecting && !state.isLoading && state.hasMore && state.posts.length > 0 && state.currentCategory !== 'favorites') {
        const info = getScrollContainerInfo();
        if (info.scrollTop > 40 || info.hasOverflow(50)) {
          onLoadMore();
        }
      }
    }, {
      root: isDesktop ? mainContent : null,
      rootMargin: '250px',
      threshold: 0.05
    });
    observer.observe(infiniteScrollTrigger);
  }
  setupInfiniteObserver();

  if ('IntersectionObserver' in window) {
    // Mobile autoplay of muted videos when scrolled into focus
    mobileVideoObserver = new IntersectionObserver((entries) => {
      if (window.innerWidth > 800) return;
      if (state.settings?.videoAutoplayMobile === false) return;
      entries.forEach(entry => {
        const card = entry.target;
        const videoEl = card.querySelector('.hover-video-preview');
        if (!videoEl) return;
        const post = card._post || state.posts.find(p => p.id === card.dataset.postId) || (state.displayedPosts || state.posts)[parseInt(card.dataset.index, 10)];
        if (!post || !post.isVideo) return;

        if (entry.isIntersecting) {
          if (!videoEl.src) {
            // Cards must never pull the full stream: after a post was opened once its
            // fileUrl points at the 1080p file, while the teaser is the intended material.
            const videoTarget = getCardPreviewVideoUrl(post);
            if (videoTarget) {
              const shouldUseProxy = shouldProxyMedia({ site: post.site, url: videoTarget, type: 'video' });
              card._videoProbe = false;
              videoEl.src = shouldUseProxy ? getProxiedUrl(videoTarget) : videoTarget;
            }
          }
          videoEl.muted = true;
          card._videoProbe = false;
          const playPromise = videoEl.play();
          if (playPromise !== undefined) {
            playPromise.then(() => {
              card.classList.add('video-playing');
            }).catch(() => {});
          }
        } else {
          videoEl.pause();
          videoEl.removeAttribute('src');
          videoEl.load();
          card.classList.remove('video-playing');
        }
      });
    }, {
      root: null,
      rootMargin: '-15% 0px -15% 0px',
      threshold: 0.5
    });

    // Observer for detecting video duration without autoplay
    videoMetadataObserver = new IntersectionObserver((entries, obs) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const card = entry.target;
          const videoEl = card.querySelector('.hover-video-preview');
          const post = card._post || state.posts.find(p => p.id === card.dataset.postId) || (state.displayedPosts || state.posts)[parseInt(card.dataset.index, 10)];
          if (videoEl && post && post.isVideo && !post.duration) {
            // Rule34Video post.fileUrl is a 20s teaser; Kemono videos lack duration metadata and heavy probing triggers storage rate-limits
            if (post.site === 'rule34video' || post.site === 'kemono') {
              obs.unobserve(card);
              return;
            }
            const videoTarget = post.fileUrl || post.sampleUrl;
            if (videoTarget && !videoEl.src) {
              const shouldUseProxy = shouldProxyMedia({ site: post.site, url: videoTarget, type: 'video' });
              // Mark as a background probe: its errors must not trigger proxy/transcode escalation
              card._videoProbe = true;
              videoEl.preload = 'metadata';
              videoEl.src = shouldUseProxy ? getProxiedUrl(videoTarget) : videoTarget;
            }
          }
          obs.unobserve(card);
        }
      });
    }, {
      root: null,
      rootMargin: '300px 0px',
      threshold: 0.01
    });
  }

  function getScrollContainerInfo() {
    const isDesktopScroller = window.innerWidth > 800 && mainContent && mainContent.clientHeight > 0;
    if (isDesktopScroller) {
      const scrollTop = mainContent.scrollTop;
      const scrollHeight = mainContent.scrollHeight;
      const clientHeight = mainContent.clientHeight;
      return {
        scrollTop,
        scrollHeight,
        clientHeight,
        isNearBottom: (margin = 350) => (scrollHeight - (scrollTop + clientHeight)) <= margin,
        hasOverflow: (margin = 100) => scrollHeight > (clientHeight + margin)
      };
    }
    const scrollH = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    const clientH = window.innerHeight || document.documentElement.clientHeight;
    return {
      scrollTop: scrollY,
      scrollHeight: scrollH,
      clientHeight: clientH,
      isNearBottom: (margin = 350) => (scrollH - (scrollY + clientH)) <= margin,
      hasOverflow: (margin = 100) => scrollH > (clientH + margin)
    };
  }

  const handleScrollCheck = () => {
    if (!state.isLoading && state.hasMore && state.posts.length > 0 && state.currentCategory !== 'favorites') {
      const info = getScrollContainerInfo();
      if (info.scrollTop > 50 && info.isNearBottom(800)) {
        onLoadMore();
      }
    }
  };

  window.addEventListener('scroll', handleScrollCheck, { passive: true });
  if (mainContent) {
    mainContent.addEventListener('scroll', handleScrollCheck, { passive: true });
  }

  const loadMoreContainer = document.getElementById('loadMoreContainer');
  const btnLoadMore = document.getElementById('btnLoadMore');

  if (btnLoadMore) {
    btnLoadMore.addEventListener('click', () => {
      if (!state.isLoading && state.hasMore && state.currentCategory !== 'favorites') {
        btnLoadMore.classList.add('loading');
        onLoadMore();
      }
    });
  }

  // ── Infinite feed virtualization ──
  // Posts are split into chunks; outside the viewport, cards are replaced by
  // lightweight placeholders of the same height, so the scrollbar and positions stay stable.
  const VIRT_CHUNK_SIZE = 24;
  const VIRT_MOUNT_MARGIN = 1.5;   // how many screen heights to mount ahead
  const VIRT_UNMOUNT_MARGIN = 4;   // hysteresis: unmount farther than we mount
  let virtChunks = [];             // [{ els: [], mounted }]
  let virtTotal = 0;
  let virtUpdateScheduled = false;
  // Incremental scan state: chunk elements follow post order in the grid, so their
  // vertical bounds grow monotonically. Frames that scroll down (or stay put) can
  // start past the dead top region and stop at the first chunk fully below the
  // window; scrolling up or any grid geometry change falls back to a full pass.
  let virtScanFrom = 0;
  let virtLastScrollY = -1;
  let virtLastVh = -1;

  function createPlaceholder(index) {
    const ph = document.createElement('div');
    ph.className = 'media-card-placeholder';
    ph.dataset.index = String(index);
    return ph;
  }

  function detachCardObservers(card) {
    if (mobileVideoObserver) mobileVideoObserver.unobserve(card);
    if (videoMetadataObserver) videoMetadataObserver.unobserve(card);
  }

  function resetVirtualization() {
    virtChunks = [];
    virtTotal = 0;
    virtScanFrom = 0;
    virtLastScrollY = -1;
    virtLastVh = -1;
  }

  function buildPlaceholderRange(from, to) {
    for (let start = from; start < to; start += VIRT_CHUNK_SIZE) {
      const end = Math.min(start + VIRT_CHUNK_SIZE, to);
      const els = [];
      for (let i = start; i < end; i++) els.push(createPlaceholder(i));
      virtChunks.push({ els, mounted: false });
    }
    virtTotal = to;
  }

  function chunkBounds(chunk) {
    const first = chunk.els[0];
    if (!first) return null;
    const a = first.getBoundingClientRect();
    const last = chunk.els[chunk.els.length - 1];
    if (last === first) return { top: a.top, bottom: a.bottom };
    const b = last.getBoundingClientRect();
    return { top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
  }

  function updateVisibleChunks() {
    virtUpdateScheduled = false;
    if (!virtChunks.length) return;

    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (vh !== virtLastVh) {
      virtScanFrom = 0;
      virtLastVh = vh;
    }
    const scrollY = getScrollContainerInfo().scrollTop;
    if (scrollY < virtLastScrollY) {
      virtScanFrom = 0;
    }
    virtLastScrollY = scrollY;

    const mountMargin = vh * VIRT_MOUNT_MARGIN;
    const unmountMargin = vh * VIRT_UNMOUNT_MARGIN;
    const toMount = [];
    const toUnmount = [];
    let firstAlive = virtChunks.length;
    let sweepFrom = -1;

    for (let i = virtScanFrom; i < virtChunks.length; i++) {
      const chunk = virtChunks[i];
      const bounds = chunkBounds(chunk);
      if (!bounds) continue;
      if (bounds.bottom < -unmountMargin) {
        // Entirely above the window: mounted chunks unmount, placeholders stay put
        if (chunk.mounted) toUnmount.push(i);
        continue;
      }
      firstAlive = Math.min(firstAlive, i);
      if (bounds.top > vh + unmountMargin) {
        // First chunk fully below the window; every later chunk is even lower,
        // so the rest is swept without measuring
        sweepFrom = i;
        break;
      }
      if (!chunk.mounted) {
        if (bounds.bottom >= -mountMargin && bounds.top <= vh + mountMargin) toMount.push(i);
      }
    }

    if (sweepFrom !== -1) {
      for (let i = sweepFrom; i < virtChunks.length; i++) {
        if (virtChunks[i].mounted) toUnmount.push(i);
      }
      firstAlive = Math.min(firstAlive, sweepFrom);
    }
    virtScanFrom = firstAlive;

    toMount.forEach(idx => mountChunk(idx));
    toUnmount.forEach(idx => unmountChunk(idx));
  }

  function scheduleVirtualUpdate() {
    if (virtUpdateScheduled) return;
    virtUpdateScheduled = true;
    requestAnimationFrame(updateVisibleChunks);
  }

  function mountChunk(chunkIdx) {
    const chunk = virtChunks[chunkIdx];
    if (!chunk || chunk.mounted) return;
    const postsToDisplay = state.displayedPosts || state.posts;
    chunk.els = chunk.els.map((el, slot) => {
      const index = parseInt(el.dataset.index, 10);
      if (el.classList.contains('media-card')) return el;
      const post = postsToDisplay[index];
      if (!post) return el;
      const card = createMediaCard(post, index);
      card._chunkIdx = chunkIdx;
      el.replaceWith(card);
      return card;
    });
    chunk.mounted = true;
  }

  function unmountChunk(chunkIdx) {
    const chunk = virtChunks[chunkIdx];
    if (!chunk || !chunk.mounted) return;
    if (hoverState.card && chunk.els.includes(hoverState.card)) {
      stopHoverPreview();
    }
    const postsToDisplay = state.displayedPosts || state.posts;
    chunk.els = chunk.els.map(el => {
      if (!el.classList.contains('media-card')) return el;
      detachCardObservers(el);
      const ph = createPlaceholder(parseInt(el.dataset.index, 10));
      el.replaceWith(ph);
      return ph;
    });
    chunk.mounted = false;
  }

  if (mainContent) {
    mainContent.addEventListener('scroll', scheduleVirtualUpdate, { passive: true });
  }
  window.addEventListener('scroll', scheduleVirtualUpdate, { passive: true });
  window.addEventListener('resize', () => {
    scheduleVirtualUpdate();
    setupInfiniteObserver();
  }, { passive: true });
  if ('ResizeObserver' in window) {
    let resizeDebounceTimer = null;
    let lastGridHeight = 0;
    const gridResizeObserver = new ResizeObserver((entries) => {
      if (resizeDebounceTimer) clearTimeout(resizeDebounceTimer);
      resizeDebounceTimer = setTimeout(() => {
        resizeDebounceTimer = null;
        const newHeight = entries[0]?.contentRect?.height || 0;
        if (Math.abs(newHeight - lastGridHeight) > 200) {
          lastGridHeight = newHeight;
          virtScanFrom = 0;
          scheduleVirtualUpdate();
        }
      }, 100);
    });
    gridResizeObserver.observe(galleryGrid);
  }

  function getProcessedPosts() {
    let postsList = (state.posts || []).filter(p => p && !isPostDisliked(p.id));
    if (!state.videoDurationSort || state.videoDurationSort === 'none') {
      return postsList;
    }
    const postsCopy = [...postsList];
    if (state.videoDurationSort === 'longest') {
      return postsCopy.sort((a, b) => (b.duration || 0) - (a.duration || 0));
    } else if (state.videoDurationSort === 'shortest') {
      return postsCopy.sort((a, b) => {
        const durA = a.duration || (a.isVideo ? 999999 : 0);
        const durB = b.duration || (b.isVideo ? 999999 : 0);
        return durA - durB;
      });
    }
    return postsCopy;
  }

  function renderGallery(append = false, opts = {}) {
    if (btnLoadMore) {
      btnLoadMore.classList.remove('loading');
    }

    // With active sorting and appending more posts (append=true), the list must be
    // fully re-rendered: new posts are inserted into the middle of the sorted
    // array, so they can't just be appended to the end of the DOM
    if (append && state.videoDurationSort && state.videoDurationSort !== 'none') {
      append = false;
    }

    if (!append) {
      resetRecDwellObserver();
    }

    loadingSpinner.style.display = 'none';
    scrollLoader.style.display = 'none';

    if (state.currentCategory === 'favorites') {
      currentSiteLabel.textContent = t('gal.labelFavorites', 'Избранное');
    } else if (state.currentCategory === 'profile') {
      currentSiteLabel.textContent = t('gal.labelProfile', 'Профиль');
    } else {
      const siteObj = state.sites.find(s => s.id === state.currentSite);
      currentSiteLabel.textContent = siteObj ? siteObj.name : state.currentSite;
    }

    const postsToDisplay = getProcessedPosts();
    state.displayedPosts = postsToDisplay;

    if (postsToDisplay.length === 0) {
      emptyState.style.display = 'flex';
      const emptyTitle = emptyState.querySelector('.state-title');
      const emptyDesc = emptyState.querySelector('.state-desc');

      if (state.lastSearchFailed && state.currentCategory !== 'profile' && state.currentCategory !== 'favorites') {
        state.lastSearchFailed = false;
        if (emptyTitle) emptyTitle.textContent = t('gal.errorTitle', 'Не удалось загрузить посты');
        if (emptyDesc) emptyDesc.textContent = t('gal.errorDesc', 'Проверьте подключение к сети и попробуйте еще раз: нажмите «Искать» или кнопку обновления рядом с ним.');
      } else if (state.currentCategory === 'profile') {
        if (state.profileSubTab === 'likes') {
          if (emptyTitle) emptyTitle.textContent = t('gal.emptyLikesTitle', 'Нет понравившихся постов');
          if (emptyDesc) emptyDesc.textContent = t('gal.emptyLikesDesc', 'Оценивайте посты сердечком в галерее или просмотрщике, чтобы собрать коллекцию.');
        } else if (state.profileSubTab === 'favorites') {
          if (emptyTitle) emptyTitle.textContent = t('gal.emptyFavsTitle', 'В закладках пока пусто');
          if (emptyDesc) emptyDesc.textContent = t('gal.emptyFavsDesc', 'Сохраняйте работы в закладки, чтобы быстро возвращаться к ним в любое время.');
        } else if (state.profileSubTab === 'authors') {
          if (emptyTitle) emptyTitle.textContent = t('gal.emptyAuthorsTitle', 'Нет отслеживаемых авторов');
          if (emptyDesc) emptyDesc.textContent = t('gal.emptyAuthorsDesc', 'Добавляйте художников в любимые, чтобы отслеживать их новые работы.');
        }
      } else if (state.currentCategory === 'favorites') {
        if (emptyTitle) emptyTitle.textContent = t('gal.emptyFavoritesTitle', 'В избранном пока пусто');
        if (emptyDesc) emptyDesc.textContent = t('gal.emptyFavoritesDesc', 'Нажмите на значок закладки на любой карточке, чтобы сохранить пост.');
      } else if (state.currentCategory === 'following') {
        const totalFollowed = Array.isArray(state.favoriteAuthors) ? state.favoriteAuthors.length : 0;
        if (totalFollowed === 0) {
          if (emptyTitle) emptyTitle.textContent = t('gal.emptyFollowingTitle', 'В подписках пока пусто');
          if (emptyDesc) {
            emptyDesc.innerHTML = `
              <span>${t('gal.emptyFollowingDesc', 'Добавляйте авторов в избранное на карточках постов или в профиле во вкладке «Подписки», чтобы видеть их новые публикации.')}</span>
              ${onAddAuthor ? `
                <div style="margin-top: 14px;">
                  <button type="button" class="btn-add-author" id="btnEmptyAddAuthorFollowing">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    <span>${t('gal.addAuthorManually', 'Добавить автора вручную')}</span>
                  </button>
                </div>
              ` : ''}
            `;
            const btn = document.getElementById('btnEmptyAddAuthorFollowing');
            if (btn && onAddAuthor) btn.addEventListener('click', onAddAuthor);
          }
        } else {
          if (emptyTitle) emptyTitle.textContent = t('gal.emptyFollowingFilteredTitle', 'Нет публикаций по выбранным условиям');
          if (emptyDesc) {
            emptyDesc.innerHTML = `
              <span>${t('gal.emptyFollowingFilteredDesc', 'У ваших отслеживаемых авторов нет постов в выбранном источнике или под текущие фильтры.')}</span>
              ${(onSelectSite && state.currentSite !== 'all') ? `
                <div style="margin-top: 14px;">
                  <button type="button" class="btn-secondary" id="btnEmptySwitchToAllSources">
                    <span>${t('gal.allSources', 'Все источники')}</span>
                  </button>
                </div>
              ` : ''}
            `;
            const btn = document.getElementById('btnEmptySwitchToAllSources');
            if (btn && onSelectSite) btn.addEventListener('click', () => onSelectSite('all'));
          }
        }
      } else {
        if (emptyTitle) emptyTitle.textContent = t('gal.noResultsTitle', 'Ничего не найдено');
        if (emptyDesc) emptyDesc.textContent = t('gal.noResultsDesc', 'Попробуйте изменить теги поиска или переключить Booru-источник.');
      }

      resultsCount.textContent = t('gal.countPosts', '{n} постов').replace('{n}', '0');
      if (loadMoreContainer) loadMoreContainer.style.display = 'none';
      stopHoverPreview();
      resetVirtualization();
      galleryGrid.replaceChildren();
      return;
    }

    emptyState.style.display = 'none';
    resultsCount.textContent = t('gal.countPosts', '{n} постов').replace('{n}', postsToDisplay.length);

    // Show the "Load more" button
    if (loadMoreContainer) {
      if (state.hasMore && state.currentCategory !== 'favorites' && state.currentCategory !== 'profile' && postsToDisplay.length >= 10) {
        loadMoreContainer.style.display = 'flex';
      } else {
        loadMoreContainer.style.display = 'none';
      }
    }

    const prevScrollTop = mainContent ? mainContent.scrollTop : 0;

    if (!append) {
      autoFillAttempts = 0;
      // Full re-render: first placeholders for all posts (stable feed height),
      // then restore scroll and mount chunks around the visible area
      stopHoverPreview();
      virtChunks.forEach(chunk => {
        if (!chunk.mounted) return;
        chunk.els.forEach(el => {
          if (el.classList.contains('media-card')) detachCardObservers(el);
        });
      });
      galleryGrid.replaceChildren();
      resetVirtualization();

      const fragment = document.createDocumentFragment();
      buildPlaceholderRange(0, postsToDisplay.length);
      virtChunks.forEach(chunk => chunk.els.forEach(el => fragment.appendChild(el)));
      galleryGrid.appendChild(fragment);

      if (mainContent) {
        mainContent.scrollTop = opts.preserveScroll ? prevScrollTop : 0;
      }
      // On mobile the window is the scroller (.main-content has height:auto),
      // so a fresh render must also reset the window scroll or the user lands
      // in the middle of the new feed
      if (!opts.preserveScroll && window.innerWidth <= 800) {
        window.scrollTo(0, 0);
      }
      updateVisibleChunks();
    } else {
      // Append: new posts get placeholders, visible ones mount themselves
      const startIndex = Math.min(virtTotal, postsToDisplay.length);
      if (startIndex < postsToDisplay.length) {
        buildPlaceholderRange(startIndex, postsToDisplay.length);
        const fragment = document.createDocumentFragment();
        virtChunks.forEach(chunk => chunk.els.forEach(el => {
          if (parseInt(el.dataset.index, 10) >= startIndex) fragment.appendChild(el);
        }));
        galleryGrid.appendChild(fragment);
        updateVisibleChunks();
      }
    }

    // Auto-load: if there are so few posts that there's no scrollbar (e.g. initial tiny batch)
    setTimeout(() => {
      if (state.hasMore && !state.isLoading && state.posts.length > 0 && state.currentCategory !== 'favorites') {
        const info = getScrollContainerInfo();
        if (!info.hasOverflow(100) && autoFillAttempts < 2) {
          autoFillAttempts++;
          console.log('[Gallery] Экран не заполнен, продолжаем глубокий поиск...');
          onLoadMore();
        }
      }
    }, 350);
  }

  const INVALID_AUTHOR_NAMES = new Set([
    'window', 'bed', 'door', 'river', 'sea', 'ocean', 'water', 'pool', 'tree', 'trees',
    'wall', 'mirror', 'table', 'chair', 'couch', 'sofa', 'fireplace', 'fence', 'stairs',
    'beach', 'lake', 'road', 'car', 'counter', 'railing', 'pole', 'curtain', 'pillar',
    'bridge', 'balcony', 'desk', 'bookshelf', 'shelf', 'sink', 'bathtub', 'shower',
    'cliff', 'rock', 'forest', 'field', 'grass', 'bench', 'steps', 'gate', 'street',
    'video', 'animated', 'loop', 'original', 'commission', 'preview', 'trailer', 'teaser',
    'full', 'sound', 'audio', 'no_sound', 'voiced', 'wip', 'leak', 'remastered', '4k',
    '1080p', '720p', '60fps', 'hd', '3d', '2d', 'pmv', 'hmv', 'mmd', 'sfm', 'blender',
    'overwatch', 'pokemon', 'genshin_impact', 'honkai_star_rail', 'zenless_zone_zero',
    'resident_evil', 'final_fantasy', 'cyberpunk', 'league_of_legends', 'touhou'
  ]);

  const resolvingCardAuthors = new Set();
  // A Rule34Video page has no author link in its feed markup, so most cards queue a
  // resolve. Unbounded, one page fired ~30 requests and ate the per-IP budget the
  // viewer needs for the full stream, which left it playing the teaser forever.
  const CARD_RESOLVE_CONCURRENCY = 2;
  let cardResolveInFlight = 0;
  const cardResolveQueue = [];

  function runNextCardResolve() {
    while (cardResolveInFlight < CARD_RESOLVE_CONCURRENCY && cardResolveQueue.length > 0) {
      const task = cardResolveQueue.shift();
      cardResolveInFlight++;
      task().finally(() => {
        cardResolveInFlight--;
        runNextCardResolve();
      });
    }
  }

  function lazyResolveRule34VideoAuthor(card, post) {
    if (!post || post.site !== 'rule34video' || post.author) return;
    const postId = post.originalId || post.id;
    if (!postId || resolvingCardAuthors.has(postId)) return;
    resolvingCardAuthors.add(postId);

    cardResolveQueue.push(() => resolveRule34VideoMedia(post)
      .then(data => {
        if (!data || !data.author) return;
        post.author = data.author;
        if (card._post) card._post.author = data.author;

        if (Array.isArray(data.assistants)) {
          post.assistants = data.assistants;
          if (card._post) card._post.assistants = data.assistants;
        }

        const parts = data.author.split(',').map(s => s.trim()).filter(Boolean);
        const mainAuthor = parts.find(a => !/\((audio|sfx|sound|voice|va|music)\)/i.test(a)) || parts[0] || '';
        let cleanA = mainAuthor.split(',')[0].trim().replace(/^@/, '').replace(/^pixiv:/, '');
        cleanA = cleanA.replace(/_?\((artist|creator|circle|studio|doujin|illustrator)\)$/i, '').replace(/\([^)]*\)$/, '').trim();

        if (cleanA && cleanA.length >= 2 && !INVALID_AUTHOR_NAMES.has(cleanA.toLowerCase())) {
          const rowTop = card.querySelector('.card-overlay-row-top');
          if (rowTop) {
            let authorChip = rowTop.querySelector('.card-author-chip');
            if (!authorChip) {
              authorChip = document.createElement('div');
              authorChip.className = 'card-author-chip';
              const spacer = rowTop.querySelector('.card-author-spacer');
              if (spacer) spacer.remove();
              rowTop.prepend(authorChip);
            }
            authorChip.setAttribute('data-author', cleanA);
            authorChip.setAttribute('title', t('gal.authorBadge.title', 'Автор: {name} (нажмите для поиска)').replace('{name}', cleanA));
            const asstCount = Array.isArray(post.assistants) ? post.assistants.length : 0;
            const asstBadge = asstCount > 0 ? `<span class="card-author-assistants-badge">+${asstCount}</span>` : '';
            authorChip.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24"><use href="#ic-user"/></svg><span class="card-author-name">${escapeHtml(cleanA)}</span>${asstBadge}`;
          }
        }

        if (data.duration && data.duration > 0) {
          post.duration = data.duration;
          post.durationText = data.durationText;
          if (card._post) {
            card._post.duration = data.duration;
            card._post.durationText = data.durationText;
          }
          upsertCardDurationBadge(card, post.durationText);
        }
      })
      .catch(() => {})
      .finally(() => {
        resolvingCardAuthors.delete(postId);
      }));

    runNextCardResolve();
  }

  function createMediaCard(post, index) {
    const card = document.createElement('div');
    card.className = 'media-card';
    card.dataset.index = index;
    card.dataset.postId = post.id;
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', t('gal.openPost', 'Открыть пост'));
    card._post = post;

    const isSelected = batchSelection.isPostSelected(post.id);
    if (isSelected) {
      card.classList.add('is-selected');
    }

    const isVideoExt = isVideoMediaUrl;

    // Pick the preview source based on the quality setting: 'low', 'medium', 'high', 'original'
    const quality = state.settings?.previewQuality || 'medium';
    let directThumb = '';

    if (post.isVideo) {
      const hasStaticPreview = post.previewUrl && !isVideoExt(post.previewUrl);
      const videoTarget = post.sampleUrl || post.fileUrl || '';

      if (quality === 'low') {
        directThumb = hasStaticPreview ? post.previewUrl : (videoTarget ? `/api/video-thumbnail?url=${encodeURIComponent(videoTarget)}&quality=low` : '');
      } else if (quality === 'medium') {
        if (post.site === 'danbooru' && (post.thumb360 || post.thumb180)) {
          directThumb = post.thumb360 || post.thumb180;
        } else if (hasStaticPreview) {
          directThumb = post.previewUrl;
        } else if (videoTarget) {
          directThumb = `/api/video-thumbnail?url=${encodeURIComponent(videoTarget)}&quality=medium`;
        } else {
          directThumb = post.previewUrl || '';
        }
      } else if (quality === 'high' || quality === 'original') {
        if (post.site === 'danbooru' && (post.thumb720 || post.thumbSample)) {
          directThumb = post.thumb720 || post.thumbSample;
        } else if (hasStaticPreview) {
          directThumb = post.previewUrl;
        } else if (videoTarget) {
          directThumb = `/api/video-thumbnail?url=${encodeURIComponent(videoTarget)}&quality=${quality}`;
        } else {
          directThumb = post.previewUrl || '';
        }
      }
    } else {
      // Static images: thumb tiers are built server-side from native board URLs
      // (low=preview thumbnail, medium=sample or preview, high=sample,
      // original=file), so every site reads the same fields.
      if (quality === 'low') {
        directThumb = ((!isVideoExt(post.thumb180) && post.thumb180) || (!isVideoExt(post.previewUrl) && post.previewUrl) || post.sampleUrl || post.fileUrl || '');
      } else if (quality === 'medium') {
        directThumb = ((!isVideoExt(post.thumb360) && post.thumb360) || (!isVideoExt(post.previewUrl) && post.previewUrl) || post.sampleUrl || post.fileUrl || '');
      } else if (quality === 'high') {
        directThumb = ((!isVideoExt(post.thumb720) && post.thumb720) || (!isVideoExt(post.sampleUrl) && post.sampleUrl) || post.fileUrl || post.previewUrl || '');
      } else if (quality === 'original') {
        directThumb = ((!isVideoExt(post.thumbOriginal) && post.thumbOriginal) || (!isVideoExt(post.fileUrl) && post.fileUrl) || post.sampleUrl || post.previewUrl || '');
      }
    }

    if (!directThumb || isVideoExt(directThumb)) {
      if (post.isVideo) {
        directThumb = `/api/video-thumbnail?url=${encodeURIComponent(post.sampleUrl || post.fileUrl)}&quality=${quality}`;
      } else {
        directThumb = (!post.isVideo && post.sampleUrl && !isVideoExt(post.sampleUrl)) ? post.sampleUrl : (post.fileUrl || '');
      }
    }

    const shouldUseThumbProxy = shouldProxyMedia({ site: post.site, url: directThumb, type: 'thumbnail' });
    let mainThumbSrc = toSafeImageUrl(directThumb ? (directThumb.startsWith('/api/') ? directThumb : (shouldUseThumbProxy ? getProxiedUrl(directThumb) : directThumb)) : '');

    // Archive-only posts have no source preview - show a generated ZIP placeholder
    if (!mainThumbSrc && post.isArchive) {
      mainThumbSrc = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="14" fill="#232a36"/><path d="M38 26h30l16 16v50a8 8 0 0 1-8 8H38a8 8 0 0 1-8-8V34a8 8 0 0 1 8-8z" fill="#f97316" opacity="0.92"/><path d="M68 26v16h16" fill="#c2410c"/><text x="60" y="88" font-family="Arial,sans-serif" font-size="17" font-weight="bold" fill="#fff" text-anchor="middle">ZIP</text></svg>');
    }

    const siteName = escapeHtml(post.siteName || (post.site ? post.site.toUpperCase() : ''));
    const safeSiteClass = escapeHtml(/^[a-z0-9_-]+$/i.test(String(post.site || '')) ? `site-${post.site}` : 'site-unknown');
    const siteBadge = siteName ? `<span class="badge-site ${safeSiteClass}">${siteName}</span>` : '';

    let formatBadge = '';
    if (post.isVideo) {
      if (post.hasSound) {
        formatBadge = `<span class="badge-format video" style="background-color: var(--accent-primary);">${t('gal.badgeSound', 'Звук')}</span>`;
      } else {
        formatBadge = `<span class="badge-format video">${t('gal.badgeVideo', 'Видео')}</span>`;
      }
    } else if (post.isArchive) {
      const zipBadgeTitle = post.fileUrl
        ? t('gal.badgeZipMixed.title', 'Пост содержит прикреплённые ZIP-архивы для скачивания')
        : t('gal.badgeZip.title', 'Пост содержит ZIP-архивы для скачивания');
      formatBadge = `<span class="badge-format" style="background-color: rgba(249, 115, 22, 0.85);" title="${zipBadgeTitle}">ZIP</span>`;
    } else if (post.isGif) {
      formatBadge = `<span class="badge-format gif">GIF</span>`;
    }

    const aiBadge = post.isAi ? `<span class="badge-ai" title="${t('gal.badgeAi.title', 'Работа создана с помощью ИИ')}">${t('gal.badgeAi', 'ИИ')}</span>` : '';

    let ratingBadge = '';
    const r = (post.rating || '').toLowerCase();
    if (r === 'e' || r === 'explicit' || r === 'q' || r === 'questionable') {
      ratingBadge = `<span class="badge-format" style="background-color: rgba(244,63,94,0.85);">18+</span>`;
    }

    // Strip junk suffixes from the author and prioritize primary visual creator
    const authorParts = (post.author || '').split(',').map(s => s.trim()).filter(Boolean);
    const mainAuthorCandidate = authorParts.find(a => !/\((audio|sfx|sound|voice|va|music)\)/i.test(a)) || authorParts[0] || '';
    const rawAuthor = mainAuthorCandidate || (post.tagDetails?.artist && post.tagDetails.artist.find(a => !/_?\((audio|sfx|sound|voice|va|music)\)$/i.test(a))) || (post.tagDetails?.artist && post.tagDetails.artist[0]) || '';
    let cleanAuthor = String(rawAuthor).split(',')[0].trim().replace(/^@/, '').replace(/^pixiv:/, '');
    cleanAuthor = cleanAuthor.replace(/_?\((artist|creator|circle|studio|doujin|illustrator)\)$/i, '').replace(/\([^)]*\)$/, '').trim();
    if (cleanAuthor && (INVALID_AUTHOR_NAMES.has(cleanAuthor.toLowerCase()) || cleanAuthor.length < 2)) {
      cleanAuthor = '';
    }

    const assistantsCount = Array.isArray(post.assistants) ? post.assistants.length : 0;
    const assistantsTitle = assistantsCount > 0 ? (t('viewer.labelAssistants', 'Помощники:') + ' ' + post.assistants.join(', ')) : '';
    const assistantsBadge = assistantsCount > 0
      ? `<span class="card-author-assistants-badge" title="${escapeHtml(assistantsTitle)}">+${assistantsCount}</span>`
      : '';

    const authorChip = cleanAuthor
      ? `<button type="button" class="card-author-chip" data-author="${escapeHtml(cleanAuthor)}" title="${escapeHtml(t('gal.authorBadge.title', 'Автор: {name} (нажмите для поиска)').replace('{name}', cleanAuthor))}"><svg width="11" height="11" viewBox="0 0 24 24"><use href="#ic-user"/></svg><span class="card-author-name">${escapeHtml(cleanAuthor)}</span>${assistantsBadge}</button>`
      : `<div class="card-author-spacer"></div>`;

    let durationBadge = '';
    if (post.isVideo && (post.durationText || post.duration > 0)) {
      const durLabel = escapeHtml(post.durationText || `${Math.floor(post.duration / 60)}:${Math.floor(post.duration % 60) < 10 ? '0' : ''}${Math.floor(post.duration % 60)}`);
      durationBadge = `<span class="badge-format badge-duration" title="${escapeHtml(t('gal.durationBadge.title', 'Длительность: {d}').replace('{d}', durLabel))}">${durLabel}</span>`;
    }

    let matchBadge = '';
    if (state.currentCategory === 'recommended' && post.matchPercent && post.matchPercent > 0) {
      const matchedInfo = (Array.isArray(post.matchedTags) && post.matchedTags.length > 0)
        ? `&#10;${escapeHtml(t('gal.matchTagsInfo', 'Совпало: {tags}').replace('{tags}', post.matchedTags.join(', ')))}`
        : '';
      matchBadge = `<button type="button" class="badge-format match-percent btn-match-popover" title="${escapeHtml(t('gal.matchBadge.title', 'Совпадение со вкусами: {p}%. Нажмите для деталей').replace('{p}', String(Number(post.matchPercent) || 0)))}${matchedInfo}">${escapeHtml(String(Number(post.matchPercent) || 0))}%</button>`;
    }

    let albumBadge = '';
    if (post.isAlbum && post.albumCount > 1) {
      card.classList.add('is-album-card');
      albumBadge = `<span class="badge-format badge-album" title="${t('gal.albumBadge.title', 'Альбом: {n} изображений').replace('{n}', post.albumCount)}"><svg width="10" height="10" viewBox="0 0 24 24"><use href="#ic-album"/></svg> <span>${post.albumCount}</span></span>`;
    }

    const formatCompactNumber = (num) => {
      if (!num) return '0';
      if (typeof num === 'string') {
        if (num.match(/[KkMmBb]/)) return num;
        const parsed = parseFloat(num);
        if (isNaN(parsed)) return num;
        num = parsed;
      }
      if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
      if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
      return String(num);
    };

    const isFav = isPostFavorite(post.id);
    const isLiked = isPostLiked(post.id);
    const safePostId = escapeHtml(post.id || '');
    const safeMainThumbSrc = escapeHtml(mainThumbSrc);
    const safeDirectThumb = escapeHtml(toSafeImageUrl(directThumb));
    const safeScore = escapeHtml(String(Number(post.score) || 0));
    const safeViews = escapeHtml(String(post.viewsText || formatCompactNumber(post.views) || 0));
    const safeFavCount = escapeHtml(String(Number(post.favCount) || 0));

    card.innerHTML = `
      <div class="media-thumb-container">
        <button type="button" class="card-select-checkbox ${isSelected ? 'is-checked' : ''}" data-post-id="${safePostId}" aria-label="${t('batch.selectCard', 'Выбрать этот пост')}" aria-checked="${isSelected ? 'true' : 'false'}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5">
            <polyline points="20 6 9 17 4 12"/>
          </svg>
        </button>

        <div class="badge-group-top">
          <div class="card-badge-row">
            ${siteBadge}
            ${albumBadge}
            ${formatBadge}
            ${durationBadge}
            ${matchBadge}
          </div>
          <div style="display: flex; gap: 3px; align-items: center; flex-wrap: wrap; justify-content: flex-end;">
            ${ratingBadge}
            ${aiBadge}
          </div>
        </div>

        <img class="media-thumb"
             src="${safeMainThumbSrc}"
             alt=""
             loading="${index < 6 ? 'eager' : 'lazy'}"
             fetchpriority="${index < 6 ? 'high' : 'auto'}"
             decoding="async"
             ${post.width > 0 && post.height > 0 ? `width="${Number(post.width)}" height="${Number(post.height)}"` : ''}
             referrerpolicy="no-referrer"
             data-fallback="${safeDirectThumb}">
        
        ${post.isVideo ? `<video class="hover-video-preview" loop muted playsinline preload="none" referrerpolicy="no-referrer"></video>` : ''}

        <div class="card-overlay-bottom">
          <div class="card-overlay-row-top">
            ${authorChip}
            <div class="card-score" title="${escapeHtml(t('gal.scoreBadge.title', 'Оценка / Рейтинг: {n}').replace('{n}', safeScore))}">
              <svg width="12" height="12" viewBox="0 0 24 24"><use href="#ic-star-filled"/></svg>
              <span>${safeScore}</span>
            </div>
          </div>
          <div class="card-overlay-row-bottom">
            <div class="card-meta-indicators">
              ${(post.views > 0 || post.viewsText) ? `
                <div class="card-views" title="${escapeHtml(t('gal.viewsBadge.title', 'Просмотры: {n}').replace('{n}', safeViews))}">
                  <svg width="12" height="12" viewBox="0 0 24 24"><use href="#ic-eye"/></svg>
                  <span>${safeViews}</span>
                </div>
              ` : (post.favCount > 0 ? `
                <div class="card-views card-favs" title="${escapeHtml(t('gal.favsBadge.title', 'В закладках: {n}').replace('{n}', safeFavCount))}">
                  <svg width="11" height="11" viewBox="0 0 24 24"><use href="#ic-bookmark-filled"/></svg>
                  <span>${safeFavCount}</span>
                </div>
              ` : '')}
            </div>
            <div class="card-action-btns">
              <button class="btn-card-action btn-card-dislike" data-post-id="${safePostId}" title="${t('viewer.dislike.title', 'Не интересно (скрыть и меньше рекомендовать)')}">
                <svg width="13" height="13" viewBox="0 0 24 24"><use href="#ic-dislike"/></svg>
              </button>
              <button class="btn-card-action btn-card-like ${isLiked ? 'active' : ''}" data-post-id="${safePostId}" title="${isLiked ? t('gal.unlike.title', 'Убрать лайк') : t('gal.like.title', 'Нравится')}">
                <svg width="13" height="13" viewBox="0 0 24 24"><use href="${isLiked ? '#ic-heart-filled' : '#ic-heart'}"/></svg>
              </button>
              <button class="btn-card-action btn-card-fav ${isFav ? 'active' : ''}" data-post-id="${safePostId}" title="${isFav ? t('gal.unfav.title', 'Удалить из закладок') : t('gal.fav.title', 'Сохранить в закладки')}">
                <svg width="13" height="13" viewBox="0 0 24 24"><use href="${isFav ? '#ic-bookmark-filled' : '#ic-bookmark'}"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    const imgEl = card.querySelector('.media-thumb');
    if (imgEl) {
      imgEl.addEventListener('error', function () {
        const fallback = toSafeImageUrl(this.dataset.fallback || '');
        const shouldProxy = state.settings?.proxyThumbnails !== false;
        const proxyFallback = fallback ? toSafeImageUrl(fallback.startsWith('/api/') ? fallback : (shouldProxy ? getProxiedUrl(fallback) : fallback)) : '';

        if (fallback && this.src !== fallback && !this.src.includes(fallback) && !this.src.includes(encodeURIComponent(fallback))) {
          this.src = fallback;
        } else if (proxyFallback && this.src !== proxyFallback && !this.src.includes('/api/proxy') && shouldProxy) {
          this.src = proxyFallback;
        } else if (post.previewUrl && !isVideoExt(post.previewUrl) && !this.src.includes(post.previewUrl) && !this.src.includes(encodeURIComponent(post.previewUrl))) {
          const previewFallback = toSafeImageUrl(shouldProxy ? getProxiedUrl(post.previewUrl) : post.previewUrl);
          if (previewFallback) this.src = previewFallback;
        } else if (post.isVideo && !this.src.includes('/api/video-thumbnail')) {
          this.src = `/api/video-thumbnail?url=${encodeURIComponent(post.sampleUrl || post.fileUrl)}&quality=low`;
        } else {
          const placeholderText = post.isVideo ? t('gal.badgeVideo', 'Видео') : t('gal.failedImage', 'Медиа');
          this.src = `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200' fill='%231a202e'><rect width='200' height='200'/><text x='50%' y='50%' fill='%2364748b' text-anchor='middle' font-size='12'>${placeholderText}</text></svg>`;
        }
      });
    }

    // Click logic is handled via delegation on galleryGrid (see initGallery)

    if (post.isVideo) {
      const videoEl = card.querySelector('.hover-video-preview');

      if (videoEl) {
        videoEl.addEventListener('loadedmetadata', () => {
          if (post.site === 'rule34video') return;
          if (videoEl.duration && !post.duration) {
            post.duration = videoEl.duration;
            const mins = Math.floor(videoEl.duration / 60);
            const secs = Math.floor(videoEl.duration % 60);
            post.durationText = `${mins}:${secs < 10 ? '0' : ''}${secs}`;
            upsertCardDurationBadge(card, post.durationText);
          }
        }, { once: true });

        videoEl.addEventListener('error', function () {
          // Background duration probes fail often (expired URLs, unsupported codecs);
          // escalating them queued server-side FFmpeg jobs just from scrolling the feed
          if (card._videoProbe) {
            card._videoProbe = false;
            return;
          }
          const videoTarget = post.fileUrl || post.sampleUrl;
          if (!videoTarget) {
            card.classList.remove('video-playing');
            return;
          }
          const proxyUrl = getProxiedUrl(videoTarget);
          if (this.src !== proxyUrl && !this.src.includes('/api/proxy')) {
            this.src = proxyUrl;
            this.play().catch(() => {});
          } else {
            card.classList.remove('video-playing');
          }
        });
      }

      if (mobileVideoObserver && state.settings?.videoAutoplayMobile !== false) {
        mobileVideoObserver.observe(card);
      }

      if (videoMetadataObserver && !post.duration && post.site !== 'rule34video') {
        videoMetadataObserver.observe(card);
      }
    }

    if (post.site === 'rule34video' && (!cleanAuthor || !post.duration)) {
      setTimeout(() => lazyResolveRule34VideoAuthor(card, post), 60);
    }

    if (recDwellObserver && state.currentCategory === 'recommended') {
      recDwellObserver.observe(card);
    }

    return card;
  }

  // ── Recommendations Dwell / Skip Tracking ──
  function resetRecDwellObserver() {
    if (recDwellObserver) {
      recDwellObserver.disconnect();
    }
    dwellingCards.forEach(timer => clearTimeout(timer));
    dwellingCards.clear();

    if (state.currentCategory !== 'recommended' || state.settings?.recommendationEnableSkipPenalty === false) {
      return;
    }

    recDwellObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        const card = entry.target;
        const post = card._post;
        if (!post) return;

        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          if (!dwellingCards.has(card)) {
            const timer = setTimeout(() => {
              card._hasDwelt = true;
            }, 2500);
            dwellingCards.set(card, timer);
          }
        } else {
          if (dwellingCards.has(card)) {
            clearTimeout(dwellingCards.get(card));
            dwellingCards.delete(card);
          }
          if (card._hasDwelt && !card._hasInteracted && !state.viewedIds?.has(post.id) && !isPostLiked(post.id) && !isPostFavorite(post.id) && !isPostDisliked(post.id)) {
            recordPostImpressionSkip(post);
            card._hasDwelt = false;
          }
        }
      });
    }, { threshold: [0.1, 0.5] });
  }

  // ── Interactive Recommendations Explanation Popover ──
  let activeMatchPopover = null;

  function closeMatchPopover() {
    if (activeMatchPopover) {
      activeMatchPopover.remove();
      activeMatchPopover = null;
      document.removeEventListener('click', handleOutsideMatchClick);
      document.removeEventListener('keydown', handleMatchEscape);
    }
  }

  function handleOutsideMatchClick(e) {
    if (activeMatchPopover && !activeMatchPopover.contains(e.target) && !e.target.closest('.btn-match-popover')) {
      closeMatchPopover();
    }
  }

  function handleMatchEscape(e) {
    if (e.key === 'Escape') {
      closeMatchPopover();
    }
  }

  function showMatchPopover(post, anchorEl) {
    closeMatchPopover();
    if (!post) return;

    const popover = document.createElement('div');
    popover.className = 'rec-match-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', t('gal.matchPopover.title', 'Почему в рекомендациях?'));

    const matchedDetails = Array.isArray(post.matchedDetails) && post.matchedDetails.length > 0
      ? post.matchedDetails
      : (Array.isArray(post.matchedTags) ? post.matchedTags.map(t => ({ tag: t, display: t, category: 'general' })) : []);

    let tagsListHtml = '';
    if (matchedDetails.length > 0) {
      tagsListHtml = matchedDetails.slice(0, 8).map(item => {
        const catLabel = item.category === 'artist' 
          ? t('gal.catArtist', 'Автор') 
          : item.category === 'character' 
            ? t('gal.catCharacter', 'Персонаж') 
            : item.category === 'copyright' 
              ? t('gal.catCopyright', 'Франшиза') 
              : t('gal.catTag', 'Тег');
        const isExcluded = Array.isArray(state.settings?.excludedInterestTags) && state.settings.excludedInterestTags.includes(item.tag);
        return `
          <div class="match-tag-row">
            <div class="match-tag-info">
              <span class="match-tag-cat match-cat-${escapeHtml(item.category || 'general')}">${catLabel}</span>
              <span class="match-tag-name">${escapeHtml(item.display || item.tag)}</span>
            </div>
            <button type="button" class="btn-rec-tag-action ${isExcluded ? 'is-excluded' : ''}" data-tag="${escapeHtml(item.tag)}">
              ${isExcluded ? t('gal.matchPopover.excluded', 'Исключен') : t('gal.matchPopover.exclude', 'Скрыть тег')}
            </button>
          </div>
        `;
      }).join('');
    } else {
      tagsListHtml = `<div class="match-tag-empty">${t('gal.matchPopover.noTags', 'Общие тренды и популярное')}</div>`;
    }

    popover.innerHTML = `
      <div class="rec-popover-header">
        <div class="rec-popover-title-row">
          <span class="rec-popover-badge">${post.matchPercent || 0}%</span>
          <h4 class="rec-popover-title">${t('gal.matchPopover.title', 'Почему в рекомендациях?')}</h4>
        </div>
        <button type="button" class="btn-rec-popover-close" aria-label="${t('gal.close', 'Закрыть')}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <p class="rec-popover-subtitle">${t('gal.matchPopover.subtitle', 'Совпадения с вашими вкусами и избранным:')}</p>
      <div class="rec-popover-tags-list">
        ${tagsListHtml}
      </div>
    `;

    document.body.appendChild(popover);
    activeMatchPopover = popover;

    const rect = anchorEl.getBoundingClientRect();
    const isMobile = window.innerWidth <= 600;

    if (isMobile) {
      popover.classList.add('popover-mobile-sheet');
    } else {
      const top = Math.min(window.innerHeight - 340, Math.max(10, rect.bottom + 6));
      const left = Math.min(window.innerWidth - 320, Math.max(10, rect.left - 20));
      popover.style.top = `${top}px`;
      popover.style.left = `${left}px`;
    }

    const closeBtn = popover.querySelector('.btn-rec-popover-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMatchPopover();
      });
    }

    popover.querySelectorAll('.btn-rec-tag-action').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tag = btn.dataset.tag;
        if (!tag) return;
        if (btn.classList.contains('is-excluded')) {
          restoreInterestTag(tag);
          btn.classList.remove('is-excluded');
          btn.textContent = t('gal.matchPopover.exclude', 'Скрыть тег');
          showToast(t('gal.matchPopover.toastRestored', 'Тег {t} возвращен в рекомендации').replace('{t}', tag));
        } else {
          excludeInterestTag(tag);
          btn.classList.add('is-excluded');
          btn.textContent = t('gal.matchPopover.excluded', 'Исключен');
          showToast(t('gal.matchPopover.toastExcluded', 'Тег {t} исключен из рекомендаций').replace('{t}', tag));
        }
      });
    });

    setTimeout(() => {
      document.addEventListener('click', handleOutsideMatchClick);
      document.addEventListener('keydown', handleMatchEscape);
    }, 10);
  }

  // ── Event delegation on the grid: one listener instead of thousands on cards ──

  // Touch intent tracking: a tap whose finger drifted between press and release
  // is likely a mis-tap during scrolling, so like/fav/hide actions skip it.
  let touchStartPoint = null;
  let didDrift = false;
  let touchResetTimer = null;
  const TOUCH_DRIFT_TOLERANCE_PX = 10;

  // Long-press (~450 ms) opens the quick actions sheet on touch devices.
  // The synthetic click after the release is swallowed so the card does not
  // also open the feed.
  let cardLongPressTimer = null;
  let longPressFired = false;
  const CARD_LONG_PRESS_MS = 450;

  function cancelCardLongPress() {
    if (cardLongPressTimer) {
      clearTimeout(cardLongPressTimer);
      cardLongPressTimer = null;
    }
  }

  function startCardLongPress(target) {
    cancelCardLongPress();
    if (!onCardLongPress || !target || typeof target.closest !== 'function') return;
    const card = target.closest('.media-card');
    if (!card || !galleryGrid.contains(card)) return;
    cardLongPressTimer = setTimeout(() => {
      cardLongPressTimer = null;
      const post = card._post;
      if (!post) return;
      longPressFired = true;
      haptic(20);
      onCardLongPress(post, card);
    }, CARD_LONG_PRESS_MS);
  }

  galleryGrid.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      touchStartPoint = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      didDrift = false;
      startCardLongPress(e.target);
    } else {
      cancelCardLongPress();
    }
  }, { passive: true });

  galleryGrid.addEventListener('touchmove', (e) => {
    if (!touchStartPoint || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - touchStartPoint.x;
    const dy = e.touches[0].clientY - touchStartPoint.y;
    if ((dx * dx + dy * dy) > TOUCH_DRIFT_TOLERANCE_PX * TOUCH_DRIFT_TOLERANCE_PX) {
      didDrift = true;
      cancelCardLongPress();
    }
  }, { passive: true });

  galleryGrid.addEventListener('touchend', (e) => {
    cancelCardLongPress();
    // A long-press already acted on this gesture: cancel the compatibility
    // click, otherwise the release click lands on the quick actions sheet
    // that just opened under the finger and closes it immediately.
    if (longPressFired && e.cancelable) e.preventDefault();
    if (touchResetTimer) clearTimeout(touchResetTimer);
    touchResetTimer = setTimeout(() => {
      touchStartPoint = null;
      didDrift = false;
      longPressFired = false;
      touchResetTimer = null;
    }, 400);
  }, { passive: false });

  galleryGrid.addEventListener('touchcancel', () => {
    touchStartPoint = null;
    didDrift = false;
    cancelCardLongPress();
    if (touchResetTimer) {
      clearTimeout(touchResetTimer);
      touchResetTimer = null;
    }
  }, { passive: true });

  // The long-press quick actions sheet replaces the native context menu on
  // touch devices; desktop right-click stays untouched.
  if (window.matchMedia('(hover: none)').matches) {
    galleryGrid.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.media-card')) e.preventDefault();
    });
  }

  function isDriftedTouch(e) {
    if (didDrift) return true;
    if (!touchStartPoint) return false;
    const dx = e.clientX - touchStartPoint.x;
    const dy = e.clientY - touchStartPoint.y;
    return (dx * dx + dy * dy) > TOUCH_DRIFT_TOLERANCE_PX * TOUCH_DRIFT_TOLERANCE_PX;
  }

  galleryGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.media-card');
    if (!card || !galleryGrid.contains(card)) return;
    const post = card._post;
    if (!post) return;

    // The long-press quick actions sheet already handled this card: swallow
    // the synthetic click that follows the finger release.
    if (longPressFired) {
      longPressFired = false;
      e.stopPropagation();
      return;
    }

    card._hasInteracted = true;

    const selectCheckbox = e.target.closest('.card-select-checkbox');
    if (selectCheckbox || batchSelection.isSelectionModeActive()) {
      e.stopPropagation();
      e.preventDefault();
      if (!batchSelection.isSelectionModeActive()) {
        batchSelection.toggleSelectionMode(true);
      }
      batchSelection.togglePostSelection(post, card, e.shiftKey, state.displayedPosts || state.posts);
      return;
    }

    const matchBadgeEl = e.target.closest('.match-percent, .btn-match-popover');
    if (matchBadgeEl) {
      e.stopPropagation();
      showMatchPopover(post, matchBadgeEl);
      return;
    }

    const dislikeBtn = e.target.closest('.btn-card-dislike');
    if (dislikeBtn) {
      e.stopPropagation();
      if (!isDriftedTouch(e)) {
        haptic(20);
        handleDislikeClick(post, card);
      }
      return;
    }
    const likeBtn = e.target.closest('.btn-card-like');
    if (likeBtn) {
      e.stopPropagation();
      if (!isDriftedTouch(e)) {
        haptic([15, 20]);
        handleLikeClick(post, likeBtn);
      }
      return;
    }
    const favBtn = e.target.closest('.btn-card-fav');
    if (favBtn) {
      e.stopPropagation();
      if (!isDriftedTouch(e)) {
        haptic([15, 25, 15]);
        handleFavoriteClick(post, favBtn);
      }
      return;
    }
    const authorBadgeEl = e.target.closest('.card-author-chip');
    if (authorBadgeEl) {
      e.stopPropagation();
      const rawA = authorBadgeEl.getAttribute('data-author') || post.author || (post.tagDetails?.artist && post.tagDetails.artist[0]) || '';
      let cleanTag = rawA.split(',')[0].trim().replace(/^@/, '').replace(/^pixiv:/, '').replace(/\s+/g, '_');
      if (cleanTag) {
        if (onAuthorSelect) {
          onAuthorSelect(cleanTag);
          return;
        }
        if (onTagSelect) {
          onTagSelect(cleanTag);
          return;
        }
      }
    }
    onOpenViewer(parseInt(card.dataset.index, 10));
  });

  galleryGrid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.media-card');
    if (!card || e.target !== card) return;
    e.preventDefault();
    card._hasInteracted = true;
    const post = card._post;
    if (batchSelection.isSelectionModeActive() && post) {
      batchSelection.togglePostSelection(post, card, e.shiftKey, state.displayedPosts || state.posts);
      return;
    }
    onOpenViewer(parseInt(card.dataset.index, 10));
  });

  // Hover video previews via mouseover/mouseout delegation
  let hoverState = { card: null, timer: null, videoEl: null };

  function stopHoverPreview() {
    if (hoverState.timer) {
      clearTimeout(hoverState.timer);
      hoverState.timer = null;
    }
    if (hoverState.videoEl && hoverState.card) {
      hoverState.videoEl.pause();
      hoverState.videoEl.removeAttribute('src');
      hoverState.videoEl.load();
      hoverState.card.classList.remove('video-playing');
    }
    hoverState = { card: null, timer: null, videoEl: null };
  }

  galleryGrid.addEventListener('mouseover', (e) => {
    const card = e.target.closest('.media-card');
    if (card === hoverState.card) return;
    stopHoverPreview();
    if (!card || !galleryGrid.contains(card)) return;

    const post = card._post;
    const videoEl = card.querySelector('.hover-video-preview');
    if (!post || !post.isVideo || !videoEl) return;
    if (state.settings?.videoAutoplayHover === false) return;

    // Smart delay (150 ms) to avoid hammering the network during fast scrolling
    hoverState = { card, timer: null, videoEl };
    hoverState.timer = setTimeout(() => {
      if (!videoEl.src) {
        const videoTarget = getCardPreviewVideoUrl(post);
        if (videoTarget) {
          const shouldUseProxy = shouldProxyMedia({ site: post.site, url: videoTarget, type: 'video' });
          videoEl.src = shouldUseProxy ? getProxiedUrl(videoTarget) : videoTarget;
        }
      }

      videoEl.muted = true;
      card._videoProbe = false;
      const playPromise = videoEl.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            card.classList.add('video-playing');
          })
          .catch(() => {});
      }
    }, 150);
  });

  galleryGrid.addEventListener('mouseleave', () => stopHoverPreview());
  galleryGrid.addEventListener('mouseout', (e) => {
    if (!hoverState.card) return;
    const related = e.relatedTarget;
    if (related && hoverState.card.contains(related)) return;
    stopHoverPreview();
  });

  const HIDE_UNDO_WINDOW_MS = 6000;
  const pendingMutations = new Map();

  function updateResultsCount() {
    const resultsCountEl = document.getElementById('resultsCount');
    if (resultsCountEl) resultsCountEl.textContent = t('gal.countPosts', '{n} постов').replace('{n}', state.posts.length);
  }

  async function handleDislikeClick(post, card) {
    const mutationKey = `dislike:${post.id}`;
    if (pendingMutations.has(mutationKey)) return;
    pendingMutations.set(mutationKey, true);
    toggleDislikeLocally(post);

    // Fade out smoothly and remove from DOM after the transition (280ms)
    // so the grid reflows immediately without leaving a blank hole
    card.classList.add('card-hiding');
    let removed = false;
    const removalTimer = setTimeout(() => {
      removed = true;
      state.posts = (state.posts || []).filter(p => p.id !== post.id);
      renderGallery(false, { preserveScroll: true });
    }, 280);

    showActionToast(
      t('gal.postHidden', 'Пост скрыт из рекомендаций'),
      t('gal.undoHide', 'Отменить'),
      async () => {
        clearTimeout(removalTimer);
        toggleDislikeLocally(post);
        if (removed) {
          if (!state.posts.some(p => p.id === post.id)) {
            state.posts.unshift(post);
          }
          renderGallery(false, { preserveScroll: true });
        } else {
          card.classList.remove('card-hiding');
        }
        showToast(t('gal.hideUndone', 'Скрытие отменено'));
        try {
          if (state.currentUser) {
            const result = await toggleDislikeApi(post, false);
            if (!result?.success) throw new Error(result?.message || 'Не удалось отменить скрытие');
          }
        } catch (err) {
          console.error('Ошибка отмены скрытого поста:', err);
        } finally {
          pendingMutations.delete(mutationKey);
        }
      },
      HIDE_UNDO_WINDOW_MS
    );

    try {
      // Anonymous visitors keep dislikes in localStorage only. Calling the
      // server here wrote into the shared root collection and made the post
      // disappear for every other visitor.
      if (state.currentUser) {
        const result = await toggleDislikeApi(post, true);
        if (!result?.success) throw new Error(result?.message || 'Не удалось скрыть пост');
      }
    } catch (err) {
      clearTimeout(removalTimer);
      toggleDislikeLocally(post);
      if (!state.posts.some(p => p.id === post.id)) state.posts.unshift(post);
      card.classList.remove('card-hiding');
      renderGallery(false, { preserveScroll: true });
      showToast(t('gal.hideFailed', 'Не удалось скрыть пост'), 'error');
      console.error('Ошибка сохранения скрытого поста:', err);
    } finally {
      pendingMutations.delete(mutationKey);
    }
  }

  async function handleLikeClick(post, btn) {
    const mutationKey = `like:${post.id}`;
    if (pendingMutations.has(mutationKey)) return;
    pendingMutations.set(mutationKey, true);
    const isLikedNow = toggleLikeLocally(post);
    const useEl = btn.querySelector('use');
    if (isLikedNow) {
      btn.classList.add('active');
      if (useEl) useEl.setAttribute('href', '#ic-heart-filled');
    } else {
      btn.classList.remove('active');
      if (useEl) useEl.setAttribute('href', '#ic-heart');
      if (state.currentCategory === 'profile' && state.profileSubTab === 'likes') {
        state.posts = state.posts.filter(p => p.id !== post.id);
        renderGallery(false, { preserveScroll: true });
      }
    }
    if (onFavoriteToggle) onFavoriteToggle();
    try {
      if (state.currentUser) {
        const result = await toggleLikePost(post, isLikedNow);
        if (!result?.success) throw new Error(result?.message || 'Не удалось сохранить лайк');
      }
    } catch (err) {
      toggleLikeLocally(post);
      btn.classList.toggle('active', !isLikedNow);
      if (useEl) useEl.setAttribute('href', isLikedNow ? '#ic-heart' : '#ic-heart-filled');
      if (!isLikedNow && state.currentCategory === 'profile' && state.profileSubTab === 'likes' && !state.posts.some(p => p.id === post.id)) {
        state.posts.unshift(post);
        renderGallery(false, { preserveScroll: true });
      }
      showToast(t('gal.likeFailed', 'Не удалось сохранить лайк'), 'error');
      console.error('Ошибка лайка:', err);
    } finally {
      pendingMutations.delete(mutationKey);
    }
  }

  async function handleFavoriteClick(post, btn) {
    const mutationKey = `favorite:${post.id}`;
    if (pendingMutations.has(mutationKey)) return;
    pendingMutations.set(mutationKey, true);
    const wasFavorite = isPostFavorite(post.id);
    const isFavoriteNow = toggleFavoriteLocally(post);
    const useEl = btn.querySelector('use');
    btn.classList.toggle('active', isFavoriteNow);
    if (useEl) useEl.setAttribute('href', isFavoriteNow ? '#ic-bookmark-filled' : '#ic-bookmark');
    let removedFromList = false;
    if (!isFavoriteNow && (state.currentCategory === 'favorites' || (state.currentCategory === 'profile' && state.profileSubTab === 'favorites'))) {
      state.posts = state.posts.filter(p => p.id !== post.id);
      removedFromList = true;
      renderGallery(false, { preserveScroll: true });
    }
    if (onFavoriteToggle) onFavoriteToggle();
    try {
      // Anonymous favourites are already persisted to localStorage above; the
      // server route would write them into the shared root collection.
      if (state.currentUser) {
        const res = await toggleFavoritePost(post, isFavoriteNow);
        if (!res?.success) throw new Error(res?.message || 'Не удалось изменить закладки');
      }
    } catch (err) {
      toggleFavoriteLocally(post);
      btn.classList.toggle('active', wasFavorite);
      if (useEl) useEl.setAttribute('href', wasFavorite ? '#ic-bookmark-filled' : '#ic-bookmark');
      if (removedFromList && !state.posts.some(p => p.id === post.id)) {
        state.posts.unshift(post);
        renderGallery(false, { preserveScroll: true });
      }
      if (onFavoriteToggle) onFavoriteToggle();
      showToast(t('gal.favoriteFailed', 'Не удалось изменить закладки'), 'error');
      console.error('Ошибка избранного:', err);
    } finally {
      pendingMutations.delete(mutationKey);
    }
  }

  function renderAuthorCards(authorsList, { onExplore, onDelete, onAddAuthor, onChangePreview, onConfigureNotifications } = {}) {
    stopHoverPreview();
    resetVirtualization();
    galleryGrid.innerHTML = '';
    loadingSpinner.style.display = 'none';
    scrollLoader.style.display = 'none';

    currentSiteLabel.textContent = t('gal.labelAuthors', 'Любимые авторы');

    const stateTitle = emptyState.querySelector('.state-title');
    const stateDesc = emptyState.querySelector('.state-desc');

    if (!authorsList || authorsList.length === 0) {
      emptyState.style.display = 'flex';
      if (stateTitle) stateTitle.textContent = t('gal.noSavedAuthors', 'Нет сохраненных авторов');
      if (stateDesc) {
        stateDesc.innerHTML = `
          <span>${t('gal.noAuthorsHint', 'У вас пока нет любимых авторов.')}</span>
          <div style="margin-top: 14px;">
            <button type="button" class="btn-add-author" id="btnAddAuthorEmpty">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              <span>${t('gal.addAuthorManually', 'Добавить автора вручную')}</span>
            </button>
          </div>
        `;
        const btnEmptyAdd = document.getElementById('btnAddAuthorEmpty');
        if (btnEmptyAdd && onAddAuthor) {
          btnEmptyAdd.addEventListener('click', onAddAuthor);
        }
      }
      resultsCount.textContent = t('gal.countAuthors', '{n} авторов').replace('{n}', '0');
      return;
    }

    emptyState.style.display = 'none';
    if (stateTitle) stateTitle.textContent = t('gal.noResultsTitle', 'Ничего не найдено');
    if (stateDesc) stateDesc.textContent = t('gal.noResultsDesc', 'Попробуйте изменить теги поиска или переключить Booru-источник.');

    resultsCount.textContent = t('gal.authorsCount', 'Авторов в избранном: {n}').replace('{n}', authorsList.length);

    const fragment = document.createDocumentFragment();
    authorsList.forEach(author => {
      const card = createAuthorCard(author, { onExplore, onDelete, onChangePreview, onConfigureNotifications });
      fragment.appendChild(card);
    });
    galleryGrid.appendChild(fragment);
  }

  const isVideoUrl = isVideoMediaUrl;

  function getAuthorPreviewByQuality(author) {
    if (!author) return '';
    const quality = state.settings?.previewQuality || 'medium';

    // 1. Look for a suitable static URL matching the selected quality
    let candidate = '';

    if (quality === 'low') {
      candidate = (!isVideoUrl(author.thumb180) && author.thumb180) ||
                  (!isVideoUrl(author.previewUrl) && author.previewUrl) ||
                  (!isVideoUrl(author.sampleUrl) && author.sampleUrl) ||
                  (!isVideoUrl(author.fileUrl) && author.fileUrl) || '';
    } else if (quality === 'medium') {
      candidate = (!isVideoUrl(author.thumb360) && author.thumb360) ||
                  (!isVideoUrl(author.sampleUrl) && author.sampleUrl) ||
                  (!isVideoUrl(author.previewUrl) && author.previewUrl) ||
                  (!isVideoUrl(author.fileUrl) && author.fileUrl) || '';
    } else if (quality === 'high') {
      candidate = (!isVideoUrl(author.thumb720) && author.thumb720) ||
                  (!isVideoUrl(author.sampleUrl) && author.sampleUrl) ||
                  (!isVideoUrl(author.fileUrl) && author.fileUrl) ||
                  (!isVideoUrl(author.previewUrl) && author.previewUrl) || '';
    } else if (quality === 'original') {
      candidate = (!isVideoUrl(author.fileUrl) && author.fileUrl) ||
                  (!isVideoUrl(author.sampleUrl) && author.sampleUrl) ||
                  (!isVideoUrl(author.thumbOriginal) && author.thumbOriginal) ||
                  (!isVideoUrl(author.previewUrl) && author.previewUrl) || '';
    }

    // 2. If all direct URLs are empty or videos, check the raw previewUrl
    if (!candidate) {
      const raw = author.previewUrl || author.sampleUrl || author.fileUrl || '';
      if (!raw) return '';

      if (isVideoUrl(raw) || raw.includes('/api/transcode') || raw.includes('.mp4') || raw.includes('.webm')) {
        return `/api/video-thumbnail?url=${encodeURIComponent(raw)}&quality=${quality}`;
      }
      candidate = raw;
    }

    // If the candidate is a video URL, transcode it via /api/video-thumbnail
    if (isVideoUrl(candidate)) {
      return `/api/video-thumbnail?url=${encodeURIComponent(candidate)}&quality=${quality}`;
    }

    // 3. Adaptive transformation for the Danbooru CDN
    if (candidate.includes('donmai.us') || (candidate.includes('danbooru') && candidate.includes('/180x180/'))) {
      if (quality === 'low') return candidate.replace(/\/(360x360|720x720|original|sample)\//g, '/180x180/');
      if (quality === 'medium') return candidate.replace(/\/(180x180|720x720|original)\//g, '/360x360/');
      if (quality === 'high') return candidate.replace(/\/(180x180|360x360)\//g, '/720x720/');
      if (quality === 'original') return candidate.replace(/\/(180x180|360x360|720x720)\//g, '/original/');
    }

    return candidate;
  }

  function createAuthorCard(author, { onExplore, onDelete, onChangePreview, onConfigureNotifications } = {}) {
    const card = document.createElement('div');
    card.className = 'author-card';
    card.dataset.authorName = author.name;

    const siteObj = state.sites.find(s => s.id === author.site);
    const siteName = siteObj ? siteObj.name : (author.site ? author.site.toUpperCase() : 'Danbooru');
    const rawPreview = getAuthorPreviewByQuality(author);
    const shouldUseThumbProxy = shouldProxyMedia({ site: author.site, url: rawPreview, type: 'thumbnail' });
    const preview = toSafeImageUrl(rawPreview ? (rawPreview.startsWith('/api/') ? rawPreview : (shouldUseThumbProxy ? getProxiedUrl(rawPreview) : rawPreview)) : '');

    let formattedDate = '';
    if (author.createdAt) {
      try {
        const d = new Date(author.createdAt);
        if (!isNaN(d.getTime())) formattedDate = d.toLocaleDateString(document.documentElement.lang === 'en' ? 'en-US' : 'ru-RU');
      } catch (e) {}
    }

    const notifSites = Array.isArray(author.notificationSites) && author.notificationSites.length > 0 
      ? author.notificationSites 
      : [author.site || 'danbooru'];
    const notifBtnTitle = escapeHtml(t('fav.authorNotifBtnTitle', 'Источники уведомлений автора'));

    const safeDisplayName = escapeHtml(author.displayName || author.name || '');
    const safeName = escapeHtml(author.name || '');
    const safePreview = preview ? escapeHtml(preview) : '';
    const safeSiteName = escapeHtml(siteName || '');
    const exploreTitle = escapeHtml(t('gal.exploreAuthor.title', 'Открыть работы автора {name}').replace('{name}', author.name || ''));

    card.innerHTML = `
      <div class="author-card-cover">
        ${safePreview ? `<img class="author-cover-img" src="${safePreview}" alt="" loading="lazy" decoding="async" onerror="this.style.display='none'; this.parentElement.querySelector('.author-cover-placeholder')?.removeAttribute('style');">` : ''}
        <div class="author-cover-placeholder" style="${safePreview ? 'display: none;' : ''}"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="M2 2l7.586 7.586"/><circle cx="11" cy="11" r="2"/></svg></div>
        <div class="author-card-gradient"></div>
        <span class="author-card-site-badge">${safeSiteName}</span>
        <button type="button" class="btn-author-change-cover" title="${escapeHtml(t('gal.changeCover.title', 'Сменить обложку автора'))}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
          <span class="change-cover-text">${escapeHtml(t('gal.coverText', 'Обложка'))}</span>
        </button>
      </div>
      <div class="author-card-body">
        <div class="author-card-title-row">
          <span class="author-name-text" title="${safeDisplayName}">${safeDisplayName}</span>
          ${formattedDate ? `<span class="author-tag-pill" style="color: var(--text-muted); font-size: 10px;">${escapeHtml(formattedDate)}</span>` : ''}
        </div>
        <div class="author-tag-pill">
          <span>${safeName}</span>
        </div>
        <div class="author-card-actions">
          <button class="btn-author-explore" title="${exploreTitle}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <span>${escapeHtml(t('gal.viewWorks', 'Смотреть работы'))}</span>
          </button>
          <button type="button" class="btn-author-notifs ${notifSites.length > 1 || (author.notificationSites && author.notificationSites.length > 0) ? 'has-custom-sources' : ''}" title="${notifBtnTitle}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
            ${notifSites.length > 1 ? `<span class="btn-author-notifs-badge">${notifSites.length}</span>` : ''}
          </button>
          <button class="btn-author-delete" title="${escapeHtml(t('gal.removeAuthor.title', 'Удалить из избранных'))}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
          </button>
        </div>
      </div>
    `;

    const btnCoverTop = card.querySelector('.btn-author-change-cover');
    if (btnCoverTop) {
      btnCoverTop.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onChangePreview) onChangePreview(author);
      });
    }

    const btnExplore = card.querySelector('.btn-author-explore');
    if (btnExplore) {
      btnExplore.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onExplore) onExplore(author);
      });
    }

    const btnNotifs = card.querySelector('.btn-author-notifs');
    if (btnNotifs) {
      btnNotifs.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onConfigureNotifications) onConfigureNotifications(author);
      });
    }

    const btnDelete = card.querySelector('.btn-author-delete');
    if (btnDelete) {
      btnDelete.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onDelete) onDelete(author);
      });
    }

    return card;
  }

  // Note: .btn-size grid-size handling lives in app.js (setupEventListeners),
  // which persists the choice and preserves other classes on the grid

  return {
    renderGallery,
    renderAuthorCards,
    showLoading: () => {
      loadingSpinner.style.display = 'flex';
      emptyState.style.display = 'none';
      scrollLoader.style.display = 'none';
      resultsCount.textContent = t('gal.searching', 'Идёт поиск...');
    },
    hideLoading: () => {
      loadingSpinner.style.display = 'none';
    },
    showScrollLoading: () => {
      scrollLoader.style.display = 'flex';
      resultsCount.textContent = t('gal.loadingMore', 'Загрузка следующих постов...');
    },
    hideScrollLoading: () => {
      scrollLoader.style.display = 'none';
    }
  };
}
