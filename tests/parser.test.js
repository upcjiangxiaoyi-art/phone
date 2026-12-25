import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ME,
    addMinutes,
    appendLines,
    buildMyLines,
    looksLikeNarration,
    RELATION_MARKS, markUndelivered, parseRelation, parseRelationAct, relationAt, relationState, requestMark, settleRelationReply, systemText,
    voiceSeconds,
    buildPhoneBlock,
    knownContacts,
    normalizeTime,
    recentPhoneTime,
    findPhoneBlocks,
    formatImage,
    formatLine,
    isLocalImageUrl,
    isMine,
    isUserOwner,
    locateBlock,
    parseImage,
    parseLines,
    parseReply,
    replaceBlocks,
    setImageUrl,
    stripImageUrls,
} from '../src/parser.js';

const SAMPLE = `他看了眼手机。

<phone app="微信" owner="user" contact="斯长留">
[22:57] 斯长留：到家没？
[22:58] 我：刚到
</phone>

窗外下起了雨。`;

test('解析标签属性和消息行', () => {
    const [block] = findPhoneBlocks(SAMPLE);
    assert.equal(block.app, '微信');
    assert.equal(block.owner, 'user');
    assert.equal(block.contact, '斯长留');
    assert.deepEqual(parseLines(block.body), [
        { type: 'msg', time: '22:57', sender: '斯长留', text: '到家没？' },
        { type: 'msg', time: '22:58', sender: '我', text: '刚到' },
    ]);
});

test('属性顺序、引号、半角冒号、无时间都能认', () => {
    const text = '<phone contact=\'A\' owner=user app=“短信”>\nA: hi\n（对方撤回了一条消息）\n[9:05] A：他说：好\n</phone>';
    const [block] = findPhoneBlocks(text);
    assert.equal(block.app, '短信');
    assert.equal(block.contact, 'A');
    assert.deepEqual(parseLines(block.body), [
        { type: 'msg', time: '', sender: 'A', text: 'hi' },
        { type: 'note', text: '（对方撤回了一条消息）' },
        { type: 'msg', time: '09:05', sender: 'A', text: '他说：好' },
    ]);
});

test('没闭合的标签不算，多个标签按顺序编号', () => {
    const text = '<phone app="a" contact="x">\nx：1\n</phone>中间<phone app="b" contact="y">\ny：2\n</phone><phone app="c">\n还在写';
    const blocks = findPhoneBlocks(text);
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks.map((b) => b.contact), ['x', 'y']);
    assert.equal(replaceBlocks(text, (b) => `[${b.index}]`), '[0]中间[1]<phone app="c">\n还在写');
});

test('追加行只动指定的块，其余正文原样', () => {
    const next = appendLines(SAMPLE, 0, ['[22:59] 我：你呢', '[23:00] 斯长留：还在路上']);
    assert.equal(next, SAMPLE.replace('[22:58] 我：刚到\n', '[22:58] 我：刚到\n[22:59] 我：你呢\n[23:00] 斯长留：还在路上\n'));
    assert.equal(findPhoneBlocks(next)[0].body.trim().split('\n').length, 4);
    assert.equal(appendLines(SAMPLE, 3, ['x']), null);
});

test('空标签也能追加', () => {
    const next = appendLines('<phone app="微信" owner="user" contact="A"></phone>', 0, ['我：在吗']);
    assert.equal(next, '<phone app="微信" owner="user" contact="A">\n我：在吗\n</phone>');
});

test('时间顺延并跨零点', () => {
    assert.equal(addMinutes('22:58', 1), '22:59');
    assert.equal(addMinutes('23:59', 1), '00:00');
    assert.equal(addMinutes('乱写', 1), '');
});

test('user 输入变成"我"行：换行拆条，标签被剥掉', () => {
    const thread = parseLines(findPhoneBlocks(SAMPLE)[0].body);
    const lines = buildMyLines('你呢\n\n</phone>到了吗', thread);
    assert.deepEqual(lines.map(formatLine), ['[22:59] 我：你呢', '[22:59] 我：到了吗']);
    assert.deepEqual(buildMyLines('hi', [{ type: 'msg', time: '', sender: 'A', text: 'x' }]).map(formatLine), ['我：hi']);
});

test('整理模型回复：丢掉代写的"我"，补名字和时间', () => {
    const thread = parseLines('[22:57] 斯长留：到家没？\n[22:58] 我：刚到');
    const raw = '<think>想一下</think>\n```\n[22:59] 斯长留：那就好\n我：嗯嗯\n早点睡\n```';
    const { lines, dropped } = parseReply(raw, { contact: '斯长留', meNames: ['我', '小明'], threadLines: thread });
    assert.equal(dropped, 1);
    assert.deepEqual(lines.map(formatLine), ['[22:59] 斯长留：那就好', '[22:59] 斯长留：早点睡']);
});

test('整理模型回复：模型自己包了 <phone> 也行，线程没时间就不加时间', () => {
    const raw = '<phone app="微信" contact="A">\n[10:00] A：好\n</phone>';
    const { lines } = parseReply(raw, { contact: 'A', threadLines: parseLines('A：在吗\n我：在') });
    assert.deepEqual(lines.map(formatLine), ['A：好']);
});

test('整理模型回复：没给时间时从线程最后一条顺延', () => {
    const { lines } = parseReply('好\n知道了', { contact: 'A', threadLines: parseLines('[23:59] 我：睡了') });
    assert.deepEqual(lines.map(formatLine), ['[00:00] A：好', '[00:00] A：知道了']);
});

test('流式中途：半截的时间前缀不显示，半截的正文标记为未完成', () => {
    const thread = parseLines('[22:58] 我：刚到');
    let r = parseReply('[22:59] 斯长留：那就好\n[23:0', { contact: '斯长留', threadLines: thread, partial: true });
    assert.equal(r.lines.length, 1);
    r = parseReply('[22:59] 斯长留：那就', { contact: '斯长留', threadLines: thread, partial: true });
    assert.equal(r.lines[0].text, '那就');
    assert.equal(r.lines[0].open, true);
});

test('流式中途：开头的思考块没闭合时先不显示，写完以后的结果照旧', () => {
    const options = { contact: '斯长留', allowedSenders: ['斯长留'], threadLines: parseLines('[22:58] 我：刚到') };
    const thinking = '\n<think>\n用户在撒娇\n斯长留：这句是草稿\n';
    const texts = (raw, partial) => parseReply(raw, { ...options, partial }).lines.map((line) => line.text);
    assert.deepEqual(texts('<think', true), []);
    assert.deepEqual(texts(thinking, true), []);
    assert.deepEqual(texts(`${thinking}</think>\n[22:59] 斯长留：那就`, true), ['那就']);
    assert.deepEqual(texts(`<thinking>一</thinking>\n<reasoning>二`, true), []);
    // 不是开头的、不是这几个标签的，照常显示
    assert.deepEqual(texts('斯长留：你说 <think> 是什么', true), ['你说 <think> 是什么']);
    assert.deepEqual(texts('<thinker>\n斯长留：好', true), ['<thinker>', '好']);
    // 写完以后：闭合了的去掉；到最后也没闭合的，和不带 partial 时一样按正文处理
    assert.deepEqual(texts(`${thinking}</think>\n[22:59] 斯长留：那就好`, false), ['那就好']);
    assert.deepEqual(texts(thinking, false), ['<think>', '用户在撒娇', '这句是草稿']);
});

