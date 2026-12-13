import test from 'node:test';
import assert from 'node:assert/strict';
import { matchDrafts, panelKey, saveQueue } from '../src/runtime.js';
import { aliasUndo } from '../src/undo.js';
import { finishPhotos } from '../src/image-slots.js';
import { buildMessages, buildFeedMessages } from '../src/prompt.js';
import { getSettings } from '../src/settings.js';
import { buildPhoneBlock, canonContacts, findPhoneBlocks, parseLine, parseReply, quotePrefix, recallMine, RELATION_MARKS } from '../src/parser.js';
import { readThread, threadRefs, trimThread } from '../src/threads.js';

const dm = (contact, body, app = '微信', members = []) => buildPhoneBlock({ app, contact, members, lines: body.split('\n') });
const msg = mes => ({ mes, name: '主角' });
const setup = (t, chat) => {
    const ctx = { chat, name1: '主角', extensionSettings: {}, substituteParams: t => t, getWorldInfoPrompt: async scan => { ctx.scan = scan.join(''); return {}; } };
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => { delete globalThis.SillyTavern; });
    return ctx;
};

test('编辑：按收件人迁移唯一草稿，不跨分支，不猜重名块', () => {
    const a = dm('甲', '甲：早');
    const b = dm('乙', '乙：晚安');
    const original = findPhoneBlocks(a)[0];
    const state = { key: panelKey(original, 1, '我'), body: original.body, draft: '草稿' };
    const previous = new Map([[0, state]]);
    const match = (text, swipe = 1) => matchDrafts(previous, findPhoneBlocks(text), swipe, '我');
    assert.equal(match(b + a).get(1).st, state);
    assert.ok(!match(b + a).get(1).unchanged);
    for (const text of [b, a + a, dm('甲', '甲：早', 'QQ'), dm('甲', '甲：早', '微信', ['甲'])]) assert.equal(match(text).size, 0);
    assert.equal(match(a, 2).size, 0);
});

test('存档：慢写盘只排一次尾写，分别返回结果，聊天之间互不阻塞', async () => {
    const a = [], b = [];
    let release, started;
    const began = new Promise(resolve => { started = resolve; });
    const calls = [];
    const save = saveQueue(async (chat, batch) => {
        calls.push([...batch]);
        if (chat === a && calls.length === 1) {
            started();
            return new Promise(resolve => { release = resolve; });
        }
        return true;
    });
    const p = save(a, 1);
    await began;
    const later = [2,3,4,5,6].map(i => save(a, i));
    assert.equal(await save(b, 7), true);
    assert.deepEqual(calls, [[1], [7]]);
    release(false);
    assert.equal(await p, false);
    assert.ok((await Promise.all(later)).every(Boolean));
    assert.deepEqual(calls[2], [2,3,4,5,6]);
});

test('同一文件发四次也能按位置识图，失败不消耗，下一轮不回捞', async t => {
    const photo = '我：[图片：待识别](/user/images/a.jpg)';
    const m = msg(dm('甲', [photo,photo,photo,photo].join('\n')));
    setup(t, [m]);
    const plan = await buildMessages(0, 0);
    assert.equal(plan.photos.length, 3);
    assert.equal((await buildMessages(0, 0)).photos.length, 3);
    m.mes = finishPhotos(m.mes, 0, plan.slots, ['二','三','四']);
    assert.match(m.mes, /图片：图片[\s\S]+图片：二[\s\S]+图片：三[\s\S]+图片：四/);
    assert.deepEqual((await buildMessages(0, 0)).photos, []);
    m.mes = dm('甲', photo + '\n甲：收到\n我：还在吗');
    assert.deepEqual((await buildMessages(0, 0)).photos, []);
    m.mes = dm('甲', photo);
    getSettings().visionEnabled = false;
    const closed = await buildMessages(0, 0);
    assert.deepEqual(closed.photos, []);
    assert.doesNotMatch(finishPhotos(m.mes, 0, closed.slots, []), /待识别/);
});

