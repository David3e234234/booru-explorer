// Markup for the settingsModal dialog, injected on first use.
// Streamlined into 4 focused tabs: Фильтры, Сеть, Ключи, Кэш и память.
// Multi-theme switcher and default video quality are intentionally removed.
import { applyStaticTranslations } from '../i18n.js';

const MARKUP = `
  <div class="settings-modal" id="settingsModal" style="display: none;" role="dialog" aria-modal="true" aria-labelledby="settingsModalTitle">
    <div class="settings-backdrop" id="settingsBackdrop"></div>
    <div class="settings-dialog">
      <div class="settings-header">
        <div class="settings-header-title-row">
          <h3 class="settings-title" id="settingsModalTitle" data-i18n="settings.title">Настройки</h3>
        </div>
        <button class="btn-icon" id="btnCloseSettings" title="Закрыть" data-i18n-title="modal.close.title">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>

      <!-- 4 Compact Settings Tabs -->
      <div class="settings-nav-tabs" role="tablist">
        <button type="button" class="settings-nav-tab active" data-tab="filters" role="tab" aria-selected="true">
          <span class="tab-label" data-i18n="settings.tabFilters">Фильтры</span>
        </button>
        <button type="button" class="settings-nav-tab" data-tab="network" role="tab" aria-selected="false">
          <span class="tab-label" data-i18n="settings.tabNetwork">Сеть</span>
        </button>
        <button type="button" class="settings-nav-tab" data-tab="keys" role="tab" aria-selected="false">
          <span class="tab-label" data-i18n="settings.tabKeys">Ключи</span>
        </button>
        <button type="button" class="settings-nav-tab" data-tab="cache" role="tab" aria-selected="false">
          <span class="tab-label" data-i18n="settings.tabCache">Кэш</span>
        </button>
      </div>

      <div class="settings-content">
        <!-- 1. TAB: ФИЛЬТРЫ (Core Feed, Playback, Blacklist & Power-User Disclosures) -->
        <div class="settings-tab-pane active" id="tabPane-filters">
          <div class="settings-section-card">
            <div class="settings-card-header">
              <h4 class="settings-card-title" data-i18n="settings.cardFeedGallery">Лента и язык</h4>
            </div>

            <div class="settings-group">
              <label class="settings-label" data-i18n="settings.language">Язык интерфейса:</label>
              <div class="theme-options" id="langOptions">
                <button type="button" class="btn-theme active" data-lang-val="ru">
                  <span data-i18n="settings.langRu">Русский</span>
                </button>
                <button type="button" class="btn-theme" data-lang-val="en">
                  <span data-i18n="settings.langEn">English</span>
                </button>
              </div>
            </div>

            <div class="settings-inline-grid">
              <div class="settings-group">
                <label class="settings-label" for="selectItemsPerPage" data-i18n="settings.itemsPerPage">Постов на страницу:</label>
                <select id="selectItemsPerPage" class="input-setting">
                  <option value="20" data-i18n="settings.items20">20 постов</option>
                  <option value="40" selected data-i18n="settings.items40">40 постов</option>
                  <option value="60" data-i18n="settings.items60">60 постов</option>
                  <option value="80" data-i18n="settings.items80">80 постов</option>
                  <option value="100" data-i18n="settings.items100">100 постов</option>
                  <option value="150" data-i18n="settings.items150">150 постов</option>
                  <option value="200" data-i18n="settings.items200">200 постов</option>
                </select>
              </div>

              <div class="settings-group">
                <label class="settings-label" for="selectPreviewQuality" data-i18n="settings.previewQuality">Качество превью:</label>
                <select id="selectPreviewQuality" class="input-setting">
                  <option value="low" data-i18n="settings.qualityLow">Низкое (быстро)</option>
                  <option value="medium" selected data-i18n="settings.qualityMedium">Среднее (баланс)</option>
                  <option value="high" data-i18n="settings.qualityHigh">Высокое (HD)</option>
                  <option value="original" data-i18n="settings.qualityOriginal">Оригинал</option>
                </select>
              </div>
            </div>

            <div class="toggles-list">
              <label class="toggle-row">
                <input type="checkbox" id="checkVideoAutoplayHover" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.autoplayHover">Автоплей видео при наведении (ПК)</span>
              </label>
              <label class="toggle-row">
                <input type="checkbox" id="checkVideoAutoplayMobile" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.autoplayMobile">Автоплей видео в ленте (телефон)</span>
              </label>
              <label class="toggle-row">
                <input type="checkbox" id="checkVideoAutoplayViewer" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.autoplayViewer">Автоплей в просмотрщике</span>
              </label>
              <label class="toggle-row">
                <input type="checkbox" id="checkGroupAlbums" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.groupAlbums">Группировать серии в альбомы</span>
              </label>
              <label class="toggle-row">
                <input type="checkbox" id="checkEnableSimilarPosts" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.enableSimilarPosts">Показывать похожие работы</span>
              </label>
            </div>
          </div>

          <!-- Blacklist & AI Detector -->
          <div class="settings-section-card">
            <div class="settings-card-header">
              <h4 class="settings-card-title">Чёрный список и ИИ-теги</h4>
            </div>

            <div class="settings-group">
              <div class="settings-sublabel-row">
                <label class="settings-label" for="blacklistInput" data-i18n="settings.blacklist">Чёрный список тегов (Blacklist):</label>
                <button type="button" class="btn-text" id="btnResetBlacklist" data-i18n="settings.reset">По умолчанию</button>
              </div>
              <div class="tags-input-box" id="blacklistWrapper">
                <input type="text" id="blacklistInput" placeholder="Тег и Enter..." data-i18n-placeholder="settings.blacklist.placeholder" spellcheck="false">
              </div>
            </div>

            <div class="settings-group">
              <div class="settings-sublabel-row">
                <label class="settings-label" for="aiTagsInput" data-i18n="settings.aiTagsList">Теги определения ИИ:</label>
                <button type="button" class="btn-text" id="btnResetAiTags" data-i18n="settings.reset">По умолчанию</button>
              </div>
              <div class="tags-input-box" id="aiTagsWrapper">
                <input type="text" id="aiTagsInput" placeholder="Добавить AI тег..." data-i18n-placeholder="settings.aiTags.placeholder" spellcheck="false">
              </div>
            </div>
          </div>

          <!-- Disclosure 1: Trigger Words -->
          <details class="cozy-disclosure">
            <summary>Категории скрытия (фурри, беременность, ЛГБТ, формы)</summary>
            <div class="cozy-disclosure-body">
              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="curvyTagsInput" data-i18n="settings.curvyWords">Пышные / Mature:</label>
                  <button type="button" class="btn-text" id="btnResetCurvyTags" data-i18n="settings.reset">По умолчанию</button>
                </div>
                <div class="tags-input-box" id="curvyTagsWrapper">
                  <input type="text" id="curvyTagsInput" placeholder="milf, mature..." spellcheck="false">
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="petiteTagsInput" data-i18n="settings.petiteWords">Миниатюрные / Petite:</label>
                  <button type="button" class="btn-text" id="btnResetPetiteTags" data-i18n="settings.reset">По умолчанию</button>
                </div>
                <div class="tags-input-box" id="petiteTagsWrapper">
                  <input type="text" id="petiteTagsInput" placeholder="petite, short..." spellcheck="false">
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="furryTagsInput" data-i18n="settings.furryWords">Фурри и антро:</label>
                  <button type="button" class="btn-text" id="btnResetFurryTags" data-i18n="settings.reset">По умолчанию</button>
                </div>
                <div class="tags-input-box" id="furryTagsWrapper">
                  <input type="text" id="furryTagsInput" placeholder="furry, anthro..." spellcheck="false">
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="pregnantTagsInput" data-i18n="settings.pregnantWords">Беременность:</label>
                  <button type="button" class="btn-text" id="btnResetPregnantTags" data-i18n="settings.reset">По умолчанию</button>
                </div>
                <div class="tags-input-box" id="pregnantTagsWrapper">
                  <input type="text" id="pregnantTagsInput" placeholder="pregnant, inflation..." spellcheck="false">
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="lgbtTagsInput" data-i18n="settings.lgbtWords">ЛГБТ / Yaoi / Futanari:</label>
                  <button type="button" class="btn-text" id="btnResetLgbtTags" data-i18n="settings.reset">По умолчанию</button>
                </div>
                <div class="tags-input-box" id="lgbtTagsWrapper">
                  <input type="text" id="lgbtTagsInput" placeholder="yaoi, futanari..." spellcheck="false">
                </div>
              </div>
            </div>
          </details>

          <!-- Disclosure 2: Power-User Search, Aliases, Recommendations, Archives & Notifications -->
          <details class="cozy-disclosure">
            <summary>Поиск, алиасы авторов, рекомендации и уведомления</summary>
            <div class="cozy-disclosure-body">
              <div class="settings-inline-grid">
                <div class="settings-group">
                  <label class="settings-label" for="selectDeepFetchPages" data-i18n="settings.deepFetch">Глубина поиска:</label>
                  <select id="selectDeepFetchPages" class="input-setting">
                    <option value="1" selected>1 стр. (быстро)</option>
                    <option value="2">2 страницы</option>
                    <option value="3">3 страницы</option>
                    <option value="4">4 страницы</option>
                    <option value="5">5 страниц</option>
                  </select>
                </div>

                <div class="settings-group">
                  <label class="settings-label" for="selectRule34Provider" data-i18n="settings.rule34Provider">База Rule34:</label>
                  <select id="selectRule34Provider" class="input-setting">
                    <option value="rule34xxx" selected>Rule34.xxx</option>
                    <option value="paheal">Rule34 Paheal</option>
                  </select>
                </div>
              </div>

              <div class="toggles-list">
                <label class="toggle-row">
                  <input type="checkbox" id="checkPrioritizeUserTags">
                  <span class="toggle-slider"></span>
                  <span class="toggle-name" data-i18n="settings.prioritizeTags">Приоритет ручных тегов (Danbooru)</span>
                </label>
                <label class="toggle-row">
                  <input type="checkbox" id="checkShowVideoStatusBanner" checked>
                  <span class="toggle-slider"></span>
                  <span class="toggle-name" data-i18n="settings.showStatusBanner">Статусная плашка видео (кэш/прокси/FFmpeg)</span>
                </label>
                <label class="toggle-row">
                  <input type="checkbox" id="checkEnableJsDemuxing" checked>
                  <span class="toggle-slider"></span>
                  <span class="toggle-name" data-i18n="settings.jsDemux">Клиентский MP4Box демуксинг</span>
                </label>
                <label class="toggle-row">
                  <input type="checkbox" id="checkHideZipPosts">
                  <span class="toggle-slider"></span>
                  <span class="toggle-name" data-i18n="settings.hideZipPosts">Скрывать ZIP-посты (Pawchive)</span>
                </label>
                <label class="toggle-row">
                  <input type="checkbox" id="checkUnpackArchivesOnDownload">
                  <span class="toggle-slider"></span>
                  <span class="toggle-name" data-i18n="settings.unpackArchivesOnDownload">Распаковывать архивы при скачивании</span>
                </label>
              </div>

              <div class="settings-inline-grid">
                <div class="settings-group">
                  <label class="settings-label" for="selectArchiveDownloadThreads" data-i18n="settings.archiveDownloadThreads">Потоки загрузки ZIP:</label>
                  <select id="selectArchiveDownloadThreads" class="input-setting">
                    <option value="1">1 поток</option>
                    <option value="2">2 потока</option>
                    <option value="3">3 потока</option>
                    <option value="4" selected>4 потока</option>
                    <option value="6">6 потоков</option>
                    <option value="8">8 потоков</option>
                  </select>
                </div>

                <div class="settings-group">
                  <label class="settings-label" for="selectNotificationsInterval" data-i18n="settings.notificationsInterval">Проверка уведомлений:</label>
                  <select id="selectNotificationsInterval" class="input-setting">
                    <option value="15" selected>Каждые 15 минут</option>
                    <option value="30">Каждые 30 минут</option>
                    <option value="60">Каждый час</option>
                  </select>
                </div>
              </div>

              <div class="toggles-list">
                <label class="toggle-row">
                  <input type="checkbox" id="checkNotificationsEnabled" checked>
                  <span class="toggle-slider"></span>
                  <span class="toggle-name" data-i18n="settings.notificationsEnabled">Уведомления о новых постах авторов</span>
                </label>
              </div>

              <button type="button" class="btn-secondary" id="btnSettingsCheckNotifications" style="width: 100%;">
                <span data-i18n="notifications.check">Проверить новые посты сейчас</span>
              </button>

              <!-- Recommendations & Taste Profile -->
              <div class="settings-divider"></div>
              <div class="settings-group">
                <label class="settings-label" for="selectRecommendationMode" data-i18n="settings.recMode">Лента «Для вас»:</label>
                <select id="selectRecommendationMode" class="input-setting">
                  <option value="tags-only" selected>Включена (по тегам)</option>
                  <option value="off">Отключена</option>
                </select>
              </div>
              <label class="toggle-row">
                <input type="checkbox" id="checkRecSkipPenalty" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.recSkipPenalty">Учитывать пропуски (Skip penalty)</span>
              </label>
              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" data-i18n="settings.topInterestsLabel">Ведущие интересы:</label>
                  <span id="recInterestsCount" class="mono-num" style="font-size: 11px; color: var(--text-muted);">0</span>
                </div>
                <div class="rec-interests-chip-container" id="recInterestsContainer"></div>
              </div>
              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" data-i18n="settings.excludedRecTagsLabel">Исключено из рекомендаций:</label>
                  <div style="display:flex; gap:10px;">
                    <button type="button" class="btn-text" id="btnClearSessionInterests">Сбросить сессию</button>
                    <button type="button" class="btn-text" id="btnResetExcludedRecTags">Очистить</button>
                  </div>
                </div>
                <div class="rec-excluded-chip-container" id="recExcludedContainer"></div>
              </div>

              <!-- Author Aliases -->
              <div class="settings-divider"></div>
              <label class="toggle-row">
                <input type="checkbox" id="checkEnableAliasDiscovery" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.enableAliasDiscovery">Автообнаружение алиасов авторов</span>
              </label>
              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="ignoredAliasesInput" data-i18n="settings.ignoredAliasesLabel">Запрещённые алиасы:</label>
                  <button type="button" class="btn-text" id="btnResetIgnoredAliases">Очистить</button>
                </div>
                <div class="tags-input-box" id="ignoredAliasesWrapper">
                  <input type="text" id="ignoredAliasesInput" placeholder="tagme, various_artists..." spellcheck="false">
                </div>
              </div>
              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="customAliasesInput" data-i18n="settings.authorAliasesLabel">Свои алиасы:</label>
                  <button type="button" class="btn-text" id="btnResetCustomAliases">Очистить</button>
                </div>
                <textarea id="customAliasesInput" class="input-setting" style="width: 100%; min-height: 70px; font-family: var(--font-mono); font-size: 12px;" placeholder="redrainsfm = danbooru:redrain3d, rule34:redrainsfm" spellcheck="false"></textarea>
                <div class="settings-sublabel-row" style="margin-top: 6px; font-size: 11px; color: var(--text-muted);">
                  <span>Обнаружено: <strong id="discoveredAliasesCountText" style="color: var(--text-primary);">0</strong></span>
                  <span style="display:flex; gap:10px;">
                    <button type="button" class="btn-text" id="btnManageDiscoveredAliases">Редактировать...</button>
                    <button type="button" class="btn-text" id="btnClearDiscoveredAliases">Очистить кэш</button>
                  </span>
                </div>
              </div>

              <!-- Site Sort Tags -->
              <div class="settings-divider"></div>
              <div class="settings-group">
                <div class="settings-sublabel-row">
                  <label class="settings-label" for="selectSortTagsSite">Теги сортировки для сайта:</label>
                  <button type="button" class="btn-text" id="btnResetCurrentSiteSort">Сбросить</button>
                </div>
                <select id="selectSortTagsSite" class="input-setting" style="margin-bottom: 8px;">
                  <option value="gelbooru">Gelbooru</option>
                  <option value="danbooru">Danbooru</option>
                  <option value="yandere">Yande.re</option>
                  <option value="konachan">Konachan</option>
                  <option value="safebooru">Safebooru</option>
                  <option value="rule34">Rule34</option>
                  <option value="rule34video">Rule34Video</option>
                  <option value="xbooru">Xbooru</option>
                  <option value="hypnohub">Hypnohub</option>
                  <option value="tbib">TBIB</option>
                </select>
                <div style="display:flex; flex-direction:column; gap:8px;">
                  <div>
                    <div class="settings-sublabel-row"><label for="inputSiteSortHot" style="font-size:12px;">Горячее (Hot)</label><span id="siteSortHotDefaultBadge" class="mono-num" style="font-size:10px; opacity:.7;"></span></div>
                    <input type="text" id="inputSiteSortHot" class="input-setting" autocomplete="off" spellcheck="false">
                    <div class="site-sort-presets" id="siteSortHotPresets" style="display:flex; gap:4px; flex-wrap:wrap; margin-top:4px;"></div>
                  </div>
                  <div>
                    <div class="settings-sublabel-row"><label for="inputSiteSortViews" style="font-size:12px;">Просмотры (Views)</label><span id="siteSortViewsDefaultBadge" class="mono-num" style="font-size:10px; opacity:.7;"></span></div>
                    <input type="text" id="inputSiteSortViews" class="input-setting" autocomplete="off" spellcheck="false">
                  </div>
                  <div>
                    <div class="settings-sublabel-row"><label for="inputSiteSortTop" style="font-size:12px;">Топ (Top)</label><span id="siteSortTopDefaultBadge" class="mono-num" style="font-size:10px; opacity:.7;"></span></div>
                    <input type="text" id="inputSiteSortTop" class="input-setting" autocomplete="off" spellcheck="false">
                  </div>
                  <div>
                    <div class="settings-sublabel-row"><label for="inputSiteSortNew" style="font-size:12px;">Новое (New)</label><span id="siteSortNewDefaultBadge" class="mono-num" style="font-size:10px; opacity:.7;"></span></div>
                    <input type="text" id="inputSiteSortNew" class="input-setting" autocomplete="off" spellcheck="false">
                  </div>
                </div>
              </div>
            </div>
          </details>

          <div class="settings-group" id="pwaInstallGroup" style="display: none; background: var(--accent-primary-subtle); padding: 12px; border-radius: var(--radius-md); border: 2px solid var(--accent-primary);">
            <button type="button" class="btn-primary" id="btnInstallPwa" style="width: 100%;">
              <span data-i18n="settings.pwaInstall">Установить Booru Explorer (PWA)</span>
            </button>
          </div>
        </div>

        <!-- 2. TAB: СЕТЬ -->
        <div class="settings-tab-pane" id="tabPane-network" style="display: none;">
          <div class="settings-section-card">
            <div class="settings-card-header">
              <h4 class="settings-card-title" data-i18n="settings.cardMediaRouting">Проксирование медиа</h4>
            </div>
            <div class="toggles-list">
              <label class="toggle-row" id="rowProxyThumbnails">
                <input type="checkbox" id="checkProxyThumbnails" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.proxyThumbs">Превью через сервер (с кэшем)</span>
              </label>
              <div id="proxyThumbnailsVercelNotice" style="display:none; font-size:11px; color:var(--text-muted); margin-left:36px;">Недоступно на Live Demo</div>
              <label class="toggle-row" id="rowProxyFullImages">
                <input type="checkbox" id="checkProxyFullImages" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.proxyFull">Оригиналы изображений через сервер</span>
              </label>
              <div id="proxyFullImagesVercelNotice" style="display:none; font-size:11px; color:var(--text-muted); margin-left:36px;">Недоступно на Live Demo</div>
              <label class="toggle-row" id="rowProxyVideos">
                <input type="checkbox" id="checkProxyVideos" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.proxyVideos">Видеопотоки через сервер</span>
              </label>
              <div id="proxyVideosVercelNotice" style="display:none; font-size:11px; color:var(--text-muted); margin-left:36px;">Недоступно на Live Demo</div>
              <label class="toggle-row" id="rowProxyDownloads">
                <input type="checkbox" id="checkProxyDownloads" checked>
                <span class="toggle-slider"></span>
                <span class="toggle-name" data-i18n="settings.proxyDownloads">Скачивание файлов через сервер</span>
              </label>
              <div id="proxyDownloadsVercelNotice" style="display:none; font-size:11px; color:var(--text-muted); margin-left:36px;">Недоступно на Live Demo</div>
            </div>
          </div>

          <div class="settings-section-card">
            <div class="settings-card-header">
              <h4 class="settings-card-title" data-i18n="settings.cardUpstreamProxy">Глобальный HTTP / SOCKS5 прокси</h4>
            </div>
            <div class="upstream-site-editor">
              <input type="text" id="inputGlobalProxy" class="input-setting" placeholder="http://127.0.0.1:8080 или socks5://127.0.0.1:1080" autocomplete="off" spellcheck="false">
              <button type="button" class="api-key-test-btn" id="btnTestGlobalProxy"><span data-i18n="settings.authTest">Тест</span></button>
            </div>
          </div>

          <details class="cozy-disclosure">
            <summary>Индивидуальные настройки для каждого источника</summary>
            <div class="cozy-disclosure-body">
              <div class="site-proxy-list" id="siteMediaProxyList"></div>

              <div class="settings-divider"></div>
              <div class="upstream-site-picker-row">
                <label class="settings-label" for="selectUpstreamProxySite">Прокси для сайта:</label>
                <select id="selectUpstreamProxySite" class="input-setting" style="min-width: 180px;">
                  <option value="danbooru">Danbooru</option>
                  <option value="gelbooru">Gelbooru</option>
                  <option value="rule34">Rule34.xxx</option>
                  <option value="yandere">Yande.re</option>
                  <option value="konachan">Konachan</option>
                  <option value="safebooru">Safebooru</option>
                  <option value="rule34video">Rule34Video</option>
                  <option value="pawchive">Pawchive</option>
                  <option value="kemono">Kemono</option>
                  <option value="xbooru">Xbooru</option>
                  <option value="hypnohub">Hypnohub</option>
                  <option value="tbib">TBIB</option>
                </select>
              </div>
              <div id="upstreamSiteProxyEditors">
                <div class="upstream-site-editor-row" data-upstream-site="danbooru"><div class="upstream-site-editor"><input type="text" id="inputDanbooruProxy" class="input-setting" placeholder="Danbooru proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestDanbooruProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="gelbooru" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputGelbooruProxy" class="input-setting" placeholder="Gelbooru proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestGelbooruProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="rule34" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputRule34Proxy" class="input-setting" placeholder="Rule34 proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestRule34Proxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="yandere" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputYandereProxy" class="input-setting" placeholder="Yande.re proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestYandereProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="konachan" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputKonachanProxy" class="input-setting" placeholder="Konachan proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestKonachanProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="safebooru" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputSafebooruProxy" class="input-setting" placeholder="Safebooru proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestSafebooruProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="rule34video" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputRule34videoProxy" class="input-setting" placeholder="Rule34Video proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestRule34videoProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="pawchive" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputPawchiveProxy" class="input-setting" placeholder="Pawchive proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestPawchiveProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="kemono" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputKemonoProxy" class="input-setting" placeholder="Kemono proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestKemonoProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="xbooru" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputXbooruProxy" class="input-setting" placeholder="Xbooru proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestXbooruProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="hypnohub" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputHypnohubProxy" class="input-setting" placeholder="Hypnohub proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestHypnohubProxy">Тест</button></div></div>
                <div class="upstream-site-editor-row" data-upstream-site="tbib" style="display:none;"><div class="upstream-site-editor"><input type="text" id="inputTbibProxy" class="input-setting" placeholder="TBIB proxy" autocomplete="off" spellcheck="false"><button type="button" class="api-key-test-btn" id="btnTestTbibProxy">Тест</button></div></div>
              </div>
            </div>
          </details>
        </div>

        <!-- 3. TAB: КЛЮЧИ -->
        <div class="settings-tab-pane" id="tabPane-keys" style="display: none;">
          <div class="settings-section-card">
            <div class="settings-card-header">
              <h4 class="settings-card-title" data-i18n="settings.apiKeys">API-ключи и токены сессии</h4>
              <p class="settings-card-hint" data-i18n="settings.apiKeysHint">Необязательно. Поднимает лимиты поиска (например, тегов на Danbooru).</p>
            </div>
            <div class="api-keys-container">
              <div class="api-key-card">
                <div class="api-key-card-header"><span class="api-key-site-badge site-r34">Rule34.xxx</span><span class="api-key-card-actions"><button type="button" class="api-key-test-btn" id="btnTestRule34Auth">Тест</button><a href="https://rule34.xxx/index.php?page=account&s=home" target="_blank" rel="noopener" class="api-key-link">↗</a></span></div>
                <div class="api-keys-grid">
                  <input type="text" id="inputRule34ApiKey" class="input-setting" placeholder="API Key" autocomplete="off" spellcheck="false">
                  <input type="text" id="inputRule34UserId" class="input-setting" placeholder="User ID" autocomplete="off" spellcheck="false">
                </div>
              </div>
              <div class="api-key-card">
                <div class="api-key-card-header"><span class="api-key-site-badge site-gelbooru">Gelbooru</span><span class="api-key-card-actions"><button type="button" class="api-key-test-btn" id="btnTestGelbooruAuth">Тест</button><a href="https://gelbooru.com/index.php?page=account&s=options" target="_blank" rel="noopener" class="api-key-link">↗</a></span></div>
                <div class="api-keys-grid">
                  <input type="text" id="inputGelbooruApiKey" class="input-setting" placeholder="API Key" autocomplete="off" spellcheck="false">
                  <input type="text" id="inputGelbooruUserId" class="input-setting" placeholder="User ID" autocomplete="off" spellcheck="false">
                </div>
              </div>
              <div class="api-key-card">
                <div class="api-key-card-header"><span class="api-key-site-badge site-danbooru">Danbooru</span><span class="api-key-card-actions"><button type="button" class="api-key-test-btn" id="btnTestDanbooruAuth">Тест</button><a href="https://danbooru.donmai.us/profile" target="_blank" rel="noopener" class="api-key-link">↗</a></span></div>
                <div class="api-keys-grid">
                  <input type="text" id="inputDanbooruApiKey" class="input-setting" placeholder="API Key" autocomplete="off" spellcheck="false">
                  <input type="text" id="inputDanbooruLogin" class="input-setting" placeholder="Login" autocomplete="off" spellcheck="false">
                </div>
              </div>
              <div class="api-key-card">
                <div class="api-key-card-header"><span class="api-key-site-badge site-konachan">Konachan</span><span class="api-key-card-actions"><button type="button" class="api-key-test-btn" id="btnTestKonachanAuth">Тест</button><a href="https://konachan.com/login" target="_blank" rel="noopener" class="api-key-link">↗</a></span></div>
                <div class="api-keys-grid">
                  <input type="text" id="inputKonachanLogin" class="input-setting" placeholder="Логин" autocomplete="off" spellcheck="false">
                  <input type="text" id="inputKonachanPassword" class="input-setting" placeholder="Пароль" autocomplete="off" spellcheck="false">
                </div>
              </div>
              <div class="api-key-card">
                <div class="api-key-card-header"><span class="api-key-site-badge site-yandere">Yande.re</span><span class="api-key-card-actions"><button type="button" class="api-key-test-btn" id="btnTestYandereAuth">Тест</button><a href="https://yande.re/login" target="_blank" rel="noopener" class="api-key-link">↗</a></span></div>
                <div class="api-keys-grid">
                  <input type="text" id="inputYandereLogin" class="input-setting" placeholder="Логин" autocomplete="off" spellcheck="false">
                  <input type="text" id="inputYanderePassword" class="input-setting" placeholder="Пароль" autocomplete="off" spellcheck="false">
                </div>
              </div>
              <div class="api-key-card">
                <div class="api-key-card-header"><span class="api-key-site-badge site-pawchive">Pawchive</span><span class="api-key-card-actions"><button type="button" class="api-key-test-btn" id="btnTestPawchiveAuth">Тест</button><a href="https://pawchive.pw/" target="_blank" rel="noopener" class="api-key-link">↗</a></span></div>
                <div class="api-keys-grid api-keys-grid-single">
                  <input type="text" id="inputPawchiveSession" class="input-setting" placeholder="Session Token (cookie: session=...)" autocomplete="off" spellcheck="false">
                </div>
              </div>
              <div class="api-key-card">
                <div class="api-key-card-header"><span class="api-key-site-badge site-kemono">Kemono</span><span class="api-key-card-actions"><button type="button" class="api-key-test-btn" id="btnTestKemonoAuth">Тест</button><a href="https://kemono.cr/" target="_blank" rel="noopener" class="api-key-link">↗</a></span></div>
                <div class="api-keys-grid api-keys-grid-single">
                  <input type="text" id="inputKemonoSession" class="input-setting" placeholder="Session Token (cookie: session=...)" autocomplete="off" spellcheck="false">
                </div>
              </div>
            </div>

            <div class="settings-divider"></div>
            <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
              <button type="button" class="btn-secondary" id="btnSyncExternalAll" data-i18n="settings.syncExternalBtn">Выгрузить лайки в аккаунты</button>
              <div id="syncExternalStatusText" style="font-size:12px; color:var(--accent-primary); display:none;"></div>
            </div>
          </div>
        </div>

        <!-- 4. TAB: КЭШ И ПАМЯТЬ -->
        <div class="settings-tab-pane" id="tabPane-cache" style="display: none;">
          <div class="settings-section-card storage-settings-group">
            <div class="storage-header-row">
              <h4 class="settings-card-title" data-i18n="settings.storageHeading">Дисковый кэш и память</h4>
              <button type="button" class="btn-refresh-storage" id="btnRefreshStorage" title="Обновить расчет">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
              </button>
            </div>

            <div class="storage-card">
              <div class="storage-info-row">
                <div class="storage-stat">
                  <span class="storage-stat-label">На устройстве:</span>
                  <span class="storage-stat-value mono-num" id="storageUsageText">0.0 МБ</span>
                </div>
                <div class="storage-stat text-right">
                  <span class="storage-stat-label">Квота:</span>
                  <span class="storage-stat-quota mono-num" id="storageQuotaText">-- ГБ</span>
                </div>
              </div>
              <div class="storage-progress-track">
                <div class="storage-progress-bar" id="storageProgressBar" style="width: 0%;"></div>
              </div>
              <div class="storage-breakdown" id="storageBreakdown">
                <div class="storage-breakdown-item"><span class="storage-dot dot-cache"></span><span>PWA / Медиа:</span><span class="storage-breakdown-val mono-num" id="storageMediaCacheText">0.0 МБ</span></div>
                <div class="storage-breakdown-item"><span class="storage-dot dot-server"></span><span>Сервер:</span><span class="storage-breakdown-val mono-num" id="storageServerCacheText">0.0 МБ</span></div>
              </div>

              <div class="storage-limit-control">
                <div class="settings-sublabel-row">
                  <label class="settings-sublabel" for="selectMaxServerCache" data-i18n="settings.cacheLimit">Лимит дискового кэша:</label>
                  <span class="storage-limit-badge mono-num" id="storageLimitBadge">1.5 ГБ</span>
                </div>
                <select id="selectMaxServerCache" class="settings-select" style="width: 100%;">
                  <option value="-1">Отключён (не хранить на диске)</option>
                  <option value="50">50 МБ</option>
                  <option value="100">100 МБ</option>
                  <option value="250">250 МБ</option>
                  <option value="500">500 МБ</option>
                  <option value="1000">1 ГБ</option>
                  <option value="1500" selected>1.5 ГБ (рекомендуется)</option>
                  <option value="2000">2 ГБ</option>
                  <option value="5000">5 ГБ</option>
                  <option value="10000">10 ГБ</option>
                  <option value="0">Без ограничений</option>
                </select>
              </div>

              <div class="storage-actions-row">
                <button type="button" class="btn-clean-cache" id="btnClearStorageBtn" data-i18n="settings.clearMediaCache">Очистить кэш медиа</button>
                <span id="storageClearStatus" class="storage-clear-status"></span>
              </div>
            </div>
          </div>

          <div class="settings-section-card backup-settings-group">
            <h4 class="settings-card-title" data-i18n="settings.backupHeading">Экспорт и импорт</h4>
            <div class="backup-actions-grid">
              <button type="button" class="btn-backup btn-export" id="btnExportData" data-i18n="settings.exportJson">Экспорт JSON</button>
              <button type="button" class="btn-backup btn-import" id="btnImportData" data-i18n="settings.importFile">Импорт файла</button>
              <input type="file" id="inputImportFile" accept=".json" style="display: none;">
            </div>
          </div>

          <details class="cozy-disclosure">
            <summary>Автобэкап в Telegram</summary>
            <div class="cozy-disclosure-body telegram-backup-group">
              <div class="settings-group-header-row">
                <label class="settings-label" for="checkTelegramBackupEnabled">Включить автобэкап</label>
                <label class="toggle-switch">
                  <input type="checkbox" id="checkTelegramBackupEnabled">
                  <span class="toggle-slider"></span>
                </label>
              </div>
              <div class="telegram-backup-form" id="telegramBackupForm">
                <div class="settings-input-row">
                  <div class="settings-sublabel-row">
                    <label class="settings-sublabel" for="inputTelegramBotToken">Bot Token:</label>
                    <a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer" class="tg-helper-link">@BotFather ↗</a>
                  </div>
                  <input type="text" id="inputTelegramBotToken" class="settings-input" placeholder="123456:ABC..." autocomplete="off">
                </div>
                <div class="settings-input-row">
                  <div class="settings-sublabel-row">
                    <label class="settings-sublabel" for="inputTelegramChatId">Chat ID:</label>
                    <a href="https://t.me/userinfobot" target="_blank" rel="noopener noreferrer" class="tg-helper-link">@userinfobot ↗</a>
                  </div>
                  <input type="text" id="inputTelegramChatId" class="settings-input" placeholder="123456789" autocomplete="off">
                </div>
                <div class="settings-input-row">
                  <label class="settings-sublabel" for="selectTelegramBackupInterval">Интервал:</label>
                  <select id="selectTelegramBackupInterval" class="settings-select">
                    <option value="daily">Каждые 24 часа</option>
                    <option value="every_3_days">Каждые 3 дня</option>
                    <option value="weekly">Раз в неделю</option>
                  </select>
                </div>
                <div class="telegram-backup-status-bar" id="telegramBackupStatusBar">
                  <span class="tg-status-dot" id="telegramStatusDot"></span>
                  <span class="tg-status-text" id="telegramStatusText">Последний бэкап: нет данных</span>
                </div>
                <div class="telegram-actions-grid">
                  <button type="button" class="btn-backup btn-tg-test" id="btnTestTelegram">Проверить связь</button>
                  <button type="button" class="btn-backup btn-tg-send" id="btnSendTelegramBackup">Отправить сейчас</button>
                </div>
              </div>
            </div>
          </details>
        </div>
      </div>

      <div class="settings-footer">
        <button class="btn-secondary" id="btnResetSettings" data-i18n="settings.resetAll">Сбросить</button>
        <button class="btn-primary" id="btnSaveSettings" data-i18n="modal.save">Сохранить</button>
      </div>
    </div>
  </div>
`;

export function ensureSettingsMarkup() {
  if (document.getElementById('settingsModal')) return;
  document.body.insertAdjacentHTML('beforeend', MARKUP);
  applyStaticTranslations(document);
}
