// Phone feed: a fullscreen vertical snap feed (one post per screen) that
// replaces the modal viewer on small screens. Chrome is a light layer over the
// media: a right action rail, a bottom info block and a topbar. Gestures:
// swipe to move between posts, tap to toggle chrome, double tap to like.
import { state, isPostLiked, isPostFavorite, toggleLikeLocally, toggleDislikeLocally, toggleFavoriteLocally, markPostViewed, recordPostHistory, recordSessionInteraction } from '../state.js';
import { toggleLikePost, toggleFavoritePost, toggleDislikeApi } from '../api.js';
import { showToast, haptic, escapeHtml, copyToClipboard, getPostSiteUrl } from '../modules/uiUtils.js';
import { t } from '../i18n.js';
import { notifyFeedOpened, notifyFeedMoved, notifyFeedClosed, adoptFeedUrl } from '../router.js';
import { downloadSingleMedia } from '../viewer/viewerAlbum.js';
import { initSlides, rebuildFeed, setActiveIndex, getActiveIndex, getPostList, getVisibleMediaItem, disposeAll, syncList, renderSlideContent, getActiveVideoPlayer, setSlidePlaying } from './slides.js';
import { createFeedGestures } from './gestures.js';
import { initFeedSheet } from './sheet.js';
import { initFeedCommentsSheet } from './commentsSheet.js';
import { isSiteCommentsSupported } from '../viewer/viewerComments.js';
import { lockBodyScroll, unlockBodyScroll } from '../modules/scrollLock.js';

const RATING_SHORT = {
  g: '0+', general: '0+', safe: '0+',
  s: '16+', sensitive: '16+',
  q: '16+', questionable: '16+',
  e: '18+', explicit: '18+'
};

let overlay = null;
let track = null;
let closeBtn = null;
let counterEl = null;
let railEl = null;
let infoEl = null;
let authorBtn = null;
let siteChip = null;
let factsEl = null;
let tagsRow = null;
let burstLayer = null;
let emptyEl = null;

let deps = null;
let gestures = null;
let feedSheet = null;
let commentsSheet = null;
let actionSheet = null;      // transient sheet for "more" / quick actions
let isOpen = false;
let openedInitialized = false;
let scrollRaf = false;
let lastNotifiedId = null;
const pendingMutations = new Set();
const playbackSuspendReasons = new Set();
let playbackWasPlaying = false;

function currentPost() {
  const list = getPostList();
  const idx = getActiveIndex();
  return (idx >= 0 && idx < list.length) ? list[idx] : null;
}

function isFeedOpen() {
  return isOpen;
}

// ── DOM construction ─────────────────────────────────────────────

