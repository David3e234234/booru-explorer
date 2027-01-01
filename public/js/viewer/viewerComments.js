import {
  fetchPostComments,
  createPostComment,
  votePostComment,
  deletePostComment,
  getProxiedUrl,
  shouldProxyMedia
} from '../api.js';
import { escapeHtml, toSafeHttpUrl, getPostSiteUrl, showToast, showActionToast, haptic } from '../modules/uiUtils.js';
import { t, getLang } from '../i18n.js';
import { formatCommentBody, formatCommentTime, buildReplyQuote } from './commentFormatting.js';

const UNSUPPORTED_COMMENT_SITES = new Set(['tbib', 'pawchive']);
const SUPPORTED_COMMENT_SITES = new Set([
  'danbooru', 'yandere', 'konachan', 'rule34', 'paheal',
  'gelbooru', 'safebooru', 'xbooru', 'hypnohub', 'rule34video', 'kemono'
]);

const COMMENT_MAX_LENGTH = 4000;
const CHAR_COUNT_THRESHOLD = 3200;

let instanceCounter = 0;

export function isSiteCommentsSupported(site) {
  const s = String(site || '').trim().toLowerCase();
  if (!s || UNSUPPORTED_COMMENT_SITES.has(s)) return false;
  return SUPPORTED_COMMENT_SITES.has(s);
}

function getInitials(name) {
  const clean = String(name || '?').trim();
  if (!clean) return '?';
  return clean.slice(0, 2).toUpperCase();
}

function flattenComments(list, map = new Map()) {
  if (!Array.isArray(list)) return map;
  for (const item of list) {
    if (!item) continue;
    map.set(String(item.id), item);
    if (Array.isArray(item.replies) && item.replies.length > 0) {
      flattenComments(item.replies, map);
    }
  }
  return map;
}

function countTree(list) {
  if (!Array.isArray(list)) return 0;
  let total = 0;
  for (const item of list) {
    if (!item) continue;
    total += 1;
    if (Array.isArray(item.replies) && item.replies.length > 0) {
      total += countTree(item.replies);
    }
  }
  return total;
}

function removeFromTree(list, id) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(c => String(c?.id) !== String(id))
    .map(c => (Array.isArray(c.replies) && c.replies.length > 0
      ? { ...c, replies: removeFromTree(c.replies, id) }
      : c));
}

function resolveAvatarSrc(url, site) {
  const safe = toSafeHttpUrl(url || '');
  if (!safe) return '';
  if (safe.startsWith('/api/')) return safe;
  return shouldProxyMedia({ site, url: safe, type: 'thumbnail' }) ? getProxiedUrl(safe, site) : safe;
}

