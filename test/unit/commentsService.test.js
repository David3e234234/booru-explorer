process.env.NODE_ENV = 'test';

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MockAgent, setGlobalDispatcher, getGlobalDispatcher } from 'undici';

import {
  clearCommentsCache,
  getSiteCommentCapabilities,
  parseDapiXmlComments,
  parseGelbooruHtmlComments,
  parseMoebooruHtmlComments,
  parsePahealHtmlComments,
  parseRule34VideoHtmlComments,
  buildKemonoCommentTree,
  fetchPostComments,
  createPostComment,
  votePostComment,
  deletePostComment
} from '../../src/services/commentsService.js';

describe('commentsService pure parsers & capabilities', () => {
  it('reports real board capabilities accurately', () => {
    const db = getSiteCommentCapabilities('danbooru', { danbooruLogin: 'me', danbooruApiKey: 'k' });
    assert.equal(db.supported, true);
    assert.equal(db.canPost, true);
    assert.equal(db.canReply, true);
    assert.equal(db.canVote, true);
    assert.equal(db.canDeleteOwn, true);
    assert.equal(db.hasCredentials, true);

    const ya = getSiteCommentCapabilities('yandere', {});
    assert.equal(ya.canPost, true);
    assert.equal(ya.canReply, true);
    assert.equal(ya.canVote, false);
    assert.equal(ya.canDeleteOwn, false);
    assert.equal(ya.hasCredentials, false);

    const r34 = getSiteCommentCapabilities('rule34', {});
    assert.equal(r34.canRead, true);
    assert.equal(r34.canPost, false);
    assert.equal(r34.hasCredentials, false);

    const tbib = getSiteCommentCapabilities('tbib', {});
    assert.equal(tbib.supported, false);
    const paw = getSiteCommentCapabilities('pawchive', {});
    assert.equal(paw.supported, false);
  });

  it('parses DAPI XML comments with entities and skips empty XML', () => {
    assert.deepEqual(parseDapiXmlComments('<comments type="array"/>'), []);
    const xml = `<?xml version="1.0" encoding="UTF-8"?><comments type="array">
      <comment created_at="2022-10-31 09:57" post_id="4000000" body="Nice &quot;art&quot; &amp; it&#039;s cool!&#10;Line 2" creator="Alice" id="33437" creator_id="3392"/>
    </comments>`;
    const parsed = parseDapiXmlComments(xml);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, '33437');
    assert.equal(parsed[0].author, 'Alice');
    assert.equal(parsed[0].body, 'Nice "art" & it\'s cool!\nLine 2');
    assert.equal(parsed[0].createdAt, '2022-10-31T09:57:00.000Z');
  });

  it('parses Gelbooru HTML comments with score and avatar', () => {
    const html = `
      <div>
        <div class="commentAvatar">
          <div class="profileAvatar" style="background: #fff url('user_avatars/avatar_11053.jpg') no-repeat center;"></div>
        </div>
        <div class="commentBody ">
          <a href="index.php?page=account&amp;s=profile&amp;id=11053"><b>Xalrun</b></a> commented at 2027-01-01 08:36:51 &raquo; #3069746<br /><br />It&#039;s from Nichijou.<br />Second line.<br /><br />
          <span style="font-size: .9em;">
            <span class="info"><span id="sc3069746">-3</span> Points</span>
          </span>
        </div>
      </div>`;
    const parsed = parseGelbooruHtmlComments(html, '14622720');
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, '3069746');
    assert.equal(parsed[0].author, 'Xalrun');
    assert.equal(parsed[0].score, -3);
    assert.equal(parsed[0].avatarUrl, 'https://gelbooru.com/user_avatars/avatar_11053.jpg');
    assert.equal(parsed[0].body, "It's from Nichijou.\nSecond line.");
  });

  it('parses Moebooru HTML comments and converts blockquote to [quote]', () => {
    const html = `
      <div class="comment avatar-container" id="c224863">
        <div class="author">
          <h6><a href="/user/show/200442">moonian</a></h6>
          <span class="date" title="Posted at Mon Dec 28 03:27:51 2026"><a href="/post/show/1#c224863">4 days ago</a></span>
          <img class="avatar" src="/data/avatars/200442.jpg" />
        </div>
        <div class="content">
          <div class="body"><blockquote>Earlier thought</blockquote>Agreed!</div>
          <div class="post-footer"></div>
        </div>
      </div>`;
    const parsed = parseMoebooruHtmlComments(html, '1', 'https://yande.re');
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, '224863');
    assert.equal(parsed[0].author, 'moonian');
    assert.equal(parsed[0].avatarUrl, 'https://yande.re/data/avatars/200442.jpg');
    assert.match(parsed[0].body, /\[quote\]\nEarlier thought\n\[\/quote\]\nAgreed!/);
  });

  it('parses Paheal HTML comments for registered and anonymous users', () => {
    const html = `
      <div class='comment' id='c224245'><div class='info'><time datetime='2008-04-07T02:07:57+00:00'>April 7, 2008; 02:07</time></div><a class='username' href='/user/Luci'>Luci</a>: <span class='bbcode'>1000 get.</span></div>
      <div class='comment' id='c690892'><div class='info'><time datetime='2008-11-26T00:52:01+00:00'>Nov 26</time></div><span class='username'>Anonymous<sup>1</sup></span>: <span class='bbcode'>Nice!</span></div>`;
    const parsed = parsePahealHtmlComments(html, '1000');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].author, 'Luci');
    assert.equal(parsed[0].body, '1000 get.');
    assert.equal(parsed[1].author, 'Anonymous1');
  });

  it('parses Rule34Video comments handling both coment-text typo and comment-text', () => {
    const html = `
      <div class="item row " data-comment-id="1554223">
        <div class="comment-inner">
          <div class="user-logo"><a href="https://rule34video.com/members/5343861/"><img src="https://rule34video.com/contents/avatars/5343000/5343861.jpg" alt="Brii"/></a></div>
          <div class="comment-info">
            <div class="inner"><a href="https://rule34video.com/members/5343861/">Brii</a><div class="date"><span>2 months ago</span></div></div>
            <div class="coment-text">Great animation!</div>
          </div>
        </div>
      </div>
      <div class="item row" data-comment-id="1554224">
        <div class="comment-info">
          <div class="inner"><a href="https://rule34video.com/members/9/">Ken</a><div class="date"><span>1 day ago</span></div></div>
          <div class="comment-text">Second</div>
        </div>
      </div>`;
    const parsed = parseRule34VideoHtmlComments(html, '3063279');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].author, 'Brii');
    assert.equal(parsed[0].createdAtRaw, '2 months ago');
    assert.equal(parsed[0].body, 'Great animation!');
    assert.equal(parsed[1].body, 'Second');
  });

  it('builds Kemono threaded reply trees and breaks cycles safely', () => {
    const raw = [
      { id: '1', parent_id: null, commenter: '10', commenter_name: 'Root', content: 'hi', published: '2026-01-01T00:00:00' },
      { id: '2', parent_id: '1', commenter: '20', commenter_name: 'Reply', content: 'hello', published: '2026-01-01T01:00:00' },
      { id: '3', parent_id: '4', commenter: '30', commenter_name: 'CycleA', content: 'a' },
      { id: '4', parent_id: '3', commenter: '40', commenter_name: 'CycleB', content: 'b' }
    ];
    const tree = buildKemonoCommentTree(raw, '99');
    assert.equal(tree.length, 1);
    assert.equal(tree[0].id, '1');
    assert.equal(tree[0].replies.length, 1);
    assert.equal(tree[0].replies[0].id, '2');
  });
});

