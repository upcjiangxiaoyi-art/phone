import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { WORLDBOOK_NAME, applySpeakRule } from '../src/worldbook.js';

const load = async () => JSON.parse(await readFile(new URL(`../worldbook/${WORLDBOOK_NAME}.json`, import.meta.url), 'utf8'));
const state = (data) => Object.values(data.entries).map((e) => [e.comment, !e.disable]);

test('自带世界书：默认禁止代写，抢话模式那条关着；每条都包在 phone_rules 里', async () => {
    const data = await load();
    assert.deepEqual(state(data), [
        ['互动手机·何时输出标签与格式', true],
        ['互动手机·禁止代写“我”', true],
        ['互动手机·抢话模式：可以偶尔替“我”发消息', false],
    ]);
    for (const entry of Object.values(data.entries)) {
        assert.match(entry.content, /^<phone_rules>\n[\s\S]+\n<\/phone_rules>$/);
        assert.equal(entry.constant, true);
    }
});

test('抢话模式开关：两条规则二选一，来回切都对；别的条目不动', async () => {
    const data = await load();
    assert.equal(applySpeakRule(data, true), true);
    assert.deepEqual(state(data).map(([, on]) => on), [true, false, true]);
    assert.equal(applySpeakRule(data, false), true);
    assert.deepEqual(state(data).map(([, on]) => on), [true, true, false]);
});

test('抢话模式开关：旧版世界书里没有那一条时什么都不改', async () => {
    const data = await load();
    delete data.entries['2'];
    assert.equal(applySpeakRule(data, true), false);
    assert.deepEqual(state(data).map(([, on]) => on), [true, true]);
    assert.equal(applySpeakRule({}, true), false);
});
