# DESIGN.md — BooruExp design direction

## Identity

**Gruvbox Олива — Cozy Pixel Lounge.** Warm matte dark chestnut surfaces, muted olive-lime primary accent, warm ochre secondary accent, dusty berry hearts, and crisp 2px tactile borders with hard offset matte shadows.

- Personality: warm, tactile, calm, cozy, deliberately matte.
- Strictly NO neon glow, NO backlight blur gradients, NO colored background grids, NO cold blue-gray chrome.

## Palette

Single unified theme (`gruvbox-olive`):

- `--bg-main`: `#1d1b18` (warm espresso-ash canvas)
- `--bg-surface`: `#282420` (panels, cards, header, sidebar)
- `--bg-surface-elevated`: `#352f29` (buttons, controls, nested cards)
- `--bg-surface-hover`: `#423a32`
- `--border-subtle`: `#3b342c`
- `--border-medium`: `#51473d`
- `--border-strong`: `#665a4d`
- `--accent-primary`: `#a9b665` (matte olive-lime, ink `#1d2010`)
- `--accent-warm`: `#e09658` (warm ochre — bookmarks, scores, highlights)
- `--accent-danger`: `#d9726c` (dusty berry — likes, errors)
- `--text-primary`: `#ebdbb2` (warm parchment)
- `--text-secondary`: `#c5b492`
- `--text-muted`: `#96876d`
- `--shadow-hard`: `#12100e` (`2px 2px 0` / `3px 3px 0` / `4px 4px 0`)

## Typography

- UI & headings: **Plus Jakarta Sans**
- Counters, tag counts, badges, metadata: **JetBrains Mono** (`font-variant-numeric: tabular-nums`)

## Geometry & Motion

- Tactile radii: `4px` (`--radius-sm`/`--radius-md`) for cards, buttons, inputs, badges; `6px–8px` for modals.
- Motion: crisp 1–2px tactile lift on hover, press-down click feel, progressive View Transitions on category switches.
- `prefers-reduced-motion: reduce` disables all non-essential motion and View Transitions.

## Icons & Header/Sidebar Clarity

- Unified geometric pixel-tactile SVG icon set (`viewBox="0 0 24 24"`, `stroke-width="2.2"`, `stroke-linecap="square"`, `stroke-linejoin="miter"`).
- Mascot logo & PWA icons (`favicon.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `maskable-512.png`, `icon.svg`): flat minimalist catgirl-in-box silhouette restyled to Gruvbox Olive (`#a9b665` catgirl, `#e09658` box flaps, `#c47e45` box walls, `#1d1b18` matte background).
- Intuitive metaphors: `Лента` (2×2 grid), `Подписки` (user + star), `Для вас` (4-point sparkle), `Перемешать` (5-pip die), grid density (`3×3` / `2×2` / `2 wide` tiles), `Wiki` (framed `?`), crisp 8-tooth gear.
- Clickable source pill in header opens a desktop dropdown popover (mobile opens the sources sheet), grouped left-to-right as source -> feed tools | account & utilities, with matte CSS `[data-tip]` tooltips on desktop hover.
- Secondary sidebar filters (`Сортировка видео`, `Формы / Типаж`, `Скрытие контента`) live inside collapsible `<details class="cozy-disclosure">` so sources and page tags stay reachable.
- Gallery grid uses `contain: layout style` (without paint clipping) and breathing padding so hovered top-row/edge cards never clip borders or hard shadows.

## Settings & Information Architecture

- Compact **4-tab Settings dialog**: `Фильтры`, `Сеть`, `Ключи`, `Кэш`.
- Multi-theme switcher and default video quality selector are removed to reduce clutter.
- Power-user controls (trigger word lists, search depth, aliases, recommendations, per-site proxies, Telegram backup) live inside collapsible native `<details class="cozy-disclosure">` sections.

## Phone / mobile (vertical feed)

- Fullscreen vertical snap feed stays for viewports up to `800px`.
- Overlays over media remain dark and readable over arbitrary artwork.
- Touch targets stay at least `44×44px` on touch layouts.
