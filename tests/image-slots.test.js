import test from 'node:test';
import assert from 'node:assert/strict';
import { appendLines, findPhoneBlocks } from '../src/parser.js';
import { addComments, addLikes, parseFeed, toggleLike } from '../src/feed.js';
import { blockImages, imageTarget, locateImage, writeImage } from '../src/image-slots.js';

const floor = (mes) => ({ mes, swipe_id: 0 });
const chat = (body, contact = '斯长留') => `他看了眼手机。\n<phone app="微信" owner="user" contact="${contact}">\n${body}\n</phone>\n后文。`;
const feed = (body, app = '朋友圈') => `<phone app="${app}" owner="user">\n${body}\n</phone>`;
const URL = '/user/images/a/phone_1.png';

test('同一人发同描述的照片和表情包，编辑后不能把结果写到另一种图上', () => {
    for (const [keep, drop] of [['图片', '表情包'], ['表情包', '图片']]) {
        const remaining = '斯长留：[' + keep + '：小猫]';
        const msg = floor(chat(remaining + '\n斯长留：[' + drop + '：小猫]'));
        const ref = imageTarget(msg, 0, '小猫', 1);
        msg.mes = chat(remaining);
        assert.deepEqual(locateImage(msg, ref), { reason: 'gone' });
        assert.equal(writeImage(msg, ref, URL), null);
    }
});

test('聊天：图还在生的时候接着聊，生好了照样写到那条图片消息上', () => {
    const msg = floor(chat('[21:30] 斯长留：[图片：斯长留（男）的自拍]\n[21:30] 斯长留：帅吗'));
    const ref = imageTarget(msg, 0, '斯长留（男）的自拍', 0);
    msg.mes = appendLines(msg.mes, 0, ['[21:31] 我：帅', '[21:32] 斯长留：那当然', '[21:32] 斯长留：[图片：斯长留（男）的自拍]']);
    msg.mes = writeImage(msg, ref, URL);
    assert.match(msg.mes, /\[21:30\] 斯长留：\[图片：斯长留（男）的自拍\]\(\/user\/images\/a\/phone_1\.png\)\n\[21:30\] 斯长留：帅吗\n/);
    assert.match(msg.mes, /\[21:32\] 斯长留：\[图片：斯长留（男）的自拍\]\n<\/phone>/, '后面那张同名的没动');
});

test('聊天：等图期间正文前面多了几行、前面多了一个手机，还是找得到这张图', () => {
    const msg = floor(chat('[21:30] 斯长留：早\n[21:30] 斯长留：[图片：窗台上的橘猫]'));
    const ref = imageTarget(msg, 0, '窗台上的橘猫', 0);
    // 楼层被编辑过：这段对话上面加了一段别的手机，对话里前面也多了两行
    msg.mes = `${chat('[21:00] 阿青：在吗', '阿青')}\n${msg.mes.replace('[21:30] 斯长留：早', '[21:28] 我：醒了吗\n[21:29] 我：[图片：待识别](/user/images/a/phone_me_1.jpg)\n[21:30] 斯长留：早')}`;
    assert.equal(findPhoneBlocks(msg.mes)[1].contact, '斯长留');
    const spot = locateImage(msg, ref);
    assert.equal(spot.block.index, 1);
    assert.equal(spot.at, 1);
    msg.mes = writeImage(msg, ref, URL);
    assert.match(msg.mes, /\[21:30\] 斯长留：\[图片：窗台上的橘猫\]\(\/user\/images\/a\/phone_1\.png\)\n<\/phone>\n后文。$/);
    assert.doesNotMatch(findPhoneBlocks(msg.mes)[0].body, /phone_1/);
});

test('朋友圈：等图期间评论、点赞、别人回评论，图都写得回去', () => {
    const src = feed('[21:30] 斯长留：今天的晚霞\n[图片：傍晚的天空]\n[定位：江边]\n赞：陆羽\n陆羽：好看\n\n[22:10] 陆羽：新纹身 [图片：手腕上的鸢尾花]\n赞：斯长留');
    for (const [desc, at] of [['傍晚的天空', 0], ['手腕上的鸢尾花', 1]]) {
        const msg = floor(src);
        const ref = imageTarget(msg, 0, desc, at);
        msg.mes = addComments(msg.mes, 0, 0, [{ sender: '我', to: '', text: '好看！' }, { sender: '斯长留', to: '我', text: '改天带你看' }]);
        msg.mes = toggleLike(msg.mes, 0, 0, '我');
        msg.mes = addLikes(msg.mes, 0, 1, ['周姐']);
        msg.mes = addComments(msg.mes, 0, 1, [{ sender: '我', to: '陆羽', text: '疼吗' }]);
        const next = writeImage(msg, ref, URL);
        assert.ok(next, desc);
        const posts = parseFeed(findPhoneBlocks(next)[0].body).posts;
        assert.deepEqual(posts.map((p) => p.images.map((i) => i.url)), at === 0 ? [[URL], ['']] : [[''], [URL]]);
        assert.deepEqual(posts.map((p) => p.text), ['今天的晚霞', '新纹身']);
        assert.deepEqual(posts.map((p) => p.comments.length), [3, 1]);
    }
});

