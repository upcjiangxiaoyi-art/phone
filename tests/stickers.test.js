import test from 'node:test';
import assert from 'node:assert/strict';
import { findImages, findPhoneBlocks, formatImage, parseImage, parseLines, parseReply, stripImageUrls } from '../src/parser.js';
import { blockImages, imageTarget, writeImage } from '../src/image-slots.js';
import { autoImageJobs, findSticker, findStickerInChat, forgetSticker, recentStickers, rememberSticker, stickerKey } from '../src/stickers.js';
import { composeImagePrompt } from '../src/compose.js';

const chat = (body) => `<phone app="微信" owner="user" contact="斯长留">\n${body}\n</phone>`;
const U = (n) => `/user/images/a/s${n}.png`;

test('表情包记号：[表情包：样子]，带不带地址都认；图片记号照旧', () => {
    assert.deepEqual(parseImage('[表情包：流泪猫猫头，配字“我不活了”]'), { desc: '流泪猫猫头，配字“我不活了”', url: '', sticker: true });
    assert.deepEqual(parseImage('【表情：比心小熊】(/user/images/a/s1.png)'), { desc: '比心小熊', url: U(1), sticker: true });
    assert.deepEqual(parseImage('[sticker: thumbs up cat]'), { desc: 'thumbs up cat', url: '', sticker: true });
    assert.deepEqual(parseImage('[图片：窗台上的橘猫]'), { desc: '窗台上的橘猫', url: '' });
    assert.equal(parseImage('[表情包：]'), null);
    assert.equal(formatImage('流泪猫猫头', '', true), '[表情包：流泪猫猫头]');
    assert.equal(formatImage('流泪猫猫头', U(1), true), '[表情包：流泪猫猫头](/user/images/a/s1.png)');
    assert.equal(formatImage('橘猫', U(1)), '[图片：橘猫](/user/images/a/s1.png)');
    assert.deepEqual(findImages('看 [表情包：猫](/user/images/a/s1.png) 和 [图片：狗]').map((t) => [t.desc, !!t.sticker, t.url]), [['猫', true, U(1)], ['狗', false, '']]);
    assert.equal(stripImageUrls('[21:30] 斯长留：[表情包：猫](/user/images/a/s1.png)'), '[21:30] 斯长留：[表情包：猫]');
    const [line] = parseLines('[21:30] 斯长留：[表情包：流泪猫猫头]');
    assert.equal(line.image.sticker, true);
});

test('回复里的表情包：只留描述，地址等画出来再补；写回地址时还是表情包记号', () => {
    const { lines } = parseReply('[21:31] 斯长留：[表情包：流泪猫猫头](https://example.com/x.png)\n[21:31] 斯长留：[图片：一杯咖啡](https://example.com/y.png)', { contact: '斯长留' });
    assert.deepEqual(lines.map((l) => [l.text, l.image]), [
        ['[表情包：流泪猫猫头]', { desc: '流泪猫猫头', url: '', sticker: true }],
        ['[图片：一杯咖啡]', { desc: '一杯咖啡', url: '' }],
    ]);
    const msg = { swipe_id: 0, mes: chat('[21:30] 斯长留：[表情包：流泪猫猫头]\n[21:31] 我：[表情包：流泪猫猫头]') };
    assert.deepEqual(blockImages(findPhoneBlocks(msg.mes)[0]).map((i) => [i.sender, !!i.sticker]), [['斯长留', true], ['我', true]]);
    msg.mes = writeImage(msg, imageTarget(msg, 0, '流泪猫猫头', 1), U(2));
    assert.match(msg.mes, /斯长留：\[表情包：流泪猫猫头\]\n\[21:31\] 我：\[表情包：流泪猫猫头\]\(\/user\/images\/a\/s2\.png\)/);
});

