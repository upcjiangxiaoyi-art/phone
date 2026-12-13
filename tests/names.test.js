import test from 'node:test';
import assert from 'node:assert/strict';
import { aliasOwner, bookPrompt, cleanName, displayName, findContact, nickRule, senderAliases, tidyNick } from '../src/names.js';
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
    assert.match(text, /江小漪 的手机优先显示备注，否则显示网名。备注仅本人可见/);
    assert.match(text, /^<手机通讯录>\n/);
    assert.match(text, /- 斯长留：网名「S\.」；备注「大笨蛋」\n/);
    assert.match(text, /- 陆羽：网名「羽毛不会飞」\n/);
    assert.match(text, /- 周姐：备注「房东」\n/);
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

// ───────── 改过的网名、网名被当成人名 ─────────

test('改网名：旧的记进用过的网名，旧楼里写着旧网名的还认得出是谁', async () => {
    const { setNick, realName, cleanWas } = await import('../src/names.js');
    const entry = { name: '斯长留', nick: '156500', remark: '' };
    setNick(entry, '160500');
    setNick(entry, '164500');
    assert.deepEqual(entry, { name: '斯长留', nick: '164500', remark: '', was: ['156500', '160500'] });
    // 改回以前用过的：现在的网名不留在"用过的"里
    setNick(entry, '156500');
    assert.deepEqual(entry.was, ['160500', '164500']);
    assert.equal(realName([entry], '160500'), '斯长留');
    assert.equal(realName([entry], '156500'), '斯长留');
    assert.equal(realName([entry], '斯长留'), '斯长留');
    assert.equal(realName([entry], '路人甲'), '路人甲');
    // 本名优先：真有一个叫这个名字的人，就是那个人
    assert.equal(realName([entry, { name: '160500', nick: '', remark: '' }], '160500'), '160500');
    assert.deepEqual(cleanWas(['a', '', 'a', null, ' b ']), ['a', 'b']);
    assert.equal(cleanWas(Array.from({ length: 40 }, (_, i) => `n${i}`)).length, 30);
});

test('网名、备注、用过的网名都能认回本名；别名写哪个就是哪个', async () => {
    const { realName } = await import('../src/names.js');
    assert.equal(realName(book, 'S.'), '斯长留');
    assert.equal(realName(book, '大笨蛋'), '斯长留');
    assert.equal(realName(book, '长留'), '长留');
    assert.equal(realName(book, '房东'), '周姐');
    assert.equal(realName(book, ''), '');
});

test('修通讯录：网名被当成新的人、一个接一个串起来的，并回本人', async () => {
    const { mendBook } = await import('../src/names.js');
    const chain = [
        { name: '斯长留', nick: '156500', remark: '' },
        { name: '156500', nick: '160500', remark: '' },
        { name: '陈呈', nick: '', remark: '呈哥' },
        { name: '160500', nick: '164500', remark: '' },
    ];
    const fixed = mendBook(chain);
    assert.equal(fixed.changed, true);
    assert.deepEqual(fixed.list, [
        { name: '斯长留', nick: '164500', remark: '', was: ['156500', '160500'] },
        { name: '陈呈', nick: '', remark: '呈哥', was: [] },
    ]);
    assert.equal(chain.length, 4, '不改传进来的名单');
    // 顺序反着存的也一样
    assert.deepEqual(mendBook([chain[3], chain[1], chain[0]]).list, [{ name: '斯长留', nick: '164500', remark: '', was: ['156500', '160500'] }]);
    // 修过一遍就不再动
    assert.equal(mendBook(fixed.list).changed, false);
    // 顶着备注的假人：它起的网名是本人的新网名
    assert.deepEqual(mendBook([{ name: '斯长留', nick: '阿留', remark: '大笨蛋' }, { name: '大笨蛋', nick: '新名', remark: '' }]).list,
        [{ name: '斯长留', nick: '新名', remark: '大笨蛋', was: ['阿留'] }]);
    // 顶着早就不用的网名的假人：本人现在的网名不动
    assert.deepEqual(mendBook([{ name: '斯长留', nick: '170000', remark: '', was: ['156500'] }, { name: '156500', nick: '160500', remark: '' }]).list,
        [{ name: '斯长留', nick: '170000', remark: '', was: ['160500', '156500'] }]);
});