export function createCommentsController({
  containerEl,
  onCountChange,
  onOpenKeysSettings,
  onTagSelect,
  onCapabilitiesChange,
  showHeader = true
} = {}) {
  const uid = ++instanceCounter;
  let currentPost = null;
  let currentPostKey = '';
  let abortController = null;
  let requestSeq = 0;
  let comments = [];
  let capabilities = null;
  let needsAuth = false;
  let authMessage = '';
  let errorMessage = '';
  let loading = false;
  let submitting = false;
  let statusMessage = '';
  let draftText = '';
  const pendingVotes = new Set();
  const pendingDeletes = new Set();
  let confirmDeleteId = null;
  let confirmDeleteTimer = null;

  function clearConfirmDelete() {
    confirmDeleteId = null;
    if (confirmDeleteTimer) {
      clearTimeout(confirmDeleteTimer);
      confirmDeleteTimer = null;
    }
  }

  function postKeyOf(post) {
    if (!post) return '';
    return `${String(post.site || '').toLowerCase()}:${String(post.originalId || post.id || '')}`;
  }

  function renderAvatar(comment, site) {
    const initials = escapeHtml(getInitials(comment.author));
    const avatarSrc = resolveAvatarSrc(comment.avatarUrl, site);
    if (!avatarSrc) {
      return `<div class="comment-avatar comment-avatar-initials" aria-hidden="true">${initials}</div>`;
    }
    return `<div class="comment-avatar" data-initials="${initials}" aria-hidden="true"><img src="${escapeHtml(avatarSrc)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>`;
  }

  function renderCommentItem(comment, site, depth = 0) {
    const id = String(comment.id || '');
    const author = escapeHtml(comment.author || 'Anonymous');
    const levelBadge = comment.authorLevel
      ? `<span class="comment-level-badge">${escapeHtml(comment.authorLevel)}</span>`
      : '';
    const stickyBadge = comment.isSticky
      ? `<span class="comment-sticky-badge">${escapeHtml(t('comments.sticky', 'Закреплено'))}</span>`
      : '';
    const timeInfo = formatCommentTime(comment.createdAt, comment.createdAtRaw, getLang());
    const timeHtml = timeInfo.datetime
      ? `<time class="comment-time" datetime="${escapeHtml(timeInfo.datetime)}" title="${escapeHtml(timeInfo.title)}">${escapeHtml(timeInfo.text)}</time>`
      : (timeInfo.text ? `<span class="comment-time">${escapeHtml(timeInfo.text)}</span>` : '');

    const bodyHtml = formatCommentBody(comment.body, site);
    const showVoteControls = Boolean(capabilities?.canVote);
    const showReadOnlyScore = !showVoteControls && Number.isFinite(comment.score);
    const showReply = Boolean(capabilities?.canReply && capabilities?.hasCredentials);
    const showDelete = Boolean(capabilities?.canDeleteOwn && capabilities?.hasCredentials && comment.isOwn);
    const userVote = Number(comment.userVote || 0);
    const isConfirmingDelete = confirmDeleteId === id;

    let actionsHtml = '';
    if (showVoteControls || showReadOnlyScore || showReply || showDelete) {
      const voteHtml = showVoteControls
        ? `<div class="comment-vote-group" role="group" aria-label="${escapeHtml(t('comments.voteGroup', 'Оценка комментария'))}">
            <button type="button" class="comment-vote-btn comment-vote-up ${userVote === 1 ? 'is-active' : ''}" data-action="vote" data-dir="up" data-comment-id="${escapeHtml(id)}" aria-pressed="${userVote === 1 ? 'true' : 'false'}" aria-label="${escapeHtml(t('comments.upvote', 'Нравится'))}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polyline points="6 15 12 9 18 15"/></svg>
            </button>
            <span class="comment-score mono-num ${Number(comment.score) > 0 ? 'is-pos' : (Number(comment.score) < 0 ? 'is-neg' : '')}">${Number.isFinite(comment.score) ? comment.score : 0}</span>
            <button type="button" class="comment-vote-btn comment-vote-down ${userVote === -1 ? 'is-active' : ''}" data-action="vote" data-dir="down" data-comment-id="${escapeHtml(id)}" aria-pressed="${userVote === -1 ? 'true' : 'false'}" aria-label="${escapeHtml(t('comments.downvote', 'Не нравится'))}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
          </div>`
        : (showReadOnlyScore
          ? `<span class="comment-score-static mono-num" title="${escapeHtml(t('comments.scoreReadOnly', 'Рейтинг на сайте'))}">${comment.score > 0 ? '+' : ''}${comment.score}</span>`
          : '');

      const replyHtml = showReply
        ? `<button type="button" class="comment-action-btn comment-reply-btn" data-action="reply" data-comment-id="${escapeHtml(id)}">
            ${escapeHtml(t('comments.reply', 'Ответить'))}
          </button>`
        : '';

      const deleteHtml = showDelete
        ? `<button type="button" class="comment-action-btn comment-delete-btn ${isConfirmingDelete ? 'is-confirming' : ''}" data-action="delete" data-comment-id="${escapeHtml(id)}">
            ${escapeHtml(isConfirmingDelete ? t('comments.confirmDelete', 'Точно удалить?') : t('comments.delete', 'Удалить'))}
          </button>`
        : '';

      actionsHtml = `<div class="comment-actions">${voteHtml}${replyHtml}${deleteHtml}</div>`;
    }

    const repliesHtml = (Array.isArray(comment.replies) && comment.replies.length > 0)
      ? `<ol class="comment-replies ${depth >= 3 ? 'is-depth-clamped' : ''}" role="list">${comment.replies.map(r => renderCommentItem(r, site, depth + 1)).join('')}</ol>`
      : '';

    const itemClasses = [
      'comment-item',
      comment.isSticky ? 'is-sticky' : '',
      comment.isOwn ? 'is-own' : ''
    ].filter(Boolean).join(' ');

    return `<li class="${itemClasses}" id="booru-comment-${uid}-${escapeHtml(id)}" data-comment-id="${escapeHtml(id)}">
      <div class="comment-head">
        ${renderAvatar(comment, site)}
        <div class="comment-meta">
          <div class="comment-author-row">
            <span class="comment-author">${author}</span>
            ${levelBadge}
            ${stickyBadge}
          </div>
          <div class="comment-submeta">
            ${timeHtml}
            <span class="comment-id mono-num">#${escapeHtml(id)}</span>
          </div>
        </div>
      </div>
      <div class="comment-body">${bodyHtml}</div>
      ${actionsHtml}
      ${repliesHtml}
    </li>`;
  }

  function renderComposer() {
    if (!currentPost || !capabilities?.supported) return '';
    const siteName = capabilities.siteName || currentPost.siteName || currentPost.site || '';
    const siteUrl = getPostSiteUrl(currentPost);
    const safeSiteUrl = toSafeHttpUrl(siteUrl);

    if (capabilities.canPost && capabilities.hasCredentials) {
      const textareaId = `commentInput-${uid}`;
      const len = draftText.length;
      const showCounter = len >= CHAR_COUNT_THRESHOLD;
      return `<form class="comment-composer" data-role="composer">
        <label class="visually-hidden" for="${textareaId}">${escapeHtml(t('comments.inputLabel', 'Текст комментария'))}</label>
        <textarea id="${textareaId}" class="comment-textarea" maxlength="${COMMENT_MAX_LENGTH}" rows="3" placeholder="${escapeHtml(t('comments.inputPlaceholder', 'Написать комментарий на {site}...').replace('{site}', siteName))}" required ${submitting ? 'disabled' : ''}>${escapeHtml(draftText)}</textarea>
        <div class="comment-composer-bar">
          <span class="comment-composer-hint">${escapeHtml(t('comments.submitHint', 'Ctrl+Enter — отправить'))}</span>
          <div class="comment-composer-right">
            ${showCounter ? `<span class="comment-char-count mono-num ${len >= COMMENT_MAX_LENGTH ? 'is-limit' : ''}">${len}/${COMMENT_MAX_LENGTH}</span>` : ''}
            <button type="submit" class="comment-submit-btn" ${submitting ? 'disabled' : ''}>
              ${escapeHtml(submitting ? t('comments.sending', 'Отправка...') : t('comments.send', 'Отправить'))}
            </button>
          </div>
        </div>
      </form>`;
    }

    if (capabilities.canPost && !capabilities.hasCredentials) {
      return `<div class="comment-footer-note">
        <span>${escapeHtml(capabilities.authHint || t('comments.loginToPost', 'Добавьте ключи в Настройках, чтобы комментировать на {site}.').replace('{site}', siteName))}</span>
        <div class="comment-footer-actions">
          <button type="button" class="comment-link-btn" data-action="open-keys">${escapeHtml(t('comments.openKeys', 'Открыть Ключи'))}</button>
          ${safeSiteUrl ? `<a class="comment-ext-link" href="${escapeHtml(safeSiteUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('comments.openOnSite', 'На сайт'))} ↗</a>` : ''}
        </div>
      </div>`;
    }

    // Read-only boards: honest quiet link to comment directly on the portal
    const readOnlyLabel = capabilities.site === 'kemono'
      ? t('comments.archivedNote', 'Архивные комментарии (только чтение)')
      : t('comments.readOnlyNote', 'Комментирование доступно только на {site}').replace('{site}', siteName);
    return `<div class="comment-footer-note is-readonly">
      <span>${escapeHtml(readOnlyLabel)}</span>
      ${safeSiteUrl ? `<a class="comment-ext-link" href="${escapeHtml(safeSiteUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('comments.commentOnSite', 'Открыть на {site}').replace('{site}', siteName))} ↗</a>` : ''}
    </div>`;
  }

  function render() {
    if (!containerEl) return;
    if (!currentPost || !isSiteCommentsSupported(currentPost.site)) {
      containerEl.innerHTML = '';
      return;
    }

    const site = capabilities?.site || String(currentPost.site || '').toLowerCase();
    const siteName = capabilities?.siteName || currentPost.siteName || currentPost.site || '';
    const totalCount = countTree(comments);
    const siteUrl = toSafeHttpUrl(getPostSiteUrl(currentPost));

    const headerHtml = showHeader
      ? `<div class="comments-toolbar">
          <div class="comments-toolbar-meta">
            <span class="comments-source-pill">${escapeHtml(siteName)}</span>
            ${!loading && !needsAuth && !errorMessage ? `<span class="comments-count-label mono-num">${totalCount}</span>` : ''}
            ${capabilities && !capabilities.canPost && !needsAuth ? `<span class="comments-mode-label">${escapeHtml(t('comments.readOnlyBadge', 'только чтение'))}</span>` : ''}
          </div>
          <button type="button" class="comments-refresh-btn" data-action="refresh" ${loading ? 'disabled' : ''} title="${escapeHtml(t('comments.refresh', 'Обновить комментарии'))}" aria-label="${escapeHtml(t('comments.refresh', 'Обновить комментарии'))}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.3"/><polyline points="21 3 21 9 15 9"/></svg>
          </button>
        </div>`
      : '';

    let bodyHtml = '';
    if (loading) {
      bodyHtml = `<div class="comments-skeleton-list" aria-busy="true" aria-label="${escapeHtml(t('comments.loading', 'Загрузка комментариев...'))}">
        <div class="comment-skeleton"><div class="skel-row"><span class="skel-avatar"></span><span class="skel-line skel-short"></span></div><span class="skel-line"></span><span class="skel-line skel-med"></span></div>
        <div class="comment-skeleton"><div class="skel-row"><span class="skel-avatar"></span><span class="skel-line skel-short"></span></div><span class="skel-line skel-med"></span></div>
      </div>`;
    } else if (needsAuth) {
      bodyHtml = `<div class="comments-notice">
        <p>${escapeHtml(authMessage || t('comments.rule34NeedAuth', 'Для чтения комментариев нужны API ключ и User ID в Настройках → Ключи.'))}</p>
        <div class="comments-notice-actions">
          <button type="button" class="comment-submit-btn" data-action="open-keys">${escapeHtml(t('comments.openKeys', 'Открыть Ключи'))}</button>
          ${siteUrl ? `<a class="comment-ext-link" href="${escapeHtml(siteUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('comments.commentOnSite', 'Открыть на {site}').replace('{site}', siteName))} ↗</a>` : ''}
        </div>
      </div>`;
    } else if (errorMessage) {
      bodyHtml = `<div class="comments-notice is-error">
        <p>${escapeHtml(errorMessage)}</p>
        <div class="comments-notice-actions">
          <button type="button" class="comment-submit-btn" data-action="refresh">${escapeHtml(t('vw.retry', 'Повторить'))}</button>
          ${siteUrl ? `<a class="comment-ext-link" href="${escapeHtml(siteUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('comments.openOnSite', 'На сайт'))} ↗</a>` : ''}
        </div>
      </div>`;
    } else if (comments.length === 0) {
      bodyHtml = `<div class="comments-empty">${escapeHtml(t('comments.empty', 'Комментариев пока нет.'))}</div>`;
    } else {
      bodyHtml = `<ol class="comments-list" role="list">${comments.map(c => renderCommentItem(c, site, 0)).join('')}</ol>`;
    }

    const composerHtml = (!loading && !needsAuth && !errorMessage) ? renderComposer() : '';
    const liveHtml = `<div class="visually-hidden" aria-live="polite">${escapeHtml(statusMessage)}</div>`;

    containerEl.innerHTML = `<div class="comments-panel">${headerHtml}${bodyHtml}${composerHtml}${liveHtml}</div>`;
  }

  function notifyCount() {
    if (typeof onCountChange === 'function') {
      onCountChange(loading || needsAuth || errorMessage ? null : countTree(comments), {
        supported: Boolean(currentPost && isSiteCommentsSupported(currentPost.site)),
        needsAuth,
        loading
      });
    }
  }

  async function loadForPost(post, { refresh = false } = {}) {
    if (!containerEl) return;
    if (!post || !isSiteCommentsSupported(post.site)) {
      clear();
      return;
    }

    const nextKey = postKeyOf(post);
    const samePost = nextKey === currentPostKey;
    if (!refresh && samePost && !errorMessage && (loading || capabilities)) {
      return;
    }

    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    clearConfirmDelete();

    if (!samePost) {
      draftText = '';
      comments = [];
      capabilities = null;
    }

    currentPost = post;
    currentPostKey = nextKey;
    loading = true;
    needsAuth = false;
    authMessage = '';
    errorMessage = '';
    statusMessage = '';

    const seq = ++requestSeq;
    abortController = new AbortController();
    render();
    notifyCount();

    try {
      const data = await fetchPostComments(post, { refresh, signal: abortController.signal });
      if (seq !== requestSeq) return;
      loading = false;
      capabilities = data.capabilities || null;
      if (typeof onCapabilitiesChange === 'function') onCapabilitiesChange(capabilities);

      if (data.supported === false) {
        comments = [];
        needsAuth = false;
        containerEl.innerHTML = '';
        notifyCount();
        return;
      }

      needsAuth = Boolean(data.needsAuth);
      authMessage = data.authMessage || '';
      comments = Array.isArray(data.comments) ? data.comments : [];
      render();
      notifyCount();
    } catch (err) {
      if (err?.name === 'AbortError' || seq !== requestSeq) return;
      loading = false;
      errorMessage = err?.message || t('comments.loadFailed', 'Не удалось загрузить комментарии');
      render();
      notifyCount();
    }
  }

  function refresh() {
    if (!currentPost) return;
    return loadForPost(currentPost, { refresh: true });
  }

  function clear() {
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    requestSeq++;
    clearConfirmDelete();
    currentPost = null;
    currentPostKey = '';
    comments = [];
    capabilities = null;
    needsAuth = false;
    authMessage = '';
    errorMessage = '';
    loading = false;
    submitting = false;
    draftText = '';
    statusMessage = '';
    if (containerEl) containerEl.innerHTML = '';
    if (typeof onCountChange === 'function') onCountChange(null, { supported: false, needsAuth: false, loading: false });
  }

  async function handleSubmit() {
    if (!currentPost || submitting || !capabilities?.canPost) return;
    const textarea = containerEl.querySelector('.comment-textarea');
    const body = (textarea ? textarea.value : draftText).trim();
    if (!body) return;
    draftText = body;
    submitting = true;
    render();

    try {
      const site = capabilities.site || currentPost.site;
      const postId = currentPost.originalId || currentPost.id;
      const res = await createPostComment({ site, postId, body });
      if (!res?.success) throw new Error(res?.message || t('comments.sendFailed', 'Не удалось отправить комментарий'));

      draftText = '';
      submitting = false;
      statusMessage = t('comments.sent', 'Комментарий отправлен');
      haptic(15);
      showToast(statusMessage, 'success');

      if (res.comment && site === 'danbooru') {
        comments = [...comments, res.comment];
        render();
        notifyCount();
      } else {
        await loadForPost(currentPost, { refresh: true });
      }
    } catch (err) {
      submitting = false;
      render();
      showToast(err?.message || t('comments.sendFailed', 'Не удалось отправить комментарий'), 'error');
    }
  }

  async function handleVote(commentId, dir) {
    if (!currentPost || !capabilities?.canVote) return;
    if (!capabilities.hasCredentials) {
      showActionToast(
        t('comments.voteNeedCreds', 'Укажите логин и API ключ Danbooru'),
        t('comments.openKeysShort', 'Ключи'),
        () => onOpenKeysSettings?.()
      );
      return;
    }

    const voteKey = `${currentPostKey}:${commentId}`;
    if (pendingVotes.has(voteKey)) return;

    const commentMap = flattenComments(comments);
    const target = commentMap.get(String(commentId));
    if (!target) return;

    const desired = dir === 'up' ? 1 : -1;
    const prevVote = Number(target.userVote || 0);
    const prevScore = Number.isFinite(target.score) ? Number(target.score) : 0;
    const nextVote = prevVote === desired ? 0 : desired;
    const nextScore = prevScore + (nextVote - prevVote);

    pendingVotes.add(voteKey);
    target.userVote = nextVote;
    target.score = nextScore;
    haptic(12);
    render();

    try {
      const res = await votePostComment({
        site: capabilities.site || currentPost.site,
        postId: currentPost.originalId || currentPost.id,
        commentId,
        score: nextVote
      });
      if (!res?.success) throw new Error(res?.message || t('comments.voteFailed', 'Не удалось сохранить голос'));
      statusMessage = nextVote === 0
        ? t('comments.voteRemoved', 'Голос убран')
        : (nextVote === 1 ? t('comments.upvoted', 'Оценено положительно') : t('comments.downvoted', 'Оценено отрицательно'));
    } catch (err) {
      target.userVote = prevVote;
      target.score = prevScore;
      render();
      showToast(err?.message || t('comments.voteFailed', 'Не удалось сохранить голос'), 'error');
    } finally {
      pendingVotes.delete(voteKey);
    }
  }

  function handleReply(commentId) {
    const target = flattenComments(comments).get(String(commentId));
    if (!target) return;
    const site = capabilities?.site || currentPost?.site || '';
    const quote = buildReplyQuote(target, site);
    draftText = draftText ? `${draftText.trimEnd()}\n\n${quote}` : quote;
    render();
    const textarea = containerEl.querySelector('.comment-textarea');
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      textarea.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  async function handleDelete(commentId) {
    if (!currentPost || !capabilities?.canDeleteOwn) return;
    const id = String(commentId);
    if (confirmDeleteId !== id) {
      clearConfirmDelete();
      confirmDeleteId = id;
      confirmDeleteTimer = setTimeout(() => {
        confirmDeleteId = null;
        confirmDeleteTimer = null;
        render();
      }, 4000);
      render();
      return;
    }

    clearConfirmDelete();
    if (pendingDeletes.has(id)) return;
    pendingDeletes.add(id);

    try {
      const res = await deletePostComment({
        site: capabilities.site || currentPost.site,
        postId: currentPost.originalId || currentPost.id,
        commentId: id
      });
      if (!res?.success) throw new Error(res?.message || t('comments.deleteFailed', 'Не удалось удалить комментарий'));
      comments = removeFromTree(comments, id);
      statusMessage = t('comments.deleted', 'Комментарий удалён');
      haptic(15);
      showToast(statusMessage);
      render();
      notifyCount();
    } catch (err) {
      showToast(err?.message || t('comments.deleteFailed', 'Не удалось удалить комментарий'), 'error');
    } finally {
      pendingDeletes.delete(id);
    }
  }

  function handleContainerClick(e) {
    const spoilerBtn = e.target.closest('.comment-spoiler');
    if (spoilerBtn) {
      const revealed = spoilerBtn.classList.toggle('is-revealed');
      spoilerBtn.setAttribute('aria-expanded', revealed ? 'true' : 'false');
      return;
    }

    const refBtn = e.target.closest('.comment-ref-link');
    if (refBtn) {
      const refId = refBtn.dataset.refId;
      const targetEl = refId && containerEl.querySelector(`#booru-comment-${uid}-${CSS.escape(refId)}`);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetEl.classList.remove('is-highlighted');
        void targetEl.offsetWidth;
        targetEl.classList.add('is-highlighted');
        setTimeout(() => targetEl.classList.remove('is-highlighted'), 1600);
      }
      return;
    }

    const tagBtn = e.target.closest('.comment-tag-link');
    if (tagBtn) {
      const tag = tagBtn.dataset.tag;
      if (tag && typeof onTagSelect === 'function') {
        haptic(10);
        onTagSelect(tag);
      }
      return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'refresh') {
      refresh();
    } else if (action === 'open-keys') {
      onOpenKeysSettings?.();
    } else if (action === 'vote') {
      handleVote(actionEl.dataset.commentId, actionEl.dataset.dir);
    } else if (action === 'reply') {
      handleReply(actionEl.dataset.commentId);
    } else if (action === 'delete') {
      handleDelete(actionEl.dataset.commentId);
    }
  }

  function handleInput(e) {
    const textarea = e.target.closest('.comment-textarea');
    if (!textarea) return;
    draftText = textarea.value;
    const countEl = containerEl.querySelector('.comment-char-count');
    if (draftText.length >= CHAR_COUNT_THRESHOLD) {
      if (countEl) {
        countEl.textContent = `${draftText.length}/${COMMENT_MAX_LENGTH}`;
        countEl.classList.toggle('is-limit', draftText.length >= COMMENT_MAX_LENGTH);
      } else {
        const right = containerEl.querySelector('.comment-composer-right');
        const submitBtn = containerEl.querySelector('.comment-submit-btn');
        if (right && submitBtn) {
          const span = document.createElement('span');
          span.className = 'comment-char-count mono-num';
          span.textContent = `${draftText.length}/${COMMENT_MAX_LENGTH}`;
          right.insertBefore(span, submitBtn);
        }
      }
    } else if (countEl) {
      countEl.remove();
    }
  }

  function handleKeydown(e) {
    if (e.target.closest('.comment-textarea') && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    }
  }

  function handleFormSubmit(e) {
    if (e.target.closest('[data-role="composer"]')) {
      e.preventDefault();
      handleSubmit();
    }
  }

  function handleAvatarError(e) {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const wrap = img.closest('.comment-avatar');
    if (!wrap) return;
    const initials = wrap.dataset.initials || '?';
    wrap.classList.add('comment-avatar-initials');
    wrap.textContent = initials;
  }

  if (containerEl) {
    containerEl.addEventListener('click', handleContainerClick);
    containerEl.addEventListener('input', handleInput);
    containerEl.addEventListener('keydown', handleKeydown);
    containerEl.addEventListener('submit', handleFormSubmit);
    containerEl.addEventListener('error', handleAvatarError, true);
  }

  return {
    loadForPost,
    refresh,
    clear,
    getCount: () => countTree(comments),
    getState: () => ({ loading, needsAuth, errorMessage, count: countTree(comments), capabilities })
  };
}
