import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  formatCommentBody,
  formatCommentTime,
  buildReplyQuote
} from '../../public/js/viewer/commentFormatting.js';

describe('commentFormatting', () => {
  it('escapes raw HTML and blocks javascript: URLs', () => {
    const dirty = '<script>alert(1)</script><img src=x onerror=alert(2)> "click":[javascript:alert(3)]';
    const html = formatCommentBody(dirty, 'danbooru');
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('<img'), false);
    assert.equal(html.includes('href="javascript:'), false);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  });

  it('formats quotes, Danbooru attribution, BBCode, spoilers, refs, links and wiki tags', () => {
    const text = [
      '[quote]',
      'Alice said in comment #10:',
      'Hello [b]world[/b]!',
      '[/quote]',
      '',
      'See >>10 and [spoiler]secret[/spoiler] "docs":[https://example.com/a?x=1&y=2] [[blue_archive|BA]]'
    ].join('\n');
    const html = formatCommentBody(text, 'danbooru');
    assert.ok(html.includes('<blockquote class="comment-quote">'));
    assert.ok(html.includes('data-ref-id="10"'));
    assert.ok(html.includes('<strong>world</strong>'));
    assert.ok(html.includes('class="comment-spoiler"'));
    assert.ok(html.includes('href="https://example.com/a?x=1&amp;y=2"'));
    assert.ok(html.includes('data-tag="blue_archive"'));
    assert.ok(html.includes('>BA</button>'));
  });

  it('leaves unclosed [quote] literal instead of swallowing rest of comment', () => {
    const html = formatCommentBody('[quote]unclosed text', 'danbooru');
    assert.equal(html.includes('<blockquote'), false);
    assert.ok(html.includes('[quote]unclosed text'));
  });

  it('formats relative time and falls back to raw text', () => {
    const raw = formatCommentTime('', '2 months ago', 'en');
    assert.equal(raw.text, '2 months ago');
    assert.equal(raw.datetime, '');

    const iso = new Date(Date.now() - 3600 * 1000).toISOString();
    const rel = formatCommentTime(iso, '', 'en');
    assert.ok(rel.datetime.length > 0);
    assert.ok(rel.text.length > 0);
  });

  it('builds native reply quotes without nesting previous quotes', () => {
    const comment = {
      id: '55',
      author: 'Bob',
      body: '[quote]\nOld said:\nstuff\n[/quote]\nNew reply text'
    };
    const dbQuote = buildReplyQuote(comment, 'danbooru');
    assert.equal(dbQuote, '[quote]\nBob said in comment #55:\nNew reply text\n[/quote]\n\n');

    const mbQuote = buildReplyQuote(comment, 'yandere');
    assert.equal(mbQuote, '[quote]Bob said:\nNew reply text\n[/quote]\n\n');
  });
});
