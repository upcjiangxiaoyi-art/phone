import test from 'node:test';
import assert from 'node:assert/strict';
import { appName, menuItems } from '../src/platforms.js';
import { buildPhoneBlock, findPhoneBlocks, parseReply, relationAt, RELATION_MARKS, supportsText } from '../src/parser.js';
import { threadKey } from '../src/threads.js';
import { SEND_KINDS, rememberChoices } from '../src/outbox.js';
import { buildMessages } from '../src/prompt.js';

const contact = '严晋';
const block = (app, ...lines) => buildPhoneBlock({ app, contact, lines });

test('平台别名统一，旧通知和账单仍按屏幕解析', () => {
    assert.deepEqual(['wechat', 'qq', 'SMS', 'iMESSAGE', 'Alipay', ' 飞书 '].map(appName),
        ['微信', 'QQ', '短信', 'iMessage', '支付宝', '飞书']);
    const [sms, wallet, notice, bill] = findPhoneBlocks(block('sms','我：好') + block('Alipay','我：收到')
        + '<sms>[From|严晋]\n[In|在吗]</sms><alipay>[Type|转账成功]\n[Amount|520]</alipay>');
    assert.ok(!sms.screen && !wallet.screen && notice.screen && bill.screen);
});

test('同一人微信拉黑不影响其他平台，消息线程分开', () => {
    const mes = block('WeChat', RELATION_MARKS.myBlock) + block('QQ','我：好');
    const [a,b] = findPhoneBlocks(mes);
    assert.notEqual(threadKey(a),threadKey(b));
    for (const app of ['微信','QQ','短信','支付宝','iMessage']) {
        assert.equal(relationAt([{mes}],0,{app,contact,userName:'我'}).view,app==='微信'?'blocked':'normal');
    }
});

test('菜单切换不改原顺序，输入和模型回复遵守平台能力', () => {
    const kinds = app => menuItems(app,SEND_KINDS).map(item=>item.kind);
    assert.deepEqual(kinds('短信'), ['text','link']);
    assert.equal(kinds('支付宝')[0],'transfer');
    assert.equal(kinds('微信')[0],'text');
    assert.ok(!kinds('iMessage').includes('transfer'));
    assert.equal(supportsText('短信','等你[表情包：眨眼]'),false);
    assert.equal(supportsText('短信','明天再转账'),true);
    const raw = '严晋：[转账：520｜打车]\n严晋：到了[表情包：猫]\n严晋：[收款]';
    const sms = parseReply(raw,{contact,app:'短信'});
    assert.deepEqual(sms.lines.map(l=>l.text),['到了']);
    assert.equal(sms.actions.length,0);
    assert.equal(parseReply(raw,{contact,app:'支付宝'}).lines[0].card.amount,'520.00');
});

test('短信回复不带生图规则，支付宝保留转账而不提示音乐', async t => {
    const mes = block('短信','我：好') + block('支付宝','我：好');
    const ctx = { chat:[{mes}],name1:'衣翩翩',name2:contact,characterId:0,extensionSettings:{},
        characters:[{name:contact,avatar:'boss.png',data:{extensions:{}}}],
        substituteParams:s=>s, getWorldInfoPrompt:async()=>({}) };
    globalThis.SillyTavern={ getContext:()=>ctx };
    t.after(()=>{delete globalThis.SillyTavern;});
    Object.assign((await import('../src/settings.js')).getSettings(), {cardsEnabled:true,imageEnabled:true,imageRule:'画图测试'});
    const prompt = async i => (await buildMessages(0,i)).messages.map(m=>m.content).join('');
    const sms = await prompt(0);
    assert.match(sms,/短信只发/);
    assert.doesNotMatch(sms,/画图测试|转账：金额/);
    const wallet = await prompt(1);
    assert.match(wallet,/转账：金额/);
    assert.doesNotMatch(wallet,/音乐：歌名/);
});

test('弹窗里的选择：变了才存，没变不存', t => {
    let saves = 0;
    const stored = { composeReply: 'story', composeApp: 'QQ' };
    const ctx = { extensionSettings: { interactive_phone: stored }, saveSettingsDebounced: () => { saves++; } };
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => { delete globalThis.SillyTavern; });
    rememberChoices({ composeReply: 'story', composeApp: 'QQ' });
    rememberChoices({ composeReply: 'story' });
    assert.equal(saves, 0);
    rememberChoices({ composeReply: 'story', composeApp: '微信' });
    assert.deepEqual([saves, stored.composeReply, stored.composeApp], [1, 'story', '微信']);
    rememberChoices({ composeReply: 'none', composeApp: '短信' });
    assert.deepEqual([saves, stored.composeReply, stored.composeApp], [2, 'none', '短信']);
    // 从没存过的项：默认值是 phone，选了别的要存，选回默认值也要存
    rememberChoices({ momentReply: 'phone' });
    assert.equal(saves, 2);
    rememberChoices({ momentReply: 'none' });
    rememberChoices({ momentReply: 'phone' });
    assert.deepEqual([saves, stored.momentReply], [4, 'phone']);
});