test('修通讯录：正常的名单不动；自己有备注的、写了别名的不当成假人', async () => {
    const { mendBook } = await import('../src/names.js');
    assert.equal(mendBook(book).changed, false);
    assert.equal(mendBook(book).list, book);
    // 真有个人叫"小鱼"（user 给了备注），正好和别人的网名重名：不合并
    const two = [{ name: '斯长留', nick: '小鱼', remark: '' }, { name: '小鱼', nick: '', remark: '隔壁的' }];
    assert.equal(mendBook(two).changed, false);
    assert.equal(mendBook([{ name: '斯长留', nick: '小鱼', remark: '' }, { name: '小鱼/鱼', nick: 'x', remark: '' }]).changed, false);
    assert.equal(mendBook(null).changed, false);
});

test('对方的发言写成了用过的网名：也换回本名', () => {
    const map = senderAliases([{ name: '斯长留', nick: '164500', remark: '', was: ['156500'] }], ['斯长留']);
    assert.equal(map.get('156500'), '斯长留');
    assert.equal(map.get('164500'), '斯长留');
});

// ───────── 手动合并：这个名字其实是 TA ─────────

test('手动合并：记成别名，以后写这个名字都认成 TA；TA 不在通讯录里就加一条', async () => {
    const { mergeInto, addAlias, realName } = await import('../src/names.js');
    const start = [{ name: '陈呈', nick: '', remark: '呈哥' }];
    let list = mergeInto(start, '斯长留', '156500');
    list = mergeInto(list, '斯长留', '160500');
    list = mergeInto(list, '斯长留', '166000');
    assert.deepEqual(list.find((e) => e.name === '斯长留'), { name: '斯长留', nick: '', remark: '', was: ['156500', '160500', '166000'] });
    assert.equal(start.length, 1, '不改传进来的名单');
    for (const alias of ['156500', '160500', '166000']) assert.equal(realName(list, alias), '斯长留');
    assert.equal(realName(list, '164500'), '164500', '没并的不认');
    // 再并一次不重复；就是本名、现在的网名、备注的不用记
    assert.deepEqual(mergeInto(list, '斯长留', '160500').find((e) => e.name === '斯长留').was, ['156500', '166000', '160500']);
    assert.equal(mergeInto(list, '斯长留', '斯长留').find((e) => e.name === '斯长留').was.length, 3);
    assert.deepEqual(addAlias([{ name: '斯长留', nick: 'S.', remark: '大笨蛋' }], '斯长留', 'S.'), [{ name: '斯长留', nick: 'S.', remark: '大笨蛋' }]);
    assert.deepEqual(addAlias([{ name: '斯长留', nick: 'S.', remark: '大笨蛋' }], '斯长留', '大笨蛋'), [{ name: '斯长留', nick: 'S.', remark: '大笨蛋' }]);
});

test('手动合并：这个名字自己在通讯录里占着一条的，并进本人；有备注也并', async () => {
    const { mergeInto } = await import('../src/names.js');
    // 以前"166000"被当成一个人，回短信的模型还给"TA"起了网名、user 给了备注
    const list = mergeInto([
        { name: '斯长留', nick: '阿留', remark: '' },
        { name: '166000', nick: '存钱罐', remark: '小财迷', was: ['旧的'] },
    ], '斯长留', '166000');
    assert.deepEqual(list, [{ name: '斯长留', nick: '阿留', remark: '小财迷', was: ['旧的', '存钱罐', '166000'] }]);
    // 本人已经有备注：不抢
    assert.equal(mergeInto([{ name: '斯长留', nick: '', remark: '大笨蛋' }, { name: '166000', nick: '', remark: '小财迷' }], '斯长留', '166000')[0].remark, '大笨蛋');
    // 这个名字是另一个人的别名之一：不乱动，说清楚
    assert.throws(() => mergeInto([{ name: '陆羽/小羽', nick: '', remark: '' }], '斯长留', '小羽'), /别名/);
});

