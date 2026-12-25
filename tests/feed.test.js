import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addComments, addLikes, buildFeedBlock, feedImages, locatePost, parseFeed, parseFeedReply, toggleLike } from '../src/feed.js';
import { findPhoneBlocks, isFeedApp, knownContacts, setImageDesc, setImageUrl } from '../src/parser.js';

const BODY = `
[21:30] 陆羽：新纹身，疼但值得。
[图片：手腕内侧的单色鸢尾花纹身特写]
[定位：旧城｜青石巷 7 号]
赞：斯长留、陈呈
斯长留：好看
陈呈 回复 斯长留：你就会说好看
[22:10] 斯长留：加班。
`;
const wrap = (body) => `前文\n<phone app="朋友圈" owner="user">${body}</phone>\n后文`;

test('哪些 app 算动态流', () => {
    assert.equal(isFeedApp('朋友圈'), true);
    assert.equal(isFeedApp('微信朋友圈', '陆羽'), true);
    assert.equal(isFeedApp('Moments'), true);
    assert.equal(isFeedApp('QQ空间'), true);
    assert.equal(isFeedApp('微博'), true);
    assert.equal(isFeedApp('微博', '陆羽'), false, '写了联系人的是私信');
    assert.equal(isFeedApp('微信'), false);
    assert.equal(isFeedApp('短信'), false);
});

test('解析：动态、配图、位置、赞、评论、回复', () => {
    const { posts } = parseFeed(BODY);
    assert.equal(posts.length, 2);
    const [a, b] = posts;
    assert.deepEqual([a.time, a.sender, a.text], ['21:30', '陆羽', '新纹身，疼但值得。']);
    assert.deepEqual(a.images, [{ desc: '手腕内侧的单色鸢尾花纹身特写', url: '' }]);
    assert.equal(a.location, '旧城 · 青石巷 7 号');
    assert.deepEqual(a.likes, ['斯长留', '陈呈']);
    assert.deepEqual(a.comments.map(({ sender, to, text }) => [sender, to, text]), [['斯长留', '', '好看'], ['陈呈', '斯长留', '你就会说好看']]);
    assert.deepEqual([b.time, b.sender, b.text, b.likes.length, b.comments.length], ['22:10', '斯长留', '加班。', 0, 0]);
});

test('解析：模型的各种写法都认', () => {
    const { posts } = parseFeed(`[08:00] 陆羽：早 [图片：一杯咖啡](/user/images/a/x.png)
第二行文字
[赞：斯长留，陈呈]
点赞：我
评论 斯长留：早
[08:05] 评论 陈呈 回复 斯长留：你起这么早
[08:06] 陈呈回复陆羽：带一杯`);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].text, '早\n第二行文字');
    assert.deepEqual(posts[0].images, [{ desc: '一杯咖啡', url: '/user/images/a/x.png' }]);
    assert.deepEqual(posts[0].likes, ['斯长留', '陈呈', '我']);
    assert.deepEqual(posts[0].comments.map(({ sender, to }) => [sender, to]), [['斯长留', ''], ['陈呈', '斯长留'], ['陈呈', '陆羽']]);
});

test('解析：整段没写时间，靠空行分动态', () => {
    const { posts } = parseFeed(`陆羽：新纹身\n赞：陈呈\n陈呈：好看\n\n斯长留：加班\n陈呈：辛苦`);
    assert.deepEqual(posts.map((p) => [p.sender, p.comments.length]), [['陆羽', 1], ['斯长留', 1]]);
    // 只有一条动态、没有空行：后面的都是评论
    assert.equal(parseFeed('我：搬家了\n陈呈：恭喜').posts.length, 1);
});

test('解析：没有动态时，赞和图片不算数', () => {
    assert.equal(parseFeed('赞：陈呈\n[图片：猫]').posts.length, 0);
    assert.equal(parseFeed('').posts.length, 0);
});

