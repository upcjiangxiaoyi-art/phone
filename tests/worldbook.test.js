import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { messageKind } from '../src/parser.js';
import { SCREEN_TAGS, parseScreen } from '../src/screens.js';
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
        ['互动手机·屏幕·总则', true], ['互动手机·屏幕·微博', true], ['互动手机·屏幕·热搜榜', true], ['互动手机·屏幕·短信', true],
        ['互动手机·屏幕·小红书', true], ['互动手机·屏幕·论坛', true], ['互动手机·屏幕·锁屏通知', true],
        ['互动手机·屏幕·抖音（提到才触发）', true], ['互动手机·屏幕·邮件（提到才触发）', true], ['互动手机·屏幕·外卖（提到才触发）', true],
        ['互动手机·屏幕·豆瓣小组（提到才触发）', true], ['互动手机·屏幕·支付宝（提到才触发）', true],
    ]);
    for (const entry of Object.values(data.entries)) {
        assert.match(entry.content, /^<phone_rules>\n[\s\S]+\n<\/phone_rules>$/);
        // 常驻的不用关键词；提到才触发的必须有关键词
        assert.equal(entry.constant, !entry.key.length, entry.comment);
        assert.equal(String(entry.uid), Object.keys(data.entries).find((k) => data.entries[k] === entry));
    }
});

test('自带世界书：屏幕条目排在聊天规则后面（预算不够时先丢它们），教的标签插件都认，不限制手机搞事情', async () => {
    const data = await load();
    const entries = Object.values(data.entries);
    const core = entries.filter((e) => !e.comment.includes('屏幕'));
    const screens = entries.filter((e) => e.comment.includes('屏幕'));
    assert.equal(screens.length, 12);
    assert.ok(Math.min(...core.map((e) => e.order)) > Math.max(...screens.map((e) => e.order)));
    assert.equal(new Set(entries.map((e) => e.order)).size, entries.length);
    const taught = new Set();
    for (const e of screens) {
        for (const m of e.content.matchAll(/<([a-z]+)>\n([\s\S]*?)<\/\1>/g)) {
            if (m[1] === 'phone_rules') continue;
            assert.ok(SCREEN_TAGS.includes(m[1]), m[1]);
            assert.ok(parseScreen(m[1], m[2]), `${e.comment} 里的示例读不出来`);
            taught.add(m[1]);
        }
    }
    // 朋友圈用插件自己能点赞评论的那套，不教旧的 <moments>
    assert.deepEqual([...taught].sort(), SCREEN_TAGS.filter((t) => t !== 'moments').sort());
    const all = screens.map((e) => e.content).join('\n');
    assert.ok(!/凭空制造|服从剧情|要有来由/.test(all));
    assert.match(all, /一轮只贴一块屏幕/);
});

test('抢话模式开关：两条规则二选一，来回切都对；别的条目不动', async () => {
    const data = await load();
    assert.equal(applySpeakRule(data, true), true);
    assert.deepEqual(state(data).map(([, on]) => on).slice(0, 4), [true, false, true, true]);
    assert.ok(state(data).slice(4).every(([, on]) => on));
    assert.equal(applySpeakRule(data, false), true);
    assert.deepEqual(state(data).map(([, on]) => on).slice(0, 4), [true, true, false, true]);
});

test('抢话模式开关：旧版世界书里没有那一条时什么都不改', async () => {
    const data = await load();
    delete data.entries['2'];
    assert.equal(applySpeakRule(data, true), false);
    assert.deepEqual(state(data).map(([, on]) => on).slice(0, 3), [true, true, true]);
    assert.equal(applySpeakRule({}, true), false);
});

test('自带快捷回复：按钮走 /phone 和 /moment 命令，格式是酒馆认的那种', async () => {
    const data = JSON.parse(await readFile(new URL('../quickreply/互动手机.json', import.meta.url), 'utf8'));
    assert.equal(data.version, 2);
    assert.equal(data.name, '互动手机');
    assert.deepEqual(data.qrList.map((q) => [q.label, q.message]), [
        ['发消息', '/phone'], ['发给TA', '/phone to="{{char}}"'],
        ['图片', '/phone type=图片'], ['表情包', '/phone type=表情包'],
        ['语音', '/phone type=语音'], ['定位', '/phone type=定位'], ['红包', '/phone type=红包'],
        ['转账', '/phone type=转账'], ['歌曲', '/phone type=音乐'], ['链接', '/phone type=链接'],
        ['朋友圈', '/moment'],
    ]);
    assert.deepEqual(data.qrList.map((q) => q.id), [1, 2, 10, 11, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(data.idIndex, 11);
    // 按钮上写的种类，/phone 都得认
    for (const q of data.qrList) {
        const type = q.message.match(/type=(\S+)/)?.[1];
        if (type) assert.ok(messageKind(type) && messageKind(type) !== 'text', type);
    }
    for (const q of data.qrList) assert.ok(q.title && q.icon && q.showLabel);
});