test('模型回复：代码围栏连同前后的空行去掉，别的一个字不动', async () => {
    const { stripWrappers } = await import('../src/parser.js');
    assert.equal(stripWrappers('```\n甲：好\n```'), '\n甲：好\n');
    assert.equal(stripWrappers('甲：好\n\n \n```json  \n\n\n乙：在'), '甲：好\n\n乙：在');
    assert.equal(stripWrappers('甲：好\n\n\n  乙：在\n'), '甲：好\n\n\n  乙：在\n', '没有围栏的空行原样留着');
    assert.equal(stripWrappers('甲：说 ``` 就行\n```不是围栏 的一行'), '甲：说 ``` 就行\n```不是围栏 的一行');
    const { lines } = parseReply('```\n\n甲：好\n\n```', { contact: '甲', partial: true });
    assert.deepEqual(lines.map((l) => [l.text, l.open]), [['好', false]]);
});

test('模型回复：一直输出空行也不会越解析越慢', () => {
    // 有的模型回完话会一直吐换行到 token 上限；流式预览每一帧都要把整段重新解析一遍
    const opts = { contact: '甲', partial: true };
    const blank = '\n'.repeat(60000);
    for (const raw of [`甲：好${blank}`, `甲：好${blank}甲：在`, `\`\`\`\n甲：好${blank}`, `甲：好${'\r\n'.repeat(30000)}`]) {
        const started = performance.now();
        const { lines } = parseReply(raw, opts);
        assert.equal(lines[0].text, '好');
        assert.ok(performance.now() - started < 1000, `${raw.length} 个字符用了 ${Math.round(performance.now() - started)}ms`);
    }
});

test('编辑后块序号变了也能找回', () => {
    const ref = { app: '微信', contact: '斯长留' };
    const edited = `<phone app="短信" contact="妈">\n妈：吃了吗\n</phone>\n${SAMPLE}`;
    assert.equal(locateBlock(edited, 0, ref).index, 1);
    assert.equal(locateBlock('没有了', 0, ref), null);
});

test('手机主人判定', () => {
    assert.equal(isUserOwner('user', '小明'), true);
    assert.equal(isUserOwner('User', ''), true);
    assert.equal(isUserOwner('小明', '小明'), true);
    assert.equal(isUserOwner('斯长留', '小明'), false);
    assert.equal(isUserOwner('', '小明'), false);
    const other = { owner: '斯长留' };
    assert.equal(isMine({ type: 'msg', sender: '斯长留' }, other, '小明'), true);
    assert.equal(isMine({ type: 'msg', sender: '林' }, other, '小明'), false);
    assert.equal(isMine({ type: 'msg', sender: '我' }, { owner: 'user' }, '小明'), true);
});

test('图片消息：解析描述和地址', () => {
    assert.deepEqual(parseImage('[图片：窗外的雨夜]'), { desc: '窗外的雨夜', url: '' });
    assert.deepEqual(parseImage('【图片: a cat】(/user/images/A%20B/x.png)'), { desc: 'a cat', url: '/user/images/A B/x.png' });
    assert.equal(parseImage('看这张[图片：猫]'), null);
    assert.equal(parseImage('[图片：]'), null);
    const [line] = parseLines('[23:01] 斯长留：[图片：车窗上的雨]');
    assert.deepEqual(line.image, { desc: '车窗上的雨', url: '' });
    assert.equal(parseLines('[23:01] 斯长留：到了')[0].image, undefined);
});

test('图片消息：地址编码后能原样读回', () => {
    const text = formatImage('一只猫]在窗台', '/user/images/小 明(1)/phone_1.png');
    assert.equal(text, '[图片：一只猫 在窗台](/user/images/%E5%B0%8F%20%E6%98%8E%281%29/phone_1.png)');
    assert.deepEqual(parseImage(text), { desc: '一只猫 在窗台', url: '/user/images/小 明(1)/phone_1.png' });
});

test('只认酒馆本地的图片地址', () => {
    assert.equal(isLocalImageUrl('/user/images/A/x.png'), true);
    assert.equal(isLocalImageUrl('user/images/A B/x.JPG'), true);
    assert.equal(isLocalImageUrl('https://evil.example/x.png'), false);
    assert.equal(isLocalImageUrl('//evil.example/x.png'), false);
    assert.equal(isLocalImageUrl('/user/../secrets.png'), false);
    assert.equal(isLocalImageUrl('javascript:alert(1)'), false);
    assert.equal(isLocalImageUrl(''), false);
});

test('图片生成后把地址补回正文', () => {
    const text = '<phone app="微信" owner="user" contact="A">\n[23:00] A：看\n[23:01] A：[图片：雨]\n[23:02] A：[图片：雨]\n</phone>';
    const once = setImageUrl(text, 0, '雨', '/user/images/A/1.png');
    assert.equal(once, text.replace('[23:01] A：[图片：雨]', '[23:01] A：[图片：雨](/user/images/A/1.png)'));
    const twice = setImageUrl(once, 0, '雨', '/user/images/A/2.png');
    assert.match(twice, /\[23:02\] A：\[图片：雨\]\(\/user\/images\/A\/2\.png\)/);
    assert.equal(setImageUrl(twice, 0, '雨', '/x.png'), null);
    assert.equal(setImageUrl(text, 0, '雪', '/x.png'), null);
    // 序号对不上时去别的块找；AI 编的外链当作没图
    const two = `<phone app="短信" contact="B">\nB：在\n</phone>${text.replace('[23:01] A：[图片：雨]', '[23:01] A：[图片：雨](https://x.example/a.png)')}`;
    assert.match(setImageUrl(two, 0, '雨', '/user/images/A/3.png'), /\[23:01\] A：\[图片：雨\]\(\/user\/images\/A\/3\.png\)/);
});

test('给模型看的文本去掉图片地址', () => {
    assert.equal(stripImageUrls('A：[图片：雨](/user/images/A/1.png)\n[链接](http://a.b)'), 'A：[图片：雨]\n[链接](http://a.b)');
});

test('模型回复里的图片消息只留描述', () => {
    const { lines } = parseReply('[23:01] A：[图片：车窗上的雨](http://fake/x.png)\n[图片：一杯热茶]', { contact: 'A', threadLines: parseLines('[23:00] 我：在干嘛') });
    assert.deepEqual(lines.map(formatLine), ['[23:01] A：[图片：车窗上的雨]', '[23:01] A：[图片：一杯热茶]']);
    assert.deepEqual(lines.map((l) => l.image), [{ desc: '车窗上的雨', url: '' }, { desc: '一杯热茶', url: '' }]);
});

// ---------- 卡片消息：转账 / 红包 / 音乐 / 链接 ----------
const cards = await import('../src/parser.js');

test('卡片：四种写法都认，字段各归各位', () => {
    assert.deepEqual(cards.parseCard('[转账：520｜生日快乐]'), { kind: 'transfer', amount: '520.00', title: '', note: '生日快乐', state: '' });
    assert.deepEqual(cards.parseCard('【转账:¥1,314.5元】'), { kind: 'transfer', amount: '1314.50', title: '', note: '', state: '' });
    assert.deepEqual(cards.parseCard('[红包：新年快乐｜88.88]'), { kind: 'redpacket', amount: '88.88', title: '', note: '新年快乐', state: '' });
    assert.deepEqual(cards.parseCard('[红包：恭喜发财]'), { kind: 'redpacket', amount: '', title: '', note: '恭喜发财', state: '' });
    assert.deepEqual(cards.parseCard('[音乐：晴天｜周杰伦]'), { kind: 'music', amount: '', title: '晴天', note: '周杰伦', state: '' });
    assert.deepEqual(cards.parseCard('[音乐：晴天 - 周杰伦]'), { kind: 'music', amount: '', title: '晴天', note: '周杰伦', state: '' });
    assert.deepEqual(cards.parseCard('[链接：今晚的月亮有多圆|天文馆公众号]'), { kind: 'link', amount: '', title: '今晚的月亮有多圆', note: '天文馆公众号', state: '' });
});

