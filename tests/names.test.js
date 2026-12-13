import test from 'node:test';
import assert from 'node:assert/strict';
import { bookPrompt, cleanName, displayName, findContact, nickRule, senderAliases, tidyNick } from '../src/names.js';
import { parseReply } from '../src/parser.js';

const book = [
    { name: '斯长留/长留', nick: 'S.', remark: '大笨蛋' },
    { name: '陆羽', nick: '羽毛不会飞', remark: '' },
    { name: '周姐', nick: '', remark: '房东' },
    { name: '', nick: '没名字', remark: 'x' },
];

test('cleanName：去掉会搅乱标签的字，限制长度', () => {
    assert.equal(cleanName('  大\n笨蛋 "<b>" [系统] '), '大 笨蛋 b 系统');
    assert.equal(cleanName('a'.repeat(40)).length, 24);
    assert.equal(cleanName(null), '');
});

test('findContact：先认本名和别名，再认网名、备注', () => {
    assert.equal(findContact(book, '长留').nick, 'S.');
    assert.equal(findContact(book, 'S.').name, '斯长留/长留');
    assert.equal(findContact(book, '房东').name, '周姐');
    assert.equal(findContact(book, '路人'), null);
    assert.equal(findContact(book, ''), null);
    assert.equal(findContact(null, '斯长留'), null);
});

test('displayName：自己的手机上 备注 > 网名 > 本名；别人的手机上只有网名', () => {
    const o = { book, userName: '江小漪', myNick: '实乃梨' };
    assert.equal(displayName('斯长留', o), '大笨蛋');
    assert.equal(displayName('陆羽', o), '羽毛不会飞');
    assert.equal(displayName('周姐', o), '房东');
    assert.equal(displayName('路人', o), '路人');
    assert.equal(displayName('相亲相爱一家人', o), '相亲相爱一家人');
    assert.equal(displayName('斯长留', { ...o, own: false }), 'S.');
    assert.equal(displayName('周姐', { ...o, own: false }), '周姐');
    // user 自己
    assert.equal(displayName('我', o), '实乃梨');
    assert.equal(displayName('江小漪', o), '实乃梨');
    assert.equal(displayName('我', { book, userName: '江小漪' }), '江小漪');
    assert.equal(displayName('我', {}), '我');
    assert.equal(displayName('', o), '');
    // 主 AI 把网名直接写进了标签：照样显示备注
    assert.equal(displayName('S.', o), '大笨蛋');
});

test('senderAliases：模型把发送者写成网名、备注、别名时换回本名', () => {
    const map = senderAliases(book, ['斯长留']);
    assert.deepEqual([...map], [['S.', '斯长留'], ['大笨蛋', '斯长留'], ['长留', '斯长留']]);
    // 群里有人本名就叫这个网名时不抢
    assert.equal(senderAliases(book, ['斯长留', 'S.']).has('S.'), false);
    assert.equal(senderAliases(book, ['路人']).size, 0);
    const reply = parseReply('S.：在吗\n大笨蛋：理我\n别人：混进来的', { contact: '斯长留', allowedSenders: ['斯长留'], aliases: map });
    assert.deepEqual(reply.lines.map((l) => `${l.sender}：${l.text}`), ['斯长留：在吗', '斯长留：理我']);
});

test('bookPrompt：告诉主 AI 网名和备注，标签里照旧写本名', () => {
    const text = bookPrompt(book, { userName: '江小漪', myNick: '实乃梨' });
    assert.match(text, /^<手机通讯录>\n/);
    assert.match(text, /- 斯长留：网名「S\.」；江小漪 给的备注「大笨蛋」\n/);
    assert.match(text, /- 陆羽：网名「羽毛不会飞」\n/);
    assert.match(text, /- 周姐：江小漪 给的备注「房东」\n/);
    assert.doesNotMatch(text, /没名字/);
    assert.match(text, /江小漪 自己的网名：「实乃梨」/);
    assert.match(text, /照旧写本名，不要写网名和备注。\n<\/手机通讯录>$/);
    assert.equal(bookPrompt([], { userName: '江小漪' }), '');
    assert.equal(bookPrompt([{ name: '陆羽', nick: '', remark: '' }], {}), '');
    assert.match(bookPrompt([], { userName: '江小漪', myNick: '实乃梨' }), /自己的网名：「实乃梨」/);
});

test('nickRule：回短信的模型只知道网名，不知道备注', () => {
    const rule = nickRule(book, ['斯长留', '周姐'], '实乃梨');
    assert.match(rule, /「斯长留」的网名是「S\.」，"我"的网名是「实乃梨」/);
    assert.doesNotMatch(rule, /大笨蛋|房东/);
    assert.equal(nickRule(book, ['周姐', '路人']), '');
    assert.equal(nickRule([], ['斯长留']), '');
});

test('tidyNick：模型起的网名只留名字本身', () => {
    assert.equal(tidyNick('<think>想一想</think>\n「S.」'), 'S.');
    assert.equal(tidyNick('网名：平安是福\n（解释：……）'), '平安是福');
    assert.equal(tidyNick('"今天也不想上班"'), '今天也不想上班');
    assert.equal(tidyNick(''), '');
});