function buildOverlay() {
  if (overlay) return;
  overlay = document.createElement('div');
  overlay.className = 'feed-overlay';
  overlay.id = 'feedOverlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('feed.aria', 'Лента постов'));

  overlay.innerHTML = `
    <div class="feed-track" id="feedTrack" tabindex="-1"></div>
    <div class="feed-scrim feed-scrim-top"></div>
    <div class="feed-scrim feed-scrim-bottom"></div>
    <div class="feed-topbar">
      <button type="button" class="feed-btn feed-close-btn" id="feedCloseBtn">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      <div class="feed-counter mono" id="feedCounter"></div>
    </div>
    <div class="feed-rail" id="feedRail">
      <button type="button" class="feed-rail-btn" data-action="like" id="feedLikeBtn">
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><use href="#ic-heart"/></svg>
      </button>
      <button type="button" class="feed-rail-btn" data-action="fav" id="feedFavBtn">
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><use href="#ic-bookmark"/></svg>
      </button>
      <button type="button" class="feed-rail-btn feed-rail-btn-comments" data-action="comments" id="feedCommentsBtn">
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><use href="#ic-comment"/></svg>
        <span class="feed-rail-badge mono" id="feedCommentsCount" hidden></span>
      </button>
      <button type="button" class="feed-rail-btn" data-action="download" id="feedDownloadBtn">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
      </button>
      <button type="button" class="feed-rail-btn" data-action="info" id="feedInfoBtn">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
      </button>
      <button type="button" class="feed-rail-btn" data-action="sound" id="feedSoundBtn" hidden>
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><use href="#ic-volume"/></svg>
      </button>
    </div>
    <div class="feed-info" id="feedInfo">
      <div class="feed-info-author-row">
        <button type="button" class="feed-info-author" id="feedAuthorBtn"></button>
        <span class="feed-site-chip" id="feedSiteChip"></span>
      </div>
      <div class="feed-info-facts" id="feedFacts"></div>
      <div class="feed-info-tags" id="feedTagsRow"></div>
    </div>
    <div class="feed-burst-layer" id="feedBurstLayer"></div>
    <div class="feed-empty" id="feedEmpty" hidden>
      <div class="feed-empty-title">${t('feed.empty.title', 'Здесь пока пусто')}</div>
      <div class="feed-empty-text">${t('feed.empty.text', 'В текущих результатах нет постов.')}</div>
      <button type="button" class="feed-fallback-btn" id="feedEmptySearchBtn">${t('feed.empty.action', 'Изменить поиск')}</button>
    </div>
  `;

  document.body.appendChild(overlay);

  track = overlay.querySelector('#feedTrack');
  closeBtn = overlay.querySelector('#feedCloseBtn');
  counterEl = overlay.querySelector('#feedCounter');
  railEl = overlay.querySelector('#feedRail');
  infoEl = overlay.querySelector('#feedInfo');
  authorBtn = overlay.querySelector('#feedAuthorBtn');
  siteChip = overlay.querySelector('#feedSiteChip');
  factsEl = overlay.querySelector('#feedFacts');
  tagsRow = overlay.querySelector('#feedTagsRow');
  burstLayer = overlay.querySelector('#feedBurstLayer');
  emptyEl = overlay.querySelector('#feedEmpty');

  closeBtn.addEventListener('click', () => closeFeed());
  overlay.querySelector('#feedEmptySearchBtn').addEventListener('click', () => {
    closeFeed();
    deps.onOpenSearchDrawer?.();
  });

  railEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.feed-rail-btn');
    if (!btn) return;
    const post = currentPost();
    if (!post) return;
    switch (btn.dataset.action) {
      case 'like': performLike(post); break;
      case 'fav': performFav(post); break;
      case 'comments': commentsSheet?.openFor(post); break;
      case 'download': performDownload(post); break;
      case 'info': feedSheet.openFor(post); break;
      case 'sound': {
        const player = getActiveVideoPlayer();
        if (player) {
          player.toggleMuted();
          updateSoundButton();
        }
        break;
      }
    }
  });

  authorBtn.addEventListener('click', () => {
    const post = currentPost();
    if (!post) return;
    const raw = post.author || (post.tagDetails?.artist && post.tagDetails.artist[0]) || '';
    const clean = String(raw).split(',')[0].trim().replace(/^@/, '').replace(/^pixiv:/i, '').replace(/\s+/g, '_');
    if (!clean) return;
    closeFeed();
    deps.onAuthorSelect?.(clean);
  });

  tagsRow.addEventListener('click', (e) => {
    const chip = e.target.closest('.feed-tag-chip');
    if (!chip) return;
    const tag = chip.dataset.tag;
    if (!tag) return;
    if (chip.dataset.more) { feedSheet.openFor(currentPost()); return; }
    closeFeed();
    deps.onTagSelect?.(tag);
  });

  // Fallback card actions (archive slides, unplayable video).
  track.addEventListener('click', (e) => {
    const btn = e.target.closest('.feed-fallback-btn');
    if (!btn) return;
    const slide = btn.closest('.feed-slide');
    const idx = Number(slide?.dataset.index);
    const post = getPostList()[idx];
    if (!post) return;
    if (btn.dataset.action === 'open') {
      deps.onOpenViewer?.(idx);
    } else if (btn.dataset.action === 'download') {
      performDownload(post);
    }
  });

  // Scroll handler: rAF-throttled active-slide detection.
  track.addEventListener('scroll', () => {
    if (scrollRaf) return;
    scrollRaf = true;
    requestAnimationFrame(() => {
      scrollRaf = false;
      if (!isOpen) return;
      const h = track.clientHeight || 1;
      const idx = Math.round(track.scrollTop / h);
      if (idx !== getActiveIndex() && idx >= 0 && idx < getPostList().length) {
        setActiveIndex(idx);
      }
    });
  }, { passive: true });

  // Long-press fires the native context menu on touch devices; the feed has
  // its own long-press action and must not show the system one.
  overlay.addEventListener('contextmenu', (e) => e.preventDefault());

  gestures = createFeedGestures({
    host: overlay,
    track,
    getActiveSlide: () => track.querySelector('.feed-slide.is-active'),
    onTap: () => {
      // TikTok-style: on a video a tap toggles playback; on still slides it
      // toggles the chrome. "Clean screen" from the long-press sheet hides
      // the chrome explicitly.
      const player = getActiveVideoPlayer();
      if (player) {
        player.togglePlay();
        return;
      }
      setChromeHidden(!overlay.classList.contains('chrome-hidden'));
    },
    onLongPress: () => {
      haptic(25);
      const post = currentPost();
      if (post) openMoreSheet(post);
    },
    onLike: (x, y) => {
      const post = currentPost();
      if (!post) return;
      showHeartBurst(x, y);
      if (!isPostLiked(post.id)) performLike(post);
    },
    onClose: () => closeFeed()
  });

  feedSheet = initFeedSheet({
    onTagSelect: (tag) => deps.onTagSelect?.(tag),
    onAuthorSelect: (author) => deps.onAuthorSelect?.(author),
    onFavoriteAuthorToggle: () => deps.onFavoriteAuthorToggle?.(),
    onSwitchSiteAndSearch: (site, query) => deps.onSwitchSiteAndSearch?.(site, query)
  });

  commentsSheet = initFeedCommentsSheet({
    onOpen: () => suspendFeedPlayback('comments'),
    onClose: () => {
      resumeFeedPlayback('comments');
      overlay?.querySelector('#feedCommentsBtn')?.focus();
    },
    onCountChange: (count) => {
      const badge = overlay?.querySelector('#feedCommentsCount');
      if (!badge) return;
      if (count !== null && count > 0) {
        badge.textContent = count > 99 ? '99+' : String(count);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    },
    onOpenKeysSettings: () => deps.onOpenKeysSettings?.(),
    onTagSelect: (tag) => {
      closeFeed();
      deps.onTagSelect?.(tag);
    }
  });

  document.addEventListener('keydown', onKeydown);
  document.addEventListener('booru:langchange', refreshLabels);
  document.addEventListener('booru:settings-opened', () => suspendFeedPlayback('settings'));
  document.addEventListener('booru:settings-closed', () => resumeFeedPlayback('settings'));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) suspendFeedPlayback('hidden');
    else resumeFeedPlayback('hidden');
  });
}