test('卡片：模型把金额和备注写反了也认；认不出数字的金额原样显示', () => {
    assert.deepEqual(cards.parseCard('[转账：买奶茶｜30]'), { kind: 'transfer', amount: '30.00', title: '', note: '买奶茶', state: '' });
    assert.deepEqual(cards.parseCard('[红包：66｜六六大顺]'), { kind: 'redpacket', amount: '66.00', title: '', note: '六六大顺', state: '' });
    assert.deepEqual(cards.parseCard('[红包：200]'), { kind: 'redpacket', amount: '200.00', title: '', note: '', state: '' });
    assert.deepEqual(cards.parseCard('[转账：五百块｜拿去花]'), { kind: 'transfer', amount: '', title: '五百块', note: '拿去花', state: '' });
});

test('卡片：不是整条消息、内容是空的、别的方括号都不算', () => {
    assert.equal(cards.parseCard('给你[转账：520]'), null);
    assert.equal(cards.parseCard('[转账：]'), null);
    assert.equal(cards.parseCard('[转账：｜已收款]'), null);
    assert.equal(cards.parseCard('[视频通话：你好]'), null);
    assert.equal(cards.parseCard('[图片：一只猫]'), null);
    assert.equal(parseLines('[23:01] A：[图片：一只猫]')[0].card, undefined);
    assert.equal(parseLines('[23:01] A：[转账：520]')[0].card.amount, '520.00');
});

test('卡片：处理结果写在最后一个字段，写回去再读一样', () => {
    assert.deepEqual(cards.parseCard('[转账：520.00｜生日快乐｜已收款]'), { kind: 'transfer', amount: '520.00', title: '', note: '生日快乐', state: '已收款' });
    assert.deepEqual(cards.parseCard('[转账：520｜已退回]'), { kind: 'transfer', amount: '520.00', title: '', note: '', state: '已退还' });
    assert.deepEqual(cards.parseCard('[红包：恭喜发财｜88｜已领取]'), { kind: 'redpacket', amount: '88.00', title: '', note: '恭喜发财', state: '已领取' });
    // 音乐和链接没有状态，最后一个字段就是普通内容
    assert.equal(cards.parseCard('[音乐：已领取｜已领取]').note, '已领取');
    for (const text of ['[转账：520.00｜生日快乐｜已收款]', '[转账：520.00｜已退还]', '[转账：五百块｜拿去花]', '[红包：恭喜发财，大吉大利｜88.00｜已领取]', '[红包：新年快乐]', '[音乐：晴天｜周杰伦]', '[链接：标题｜说明]']) {
        assert.equal(cards.formatCard(cards.parseCard(text)), text);
    }
    assert.equal(cards.formatCard({ kind: 'redpacket', amount: '8.00', note: '', state: '' }), '[红包：恭喜发财，大吉大利｜8.00]');
    assert.equal(cards.formatCard({ kind: 'link', title: '标]题｜a|b', note: '说\n明', state: '' }), '[链接：标 题 a b｜说 明]');
    assert.equal(cards.formatCard({ kind: 'transfer', amount: '1.00', note: '', state: '已领取' }), '[转账：1.00]', '对不上这种卡片的状态不写');
});

test('卡片：金额只认正数', () => {
    assert.equal(cards.parseAmount('520'), '520.00');
    assert.equal(cards.parseAmount('￥ 0.5'), '0.50');
    assert.equal(cards.parseAmount('0'), '');
    assert.equal(cards.parseAmount('-5'), '');
    assert.equal(cards.parseAmount('一百'), '');
    assert.equal(cards.parseAmount(''), '');
});

test('点收款 / 退还 / 开红包：只改那一条，别的行不动', () => {
    const text = '前文\n<phone app="微信" owner="user" contact="A">\n[23:00] A：给你\n\n[23:01] A：[转账：520｜生日快乐]\n[23:02] A：[红包：恭喜发财｜88]\n[23:03] A：[音乐：晴天｜周杰伦]\n</phone>\n后文';
    const accepted = cards.setCardState(text, 0, 1, '已收款');
    assert.equal(accepted, text.replace('[转账：520｜生日快乐]', '[转账：520.00｜生日快乐｜已收款]'));
    assert.equal(cards.setCardState(text, 0, 1, '已退还'), text.replace('[转账：520｜生日快乐]', '[转账：520.00｜生日快乐｜已退还]'));
    assert.equal(cards.setCardState(text, 0, 2, '已领取'), text.replace('[红包：恭喜发财｜88]', '[红包：恭喜发财｜88.00｜已领取]'));
    assert.equal(cards.setCardState(accepted, 0, 1, '已退还'), null, '处理过的不能再改');
    assert.equal(cards.setCardState(text, 0, 1, '已领取'), null, '转账不能"领取"');
    assert.equal(cards.setCardState(text, 0, 2, '已退还'), null, '红包不能退');
    assert.equal(cards.setCardState(text, 0, 0, '已收款'), null, '普通消息');
    assert.equal(cards.setCardState(text, 0, 3, '已收款'), null, '音乐没有状态');
    assert.equal(cards.setCardState(text, 0, 9, '已收款'), null);
    assert.equal(cards.setCardState(text, 3, 1, '已收款'), null);
});

test('对方处理我发的转账 / 红包：找我发的最近一条没处理的', () => {
    const mine = (l) => l.sender === '我';
    const text = '<phone app="微信" owner="user" contact="A">\n[23:00] 我：[转账：100｜第一笔｜已收款]\n[23:01] A：[转账：5｜对方发的]\n[23:02] 我：[转账：200｜第二笔]\n[23:03] 我：[红包：拿去｜66]\n</phone>';
    assert.match(cards.settleMine(text, 0, 'accept', mine), /\[转账：200\.00｜第二笔｜已收款\]/);
    assert.match(cards.settleMine(text, 0, 'return', mine), /\[转账：200\.00｜第二笔｜已退还\]/);
    assert.match(cards.settleMine(text, 0, 'open', mine), /\[红包：拿去｜66\.00｜已领取\]/);
    assert.doesNotMatch(cards.settleMine(text, 0, 'accept', mine), /对方发的｜已收款/, '对方自己发的不动');
    // 只有红包没处理时，写成"收款"也算领了；只有转账时写"领取"也算收了；红包不能退
    const onlyPacket = '<phone app="微信" owner="user" contact="A">\n我：[红包：拿去｜66]\n</phone>';
    assert.match(cards.settleMine(onlyPacket, 0, 'accept', mine), /｜已领取\]/);
    assert.equal(cards.settleMine(onlyPacket, 0, 'return', mine), null);
    const onlyTransfer = '<phone app="微信" owner="user" contact="A">\n我：[转账：9]\n</phone>';
    assert.match(cards.settleMine(onlyTransfer, 0, 'open', mine), /\[转账：9\.00｜已收款\]/);
    assert.equal(cards.settleMine('<phone app="微信" contact="A">\nA：在\n</phone>', 0, 'accept', mine), null);
});