test('点赞：点上、取消、合并模型写的几行赞', () => {
    let text = wrap(BODY);
    text = toggleLike(text, 0, 0, '我');
    assert.deepEqual(parseFeed(findPhoneBlocks(text)[0].body).posts[0].likes, ['斯长留', '陈呈', '我']);
    text = toggleLike(text, 0, 0, '我');
    assert.equal(text, wrap(BODY), '取消后和原来一模一样');
    // 还没有赞的动态：赞那一行插在正文后面、评论前面
    text = toggleLike(wrap('\n[22:10] 斯长留：加班。\n[图片：工位]\n陈呈：辛苦\n'), 0, 0, '我');
    assert.equal(findPhoneBlocks(text)[0].body, '\n[22:10] 斯长留：加班。\n[图片：工位]\n赞：我\n陈呈：辛苦\n');
    // 最后一个赞取消掉，那一行整个拿走
    assert.equal(findPhoneBlocks(toggleLike(text, 0, 0, '我'))[0].body, '\n[22:10] 斯长留：加班。\n[图片：工位]\n陈呈：辛苦\n');
    const twice = wrap('\n[22:10] 斯长留：加班。\n赞：陈呈\n陈呈：辛苦\n赞：陆羽\n');
    assert.equal(findPhoneBlocks(addLikes(twice, 0, 0, ['我', '陈呈']))[0].body, '\n[22:10] 斯长留：加班。\n赞：陈呈、陆羽、我\n陈呈：辛苦\n');
    assert.equal(toggleLike(text, 0, 5, '我'), null);
    assert.equal(addLikes(text, 0, 0, []), text);
});

test('评论：接在那条动态的最后，不跑到下一条里', () => {
    const text = addComments(wrap(BODY), 0, 0, [{ sender: '我', to: '', text: '在哪家纹的' }, { sender: '陆羽', to: '我', text: '旧城那家' }]);
    const { posts } = parseFeed(findPhoneBlocks(text)[0].body);
    assert.deepEqual(posts[0].comments.map(({ sender, to, text: t }) => `${sender}>${to}:${t}`), ['斯长留>:好看', '陈呈>斯长留:你就会说好看', '我>:在哪家纹的', '陆羽>我:旧城那家']);
    assert.equal(posts[1].comments.length, 0);
    assert.match(text, /你就会说好看\n我：在哪家纹的\n陆羽 回复 我：旧城那家\n\[22:10\]/);
    const second = addComments(text, 0, 1, [{ sender: '我', to: '', text: '辛苦' }]);
    assert.match(second, /加班。\n我：辛苦\n<\/phone>/);
    assert.equal(addComments(text, 0, 9, [{ sender: '我', to: '', text: 'x' }]), null);
});

