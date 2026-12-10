import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { messageKind } from '../src/parser.js';
import { WORLDBOOK_NAME, applySpeakRule } from '../src/worldbook.js';

const load = async () => JSON.parse(await readFile(new URL(`../worldbook/${WORLDBOOK_NAME}.json`, import.meta.url), 'utf8'));
const state = (data) => Object.values(data.entries).map((e) => [e.comment, !e.disable]);

test('自带世界书：默认禁止代写，抢话模式那条关着；每条都包在 phone_rules 里', async () => {
    const data = await load();
    assert.deepEqual(state(data), [
        ['互动手机·何时输出标签与格式', true],
        ['互动手机·禁止代写“我”', true],
        ['互动手机·抢话模式：可以偶尔替“我”发消息', false],
        ['互动手机·朋友圈', true],
    ]);
    for (const entry of Object.values(data.entries)) {
        assert.match(entry.content, /^<phone_rules>\n[\s\S]+\n<\/phone_rules>$/);
        assert.equal(entry.constant, true);
    }
});

test('抢话模式开关：两条规则二选一，来回切都对；别的条目不动', async () => {
    const data = await load();
    assert.equal(applySpeakRule(data, true), true);
    assert.deepEqual(state(data).map(([, on]) => on), [true, false, true, true]);
    assert.equal(applySpeakRule(data, false), true);
    assert.deepEqual(state(data).map(([, on]) => on), [true, true, false, true]);
});

test('抢话模式开关：旧版世界书里没有那一条时什么都不改', async () => {
    const data = await load();
    delete data.entries['2'];
    assert.equal(applySpeakRule(data, true), false);
    assert.deepEqual(state(data).map(([, on]) => on), [true, true, true]);
    assert.equal(applySpeakRule({}, true), false);
});

test('自带快捷回复：按钮走 /phone 和 /moment 命令，格式是酒馆认的那种', async () => {
    const data = JSON.parse(await readFile(new URL('../quickreply/互动手机.json', import.meta.url), 'utf8'));
    assert.equal(data.version, 2);
    assert.equal(data.name, '互动手机');
    assert.deepEqual(data.qrList.map((q) => [q.label, q.message]), [
        ['发消息', '/phone'], ['发给TA', '/phone to="{{char}}"'],
        ['语音', '/phone type=语音'], ['定位', '/phone type=定位'], ['红包', '/phone type=红包'],
        ['转账', '/phone type=转账'], ['歌曲', '/phone type=音乐'], ['链接', '/phone type=链接'],
        ['朋友圈', '/moment'],
    ]);
    assert.deepEqual(data.qrList.map((q) => q.id), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(data.idIndex, 9);
    // 按钮上写的种类，/phone 都得认
    for (const q of data.qrList) {
        const type = q.message.match(/type=(\S+)/)?.[1];
        if (type) assert.ok(messageKind(type) && messageKind(type) !== 'text', type);
    }
    for (const q of data.qrList) assert.ok(q.title && q.icon && q.showLabel);
});