test('表情包库：同样的描述只记一张，最近用的在后面，超过上限丢最早的', () => {
    assert.equal(stickerKey('  流泪  猫猫头\n'), '流泪 猫猫头');
    let book = rememberSticker(null, '流泪猫猫头', U(1));
    book = rememberSticker(book, '比心小熊', U(2));
    book = rememberSticker(book, ' 流泪猫猫头 ', U(3));
    assert.deepEqual(book, { 比心小熊: U(2), 流泪猫猫头: U(3) });
    assert.equal(findSticker(book, '流泪猫猫头'), U(3));
    assert.equal(findSticker(book, '没见过的'), '');
    assert.equal(findSticker({ 坏的: 'https://example.com/a.png' }, '坏的'), '', '不是本地图片的不算');
    assert.deepEqual(rememberSticker(book, '外链', 'https://example.com/a.png'), book);
    assert.deepEqual(Object.keys(rememberSticker(rememberSticker(book, 'c', U(4), 2), 'd', U(5), 2)), ['c', 'd']);
    assert.deepEqual(forgetSticker(book, '比心小熊'), { 流泪猫猫头: U(3) });
    assert.deepEqual(recentStickers(book, 1), [{ desc: '流泪猫猫头', url: U(3) }]);
    assert.deepEqual(recentStickers(book).map((s) => s.desc), ['流泪猫猫头', '比心小熊']);
});

test('库里没有时，这段聊天里发过的同一个表情包也能复用（从最近的楼找）；照片不算', () => {
    const floors = [
        { mes: chat('[20:00] 斯长留：[表情包：流泪猫猫头](/user/images/a/old.png)') },
        { mes: '没有手机的一楼 [表情包：流泪猫猫头](/user/images/a/no.png)' },
        { mes: chat('[21:00] 我：[表情包：流泪猫猫头](/user/images/a/new.png)\n[21:01] 斯长留：[图片：比心小熊](/user/images/a/photo.png)\n[21:02] 斯长留：[表情包：比心小熊]') },
    ];
    assert.equal(findStickerInChat(floors, '流泪猫猫头'), '/user/images/a/new.png');
    assert.equal(findStickerInChat(floors, '比心小熊'), '');
    assert.equal(findStickerInChat(floors, ''), '');
});