test('模型回复：卡片照常算消息，[收款] 这类指令不算消息，自己写的"已收款"不认', () => {
    assert.equal(cards.parseAction('[收款]'), 'accept');
    assert.equal(cards.parseAction('【已收款】'), 'accept');
    assert.equal(cards.parseAction('[退还]'), 'return');
    assert.equal(cards.parseAction('[已退回]'), 'return');
    assert.equal(cards.parseAction('[领取]'), 'open');
    assert.equal(cards.parseAction('[收下红包]'), 'open');
    assert.equal(cards.parseAction('收款'), '');
    assert.equal(cards.parseAction('[收款] 谢谢'), '');
    const { lines, actions } = parseReply('[收款]\n[23:01] A：谢谢老板\n[23:01] A：[转账：¥52｜回礼｜已收款]\nA：[领取]\n[23:02] A：[音乐：晴天 - 周杰伦]', { contact: 'A', threadLines: parseLines('[23:00] 我：[转账：100]') });
    assert.deepEqual(actions, ['accept', 'open']);
    assert.deepEqual(lines.map(formatLine), ['[23:01] A：谢谢老板', '[23:01] A：[转账：52.00｜回礼]', '[23:02] A：[音乐：晴天｜周杰伦]']);
    assert.equal(lines[1].card.state, '');
    assert.equal(lines[2].card.kind, 'music');
});

// ---------- 群聊：成员名单和 @ ----------
test('群聊：members 属性拆成成员名单，去重、去掉 @ 和空的', () => {
    const [block] = findPhoneBlocks('<phone app="微信" owner="user" contact="一家人" members="老妈、 老爸,@表姐，老妈；">\n老妈：吃饭\n</phone>');
    assert.deepEqual(block.members, ['老妈', '老爸', '表姐']);
    assert.deepEqual(findPhoneBlocks('<phone app="微信" contact="A">\nA：在\n</phone>')[0].members, []);
    assert.deepEqual(cards.splitMembers('Tom Lee/Anna'), ['Tom Lee', 'Anna']);
});

test('@：已知的名字整段认（可以带空格），@我 和 @所有人 算点到我', () => {
    const names = ['老妈', '老爸', 'Tom Lee'];
    const me = ['我', '小雨'];
    assert.deepEqual(cards.splitMentions('@老妈 今晚不回', names, me), [{ text: '@老妈', at: true, me: false }, { text: ' 今晚不回' }]);
    assert.deepEqual(cards.splitMentions('问问@Tom Lee吧', names, me), [{ text: '问问' }, { text: '@Tom Lee', at: true, me: false }, { text: '吧' }]);
    assert.deepEqual(cards.splitMentions('@小雨 你看看@老爸说的', names, me), [
        { text: '@小雨', at: true, me: true }, { text: ' 你看看' }, { text: '@老爸', at: true, me: false }, { text: '说的' },
    ]);
    assert.deepEqual(cards.splitMentions('@所有人 开会', names, me), [{ text: '@所有人', at: true, me: true }, { text: ' 开会' }]);
    assert.deepEqual(cards.splitMentions('@我', names, me), [{ text: '@我', at: true, me: true }]);
});

test('@：不认识的名字到空白或标点为止；邮箱、单独一个 @、没有 @ 的不动', () => {
    assert.deepEqual(cards.splitMentions('@新来的，你好', [], []), [{ text: '@新来的', at: true, me: false }, { text: '，你好' }]);
    assert.deepEqual(cards.splitMentions('发到 a.b@qq.com 就行', ['qq'], []), [{ text: '发到 a.b@qq.com 就行' }]);
    assert.deepEqual(cards.splitMentions('价格 @ 5 块', [], []), [{ text: '价格 @ 5 块' }]);
    assert.deepEqual(cards.splitMentions('普通消息', ['老妈'], ['我']), [{ text: '普通消息' }]);
    assert.deepEqual(cards.splitMentions('@a.b(c)', ['a.b(c)'], []), [{ text: '@a.b(c)', at: true, me: false }], '名字里的符号不会被当成正则');
    assert.equal(cards.splitMentions('@老妈@老爸', ['老妈', '老爸'], []).filter((p) => p.at).length, 2);
});

test('群聊回复：没写名字的行算上一个说话的人，开头就没名字的算 contact', () => {
    const { lines } = parseReply('一起去\n老妈：@小雨 又不回？\n那我不做你的饭了\n表姐：哈哈哈\n[链接：不回家吃饭的一百个理由｜沙雕日报]', { contact: '老爸', meNames: ['我', '小雨'] });
    assert.deepEqual(lines.map((l) => [l.sender, l.text]), [
        ['老爸', '一起去'], ['老妈', '@小雨 又不回？'], ['老妈', '那我不做你的饭了'], ['表姐', '哈哈哈'], ['表姐', '[链接：不回家吃饭的一百个理由｜沙雕日报]'],
    ]);
    assert.equal(lines[4].card.kind, 'link');
});

// ---------- user 发图片，模型识图 ----------
test('识图：回复里的 [识图：…] 不算消息，按顺序收起来', () => {
    assert.equal(cards.parseSeen('[识图：一只橘猫趴在键盘上]'), '一只橘猫趴在键盘上');
    assert.equal(cards.parseSeen('【图片描述: 自拍，穿白裙子】'), '自拍，穿白裙子');
    assert.equal(cards.parseSeen('[识图：]'), '');
    assert.equal(cards.parseSeen('我看了[识图：猫]'), '');
    assert.equal(cards.parseSeen('[图片：猫]'), '');
    const { lines, seen } = parseReply('[识图：一只橘猫趴在键盘上]\n斯长留：[识图：第二张是晚饭]\n[23:01] 斯长留：这猫挺胖', { contact: '斯长留', threadLines: parseLines('[23:00] 我：[图片：待识别](/user/images/A/phone_me_1.jpg)') });
    assert.deepEqual(seen, ['一只橘猫趴在键盘上', '第二张是晚饭']);
    assert.deepEqual(lines.map(formatLine), ['[23:01] 斯长留：这猫挺胖']);
});

test('识图：按地址给我发的图片换描述，别的图不动', () => {
    const text = '<phone app="微信" owner="user" contact="A">\n[23:00] 我：[图片：待识别](/user/images/A/phone_me_1.jpg)\n[23:00] 我：[图片：待识别](/user/images/A/phone_me_2.jpg)\n[23:01] A：[图片：雨]\n</phone>';
    const next = cards.setImageDesc(text, 0, '/user/images/A/phone_me_2.jpg', '一碗[牛肉]面');
    assert.equal(next, text.replace('[图片：待识别](/user/images/A/phone_me_2.jpg)', '[图片：一碗[牛肉 面](/user/images/A/phone_me_2.jpg)'));
    assert.equal(cards.setImageDesc(text, 0, '/user/images/A/nope.jpg', 'x'), null);
    assert.equal(cards.setImageDesc(text, 2, '/user/images/A/phone_me_1.jpg', 'x'), null);
    assert.equal(cards.UNSEEN, '待识别');
});

