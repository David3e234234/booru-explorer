import { escapeHtml, toSafeHttpUrl } from '../modules/uiUtils.js';
import { t } from '../i18n.js';

const MAX_QUOTE_DEPTH = 3;

function unescapeBasicEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function safeAnchorHtml(rawEscapedUrl, labelHtml) {
  const decoded = unescapeBasicEntities(rawEscapedUrl);
  const safe = toSafeHttpUrl(decoded);
  if (!safe) return labelHtml || rawEscapedUrl;
  const hrefAttr = escapeHtml(safe);
  return `<a class="comment-link" href="${hrefAttr}" target="_blank" rel="noopener noreferrer">${labelHtml || escapeHtml(decoded)}</a>`;
}

function formatInlineEscaped(escapedText, site) {
  const placeholders = [];
  const stash = (html) => {
    const token = `\u0000P${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  };

  let out = escapedText;

  // Code blocks first so inner markup stays literal
  out = out.replace(/\[code\]([\s\S]*?)\[\/code\]/gi, (_, code) => {
    return stash(`<code class="comment-code mono-num">${code}</code>`);
  });

  // Danbooru DText labeled links: "label":[https://...]
  out = out.replace(/&quot;((?:(?!&quot;)[^\n]){1,140})&quot;:\[(https?:\/\/[^\s\]\u0000]+)\]/gi, (_, label, url) => {
    return stash(safeAnchorHtml(url, label));
  });

  // Bare http(s) URLs (keep trailing punctuation outside link)
  out = out.replace(/(https?:\/\/[^\s<\]\u0000]+)/gi, (full) => {
    let url = full;
    let trailing = '';
    while (/[.,;:!?)]$/.test(url)) {
      if (url.endsWith(')') && (url.match(/\(/g) || []).length >= (url.match(/\)/g) || []).length) {
        break;
      }
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
    }
    if (!url) return full;
    return stash(safeAnchorHtml(url, url)) + trailing;
  });

  // Danbooru wiki links: [[tag_name]] or [[tag_name|label]]
  if (site === 'danbooru') {
    out = out.replace(/\[\[([^\]|\n]{1,120})(?:\|([^\]\n]{1,120}))?\]\]/g, (_, rawTag, rawLabel) => {
      const tag = unescapeBasicEntities(rawTag).trim().replace(/\s+/g, '_');
      if (!tag) return _;
      const display = rawLabel ? rawLabel.trim() : rawTag.replace(/_/g, ' ').trim();
      return stash(`<button type="button" class="comment-tag-link" data-tag="${escapeHtml(tag)}">${display}</button>`);
    });
  }

  // Comment references: >>12345
  out = out.replace(/&gt;&gt;(\d{1,12})/g, (_, refId) => {
    return stash(`<button type="button" class="comment-ref-link mono-num" data-ref-id="${refId}">&gt;&gt;${refId}</button>`);
  });

  // Inline BBCode/DText formatting on already-escaped text
  out = out.replace(/\[b\]([\s\S]*?)\[\/b\]/gi, '<strong>$1</strong>');
  out = out.replace(/\[i\]([\s\S]*?)\[\/i\]/gi, '<em>$1</em>');
  out = out.replace(/\[u\]([\s\S]*?)\[\/u\]/gi, '<u>$1</u>');
  out = out.replace(/\[s\]([\s\S]*?)\[\/s\]/gi, '<s>$1</s>');
  out = out.replace(/\[spoiler\]([\s\S]*?)\[\/spoiler\]/gi, (_, inner) => {
    const label = escapeHtml(t('comments.spoilerAria', 'Спойлер — нажмите, чтобы показать'));
    return `<button type="button" class="comment-spoiler" aria-expanded="false" aria-label="${label}">${inner}</button>`;
  });

  // Convert line breaks
  out = out.replace(/\n/g, '<br>');

  // Restore placeholders (do two passes in case a placeholder wraps another)
  for (let i = 0; i < 2; i++) {
    out = out.replace(/\u0000P(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? '');
  }

  return out;
}

function renderQuoteInner(escapedInner, attrAuthor, site, depth) {
  let citeHtml = '';
  let content = escapedInner.replace(/^\n+|\n+$/g, '');

  if (attrAuthor) {
    citeHtml = `<cite class="comment-quote-author">${attrAuthor}</cite>`;
  } else {
    const saidMatch = content.match(/^([^\n:]{1,80}\s+said(?:\s+in\s+comment\s+#(\d+))?:)\n?([\s\S]*)$/i);
    if (saidMatch) {
      const headerText = saidMatch[1];
      const refId = saidMatch[2];
      content = saidMatch[3].replace(/^\n+/, '');
      citeHtml = refId
        ? `<cite class="comment-quote-author"><button type="button" class="comment-ref-link" data-ref-id="${refId}">${headerText}</button></cite>`
        : `<cite class="comment-quote-author">${headerText}</cite>`;
    }
  }

  const bodyHtml = renderBlocks(content, site, depth + 1);
  return `<blockquote class="comment-quote">${citeHtml}<div class="comment-quote-body">${bodyHtml}</div></blockquote>`;
}

function renderBlocks(escapedText, site, depth) {
  if (!escapedText) return '';
  if (depth >= MAX_QUOTE_DEPTH) {
    return formatInlineEscaped(escapedText, site);
  }

  const tokenRe = /\[quote(?:=([^\]\n]{1,64}))?\]|\[\/quote\]/gi;
  let result = '';
  let cursor = 0;
  let match;

  while ((match = tokenRe.exec(escapedText)) !== null) {
    const isOpen = match[0].toLowerCase().startsWith('[quote');
    if (!isOpen) continue;

    // Emit text before this quote block
    if (match.index > cursor) {
      const before = escapedText.slice(cursor, match.index).replace(/\n+$/, '');
      if (before) result += formatInlineEscaped(before, site);
    }

    // Find matching closing [/quote]
    let level = 1;
    let searchPos = tokenRe.lastIndex;
    let closeStart = -1;
    let closeEnd = -1;
    const innerRe = /\[quote(?:=[^\]\n]{1,64})?\]|\[\/quote\]/gi;
    innerRe.lastIndex = searchPos;
    let innerMatch;

    while ((innerMatch = innerRe.exec(escapedText)) !== null) {
      if (innerMatch[0].toLowerCase().startsWith('[quote')) level++;
      else level--;
      if (level === 0) {
        closeStart = innerMatch.index;
        closeEnd = innerRe.lastIndex;
        break;
      }
    }

    if (closeStart === -1) {
      // Unclosed [quote]: treat literally to avoid swallowing the rest of the comment
      result += formatInlineEscaped(escapedText.slice(match.index), site);
      cursor = escapedText.length;
      break;
    }

    const innerContent = escapedText.slice(searchPos, closeStart);
    result += renderQuoteInner(innerContent, match[1] || '', site, depth);
    cursor = closeEnd;
    tokenRe.lastIndex = closeEnd;
    // Skip one leading newline after [/quote] so quotes don't create huge gaps
    if (escapedText[cursor] === '\n') {
      cursor += 1;
      tokenRe.lastIndex = cursor;
    }
  }

  if (cursor < escapedText.length) {
    const tail = escapedText.slice(cursor).replace(/^\n+/, '');
    if (tail) result += formatInlineEscaped(tail, site);
  }

  return result;
}

/**
 * Escapes untrusted comment text first, then renders safe BBCode/DText subsets
 * ([quote], [b], [i], [u], [s], [code], [spoiler], >>id, links, [[tag]]).
 */
export function formatCommentBody(rawText, site = '') {
  if (!rawText || typeof rawText !== 'string') return '';
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return '';
  const escaped = escapeHtml(normalized);
  return renderBlocks(escaped, String(site || '').toLowerCase(), 0);
}

/**
 * Formats comment timestamp as localized relative text + absolute tooltip.
 */
export function formatCommentTime(createdAt, createdAtRaw = '', lang = 'ru') {
  const locale = lang === 'en' ? 'en' : 'ru';
  if (createdAt) {
    const ms = Date.parse(createdAt);
    if (!Number.isNaN(ms)) {
      const date = new Date(ms);
      const absolute = date.toLocaleString(locale === 'en' ? 'en-US' : 'ru-RU', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
      const diffSec = Math.round((ms - Date.now()) / 1000);
      const absSec = Math.abs(diffSec);
      let relative = absolute;
      try {
        const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
        if (absSec < 60) relative = rtf.format(diffSec, 'second');
        else if (absSec < 3600) relative = rtf.format(Math.round(diffSec / 60), 'minute');
        else if (absSec < 86400) relative = rtf.format(Math.round(diffSec / 3600), 'hour');
        else if (absSec < 2592000) relative = rtf.format(Math.round(diffSec / 86400), 'day');
        else if (absSec < 31536000) relative = rtf.format(Math.round(diffSec / 2592000), 'month');
        else relative = rtf.format(Math.round(diffSec / 31536000), 'year');
      } catch {}
      return { text: relative, title: absolute, datetime: date.toISOString() };
    }
  }
  const raw = String(createdAtRaw || '').trim();
  return { text: raw, title: raw, datetime: '' };
}

/**
 * Generates native reply quote BBCode for writable boorus (Danbooru / Moebooru).
 */
export function buildReplyQuote(comment, site = '') {
  if (!comment) return '';
  const author = String(comment.author || 'Anonymous').trim();
  const id = String(comment.id || '').trim();
  const rawBody = String(comment.body || '')
    .replace(/\[quote[\s\S]*?\[\/quote\]/gi, '')
    .replace(/\r\n/g, '\n')
    .trim();
  const excerpt = rawBody.length > 240 ? `${rawBody.slice(0, 237).trimEnd()}...` : rawBody;

  if (String(site || '').toLowerCase() === 'danbooru' && id) {
    return `[quote]\n${author} said in comment #${id}:\n${excerpt}\n[/quote]\n\n`;
  }
  return `[quote]${author} said:\n${excerpt}\n[/quote]\n\n`;
}