test('自动出图：没有图的按顺序都出，到上限为止；库里有的表情包、同一个连发的不占名额；带着地址的不碰', () => {
    const img = (desc, sticker = false, url = '') => ({ desc, url, ...(sticker ? { sticker: true } : {}) });
    const picks = (images, limit) => autoImageJobs([{ index: 0, images }], { limit, book: { 库里有: U(1) } }).map(j => j.slot);
    assert.deepEqual(picks([img('照片1'), img('照片2')], 9), [0, 1], '调到 9：两张照片都出');
    assert.deepEqual(picks([img('照片1'), img('照片2')], 1), [0]);
    const mixed = [img('新的', true), img('照片1'), img('新的', true), img('另一个新的', true), img('库里有', true), img('照片2')];
    assert.deepEqual(picks(mixed, 9), [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(picks(mixed, 3), [0, 1, 2, 3, 4], '三个名额：新的、照片1、另一个新的；重复的和库里有的白送');
    assert.deepEqual(picks(mixed, 1), [0, 2, 4]);
    assert.deepEqual(picks([img('有图了', true, U(1)), img('编的外链', false, 'https://example.com/a.png'), img('照片')], 9), [2]);
    assert.deepEqual(picks([img('a'), img('b', true), img('c')]), [0, 1, 2], '不给上限就都出');
});

test('表情包的提示词用表情包的画风；描述里点了名字的才带长相', () => {
    const looks = [{ name: '斯长留', look: '黑色碎发', ref: '' }];
    assert.equal(composeImagePrompt('流泪猫猫头', { sender: '', style: '表情包贴纸：Q版', looks }), '流泪猫猫头\n表情包贴纸：Q版');
    assert.equal(composeImagePrompt('斯长留比心', { sender: '', style: '表情包贴纸：Q版', looks }), '斯长留比心\n斯长留的长相：黑色碎发\n表情包贴纸：Q版');
});

test('旧楼表情包按当前正文查找，改文、删除、换分支后不再复用旧地址', () => {
    const line = n => chat('甲：' + formatImage('小猫', U(n), true));
    const first = { mes: line(1) };
    const last = { mes: '普通正文' };
    const log = [first, last];
    const get = () => findStickerInChat(log, '小猫');
    assert.equal(get(), U(1));
    last.mes = line(2);
    assert.equal(get(), U(2));
    last.mes = line(3);
    assert.equal(get(), U(3));
    log.pop();
    assert.equal(get(), U(1));
    first.mes = chat('甲：[表情包：小猫]');
    assert.equal(get(), '');
});

const sticker = desc => ({ desc, sticker: true, url: '' });
const photo = desc => ({ desc, url: '' });
const slots = jobs => jobs.map(({ index, slot }) => [index, slot]);

test('自动名额用完后，重复表情包不能绕过上限，已有图仍可贴', () => {
    const images = [photo('窗台'), sticker('新猫'), sticker('新猫'), sticker('旧猫')];
    const jobs = autoImageJobs([{ index: 0, images }], { limit: 1, book: { 旧猫: U(1) } });
    assert.deepEqual(slots(jobs), [[0, 0], [0, 3]]);
    assert.equal(jobs[1].cached, U(1));
});

test('同一楼的私聊和群聊共享新表情包，跨面板只扣一次名额', () => {
    const panels = [
        { index: 0, images: [sticker('开心  猫')] },
        { index: 1, images: [sticker('开心 猫'), photo('晚霞')] },
    ];
    assert.deepEqual(slots(autoImageJobs(panels, { limit: 1 })), [[0, 0], [1, 0]]);
    assert.deepEqual(slots(autoImageJobs(panels, { limit: 2 })), [[0, 0], [1, 0], [1, 1]]);
    const pending = new Map([['开心 猫', {}]]);
    assert.deepEqual(slots(autoImageJobs(panels, { limit: 1, pending })), [[0, 0], [1, 0], [1, 1]]);
});

test('重复收到同一楼的通知或续写时不重置名额，切换 swipe 另算', () => {
    const panels = [
        { index: 0, images: [photo('窗台')] },
        { index: 1, images: [photo('下雨')] },
    ];
    const state = { tried: new Set(), spent: 0 };
    const run = () => slots(autoImageJobs(panels, { limit: 1, state }));
    assert.deepEqual(run(), [[0, 0]]);
    assert.deepEqual(run(), []);
    panels[0].images[0].url = U(2);
    assert.deepEqual(run(), []);
    assert.deepEqual(slots(autoImageJobs(panels, { limit: 1 })), [[1, 0]]);
});

test('回信按原图序号续贴，旧楼能复用的不挤掉新表情包，只回查一遍', () => {
    let reads = 0;
    const history = [
        { get mes() { reads++; return chat('甲：' + formatImage('抱抱', U(1), true)); } },
        { mes: chat('甲：' + formatImage('挥手', U(2), true) + '\n我：' + formatImage('挥手', U(3), true)) + formatImage('新图', U(4), true) },
        { is_system: true, mes: chat('甲：' + formatImage('新图', U(5), true)) },
    ];
    const images = ['挥手', '抱抱', '新图', '另一张'].map(sticker);
    const jobs = autoImageJobs([{ index: 2, offset: 3, images }], { chat: history });
    assert.equal(reads, 1);
    assert.deepEqual(slots(jobs), [[2, 3], [2, 4], [2, 5], [2, 6]]);
    assert.deepEqual(jobs.map(j => j.cached), [U(3), U(1), '', '']);
    autoImageJobs([{ index: 0, images: [photo('茶'), sticker('抱抱')] }], { chat: history, book: { 抱抱: U(1) } });
    assert.equal(reads, 1, '只发照片或库里已有时不翻聊天记录');
});
