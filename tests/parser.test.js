import test from 'node:test';
import assert from 'node:assert/strict';
import {
    addMinutes,
    appendLines,
    buildMyLines,
    findPhoneBlocks,
    formatLine,
    isMine,
    isUserOwner,
    locateBlock,
    parseLines,
    parseReply,
    replaceBlocks,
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