describe('commentsService network behavior (MockAgent)', () => {
  let originalDispatcher;
  let mockAgent;

  beforeEach(() => {
    clearCommentsCache();
    originalDispatcher = getGlobalDispatcher();
    mockAgent = new MockAgent();
    mockAgent.disableNetConnect();
    setGlobalDispatcher(mockAgent);
  });

  afterEach(async () => {
    setGlobalDispatcher(originalDispatcher);
    await mockAgent.close();
  });

  it('returns supported: false without network calls for tbib and pawchive', async () => {
    const tbib = await fetchPostComments({ site: 'tbib', postId: '1' });
    assert.equal(tbib.supported, false);
    assert.deepEqual(tbib.comments, []);

    const paw = await fetchPostComments({ site: 'pawchive', postId: '1', service: 'patreon', user: '2' });
    assert.equal(paw.supported, false);
  });

  it('returns needsAuth for rule34 without API credentials without hitting upstream', async () => {
    const res = await fetchPostComments({ site: 'rule34', postId: '12345', settings: {} });
    assert.equal(res.supported, true);
    assert.equal(res.needsAuth, true);
    assert.deepEqual(res.comments, []);
  });

  it('fetches rule34 DAPI XML comments when API key is configured', async () => {
    const pool = mockAgent.get('https://api.rule34.xxx');
    pool.intercept({
      path: (p) => p.startsWith('/index.php?')
        && p.includes('page=dapi')
        && p.includes('s=comment')
        && p.includes('q=index')
        && p.includes('post_id=12345')
        && p.includes('api_key=abc')
        && p.includes('user_id=99'),
      method: 'GET'
    }).reply(200, '<comments type="array"><comment id="10" post_id="12345" creator="Bob" body="Hey"/></comments>', {
      headers: { 'content-type': 'text/xml' }
    });

    const res = await fetchPostComments({
      site: 'rule34',
      postId: 'rule34_12345',
      settings: { rule34ApiKey: 'abc', rule34UserId: '99' }
    });
    assert.equal(res.needsAuth, false);
    assert.equal(res.count, 1);
    assert.equal(res.comments[0].author, 'Bob');
  });

  it('fetches Danbooru comments with vote overlay and marks own comments', async () => {
    const pool = mockAgent.get('https://danbooru.donmai.us');
    pool.intercept({ path: /\/comments\.json\?/, method: 'GET' }).reply(200, JSON.stringify([
      { id: 2, post_id: 77, creator_id: 1, body: 'Mine', score: 3, is_deleted: false, is_sticky: false, created_at: '2026-01-02T00:00:00Z', creator: { id: 1, name: 'MyUser', level_string: 'Gold' } },
      { id: 1, post_id: 77, creator_id: 2, body: 'Pinned', score: 10, is_deleted: false, is_sticky: true, created_at: '2026-01-01T00:00:00Z', creator: { id: 2, name: 'Mod', level_string: 'Moderator' } },
      { id: 3, post_id: 77, creator_id: 3, body: 'Deleted', score: 0, is_deleted: true, is_sticky: false, created_at: '2026-01-03T00:00:00Z' }
    ]), { headers: { 'content-type': 'application/json' } });

    pool.intercept({ path: /\/comment_votes\.json\?/, method: 'GET' }).reply(200, JSON.stringify([
      { comment_id: 1, score: 1 }
    ]), { headers: { 'content-type': 'application/json' } });

    const res = await fetchPostComments({
      site: 'danbooru',
      postId: '77',
      settings: { danbooruLogin: 'MyUser', danbooruApiKey: 'secret' }
    });
    assert.equal(res.count, 2);
    assert.equal(res.comments[0].id, '1');
    assert.equal(res.comments[0].isSticky, true);
    assert.equal(res.comments[0].userVote, 1);
    assert.equal(res.comments[1].id, '2');
    assert.equal(res.comments[1].isOwn, true);
    assert.equal(res.comments[1].authorLevel, 'Gold');
  });

  it('treats Kemono 404 as empty comment list instead of error', async () => {
    const pool = mockAgent.get('https://kemono.cr');
    pool.intercept({
      path: '/api/v1/patreon/user/111/post/222/comments',
      method: 'GET'
    }).reply(404, '{"error":"No comments found"}', { headers: { 'content-type': 'application/json' } });

    const res = await fetchPostComments({
      site: 'kemono',
      postId: '222',
      seriesKey: 'kemono:patreon:111:222'
    });
    assert.equal(res.success, true);
    assert.equal(res.count, 0);
    assert.deepEqual(res.comments, []);
  });

  it('falls back to HTML for Gelbooru without API keys', async () => {
    const pool = mockAgent.get('https://gelbooru.com');
    pool.intercept({ path: '/index.php?page=post&s=view&id=555', method: 'GET' }).reply(200,
      '<div class="commentBody "><b>Ada</b> commented at 2026-05-01 10:00:00 &raquo; #999<br /><br />Hello!<br /><br /><span style="font-size: .9em;"><span id="sc999">4</span></span></div>',
      { headers: { 'content-type': 'text/html' } }
    );
    const res = await fetchPostComments({ site: 'gelbooru', postId: '555' });
    assert.equal(res.count, 1);
    assert.equal(res.comments[0].score, 4);
  });

  it('supports Danbooru create, vote retry on 422, unvote, and delete', async () => {
    const settings = { danbooruLogin: 'MyUser', danbooruApiKey: 'secret' };
    const pool = mockAgent.get('https://danbooru.donmai.us');

    pool.intercept({ path: '/comments.json', method: 'POST' }).reply(201, JSON.stringify({
      id: 42, post_id: 77, creator_id: 1, body: 'Hello', score: 0, is_deleted: false, is_sticky: false, created_at: '2027-01-01T00:00:00Z'
    }), { headers: { 'content-type': 'application/json' } });

    const created = await createPostComment({ site: 'danbooru', postId: '77', body: 'Hello', settings });
    assert.equal(created.success, true);
    assert.equal(created.comment.id, '42');
    assert.equal(created.comment.isOwn, true);

    // 422 triggers DELETE then retry POST
    pool.intercept({ path: '/comments/42/votes.json', method: 'POST' }).reply(422, '{"message":"already voted"}');
    pool.intercept({ path: '/comments/42/votes.json', method: 'DELETE' }).reply(204, '');
    pool.intercept({ path: '/comments/42/votes.json', method: 'POST' }).reply(200, '{"score":1}');
    const voted = await votePostComment({ site: 'danbooru', postId: '77', commentId: '42', score: 1, settings });
    assert.equal(voted.success, true);
    assert.equal(voted.userVote, 1);

    pool.intercept({ path: '/comments/42/votes.json', method: 'DELETE' }).reply(204, '');
    const unvoted = await votePostComment({ site: 'danbooru', postId: '77', commentId: '42', score: 0, settings });
    assert.equal(unvoted.success, true);
    assert.equal(unvoted.userVote, 0);

    pool.intercept({ path: '/comments/42.json', method: 'DELETE' }).reply(204, '');
    const deleted = await deletePostComment({ site: 'danbooru', postId: '77', commentId: '42', settings });
    assert.equal(deleted.success, true);
  });

  it('posts Yande.re comments via form-urlencoded /comment/create.json', async () => {
    const pool = mockAgent.get('https://yande.re');
    pool.intercept({
      path: '/comment/create.json',
      method: 'POST',
      body: (body) => body.includes('comment%5Bpost_id%5D=900') && body.includes('password_hash=')
    }).reply(200, JSON.stringify({ success: true, comment: { id: 501 } }), {
      headers: { 'content-type': 'application/json' }
    });

    const res = await createPostComment({
      site: 'yandere',
      postId: '900',
      body: 'Nice scan!',
      settings: { yandereLogin: 'alice', yanderePassword: 'pw' }
    });
    assert.equal(res.success, true);
    assert.equal(res.comment.id, '501');
  });

  it('rejects unsupported writes and missing credentials cleanly', async () => {
    const ro = await createPostComment({ site: 'gelbooru', postId: '1', body: 'hi' });
    assert.equal(ro.success, false);
    assert.equal(ro.status, 400);

    const noCreds = await createPostComment({ site: 'danbooru', postId: '1', body: 'hi', settings: {} });
    assert.equal(noCreds.success, false);
    assert.equal(noCreds.status, 401);
  });
});
