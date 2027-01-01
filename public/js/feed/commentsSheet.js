// Phone feed comments bottom sheet: reuses createCommentsController so mobile
// shares all formatting, auth, reply, vote and delete logic with the desktop viewer.
import { t } from '../i18n.js';
import { createCommentsController, isSiteCommentsSupported } from '../viewer/viewerComments.js';

export function initFeedCommentsSheet({ onOpen, onClose, onCountChange, onOpenKeysSettings, onTagSelect } = {}) {
  const sheet = document.createElement('div');
  sheet.className = 'feed-sheet feed-comments-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', t('viewer.commentsHeading', 'Комментарии'));
  sheet.innerHTML = `
    <div class="feed-sheet-backdrop" data-close="1"></div>
    <div class="feed-sheet-panel feed-comments-panel">
      <div class="feed-sheet-handle"></div>
      <div class="feed-sheet-header">
        <h3 class="feed-sheet-title"><span data-i18n="viewer.commentsHeading">${t('viewer.commentsHeading', 'Комментарии')}</span> <span class="feed-comments-title-count mono-num" id="feedCommentsTitleCount"></span></h3>
        <button type="button" class="feed-sheet-close" data-close="1" aria-label="${t('modal.close', 'Закрыть')}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="feed-sheet-body feed-comments-body"></div>
    </div>
  `;

  document.body.appendChild(sheet);
  const bodyEl = sheet.querySelector('.feed-comments-body');
  const titleCountEl = sheet.querySelector('#feedCommentsTitleCount');

  const controller = createCommentsController({
    containerEl: bodyEl,
    showHeader: true,
    onOpenKeysSettings: () => {
      close();
      onOpenKeysSettings?.();
    },
    onTagSelect: (tag) => {
      close();
      onTagSelect?.(tag);
    },
    onCountChange: (count, meta) => {
      if (titleCountEl) {
        titleCountEl.textContent = count === null ? '' : String(count);
      }
      onCountChange?.(count, meta);
    }
  });

  let isSheetOpen = false;

  function openFor(post) {
    if (!post || !isSiteCommentsSupported(post.site)) return;
    isSheetOpen = true;
    sheet.classList.add('open');
    onOpen?.(post);
    controller.loadForPost(post);
    const closeBtn = sheet.querySelector('.feed-sheet-close');
    if (closeBtn) closeBtn.focus();
  }

  function close() {
    if (!isSheetOpen) return;
    isSheetOpen = false;
    sheet.classList.remove('open');
    onClose?.();
  }

  function isOpen() {
    return isSheetOpen;
  }

  function clear() {
    controller.clear();
    if (titleCountEl) titleCountEl.textContent = '';
  }

  sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
  });

  return {
    openFor,
    close,
    isOpen,
    clear,
    refresh: () => controller.refresh(),
    destroy() {
      controller.clear();
      sheet.remove();
    }
  };
}