test('朋友圈：配图写在赞和评论后面、正文里夹着两张图，也能出图', () => {
    const msg = floor(feed('[21:30] 斯长留：今天 [图片：晚霞] 还有 [图片：晚霞]\n赞：陆羽\n陆羽：好看\n[图片：江边的栏杆]'));
    assert.deepEqual(parseFeed(findPhoneBlocks(msg.mes)[0].body).posts[0].imageRows, [1, 1, 4], "行号从 <phone> 标签后面那个换行算起");
    assert.deepEqual(blockImages(findPhoneBlocks(msg.mes)[0]).map((i) => [i.row, i.inRow]), [[1, 0], [1, 1], [4, 0]]);
    const late = imageTarget(msg, 0, '江边的栏杆', 2);
    const second = imageTarget(msg, 0, '晚霞', 1);
    msg.mes = writeImage(msg, late, '/user/images/a/late.png');
    msg.mes = writeImage(msg, second, '/user/images/a/second.png');
    assert.equal(findPhoneBlocks(msg.mes)[0].body, '\n[21:30] 斯长留：今天 [图片：晚霞] 还有 [图片：晚霞](/user/images/a/second.png)\n赞：陆羽\n陆羽：好看\n[图片：江边的栏杆](/user/images/a/late.png)\n');
});

test('屏幕：几张配图一起生，谁先好都写在自己那张上；正文别处变了也不影响', () => {
    const msg = floor('<phone app="小红书" owner="user">\n[Title|腹肌打卡]\n[ID|斯长留]\n[Pic|对镜自拍]\n[Pic|健身房的哑铃架]\n[Text|第三十天]\n</phone>');
    const first = imageTarget(msg, 0, '对镜自拍', 0);
    const second = imageTarget(msg, 0, '健身房的哑铃架', 1);
    msg.mes = writeImage(msg, second, '/user/images/a/b.png');
    msg.mes = `开头多了一段旁白。\n${msg.mes}`.replace('[Text|第三十天]', '[Text|第三十天，继续]');
    msg.mes = writeImage(msg, first, '/user/images/a/a.png');
    assert.match(msg.mes, /\[Pic\|对镜自拍\]\(\/user\/images\/a\/a\.png\)\n\[Pic\|健身房的哑铃架\]\(\/user\/images\/a\/b\.png\)/);
});

test('写不回去的三种情况分得清：换了 swipe、描述没了、已经有图了', () => {
    const msg = floor(chat('[21:30] 斯长留：[图片：自拍]'));
    const ref = imageTarget(msg, 0, '自拍', 0);
    assert.deepEqual(locateImage({ ...msg, swipe_id: 1 }, ref), { reason: 'branch' });
    assert.deepEqual(locateImage(floor(chat('[21:30] 斯长留：算了不发了')), ref), { reason: 'gone' });
    assert.deepEqual(locateImage(floor(chat('[21:30] 斯长留：[图片：自拍]', '陆羽')), ref), { reason: 'gone' }, '换了联系人的不认');
    const done = floor(writeImage(msg, ref, URL));
    assert.deepEqual(locateImage(done, ref), { reason: 'filled' });
    assert.equal(writeImage(done, ref, '/user/images/a/again.png'), null, '同一张生了两次，后到的不覆盖');
    // 同名的两张：第一张已经有图，后到的结果不会跑去占第二张
    const two = floor(chat('[21:30] 斯长留：[图片：自拍]\n[21:31] 斯长留：[图片：自拍]'));
    const a = imageTarget(two, 0, '自拍', 0);
    two.mes = writeImage(two, a, URL);
    assert.equal(writeImage(two, a, '/user/images/a/again.png'), null);
    assert.equal(imageTarget(two, 0, '自拍').at, 1, '没给序号：找第一张还没出图的');
});

test('面板上的序号过期了（对不上描述）：按描述找还没出图的那张', () => {
    const msg = floor(chat('[21:30] 斯长留：[图片：猫](/user/images/a/cat.png)\n[21:31] 斯长留：[图片：狗](https://example.com/dog.png)'));
    assert.equal(imageTarget(msg, 0, '狗', 0).at, 1, '模型自己编的外链不算已经有图');
    assert.equal(imageTarget(msg, 0, '狗', NaN).at, 1);
    assert.equal(imageTarget(msg, 0, '鸟', 0), null);
    assert.match(writeImage(msg, imageTarget(msg, 0, '狗', 5), URL), /\[图片：狗\]\(\/user\/images\/a\/phone_1\.png\)/);
});