test('方括号记号：前后的空白不算内容，里面只有空白的照旧', async () => {
    const { findImages, parseCard, parseLine, parseSeen } = await import('../src/parser.js');
    assert.deepEqual(parseImage('[图片： \t猫 和  狗　]'), { desc: '猫 和  狗', url: '' });
    assert.equal(parseImage('[图片：   ]'), null);
    assert.deepEqual(findImages('看[图片：\n 猫 \n](/user/a.png)和【表情包: 狗 】'), [
        { start: 1, end: 24, desc: '猫', url: '/user/a.png' },
        { start: 25, end: 34, desc: '狗', url: '', sticker: true },
    ]);
    assert.deepEqual(findImages('[图片： ]([图片：猫])'), [], '空描述的记号连同后面的括号一起跳过');
    assert.deepEqual(parseCard('[转账：  520 ｜ 晚安  ]'), { kind: 'transfer', amount: '520.00', title: '', note: '晚安', state: '' });
    assert.equal(parseCard('[转账：   ]'), null);
    assert.equal(systemText('[系统：  对方把我拉黑了 ]'), '对方把我拉黑了');
    assert.equal(systemText('[系统： a ] b ]'), 'a ] b');
    assert.equal(systemText('[系统：   ]'), '');
    assert.equal(parseSeen('[识图：  一只橘猫 ]'), '一只橘猫');
    assert.equal(parseSeen('[识图：   ]'), '');
    assert.deepEqual(parseRelationAct('[好友申请 ： 我是小明 ]'), { kind: 'request', note: '我是小明' });
    assert.deepEqual(parseRelationAct('[加好友  我是小明]'), { kind: 'request', note: '我是小明' });
    assert.deepEqual(parseRelationAct('[好友申请：：我是小明]'), { kind: 'request', note: '：我是小明' });
    assert.deepEqual(parseRelationAct('[加好友   ]'), { kind: 'request', note: '' });
    assert.deepEqual(parseLine('[9:05]  斯长留 ： 好 '), { type: 'msg', time: '09:05', sender: '斯长留', text: '好' });
    assert.deepEqual(parseLine('[9:05]  ：好'), { type: 'msg', time: '09:05', sender: '', text: '好' });
    assert.deepEqual(parseLine('[9:05]：好'), { type: 'note', text: '[9:05]：好' });
    assert.equal(parseLine(`[9:05] ${'字'.repeat(24)}：好`).sender, '字'.repeat(24));
    assert.equal(parseLine(`[9:05] ${'字'.repeat(25)}：好`).type, 'note');
    const opts = { contact: '甲' };
    assert.equal(parseReply('甲：好\n[网名：  小甲 ]', opts).nick, '小甲');
    assert.deepEqual(parseReply('[网名：小甲]\n[网名： ]\n甲：好', opts).lines.map((l) => l.text), ['好'], '只有空白的也算改网名，不当消息');
    assert.equal(parseReply('[网名：小甲]\n[网名： ]\n甲：好', opts).nick, '');
    assert.deepEqual(parseReply('[网名：]\n甲：好', opts).lines.map((l) => l.text), ['[网名：]', '好']);
});

test('方括号记号：夹着一长串空白又对不上的行，也不会卡住', async () => {
    // 模型偶尔会吐出一大串空格、全角空格再接着写。解析要是卡住，存进楼层以后每次打开聊天都会再卡一次
    const { findImages, parseLine, parseSeen } = await import('../src/parser.js');
    const gap = (n) => ' '.repeat(n - 200) + '　'.repeat(200);
    const opts = { contact: '甲' };
    const quick = (label, run) => {
        const started = performance.now();
        run();
        assert.ok(performance.now() - started < 250, `${label} 用了 ${Math.round(performance.now() - started)}ms`);
    };
    quick('图片，没闭合', () => assert.equal(parseLine(`甲：[图片：${gap(1000)}猫`).image, undefined));
    quick('表情包，右括号后面还有字', () => assert.equal(parseLine(`甲：[表情包：${gap(1000)}猫] 哈哈`).image, undefined));
    quick('整段正文里找图片', () => assert.deepEqual(findImages(`甲：[图片：${gap(1300)}\n乙：好`), []));
    quick('转账', () => assert.equal(parseLine(`甲：[转账：${gap(1300)}520`).card, undefined));
    quick('系统提示', () => assert.equal(systemText(`[系统：${gap(1300)}对方把我拉黑了`), null));
    quick('识图', () => assert.equal(parseSeen(`[识图：${gap(1300)}一只猫`), ''));
    quick('网名', () => assert.equal(parseReply(`[网名：${gap(1300)}小甲\n甲：好`, opts).nick, ''));
    quick('好友申请', () => assert.equal(parseRelationAct(`[好友申请：${gap(1300)}你好`), null));
    quick('好友申请，没写冒号', () => assert.equal(parseRelationAct(`[加好友${gap(330)}你好`), null));
    quick('时间后面没有发送者', () => assert.equal(parseLine(`[12:30]${gap(6000)}甲`).type, 'note'));
    quick('时间后面的名字太长', () => assert.equal(parseLine(`[12:30]${gap(6000)}${'字'.repeat(30)}：好`).type, 'note'));
    // 写对了的，空白再多也照常认
    quick('闭合的图片', () => assert.equal(parseLine(`甲：[图片：${gap(6000)}猫]`).image.desc, '猫'));
    quick('带时间的消息', () => assert.equal(parseLine(`[12:30]${gap(6000)}甲：好`).sender, '甲'));
});

test('主动发消息：拼出整块 <phone>，名字里的引号和尖括号去掉，群聊带成员名单', () => {
    const lines = [{ type: 'msg', time: '21:05', sender: ME, text: '在吗' }, { type: 'msg', time: '21:05', sender: ME, text: '出来吃饭' }];
    const text = buildPhoneBlock({ app: '微信', contact: '斯"长<留>', lines });
    assert.equal(text, '<phone app="微信" owner="user" contact="斯长留">\n[21:05] 我：在吗\n[21:05] 我：出来吃饭\n</phone>');
    const [block] = findPhoneBlocks(text);
    assert.deepEqual([block.app, block.owner, block.contact, block.members], ['微信', 'user', '斯长留', []]);
    assert.deepEqual(parseLines(block.body).map((l) => l.text), ['在吗', '出来吃饭']);

    const group = buildPhoneBlock({ contact: '一家人', members: ['老妈', ' 老爸 ', ''], lines: [{ type: 'msg', time: '', sender: ME, text: '@老妈 我到了' }] });
    assert.equal(group, '<phone app="微信" owner="user" contact="一家人" members="老妈、老爸">\n我：@老妈 我到了\n</phone>');
    assert.deepEqual(findPhoneBlocks(group)[0].members, ['老妈', '老爸']);
});

test('主动发消息：联系人从聊天里找，最近的排前面，别人的手机不算；时间接着最近的手机', () => {
    const texts = [
        '<phone app="微信" owner="user" contact="老妈">\n[08:00] 老妈：起了没\n</phone>',
        '没有手机的一楼',
        '<phone app="QQ" owner="user" contact="一家人" members="老妈、老爸">\n[09:10] 老爸：吃了\n</phone>\n<phone app="微信" owner="斯长留" contact="阿青">\n[09:30] 阿青：？\n</phone>',
        '<phone app="短信" owner="user" contact="老妈">\n老妈：回电话\n</phone>',
    ];
    assert.deepEqual(knownContacts(texts, 'User'), [
        { contact: '老妈', app: '短信', members: [] },
        { contact: '一家人', app: 'QQ', members: ['老妈', '老爸'] },
        { contact: '老妈', app: '微信', members: [] },
    ]);
    assert.deepEqual(knownContacts(texts, 'User', 1).map((c) => c.contact), ['老妈']);
    assert.equal(recentPhoneTime(texts), '09:30');
    assert.equal(recentPhoneTime(texts.slice(3)), '');
    assert.equal(recentPhoneTime([]), '');
});