test('动态的配图不写到另一条同地址的动态里', async t => {
    const pic = '[图片：待识别](/user/images/x.jpg)';
    const m = msg(dm('', '[18:00] 我：上条\n' + pic + '\n[19:00] 我：这条\n' + pic, '朋友圈'));
    setup(t, [m]);
    const { slots } = await buildFeedMessages(0, 0, 1);
    assert.match(finishPhotos(m.mes, 0, slots, ['夜景'], 1), /上条\n\[图片：待识别[\s\S]*这条\n\[图片：夜景/);
});

test('记录按人、应用和群成员分开，跳过系统楼、其他手机和失效引用', t => {
    const ctx = setup(t, [
        msg(dm('甲', '甲：一')), msg(dm('甲', '甲：二', 'QQ')),
        msg(dm('甲', '乙：群', '微信', ['甲','乙'])), msg(dm('甲','丙：群', '微信',['甲','丙'])),
        msg(dm('乙','乙：他人记录').replace('owner="user"', 'owner="丙"')), { ...msg(dm('系统','系统：提示')), is_system: true },
    ]);
    const refs = [...threadRefs(ctx)];
    assert.equal(new Set(refs.map(r => r.key)).size, 4);
    assert.equal(refs.length, 4);
    assert.deepEqual(readThread(ctx, refs.at(-1)), ['甲：一']);
    ctx.chat[0].mes = dm('丙', '丙：新分支');
    assert.deepEqual(readThread(ctx, refs.at(-1)), []);
});

test('隔楼续聊用旧正文篇幅，保护应用、群成员、未送达与关闭选项', async t => {
    const ctx = setup(t, [
        msg(dm('甲', '甲：千纸鹤\n我：没送达\n' + RELATION_MARKS.rejected)),
        msg(dm('甲', '甲：另一个应用', 'QQ')),msg(dm('甲', '丙：秘密', '微信', ['丙'])),
        ...Array.from({ length: 8 }, () => msg('窗边的太阳很好。'.repeat(10))),msg(dm('甲', '我：暗号')),
    ]);
    const ask = async () => (await buildMessages(ctx.chat.length - 1, 0)).messages[1].content;
    const yes = await ask();
    assert.match(yes, /千纸鹤/);
    assert.doesNotMatch(yes, /没送达|另一个应用|秘密/);
    getSettings().threadMemory = false;
    const no = await ask();
    assert.doesNotMatch(no, /千纸鹤/);
    assert.ok(yes.length <= no.length);
    getSettings().threadMemory = true;
    getSettings().recentFloors = 0;
    assert.doesNotMatch(await ask(), /千纸鹤/);
    assert.match(trimThread(['过早'.repeat(50), '甲：之前', '我：本轮'.repeat(25)], 2, 20), /甲：之前\n(我：本轮){25}$/);
});

test('同名不同成员的群不能通过最近剧情或世界书混入', async t => {
    const ctx = setup(t, [msg(dm('家','甲：旧秘密','微信',['甲','丙'])), msg(dm('家','我：在吗','微信',['甲','乙']))]);
    const r = await buildMessages(1,0);
    assert.doesNotMatch(r.messages[1].content + ctx.scan, /旧秘密/);
});

test('引用只带短文字，不带图片路径和递归引用', () => {
    assert.equal(quotePrefix(parseLine('甲：[图片：小猫](/user/images/x.jpg)')), '[引用 甲：图片：小猫] ');
    assert.equal(quotePrefix(parseLine('甲：[引用 乙：你好] 早')), '[引用 甲：早] ');
});

test('本人撤回必须匹配原文，不能撤回他人或红包', () => {
    const raw = dm('甲','甲：在吗\n我：好\n我：[红包：你好｜1]');
    for (const [i, text] of [[0,'甲：在吗'], [1,'我：错了'], [2,'我：[红包：你好｜1]']]) {
        assert.equal(recallMine(raw,0,i,'主角',text,true), null);
    }
    const result = recallMine(raw,0,1,'主角','我：好',true);
    assert.doesNotMatch(result,/我：好/);
    assert.match(result,/尚未交给对方/);
    assert.match(recallMine(raw,0,1,'主角','我：好',false), /可能已读/);
});

test('对方撤回仅作用于本人本次上一句，不能跨人或处理款项', () => {
    const reply = text => parseReply(text, { contact: '甲', allowedSenders: ['甲','乙'] }).lines;
    assert.deepEqual(reply('甲：[撤回]'), []);
    assert.equal(reply('甲：早\n乙：[撤回]')[0].text,'早');
    assert.equal(reply('甲：早\n甲：[撤回]')[0].text,'[已撤回]');
    assert.equal(reply('甲：[转账：10]\n甲：[撤回]')[0].card.kind, 'transfer');
});

test('撤销自动认名只恢复改过的段落，保护后来新增的消息和备注，冲突时退出', () => {
    const m = msg(dm('别名','别名：早') + dm('甲','甲：自己的'));
    const after = [{name:'甲',was:['别名']}];
    const undo = aliasUndo('甲',['别名'],[],after);
    const next = canonContacts(m.mes, () => '甲');
    undo.record(m,next);
    m.mes = next.replace('甲：早','甲：早\n我：后来');
    const result = undo.restore([{...after[0],remark:'新备注'}],[m]);
    assert.match(result.updates.get(m),/别名：早\n我：后来[\s\S]*甲：自己的/);
    assert.equal(result.contacts[0].remark, '新备注');
    assert.equal(undo.restore([{...after[0],nick:'更新'}],[m]),null);
    m.mes = next.replace('甲：早','甲：我改了');
    assert.equal(undo.restore(after,[m]),null);
});
