import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildPhoneBlock, canonContacts, findPhoneBlocks, groupName, groupChanges, parseLines, parseRelation, parseReply, renameNote,
} from '../src/parser.js';
import { buildMessages } from '../src/prompt.js';
import { getSettings } from '../src/settings.js';
import { groupAt, groupDirectory, threadRefs, readThread, threadKey } from '../src/threads.js';

const group = (contact, body, members = ['甲', '乙'], app = '微信') => ({
    name: '主角', mes: buildPhoneBlock({ app, contact, members, lines: body.split('\n') }),
});
const setup = (t, chat) => {
    const ctx = {
        chat, name1: '主角', name2: '甲', extensionSettings: {},
        substituteParams: str => str.replaceAll('{{user}}', '主角'),
        getWorldInfoPrompt: async scan => { ctx.scan = scan.join('\n'); return {}; },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => { delete globalThis.SillyTavern; });
    return ctx;
};

test('群名保留表情，不接受空名、截断标签、宏、换行或过长名字', () => {
    assert.equal(groupName(' 猫猫🐾 '), '猫猫🐾');
    assert.equal(groupName('🐾'.repeat(24)), '🐾'.repeat(24));
    for (const bad of ['', ' ', '甲\n乙', '</phone>', '【群】', '」', '他"的群', '{{user}}', '🐾'.repeat(25)]) {
        assert.equal(groupName(bad), '');
        assert.equal(renameNote('甲', bad), '');
    }
    const note = renameNote('我', '拉黑、拒收和删除好友');
    assert.equal(parseRelation(note), null);
    assert.deepEqual(groupChanges(parseLines(note), ['甲']), ['拉黑、拒收和删除好友']);
});

test('群改名仅采纳本群实名成员一条完整指令，保留发言顺序', () => {
    const opts = { contact: '甲', allowedSenders: ['甲','乙'], allowRename: true, meNames: ['我','主角'], aliases: new Map([['小乙','乙'],['主角','甲']]) };
    const raw = '甲：晚安\n小乙：[改群名：夜猫子]\n乙：别睡\n甲：[改群名：乱改]';
    const result = parseReply(raw, opts);
    assert.deepEqual(result.rename, { actor: '乙', name: '夜猫子', at: 1 });
    assert.deepEqual(result.lines.map(l => l.text), ['晚安','别睡']);
    assert.equal(parseReply(raw, { ...opts, partial: true }).rename, null);
    assert.equal(parseReply(raw, { ...opts, allowRename: false }).rename, null);
    for (const text of ['甲：[改群名：半截', '[改群名：没署名]', '外人：[改群名：越权]', '我：[改群名：冒名]', '主角：[改群名：冒名]',
        '甲：有人说[改群名：开玩笑]', '乙：[引用 甲：改群名] 认真的？', '乙：[改群名：{{user}}]']) {
        assert.equal(parseReply(text, opts).rename, null, text);
    }
});

test('新旧群名共用历史和置顶键，支持改回旧名，成员顺序与用户本人不影响归属', t => {
    const first = group('旧名', '甲：在吗');
    const key = threadKey(findPhoneBlocks(first.mes)[0]);
    const ctx = setup(t, [first, group('旧名', renameNote('我','新名')), group('新名', renameNote('乙','夜猫子'), ['乙','主角','甲'])]);
    const items = [...threadRefs(ctx)];
    assert.equal(items.length, 3);
    assert.ok(items.every(r => r.key === key && r.contact === '夜猫子'));
    assert.deepEqual(readThread(ctx, items.at(-1)), ['甲：在吗']);
    assert.deepEqual([...items[0].aliases], ['旧名','新名','夜猫子']);
    assert.ok(!groupAt(ctx,0).conflict('旧名'));
    ctx.chat.push(group('夜猫子', renameNote('甲','旧名')));
    assert.equal(groupAt(ctx,0).name,'旧名');
    assert.equal(groupAt(ctx,0).key,key);
});

test('切分支、编辑或删除后重新认名，普通群消息可复用索引', t => {
    const orig = group('旧名','甲：早');
    const ctx = setup(t, [orig, group('旧名', renameNote('甲','新名'))]);
    const cache = groupDirectory(ctx);
    orig.mes = group('旧名','甲：再发一条').mes;
    assert.equal(groupDirectory(ctx),cache);
    ctx.chat[1].mes = group('旧名', renameNote('丙','假名')).mes;
    assert.equal(groupAt(ctx,0).name, '旧名');
    ctx.chat[1].mes = group('旧名',renameNote('乙','分支')).mes;
    assert.equal(groupAt(ctx,0).name, '分支');
    ctx.chat.pop();
    assert.equal(groupAt(ctx,0).name, '旧名');
});

test('不能把成员相同的两个群通过改名合并；不同应用、同名单聊、其他手机互不串名', async t => {
    const other = group('旧名', renameNote('甲','别人群'));
    other.mes = other.mes.replace('owner="user"', 'owner="丙"');
    const ctx = setup(t, [
        group('已有群', '甲：另一个群'), group('旧名', '乙：秘密私聊', []),
        group('旧名','甲：不同应用',['甲','乙'],'QQ'),group('旧名','甲：其他成员',['甲','丙']),
        other,group('旧名','甲：在吗\n' + renameNote('乙','已有群')),
    ]);
    assert.ok(groupAt(ctx,0).conflict('已有群'));
    assert.equal(groupAt(ctx,0).name,'旧名');
    ctx.chat[5].mes = group('旧名','甲：在吗\n'+renameNote('乙','新名')).mes;
    ctx.chat.push(group('新名','我：群里有人吗'));
    const built = await buildMessages(6,0);
    for (const text of [built.messages[1].content, ctx.scan]) {
        assert.match(text,/甲：在吗/);
        assert.doesNotMatch(text,/另一个群|秘密私聊|不同应用|其他成员|别人群/);
    }
});

test('续聊提示词读当前群名，关闭角色改名后仍保留已有名字，私聊不给群指令', async t => {
    const ctx = setup(t,[group('旧名', '甲：暗号是千纸鹤\n' + renameNote('我','新名')),
        ...Array.from({length:7}, () => ({name:'甲',mes:'这是一段比较长的正文。'.repeat(8)})),
        group('旧名', '我：暗号？')]);
    const result = await buildMessages(8,0);
    assert.equal(result.allowRename,true);
    assert.match(result.messages[0].content,/群聊「新名」.*\[改群名：/);
    assert.match(result.messages[1].content,/千纸鹤/);
    assert.match(result.messages[1].content,/对方="新名"/);
    getSettings().groupRename = false;
    const off = await buildMessages(8,0);
    assert.match(off.messages[0].content,/群聊「新名」/);
    assert.doesNotMatch(off.messages[0].content,/\[改群名：/);
    assert.equal(off.allowRename,false);
    getSettings().groupRename = true;
    ctx.chat.push(group('甲','我：在吗',[]));
    assert.equal((await buildMessages(9,0)).allowRename,false);
});

test('未写成员名单的旧群聊按发言人识别，不被个人备注改名', t => {
    const old = group('旧群','甲：早\n乙：早\n'+renameNote('甲','新群'),[]);
    const ctx = setup(t,[old]);
    assert.equal(groupAt(ctx,0).name,'新群');
    assert.equal(canonContacts(old.mes, () => '真实姓名',ctx.name1),old.mes);
});