test('时间参数：只认 HH:MM', () => {
    assert.equal(normalizeTime('9:05'), '09:05');
    assert.equal(normalizeTime(' 23：59 '), '23:59');
    assert.equal(normalizeTime('24:00'), '');
    assert.equal(normalizeTime('晚上'), '');
    assert.equal(normalizeTime(''), '');
});

test('定位卡片：地点和地址；只写地点也行', () => {
    assert.deepEqual(cards.parseCard('[定位：星巴克（万象城店）｜深南大道 1881 号]'), { kind: 'location', amount: '', title: '星巴克（万象城店）', note: '深南大道 1881 号', state: '' });
    assert.deepEqual(cards.parseCard('【位置:老地方】'), { kind: 'location', amount: '', title: '老地方', note: '', state: '' });
    assert.equal(cards.formatCard({ kind: 'location', title: '人民公园 北门', note: '', state: '' }), '[定位：人民公园 北门]');
    assert.equal(cards.formatCard({ kind: 'location', title: '家', note: '幸福里 3 栋', state: '' }), '[定位：家｜幸福里 3 栋]');
    assert.equal(cards.parseCard('[定位：]'), null);
});

test('语音：方括号里是说的话；时长没写就按字数估，写了就用写的', () => {
    const v = cards.parseCard('[语音：你到哪了，我在楼下等你半天了]');
    assert.deepEqual([v.kind, v.title, v.seconds], ['voice', '你到哪了，我在楼下等你半天了', 4]);
    assert.deepEqual([cards.parseCard('[语音：12″｜等会儿再说]').title, cards.parseCard('[语音：12″｜等会儿再说]').seconds], ['等会儿再说', 12]);
    assert.equal(cards.parseCard('[语音消息：8秒｜嗯]').seconds, 8);
    assert.equal(cards.parseCard('[语音：999s｜很长]').seconds, 60);
    // 说的话本身是个数字时不当成时长
    assert.deepEqual([cards.parseCard('[语音：12秒]').title, cards.parseCard('[语音：12秒]').seconds], ['12秒', 1]);
    assert.equal(cards.formatCard({ kind: 'voice', title: '在吗]｜出来', note: '', state: '' }), '[语音：在吗 出来]');
    assert.equal(voiceSeconds(''), 1);
    assert.equal(voiceSeconds('嗯。'), 1);
    assert.equal(voiceSeconds('一二三四五'), 2);
    assert.equal(voiceSeconds('啊'.repeat(500)), 60);
    // 混在文字里的不算卡片
    assert.equal(cards.parseCard('我发了条[语音：在吗]'), null);
});

test('回复里的语音和定位照常是消息；语音可以连发', () => {
    const { lines } = parseReply('[23:00] 斯长留：[语音：到了]\n[23:00] 斯长留：[语音：你下来]\n[23:01] 斯长留：[定位：小区东门｜门卫室旁边]', { contact: '斯长留' });
    assert.deepEqual(lines.map((l) => l.card?.kind), ['voice', 'voice', 'location']);
    assert.deepEqual(lines.map((l) => l.text), ['[语音：到了]', '[语音：你下来]', '[定位：小区东门｜门卫室旁边]']);
});

test('主动发卡片：种类中英文都认；两个格子拼成卡片，填得不对是空串', () => {
    assert.deepEqual(['语音', 'voice', '定位', '位置', '红包', '转账', '音乐', '歌曲', '链接', '文字', 'TEXT', '视频'].map(cards.messageKind),
        ['voice', 'voice', 'location', 'location', 'redpacket', 'transfer', 'music', 'music', 'link', 'text', 'text', '']);
    // 图片、表情包也能主动发：后面写的是画面描述 / 表情包的样子，由生图接口画
    assert.deepEqual(['图片', '照片', 'image', '表情包', '表情', 'Sticker'].map(cards.messageKind), ['image', 'image', 'image', 'sticker', 'sticker', 'sticker']);
    assert.equal(cards.composeCard('image', '一只猫'), '', '图片不是卡片');
    assert.equal(cards.composeCard('voice', ' 我到楼下了 ', '忽略'), '[语音：我到楼下了]');
    assert.equal(cards.composeCard('location', '小区东门', '门卫室旁边'), '[定位：小区东门｜门卫室旁边]');
    assert.equal(cards.composeCard('redpacket', '88', ''), '[红包：恭喜发财，大吉大利｜88.00]');
    assert.equal(cards.composeCard('transfer', '¥200', '打车'), '[转账：200.00｜打车]');
    assert.equal(cards.composeCard('music', '晴天', '周杰伦'), '[音乐：晴天｜周杰伦]');
    assert.equal(cards.composeCard('redpacket', '很多', '晚安'), '');
    assert.equal(cards.composeCard('link', '', '说明'), '');
    assert.equal(cards.composeCard('text', '你好'), '');
});

test('主动发卡片：输入框里的一句话拆进两个格子', () => {
    assert.deepEqual(cards.cardFields('voice', '我到了，你下来'), { first: '我到了，你下来', second: '', ready: true });
    assert.deepEqual(cards.cardFields('location', '小区东门｜门卫室旁边'), { first: '小区东门', second: '门卫室旁边', ready: true });
    assert.deepEqual(cards.cardFields('redpacket', '晚安｜88'), { first: '88.00', second: '晚安', ready: true });
    assert.deepEqual(cards.cardFields('redpacket', '88'), { first: '88.00', second: '', ready: true });
    assert.deepEqual(cards.cardFields('redpacket', '晚安'), { first: '', second: '晚安', ready: false });
    assert.deepEqual(cards.cardFields('transfer', '打车回来'), { first: '', second: '打车回来', ready: false });
    assert.deepEqual(cards.cardFields('music', '晴天 - 周杰伦'), { first: '晴天', second: '周杰伦', ready: true });
    assert.deepEqual(cards.cardFields('link', '[今晚的月亮]'), { first: '今晚的月亮', second: '', ready: true });
    assert.deepEqual(cards.cardFields('voice', ''), { first: '', second: '', ready: false });
});

test('输入框里的字：像剧情正文的先发正文，短短一句的当成要发的话', () => {
    const story = '今天天气很好，于是小葵打算叫室友一起来玩\n"哎！心心我们叫一下豆豆好不好？"\n拿起手机给豆豆发';
    assert.equal(looksLikeNarration(story), true);
    assert.equal(looksLikeNarration('她笑了一下：「走吧。」'), true);
    assert.equal(looksLikeNarration('*伸了个懒腰*'), true);
    assert.equal(looksLikeNarration('小葵掏出手机，想了想。'), true);
    assert.equal(looksLikeNarration('我站在楼下，抬头看了一眼那扇亮着灯的窗户，风有点凉，手揣在兜里，站了很久很久，才慢慢往前走了两步，又停了下来。'), true);
    assert.equal(looksLikeNarration('豆豆出来玩吗'), false);
    assert.equal(looksLikeNarration('我出门了\n我到楼下了'), false);
    assert.equal(looksLikeNarration('明天见（记得带伞）'), false);
    assert.equal(looksLikeNarration('   '), false);
    assert.equal(looksLikeNarration(null), false);
});