function applyStaticLabels() {
  closeBtn.title = t('feed.close.title', 'Закрыть ленту');
  closeBtn.setAttribute('aria-label', closeBtn.title);
  const setBtn = (id, key, fallback) => {
    const btn = overlay.querySelector(id);
    if (!btn) return;
    btn.title = t(key, fallback);
    btn.setAttribute('aria-label', btn.title);
  };
  setBtn('#feedLikeBtn', 'viewer.like.title', 'Нравится');
  setBtn('#feedFavBtn', 'viewer.fav.title', 'Сохранить в закладки (Избранное)');
  setBtn('#feedCommentsBtn', 'viewer.commentsHeading', 'Комментарии');
  setBtn('#feedDownloadBtn', 'feed.download', 'Скачать');
  setBtn('#feedInfoBtn', 'viewer.tagsToggle.title', 'Теги и информация');
  updateSoundButton();
}

// Chrome visibility has two layers: the feed overlay chrome and the app
// bottom nav, which the "Clean screen" mode hides as well.
function setChromeHidden(hidden) {
  overlay.classList.toggle('chrome-hidden', hidden);
  document.body.classList.toggle('feed-clean', hidden);
}

function updateSoundButton() {
  if (!overlay) return;
  const btn = overlay.querySelector('#feedSoundBtn');
  if (!btn) return;
  const player = getActiveVideoPlayer();
  if (!player) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  const muted = player.getMuted();
  btn.querySelector('use').setAttribute('href', muted ? '#ic-mute' : '#ic-volume');
  const label = muted ? t('feed.sound.on', 'Включить звук') : t('feed.sound.off', 'Выключить звук');
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

// Playback pauses while a full-screen surface (settings) or another tab owns
// the screen. The reason set keeps settings and visibility from resuming each
// other too early.
function suspendFeedPlayback(reason) {
  if (!isOpen) return;
  playbackSuspendReasons.add(reason);
  if (playbackSuspendReasons.size !== 1) return;
  const player = getActiveVideoPlayer();
  playbackWasPlaying = Boolean(player && !player.isPaused());
  setSlidePlaying(track?.querySelector('.feed-slide.is-active'), false);
}

function resumeFeedPlayback(reason) {
  playbackSuspendReasons.delete(reason);
  if (!isOpen || playbackSuspendReasons.size > 0) return;
  const shouldPlay = playbackWasPlaying;
  playbackWasPlaying = false;
  if (shouldPlay) setSlidePlaying(track?.querySelector('.feed-slide.is-active'), true);
}

function refreshLabels() {
  if (!overlay) return;
  applyStaticLabels();
  const idx = getActiveIndex();
  if (idx >= 0) updateChromeForIndex(idx);
}

// ── Chrome updates ───────────────────────────────────────────────

function updateRailStates(post) {
  if (!post) return;
  const likeBtn = overlay.querySelector('#feedLikeBtn');
  const favBtn = overlay.querySelector('#feedFavBtn');
  const liked = isPostLiked(post.id);
  likeBtn.classList.toggle('active', liked);
  likeBtn.querySelector('use').setAttribute('href', liked ? '#ic-heart-filled' : '#ic-heart');
  const faved = isPostFavorite(post.id);
  favBtn.classList.toggle('active', faved);
  favBtn.querySelector('use').setAttribute('href', faved ? '#ic-bookmark-filled' : '#ic-bookmark');
}

function updateChromeForIndex(idx) {
  const list = getPostList();
  const post = list[idx];
  if (!post) return;

  counterEl.textContent = `${idx + 1} / ${list.length}`;

  const author = post.author || '';
  authorBtn.textContent = author || t('viewer.authorNotSpecified', 'автор не указан');
  authorBtn.classList.toggle('is-empty', !author);
  siteChip.textContent = post.siteName || post.site || '';

  const facts = [];
  if (post.width && post.height) facts.push(`${post.width}×${post.height}`);
  if (post.fileExt) facts.push(String(post.fileExt).toUpperCase());
  const rating = RATING_SHORT[String(post.rating || '').toLowerCase()];
  if (rating) facts.push(rating);
  if (Number(post.score) > 0) facts.push(`★ ${post.score}`);
  factsEl.innerHTML = facts.map(f => `<span class="feed-fact mono">${escapeHtml(f)}</span>`).join('');

  const tags = Array.isArray(post.tags) ? post.tags.filter(x => typeof x === 'string' && x.trim()) : [];
  const visible = tags.slice(0, 4);
  const more = tags.length - visible.length;
  tagsRow.innerHTML = visible.map(tag =>
    `<button type="button" class="feed-tag-chip" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
  ).join('') + (more > 0
    ? `<button type="button" class="feed-tag-chip feed-tag-more" data-more="1">+${more}</button>`
    : '');

  updateRailStates(post);
  const commentsBtn = overlay.querySelector('#feedCommentsBtn');
  const commentsBadge = overlay.querySelector('#feedCommentsCount');
  if (commentsBtn) commentsBtn.hidden = !isSiteCommentsSupported(post.site);
  if (commentsBadge) commentsBadge.hidden = true;
  updateSoundButton();
}

// ── Actions ──────────────────────────────────────────────────────

async function performLike(post) {
  const key = `like:${post.id}`;
  if (pendingMutations.has(key)) return;
  pendingMutations.add(key);
  haptic([15, 20]);
  const isLikedNow = toggleLikeLocally(post);
  updateRailStates(post);
  const toast = showToast(isLikedNow ? t('vw.likedToast', 'Понравилось (рекомендации обновлены)') : t('vw.likeRemovedToast', 'Лайк удален'));
  try {
    if (state.currentUser) {
      const result = await toggleLikePost(post, isLikedNow);
      if (!result?.success) throw new Error(result?.message || 'save failed');
    }
  } catch {
    toggleLikeLocally(post);
    updateRailStates(post);
    toast?.dismiss?.();
    showToast(t('vw.likeFailed', 'Не удалось сохранить лайк'), 'error');
  } finally {
    pendingMutations.delete(key);
  }
  deps.onFavoriteToggle?.();
}

async function performFav(post) {
  const key = `fav:${post.id}`;
  if (pendingMutations.has(key)) return;
  pendingMutations.add(key);
  haptic([15, 25, 15]);
  const wasFavorite = isPostFavorite(post.id);
  const isFavoriteNow = toggleFavoriteLocally(post);
  updateRailStates(post);
  showToast(isFavoriteNow ? t('vw.savedToFavs', 'Сохранено в закладки') : t('vw.removedFromFavs', 'Удалено из закладок'));
  if (deps.onFavoriteToggle) deps.onFavoriteToggle();
  try {
    if (state.currentUser) {
      const res = await toggleFavoritePost(post, isFavoriteNow);
      if (!res?.success) throw new Error(res?.message || 'favorite failed');
    }
  } catch {
    toggleFavoriteLocally(post);
    updateRailStates(post);
    if (deps.onFavoriteToggle) deps.onFavoriteToggle();
    showToast(t('gal.favoriteFailed', 'Не удалось изменить закладки'), 'error');
  } finally {
    pendingMutations.delete(key);
  }
}

async function performDislike(post) {
  const key = `dislike:${post.id}`;
  if (pendingMutations.has(key)) return;
  pendingMutations.add(key);
  haptic(20);

  const previousPosts = state.posts;
  const previousDisplayed = state.displayedPosts;
  const previousIndex = getActiveIndex();
  const isDislikedNow = toggleDislikeLocally(post);
  const toast = showToast(isDislikedNow
    ? t('vw.postHiddenToast', 'Пост скрыт (рекомендации обновлены)')
    : t('vw.unhiddenToast', 'Скрытие отменено'));

  if (isDislikedNow) {
    // The feed list is derived from displayedPosts, and the gallery reads
    // state.posts. Remove from both or the hidden post comes back on the next
    // gallery render.
    const withoutPost = (list) => (Array.isArray(list) ? list.filter(p => p && p.id !== post.id) : list);
    state.posts = withoutPost(previousPosts);
    state.displayedPosts = withoutPost(previousDisplayed);
    deps.onDislikeToggle?.(post, true);
    if (isOpen) {
      const next = deps.getList() || [];
      rebuildFeed(next, Math.min(Math.max(previousIndex, 0), Math.max(0, next.length - 1)));
    }
  }

  try {
    // Anonymous visitors keep dislikes in localStorage only: the server
    // collection is shared by every visitor of the root data namespace.
    if (state.currentUser) {
      const result = await toggleDislikeApi(post, isDislikedNow);
      if (!result?.success) throw new Error(result?.message || 'hide failed');
    }
  } catch {
    toggleDislikeLocally(post);
    if (isDislikedNow) {
      state.posts = previousPosts;
      state.displayedPosts = previousDisplayed;
      deps.onDislikeToggle?.(post, false);
      if (isOpen) {
        const restored = deps.getList() || [];
        rebuildFeed(restored, Math.min(Math.max(previousIndex, 0), Math.max(0, restored.length - 1)));
      }
    }
    toast?.dismiss?.();
    showToast(t('vw.hideFailed', 'Не удалось скрыть пост'), 'error');
  } finally {
    pendingMutations.delete(key);
  }
}

function performDownload(post) {
  const item = getVisibleMediaItem(post);
  downloadSingleMedia(item, post);
}

function performSimilar(post) {
  deps.onFindSimilar?.(post);
}

function performOpenSite(post) {
  const url = getPostSiteUrl(post);
  if (!url) {
    showToast(t('feed.noSiteLink', 'Ссылка на пост недоступна'));
    return;
  }
  window.open(url, '_blank', 'noopener');
}

async function performCopyLink(post) {
  const url = getPostSiteUrl(post) || window.location.href;
  const ok = await copyToClipboard(url);
  showToast(ok ? `${t('feed.copied', 'Скопировано: ')}${url}` : t('feed.copyFailed', 'Не удалось скопировать'), ok ? 'info' : 'error');
}

// ── Sheets ───────────────────────────────────────────────────────

function openMoreSheet(post) {
  const chromeHidden = overlay.classList.contains('chrome-hidden');
  openActionSheet(t('feed.more.title', 'Ещё'), [
    { label: t('feed.more.dislike', 'Не интересно'), icon: '#ic-dislike', action: async () => { closeActionSheet(); await performDislike(post); } },
    { label: chromeHidden ? t('feed.more.showUi', 'Показать интерфейс') : t('feed.more.clean', 'Чистый экран'), icon: '#ic-eye', action: () => {
      closeActionSheet();
      setChromeHidden(!chromeHidden);
    } },
    { label: t('feed.more.similar', 'Похожие посты'), icon: '#ic-compass', action: () => { closeActionSheet(); performSimilar(post); } },
    { label: t('feed.openOnSite', 'Открыть на сайте'), icon: '#ic-external', action: () => { closeActionSheet(); performOpenSite(post); } },
    { label: t('feed.copyLink', 'Скопировать ссылку'), icon: '#ic-link', action: () => { closeActionSheet(); performCopyLink(post); } }
  ]);
}

export function openQuickActions(post) {
  if (!post) return;
  const liked = isPostLiked(post.id);
  const faved = isPostFavorite(post.id);
  openActionSheet(t('feed.quick.title', 'Действия'), [
    { label: liked ? t('gal.unlike.title', 'Убрать лайк') : t('gal.like.title', 'Нравится'), icon: liked ? '#ic-heart-filled' : '#ic-heart', action: async () => { closeActionSheet(); await performLike(post); } },
    { label: faved ? t('gal.unfav.title', 'Удалить из закладок') : t('gal.fav.title', 'Сохранить в закладки'), icon: faved ? '#ic-bookmark-filled' : '#ic-bookmark', action: async () => { closeActionSheet(); await performFav(post); } },
    { label: t('batch.actionSelect', 'Выбрать этот и другие...'), icon: '#ic-select', action: () => {
      closeActionSheet();
      import('../modules/batchSelection.js').then(m => {
        m.batchSelection.toggleSelectionMode(true);
        const cardEl = document.querySelector(`.media-card[data-post-id="${post.id}"]`);
        m.batchSelection.togglePostSelection(post, cardEl);
      }).catch(() => {});
    } },
    { label: t('feed.download', 'Скачать'), icon: 'download', action: () => { closeActionSheet(); performDownload(post); } },
    { label: t('feed.more.dislike', 'Не интересно'), icon: '#ic-dislike', action: async () => { closeActionSheet(); await performDislike(post); } },
    { label: t('feed.quick.openFeed', 'Открыть в ленте'), icon: '#ic-album', action: () => {
      closeActionSheet();
      const list = deps.getList() || [];
      const idx = list.findIndex(p => p && (p.id === post.id || p.originalId === post.originalId));
      openFeed(idx >= 0 ? idx : 0);
    } }
  ]);
}

function openActionSheet(title, items) {
  closeActionSheet();
  const el = document.createElement('div');
  el.className = 'feed-sheet feed-action-sheet open';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', title);

  const rows = items.map((item, i) => `
    <button type="button" class="feed-action-row" data-row="${i}">
      <span class="feed-action-icon">${renderActionIcon(item.icon)}</span>
      <span class="feed-action-label">${escapeHtml(item.label)}</span>
    </button>
  `).join('');

  el.innerHTML = `
    <div class="feed-sheet-backdrop" data-close="1"></div>
    <div class="feed-sheet-panel">
      <div class="feed-sheet-handle"></div>
      <div class="feed-sheet-header">
        <h3 class="feed-sheet-title">${escapeHtml(title)}</h3>
        <button type="button" class="feed-sheet-close" data-close="1" aria-label="${t('modal.close', 'Закрыть')}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="feed-sheet-body feed-action-list">${rows}</div>
    </div>
  `;
  document.body.appendChild(el);
  actionSheet = el;
  const openedAt = Date.now();

  el.addEventListener('click', (e) => {
    // Ignore the synthetic click that follows a long-press release (belt and
    // braces: gallery.js already cancels it on touchend).
    if (Date.now() - openedAt < 350) return;
    if (e.target.closest('[data-close]')) { closeActionSheet(); return; }
    const row = e.target.closest('.feed-action-row');
    if (row) items[Number(row.dataset.row)]?.action?.();
  });

  // Touch devices pop the native context menu on a long hold; while the sheet
  // is up it must not appear over it.
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

function renderActionIcon(icon) {
  if (icon === 'download') {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
  }
  return `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><use href="${icon}"/></svg>`;
}

function closeActionSheet() {
  if (actionSheet) {
    actionSheet.remove();
    actionSheet = null;
  }
}

function isActionSheetOpen() {
  return Boolean(actionSheet);
}

function showHeartBurst(x, y) {
  if (!burstLayer) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const el = document.createElement('span');
  el.className = 'feed-heart-burst' + (reduced ? ' reduced' : '');
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.innerHTML = '<svg width="88" height="88" viewBox="0 0 24 24" aria-hidden="true"><use href="#ic-heart-filled"/></svg>';
  burstLayer.appendChild(el);
  setTimeout(() => el.remove(), reduced ? 300 : 750);
}

// ── Keyboard ─────────────────────────────────────────────────────

function onKeydown(e) {
  if (!isOpen) {
    if (isActionSheetOpen() && e.key === 'Escape') closeActionSheet();
    return;
  }
  if (e.key === 'Escape') {
    if (commentsSheet?.isOpen()) { commentsSheet.close(); return; }
    if (feedSheet.isOpen()) { feedSheet.close(); return; }
    if (isActionSheetOpen()) { closeActionSheet(); return; }
    closeFeed();
    return;
  }
  const activeTag = document.activeElement?.tagName;
  if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const idx = getActiveIndex() + (e.key === 'ArrowDown' ? 1 : -1);
    scrollToIndex(idx, true);
    return;
  }
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && feedSheet.isOpen() === false) {
    const slide = track.querySelector('.feed-slide.is-active');
    const carousel = slide?.querySelector('.feed-carousel');
    if (carousel) {
      e.preventDefault();
      carousel.scrollBy({ left: (e.key === 'ArrowRight' ? 1 : -1) * carousel.clientWidth, behavior: 'smooth' });
    }
  }
}

function scrollToIndex(idx, smooth) {
  const len = getPostList().length;
  if (idx < 0 || idx >= len) return;
  const h = track.clientHeight || 1;
  track.scrollTo({ top: idx * h, behavior: smooth ? 'smooth' : 'auto' });
}

// ── Lifecycle ────────────────────────────────────────────────────

export function initFeed(hooks) {
  deps = hooks;
  buildOverlay();
  applyStaticLabels();

  initSlides({
    trackEl: track,
    hooks: {
      renderSlide: (node, idx) => {
        renderSlideContent(node, getPostList()[idx]);
      },
      onSlideCreated: () => {},
      onMediaStateChange: () => updateSoundButton(),
      onSlideDispose: (node) => {
        if (node._feedVideo) { node._feedVideo.destroy(); node._feedVideo = null; }
        if (Array.isArray(node._feedCarouselPages)) {
          node._feedCarouselPages.forEach((page) => {
            if (page._feedVideo) { page._feedVideo.destroy(); page._feedVideo = null; }
          });
        }
        node._feedImg = null;
      },
      onActiveChange: (idx, prevNode) => {
        if (commentsSheet?.isOpen()) commentsSheet.close();
        setSlidePlaying(prevNode, false);
        const cur = track.querySelector(`.feed-slide[data-index="${idx}"]`);
        setSlidePlaying(cur, true);
        gestures?.onActiveSlideChange(cur);
        updateChromeForIndex(idx);
        const post = getPostList()[idx];
        if (post) {
          if (post.id) {
            markPostViewed(post.id);
            recordPostHistory(post);
            recordSessionInteraction(post, 'view');
          }
          if (openedInitialized && post.originalId != null && post.originalId !== lastNotifiedId) {
            lastNotifiedId = post.originalId;
            notifyFeedMoved(post.originalId);
          }
        }
      },
      onEmpty: () => showEmptyState(true),
      onNearEnd: () => deps.onLoadMore?.()
    }
  });

  return {
    openFeed,
    closeFeed,
    openQuickActions,
    onListChanged,
    isFeedOpen,
    getFeedFrameIndex
  };
}

function showEmptyState(show) {
  emptyEl.hidden = !show;
  infoEl.style.display = show ? 'none' : '';
  railEl.style.display = show ? 'none' : '';
}

/**
 * Called by app.js after the results list grows (infinite scroll): extends
 * the feed with the new posts without touching the scroll position.
 */
export function onListChanged() {
  if (!isOpen) return;
  syncList(deps.getList() || []);
  const idx = getActiveIndex();
  if (idx >= 0) updateChromeForIndex(idx);
}

/**
 * Opens the feed at the given index in the current results list.
 * @param {number} index
 * @param {{ fromHistory?: boolean }} [opts]
 */
export function openFeed(index = 0, opts = {}) {
  buildOverlay();
  const wasOpen = isOpen;
  let list = deps.getList() || [];
  let startIndex = index;
  if (opts.directPost) {
    const found = list.findIndex(p => p && (p.id === opts.directPost.id || (p.originalId && p.originalId === opts.directPost.originalId)));
    if (found >= 0) {
      startIndex = found;
    } else {
      list = [opts.directPost];
      startIndex = 0;
    }
  }
  isOpen = true;
  openedInitialized = false;
  lastNotifiedId = null;
  playbackSuspendReasons.clear();
  playbackWasPlaying = false;
  closeActionSheet();

  overlay.classList.add('open');
  overlay.classList.remove('chrome-hidden');
  document.body.classList.remove('feed-clean');
  document.body.classList.add('feed-open');
  if (!wasOpen) lockBodyScroll();

  rebuildFeed(list, Math.max(0, Math.min(startIndex, Math.max(0, list.length - 1))));

  if (list.length === 0) {
    showEmptyState(true);
  } else {
    showEmptyState(false);
    const post = getPostList()[Math.max(0, Math.min(startIndex, list.length - 1))];
    if (post && post.originalId != null) {
      if (opts.fromHistory) {
        adoptFeedUrl(post.originalId);
      } else if (wasOpen) {
        adoptFeedUrl(post.originalId);
        notifyFeedMoved(post.originalId);
      } else {
        notifyFeedOpened(post.originalId);
      }
      lastNotifiedId = post.originalId;
    }
  }
  openedInitialized = true;
  applyStaticLabels();
  if (list.length > 0) closeBtn.focus();
}

export function closeFeed(options = {}) {
  if (!isOpen) return;
  isOpen = false;
  openedInitialized = false;
  overlay.classList.remove('open');
  document.body.classList.remove('feed-clean');
  document.body.classList.remove('feed-open');
  unlockBodyScroll();
  commentsSheet?.close();
  commentsSheet?.clear();
  feedSheet.close();
  closeActionSheet();
  gestures?.onActiveSlideChange(null);
  disposeAll();
  lastNotifiedId = null;
  playbackSuspendReasons.clear();
  playbackWasPlaying = false;
  notifyFeedClosed(options);
}

export function getFeedFrameIndex() {
  return getActiveIndex();
}

export { isFeedOpen };