test('配图：补地址、换描述', () => {
    let text = wrap(BODY);
    assert.deepEqual(feedImages(BODY), [{ desc: '手腕内侧的单色鸢尾花纹身特写', url: '', sender: '陆羽', post: 0 }]);
    text = setImageUrl(text, 0, '手腕内侧的单色鸢尾花纹身特写', '/user/images/陆羽/phone_1.png');
    assert.match(text, /\[图片：手腕内侧的单色鸢尾花纹身特写\]\(\/user\/images\/%E9%99%86%E7%BE%BD\/phone_1\.png\)\n\[定位/);
    assert.equal(feedImages(findPhoneBlocks(text)[0].body)[0].url, '/user/images/陆羽/phone_1.png');
    assert.equal(setImageUrl(text, 0, '手腕内侧的单色鸢尾花纹身特写', '/user/images/a/b.png'), null, '已经有图的不再补');
    const mine = wrap('\n[09:00] 我：新家\n[图片：待识别](/user/images/a/phone_me_1.jpg)\n');
    const seen = setImageDesc(mine, 0, '/user/images/a/phone_me_1.jpg', '空荡荡的客厅，地上堆着纸箱');
    assert.match(seen, /\[图片：空荡荡的客厅，地上堆着纸箱\]\(\/user\/images\/a\/phone_me_1\.jpg\)/);
});

test('模型的回应：赞、评论、回复，替"我"写的丢掉', () => {
    const raw = `<think>想一想</think>
赞：斯长留、我、陈呈
[识图：空荡荡的客厅]
斯长留：搬哪了
[09:05] 陈呈 回复 斯长留：你不知道？
评论 陆羽 回复 小满：来帮忙吗
我：谢谢
小满 回复 陆羽：[图片：一个箱子]
旁白一句`;
    const out = parseFeedReply(raw, { meNames: ['我', '小满'] });
    assert.deepEqual(out.likes, ['斯长留', '陈呈']);
    assert.deepEqual(out.seen, ['空荡荡的客厅']);
    assert.deepEqual(out.comments, [
        { sender: '斯长留', to: '', text: '搬哪了' },
        { sender: '陈呈', to: '斯长留', text: '你不知道？' },
        { sender: '陆羽', to: '我', text: '来帮忙吗' },
    ]);
    assert.equal(out.dropped, 3);
    assert.equal(parseFeedReply('a：1\nb：2\nc：3', { maxComments: 2 }).comments.length, 2);
});

test('模型的回应：流式途中没写完的那一行', () => {
    const half = parseFeedReply('斯长留：搬哪了\n陈呈：恭', { partial: true });
    assert.deepEqual(half.comments.map((c) => [c.text, !!c.open]), [['搬哪了', false], ['恭', true]]);
    assert.deepEqual(parseFeedReply('赞：斯长', { partial: true }).likes, [], '没写完的名单先不算');
    assert.deepEqual(parseFeedReply('赞：斯长留\n', { partial: true }).likes, ['斯长留']);
    // 思考块还没闭合：里面像评论、像点赞的行都不算
    const thinking = parseFeedReply('<think>\n赞：斯长留\n分析：要不要评论\n', { partial: true });
    assert.deepEqual([thinking.likes, thinking.comments], [[], []]);
    assert.deepEqual(parseFeedReply('<think>\n分析：要不要评论\n</think>\n斯长留：搬哪了\n', { partial: true }).comments.map((c) => c.text), ['搬哪了']);
});

test('模型的回应：一长串空行后面又接着写，也不会越解析越慢', () => {
    const raw = `斯长留：搬哪了${'\n'.repeat(60000)}陈呈：恭`;
    const started = performance.now();
    const out = parseFeedReply(raw, { partial: true });
    assert.deepEqual(out.comments.map((c) => [c.text, !!c.open]), [['搬哪了', false], ['恭', true]]);
    assert.ok(performance.now() - started < 1000, `用了 ${Math.round(performance.now() - started)}ms`);
});

test('自己发动态：拼出整个标签', () => {
    const block = buildFeedBlock({ time: '09:00', text: '搬家了\n新家', images: [{ desc: '待识别', url: '/user/images/a/phone_me_1.jpg' }], location: '旧城｜7 号' });
    assert.equal(block, '<phone app="朋友圈" owner="user">\n[09:00] 我：搬家了 新家\n[图片：待识别](/user/images/a/phone_me_1.jpg)\n[定位：旧城 7 号]\n</phone>');
    const [found] = findPhoneBlocks(block);
    const { posts } = parseFeed(found.body);
    assert.deepEqual([posts[0].sender, posts[0].text, posts[0].location, posts[0].images[0].url], ['我', '搬家了 新家', '旧城 7 号', '/user/images/a/phone_me_1.jpg']);
    // 只发图不写字、没有时间也认得出是一条动态
    const bare = parseFeed(findPhoneBlocks(buildFeedBlock({ images: [{ desc: '窗台上的橘猫' }] }))[0].body).posts;
    assert.deepEqual([bare.length, bare[0].sender, bare[0].text, bare[0].images[0].desc], [1, '我', '', '窗台上的橘猫']);
});

test('正文被改过之后还能找到那条动态', () => {
    const ref = { sender: '斯长留', text: '加班。' };
    assert.equal(locatePost(BODY, 1, ref), 1);
    assert.equal(locatePost(`[20:00] 陈呈：先插一条\n${BODY}`, 1, ref), 2);
    assert.equal(locatePost(BODY, 1, { sender: '斯长留', text: '不存在' }), -1);
});

test('朋友圈不算联系人', () => {
    const texts = [wrap(BODY), '<phone app="微信" owner="user" contact="陆羽">\n陆羽：在吗\n</phone>', '<phone app="朋友圈" owner="user" contact="陈呈">\n[10:00] 陈呈：早\n</phone>'];
    assert.deepEqual(knownContacts(texts, '小满').map((c) => c.contact), ['陆羽']);
});