test('拉黑 / 删除的系统提示：认得出是谁做了什么', () => {
    const M = RELATION_MARKS;
    assert.deepEqual(parseRelation(M.myBlock), { kind: 'block', by: 'me', note: '' });
    assert.deepEqual(parseRelation(M.myUnblock), { kind: 'unblock', by: 'me', note: '' });
    assert.deepEqual(parseRelation(M.myDelete), { kind: 'delete', by: 'me', note: '' });
    assert.deepEqual(parseRelation(M.theirBlock), { kind: 'block', by: 'them', note: '' });
    assert.deepEqual(parseRelation(M.theirUnblock), { kind: 'unblock', by: 'them', note: '' });
    assert.deepEqual(parseRelation(M.theirDelete), { kind: 'delete', by: 'them', note: '' });
    assert.deepEqual(parseRelation(M.rejected), { kind: 'rejected', by: '', note: '' });
    assert.deepEqual(parseRelation(M.notFriend), { kind: 'notFriend', by: '', note: '' });
    assert.deepEqual(parseRelation(M.myAccept), { kind: 'accept', by: 'me', note: '' });
    assert.deepEqual(parseRelation(M.theirAccept), { kind: 'accept', by: 'them', note: '' });
    assert.deepEqual(parseRelation(requestMark('me', '我错了')), { kind: 'request', by: 'me', note: '我错了' });
    assert.deepEqual(parseRelation(requestMark('them', '开门[快]\n')), { kind: 'request', by: 'them', note: '开门 快' });
    assert.deepEqual(parseRelation(requestMark('them')), { kind: 'request', by: 'them', note: '' });
    // 主 AI 写得稍微不一样也认
    assert.equal(parseRelation('【系统： 对方已将我加入黑名单】').kind, 'block');
    assert.equal(parseRelation('[系统：对方解除了对我的拉黑]').kind, 'unblock');
    assert.equal(parseRelation('[系统：对方同意了我的好友申请]').kind, 'accept');
    // 别的系统提示、普通的话不算
    assert.equal(parseRelation('[系统：对方撤回了一条消息]'), null);
    assert.equal(parseRelation('[系统：对方拒绝了我的好友申请]'), null);
    assert.equal(parseRelation('我把对方拉黑了'), null);
    assert.equal(systemText('[系统：对方撤回了一条消息]'), '对方撤回了一条消息');
    assert.equal(systemText('对方撤回了一条消息'), null);
});

test('两个人的关系：拉黑各管各的，删除要重新加好友', () => {
    const M = RELATION_MARKS;
    const notes = (...texts) => texts.map((text) => ({ type: 'note', text }));
    assert.equal(relationState([]).view, 'normal');
    assert.equal(relationState(notes(M.myBlock)).view, 'blocked');
    assert.equal(relationState(notes(M.myBlock, M.myUnblock)).view, 'normal');
    assert.equal(relationState(notes(M.theirBlock)).view, 'blockedBy');
    assert.equal(relationState(notes(M.theirBlock, M.rejected, M.theirUnblock)).view, 'normal');
    // 对方拉黑了我，我又拉黑了对方再解除：对方那边的拉黑还在
    assert.equal(relationState(notes(M.theirBlock, M.myBlock)).view, 'blocked');
    assert.equal(relationState(notes(M.theirBlock, M.myBlock, M.myUnblock)).view, 'blockedBy');
    // 删除：发申请不算恢复，通过了才算
    assert.equal(relationState(notes(M.myDelete)).view, 'deleted');
    let st = relationState(notes(M.myDelete, requestMark('them', '？')));
    assert.deepEqual([st.view, st.request, st.note], ['deleted', 'them', '？']);
    assert.equal(relationState(notes(M.myDelete, requestMark('them', '？'), M.myAccept)).view, 'normal');
    st = relationState(notes(M.theirDelete, M.notFriend, requestMark('me', '是我')));
    assert.deepEqual([st.view, st.request, st.note], ['deletedBy', 'me', '是我']);
    assert.equal(relationState(notes(M.theirDelete, requestMark('me', '是我'), M.theirAccept)).view, 'normal');
    // 没被删的时候写的好友申请不算数
    assert.equal(relationState(notes(requestMark('them', '在吗'))).request, '');
    // 普通消息不影响
    assert.equal(relationState([{ type: 'msg', sender: 'A', text: M.myBlock }]).view, 'normal');
});

test('关系跨楼层：前面楼里拉黑的，后面楼的新对话里还是拉黑', () => {
    const M = RELATION_MARKS;
    const block = (contact, body, app = '微信', owner = 'user') => `<phone app="${app}" owner="${owner}" contact="${contact}">\n${body}\n</phone>`;
    const chat = [
        { mes: block('斯长留', `斯长留：你听我解释\n${M.myBlock}`) },
        { mes: '他站在楼下。系统没有任何提示。' },
        { mes: `${block('陈呈', '陈呈：在吗')}\n${block('斯长留', '斯长留：？')}` },
        { mes: block('斯长留', M.myUnblock) },
    ];
    const who = { contact: '斯长留', app: '微信', userName: '小葵' };
    assert.equal(relationAt(chat, 0, who).view, 'blocked');
    assert.equal(relationAt(chat, 2, who).view, 'blocked');
    assert.equal(relationAt(chat, 3, who).view, 'normal');
    assert.equal(relationAt(chat, 2, { ...who, contact: '陈呈' }).view, 'normal');
    assert.equal(relationAt(chat, 2, { ...who, app: '短信' }).view, 'normal', '拉黑只管这一个 app');
    // 别人手机上的不算；同一楼里只看到指定的那个块为止
    assert.equal(relationAt([{ mes: block('斯长留', M.myBlock, '微信', '陈呈') }], 0, who).view, 'normal');
    const two = [{ mes: `${block('斯长留', M.myBlock)}\n${block('斯长留', M.myUnblock)}` }];
    assert.equal(relationAt(two, 0, { ...who, blockIndex: 0 }).view, 'blocked');
    assert.equal(relationAt(two, 0, who).view, 'normal');
});

test('回复里对方自己拉黑、删除、发申请、通过申请', () => {
    assert.deepEqual(parseRelationAct('[拉黑]'), { kind: 'block', note: '' });
    assert.deepEqual(parseRelationAct('【解除拉黑】'), { kind: 'unblock', note: '' });
    assert.deepEqual(parseRelationAct('[删除好友]'), { kind: 'delete', note: '' });
    assert.deepEqual(parseRelationAct('[通过好友申请]'), { kind: 'accept', note: '' });
    assert.deepEqual(parseRelationAct('[不通过]'), { kind: 'silent', note: '' });
    assert.deepEqual(parseRelationAct('[沉默]'), { kind: 'silent', note: '' });
    assert.deepEqual(parseRelationAct('[好友申请：我错了，通过一下]'), { kind: 'request', note: '我错了，通过一下' });
    assert.equal(parseRelationAct('拉黑'), null);
    assert.equal(parseRelationAct('[拉黑] 再见'), null);

    const reply = parseReply('斯长留：行\n斯长留：别再找我了\n[拉黑]\n[系统：对方把我拉黑了]', { contact: '斯长留' });
    assert.deepEqual(reply.lines.map((l) => l.text), ['行', '别再找我了']);
    assert.deepEqual(reply.relations, [{ kind: 'block', note: '', at: 2 }]);
    const ok = parseReply('[通过好友申请]\n斯长留：下不为例', { contact: '斯长留' });
    assert.deepEqual(ok.relations, [{ kind: 'accept', note: '', at: 0 }]);
    assert.deepEqual(ok.lines.map((l) => l.text), ['下不为例']);
    const ask = parseReply('[好友申请：？]\n[好友申请：开门]', { contact: '斯长留' });
    assert.deepEqual(ask.relations.map((r) => [r.kind, r.note]), [['request', '？'], ['request', '开门']]);
    assert.equal(ask.lines.length, 0);
});

