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
    assert.match(text, /永远写本名，不要写网名和备注。\n<\/手机通讯录>$/);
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

test('剧情里自己起网名：主 AI 写在标签的 nick 里，回短信的模型写 [网名：xxx]', async () => {
    const { storyNick } = await import('../src/names.js');
    const { findPhoneBlocks } = await import('../src/parser.js');
    const blocks = findPhoneBlocks([
        '<phone app="微信" owner="user" contact="斯长留" nick="S.">\n[10:00] 斯长留：在吗\n</phone>',
        '<phone app="微信" owner="user" contact="相亲相爱一家人" members="斯长留、陆羽" nick="家">\n[10:00] 陆羽：在\n</phone>',
        '<phone app="微信" owner="user" contact="陆羽" nick="陆羽">\n[10:00] 陆羽：在\n</phone>',
        '<phone app="微信" owner="斯长留" contact="江小漪" nick="实乃梨">\n[10:00] 江小漪：在\n</phone>',
        '<phone app="微信" owner="user" contact="周姐">\n[10:00] 周姐：房租\n</phone>',
        '<phone app="QQ" owner="user" contact="周姐" nick=" 平安 是福\n">\n[10:00] 周姐：房租\n</phone>',
    ].join('\n'));
    assert.deepEqual(blocks.map((b) => storyNick(b, '江小漪')), [
        { name: '斯长留', nick: 'S.' }, null, null, null, null, { name: '周姐', nick: '平安 是福' },
    ]);

    // 回短信的模型
    let r = parseReply('[网名：林间有鹿]\n斯长留：在呢', { contact: '斯长留', allowedSenders: ['斯长留'] });
    assert.equal(r.nick, '林间有鹿');
    assert.deepEqual(r.lines.map((l) => l.text), ['在呢']);
    r = parseReply('斯长留：哼\n【改网名： 不想说话 】', { contact: '斯长留', allowedSenders: ['斯长留'] });
    assert.equal(r.nick, '不想说话');
    assert.deepEqual(r.lines.map((l) => l.text), ['哼']);
    assert.equal(parseReply('斯长留：我网名：随便起的', { contact: '斯长留' }).nick, '');

    // 规则：没网名的让 TA 起一个，有网名的可以换；群聊里不提
    assert.match(nickRule(book, ['周姐'], '', { solo: '周姐' }), /^网名：「周姐」在这个 app 上还没有网名：[\s\S]*\[网名：起的名字\][\s\S]*发送者照旧写本名/);
    assert.match(nickRule(book, ['斯长留'], '实乃梨', { solo: '斯长留' }), /「斯长留」的网名是「S\.」，"我"的网名是「实乃梨」[\s\S]*想换网名的时候[\s\S]*\[网名：新的网名\]/);
    assert.doesNotMatch(nickRule(book, ['斯长留', '陆羽'], ''), /想换网名|还没有网名/);
    assert.equal(nickRule([], ['路人']), '');

    // 给主 AI 的说明：开着自动起名时，通讯录是空的也要教
    const text = bookPrompt([], { userName: '江小漪', auto: true });
    assert.match(text, /（现在还没有人有网名或备注）/);
    assert.match(text, /nick="网名"[\s\S]*还没有网名的人第一次发来消息时/);
    assert.doesNotMatch(bookPrompt(book, { userName: '江小漪' }), /nick=/);
    assert.match(bookPrompt(book, { userName: '江小漪', auto: true }), /- 斯长留：网名「S\.」[\s\S]*nick="网名"/);
});