test('aliasOwner：不认识的名字，样子和某个人的网名一样，是 TA 的新网名', () => {
    const book = [{ name: '斯长留', nick: '', remark: '', was: ['156500', '166000'] }, { name: '陈呈', nick: '橙子', remark: '' }];
    assert.deepEqual(aliasOwner(book, '289000'), { name: '斯长留', nick: true });
    // 纯数字要一样长：短信里的号码不算
    assert.equal(aliasOwner(book, '10086'), null);
    assert.equal(aliasOwner(book, '13800001111'), null);
    // 认识的名字、没有数字的名字、数字太少的不猜
    assert.equal(aliasOwner(book, '166000'), null);
    assert.equal(aliasOwner(book, '妈妈'), null);
    assert.equal(aliasOwner(book, '小7'), null);
    // 带字的：数字以外一样才算
    const mixed = [{ name: '斯长留', nick: '存款166000', remark: '' }];
    assert.deepEqual(aliasOwner(mixed, '存款289000'), { name: '斯长留', nick: true });
    assert.deepEqual(aliasOwner(mixed, '存款1000000'), { name: '斯长留', nick: true });
    assert.equal(aliasOwner(mixed, '欠款289000'), null);
    assert.equal(aliasOwner(mixed, '289000'), null);
    // 对得上两个人：不猜
    const two = [{ name: '斯长留', nick: '166000', remark: '' }, { name: '陈呈', nick: '520520', remark: '' }];
    assert.equal(aliasOwner(two, '289000'), null);
    // 备注不算线索（那是 user 起的）
    assert.equal(aliasOwner([{ name: '斯长留', nick: '', remark: '166000' }], '289000'), null);
});

test('aliasOwner：对方发言前面一直写着另一个认识的人，是 TA 的别名', () => {
    const book = [{ name: '斯长留', nick: '长留', remark: '' }];
    assert.deepEqual(aliasOwner(book, '老公', { speakers: ['斯长留'] }), { name: '斯长留', nick: false });
    // 写的是 TA 的网名也认回本名
    assert.deepEqual(aliasOwner(book, '老公', { speakers: ['长留'] }), { name: '斯长留', nick: false });
    // 这张卡的角色不在通讯录里也算认识
    assert.deepEqual(aliasOwner([], '老公', { speakers: ['Seraphina'], known: ['Seraphina'] }), { name: 'Seraphina', nick: false });
    // 自己用这个名字说过话、有两个人说话、说话的人不认识：不猜
    assert.equal(aliasOwner(book, '陈呈', { speakers: ['陈呈', '斯长留'] }), null);
    assert.equal(aliasOwner(book, '快递', { speakers: ['快递员'] }), null);
    assert.equal(aliasOwner(book, '陈呈', { speakers: ['陈呈'] }), null);
    // 认识的人和群不会是别人的别名
    assert.equal(aliasOwner(book, '一家人', { speakers: ['斯长留'], known: ['一家人'] }), null);
    // 两种线索指着不同的人：不猜；指着同一个人：算新网名
    const two = [{ name: '斯长留', nick: '166000', remark: '' }, { name: '陈呈', nick: '', remark: '' }];
    assert.equal(aliasOwner(two, '289000', { speakers: ['陈呈'] }), null);
    assert.deepEqual(aliasOwner(two, '289000', { speakers: ['斯长留'] }), { name: '斯长留', nick: true });
});