test('markUndelivered：被拉黑 / 被删除时每条消息后面跟一行系统提示', () => {
    const mine = [{ type: 'msg', time: '10:00', sender: '我', text: '在吗' }, { type: 'msg', time: '10:00', sender: '我', text: '理我一下' }];
    assert.deepEqual(markUndelivered(mine, { view: 'normal' }), ['[10:00] 我：在吗', '[10:00] 我：理我一下']);
    assert.deepEqual(markUndelivered(mine, null), ['[10:00] 我：在吗', '[10:00] 我：理我一下']);
    assert.deepEqual(markUndelivered(mine, { view: 'blockedBy' }), ['[10:00] 我：在吗', RELATION_MARKS.rejected, '[10:00] 我：理我一下', RELATION_MARKS.rejected]);
    assert.deepEqual(markUndelivered(mine.slice(0, 1), { view: 'deletedBy' }), ['[10:00] 我：在吗', RELATION_MARKS.notFriend]);
    // 写回去再读出来，关系不变，消息还是消息
    const lines = parseLines(markUndelivered(mine, { view: 'blockedBy' }).join('\n'));
    assert.deepEqual(lines.map((l) => l.type), ['msg', 'note', 'msg', 'note']);
});

test('settleRelationReply：对方的回复放到现在的关系里看', () => {
    const state = (...marks) => relationState(parseLines(marks.join('\n')));
    const msg = (text) => ({ type: 'msg', time: '', sender: '斯长留', text });
    const reply = (raw) => parseReply(raw, { contact: '斯长留' });
    const settle = (st, raw, allow) => {
        const r = reply(raw);
        return settleRelationReply(st, r.lines, r.relations, allow);
    };
    // 群聊不管
    assert.deepEqual(settleRelationReply(null, [msg('嗯')], [{ kind: 'block', note: '', at: 0 }]), { entries: [msg('嗯')], quiet: false });
    // 正常：对方说完拉黑，后面的不要
    let out = settle(state(), '行，别找我了\n[拉黑]\n还有一句');
    assert.deepEqual(out.entries.map((e) => (typeof e === 'string' ? e : e.text)), ['行，别找我了', RELATION_MARKS.theirBlock]);
    out = settle(state(), '[删除好友]');
    assert.deepEqual(out.entries, [RELATION_MARKS.theirDelete]);
    // 关掉了"对方可以拉黑我"
    out = settle(state(), '行，别找我了\n[拉黑]', false);
    assert.deepEqual(out.entries.map((e) => e.text), ['行，别找我了']);
    // 正常时写的 [通过好友申请]、[好友申请] 没意义，丢掉
    out = settle(state(), '[通过好友申请]\n嗯');
    assert.deepEqual(out.entries.map((e) => e.text), ['嗯']);
    // 我删了对方：消息到不了，只有好友申请算数
    out = settle(state(RELATION_MARKS.myDelete), '你什么意思\n[好友申请：我错了，加回来好不好]');
    assert.deepEqual(out.entries, ['[系统：对方发来好友申请：我错了，加回来好不好]']);
    out = settle(state(RELATION_MARKS.myDelete), '[沉默]');
    assert.deepEqual(out, { entries: [], quiet: true });
    out = settle(state(RELATION_MARKS.myDelete), '你什么意思');
    assert.deepEqual(out, { entries: [], quiet: true });
    // 我发了申请：通过了才有消息；没写通过直接说话也算通过；沉默就什么都没有
    const asked = state(RELATION_MARKS.theirDelete, requestMark('me', '对不起'));
    out = settle(asked, '[通过好友申请]\n下不为例');
    assert.deepEqual(out.entries.map((e) => (typeof e === 'string' ? e : e.text)), [RELATION_MARKS.theirAccept, '下不为例']);
    out = settle(asked, '下不为例');
    assert.deepEqual(out.entries.map((e) => (typeof e === 'string' ? e : e.text)), [RELATION_MARKS.theirAccept, '下不为例']);
    assert.deepEqual(settle(asked, '[沉默]'), { entries: [], quiet: true });
    assert.deepEqual(settle(asked, '[不通过]'), { entries: [], quiet: true });
    // 写回去以后关系恢复
    assert.equal(state(RELATION_MARKS.theirDelete, requestMark('me', '对不起'), RELATION_MARKS.theirAccept).view, 'normal');
    // 被对方拉黑着：什么都到不了
    assert.deepEqual(settle(state(RELATION_MARKS.theirBlock), '嗯'), { entries: [], quiet: true });
});

// ───────── 标签里写了网名：换回本名 ─────────

test('canonContacts：单聊标签的 contact 和那个人的发言换回本名，别的一个字不动', async () => {
    const { canonContacts } = await import('../src/parser.js');
    const real = (name) => ({ 156500: '斯长留', 大笨蛋: '斯长留' }[name] ?? name);
    const text = [
        '他看了眼手机。',
        '<phone app="微信" owner="user" contact="156500" nick="160500">',
        '[22:57] 156500：到家没？',
        '【22:58】156500: 156500 是我新号',
        '[22:59] 我：156500：这是什么',
        '[系统：对方把我拉黑了]',
        '</phone>',
        "<phone app='QQ' owner=\"user\" contact='大笨蛋'>",
        '大笨蛋：在吗',
        '</phone>',
        '<phone app="微信" owner="user" contact="陈呈">',
        '[23:00] 陈呈：156500 是谁',
        '</phone>',
    ].join('\n');
    const out = canonContacts(text, real);
    assert.equal(out, [
        '他看了眼手机。',
        '<phone app="微信" owner="user" contact="斯长留" nick="160500">',
        '[22:57] 斯长留：到家没？',
        '【22:58】斯长留: 156500 是我新号',
        '[22:59] 我：156500：这是什么',
        '[系统：对方把我拉黑了]',
        '</phone>',
        "<phone app='QQ' owner=\"user\" contact=\"斯长留\">",
        '斯长留：在吗',
        '</phone>',
        '<phone app="微信" owner="user" contact="陈呈">',
        '[23:00] 陈呈：156500 是谁',
        '</phone>',
    ].join('\n'));
    // 再过一遍不再变
    assert.equal(canonContacts(out, real), out);
});

test('canonContacts：群聊、朋友圈、屏幕、没有要改的都原样返回', async () => {
    const { canonContacts } = await import('../src/parser.js');
    const real = (name) => (name === '156500' ? '斯长留' : name);
    const keep = [
        '<phone app="微信" owner="user" contact="156500" members="斯长留、陈呈">\n[10:00] 陈呈：在\n</phone>',
        '<phone app="朋友圈" owner="user">\n[10:00] 156500：今天\n</phone>',
        '<phone app="微信" owner="user" contact="斯长留">\n[10:00] 斯长留：在\n</phone>',
        '没有手机的一楼，156500',
        '<phone app="微信" owner="user" contact="156500">\n[10:00] 156500：没写完',
    ];
    for (const text of keep) assert.equal(canonContacts(text, real), text);
    // 别人的手机上也一样认
    assert.equal(canonContacts('<phone app="微信" owner="陈呈" contact="156500">\n[10:00] 156500：借点钱\n[10:01] 陈呈：不借\n</phone>', real),
        '<phone app="微信" owner="陈呈" contact="斯长留">\n[10:00] 斯长留：借点钱\n[10:01] 陈呈：不借\n</phone>');
});
