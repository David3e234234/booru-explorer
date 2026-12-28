// Tiny eager header-auth renderer so app.js does not have to load authModal at startup.
import { state } from '../state.js';
import { t } from '../i18n.js';

export function updateHeaderAuthUI() {
  const headerUserName = document.getElementById('headerUserName');
  const headerUserAvatar = document.getElementById('headerUserAvatar');
  const mobileNavProfileLabel = document.getElementById('mobileNavProfileLabel');

  if (state.currentUser) {
    const name = state.currentUser.username;
    if (headerUserName) headerUserName.textContent = `@${name}`;
    if (headerUserAvatar) {
      headerUserAvatar.textContent = name.charAt(0).toUpperCase();
    }
    if (mobileNavProfileLabel) {
      mobileNavProfileLabel.textContent = `@${name}`;
    }
  } else {
    if (headerUserName) headerUserName.textContent = t('header.profile', 'Профиль');
    if (headerUserAvatar) {
      headerUserAvatar.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><rect x="8" y="4" width="8" height="8" rx="1"/><path d="M4 20v-4h16v4"/></svg>';
    }
    if (mobileNavProfileLabel) {
      mobileNavProfileLabel.textContent = t('mobileNav.profile', 'Профиль');
    }
  }
}
