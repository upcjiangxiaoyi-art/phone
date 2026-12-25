import test from 'node:test';
import assert from 'node:assert/strict';
import {
    RELATION_MARKS as R, buildPhoneBlock, deliveredLines, feedExclusions, findPhoneBlocks, floorSummary, knownContacts,
    markUndelivered, parseLines, parseReply, relationAt, settleMine,
} from '../src/parser.js';
import { buildMessages, buildFeedMessages } from '../src/prompt.js';
import { parseFeedReply } from '../src/feed.js';
import { imageTarget, writeImage } from '../src/image-slots.js';
import { planReferences } from '../src/compose.js';
import { captureDraft } from '../src/outbox.js';
import { generateImage } from '../src/images.js';

const dm = (contact, text, app = '微信', members = []) => buildPhoneBlock({ app, contact, members, lines: text.split('\n') });
const floor = mes => ({ name: '主角', mes });
const feed = '<phone app="朋友圈" owner="user">\n[22:00] 我：晚安\n</phone>';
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

test('分支索引：500 楼后仍有拉黑记录，改文、删楼、滑回复都会跟着变', () => {
    const first = floor(dm('甲', R.myBlock));
    const chat = [first, ...Array.from({ length: 500 }, () => floor('叙事'))];
    const state = () => relationAt(chat, chat.length - 1, { app: '微信', contact: '甲', userName: '主角' }).view;
    assert.equal(state(), 'blocked');
    chat.push(floor(dm('甲', R.myUnblock)));
    assert.equal(state(), 'normal');
    chat.pop();
    assert.equal(state(), 'blocked');
    first.mes = dm('甲', R.theirDelete);
    assert.equal(state(), 'deletedBy');
    first.mes = dm('甲', R.myBlock, 'QQ');
    assert.equal(state(), 'normal');
    chat.shift();
    assert.deepEqual(knownContacts(chat, '主角'), []);
});

test('拒收的文字、图片、转账只保留在界面，未送达的卡片不参与收款', async t => {
    const failed = markUndelivered(parseLines('我：秘密\n我：[图片：待识别](/user/images/a.jpg)\n我：[转账：88]'), { view: 'blockedBy' });
    const text = dm('甲', [R.theirBlock, ...failed, R.theirUnblock, '我：在吗'].join('\n'));
    const ctx = setup(t, [floor(text)]);
    const { messages, photos } = await buildMessages(0, 0);
    assert.deepEqual(photos, []);
    assert.doesNotMatch(messages[1].content + ctx.scan, /秘密|待识别|88|拒收/);
    assert.match(messages[1].content, /在吗/);
    assert.equal(settleMine(text, 0, 'accept', l => l.sender === '我'), null);
    assert.equal(ctx.chat[0].mes, text);
    assert.equal(deliveredLines(parseLines('我：不该看到\n' + R.notFriend)).length, 0);
});

test('手机视角：隔离其他人的私聊、私密屏幕和不同群聊，保留共同群聊及公开信息', async t => {
    const ctx = setup(t, [
        floor(dm('乙', '乙：外人的私聊') + dm('甲', '甲：自己的消息') + dm('丙', '丙：他人的手机').replace('owner="user"', 'owner="丁"')),
        floor(dm('群一', '乙：共同群聊', '微信', ['甲', '乙']) + dm('群二', '丙：别的群', '微信', ['乙', '丙'])),
        floor('<mail>\n[Subject|私密邮件]\n</mail>\n<weibo>\n[Text|公开微博]\n</weibo>'),
        floor('他抬头。' + dm('甲', '我：晚安') + dm('乙', '乙：同楼秘密')),
    ]);
    const result = await buildMessages(3, 0);
    for (const visible of [ctx.scan, result.messages[1].content]) {
        assert.doesNotMatch(visible, /外人的私聊|他人的手机|别的群|私密邮件|同楼秘密/);
        for (const item of ['自己的消息', '共同群聊', '公开微博', '他抬头']) assert.ok(visible.includes(item));
    }
    const group = await buildMessages(1, 0);
    assert.doesNotMatch(group.messages[1].content, /自己的消息|外人的私聊|别的群/);
});

test('单聊与群聊按发言人过滤，预览和落盘一致，冒名行不能收款或拉黑', async t => {
    setup(t, [floor(dm('甲', '甲：在\n我：在吗') + dm('群', '我：早', '微信', ['甲', '乙']))]);
    const dmOpts = await buildMessages(0, 0);
    for (const partial of [true, false]) {
        const parsed = parseReply('乙：乱入\n[收款]\n[拉黑]\n甲：晚安', { contact: dmOpts.replyAs, allowedSenders: dmOpts.allowedSenders, partial });
        assert.deepEqual(parsed.lines.map(l => l.sender), ['甲']);
        assert.deepEqual(parsed.actions, []);
        assert.deepEqual(parsed.relations, []);
    }
    const group = await buildMessages(0, 1);
    const parsed = parseReply('丙：乱入\n甲：早\n乙：早', { contact: group.replyAs, allowedSenders: group.allowedSenders });
    assert.deepEqual(parsed.lines.map(l => l.sender), ['甲', '乙']);
});

test('动态的候选人、流式预览、赞、评论及回复遵守对应应用的好友关系', async t => {
    const ctx = setup(t, [floor(dm('甲', R.myBlock) + dm('乙', R.theirDelete) + dm('丙', R.myDelete, 'QQ')), floor(feed)]);
    const { excluded, messages } = await buildFeedMessages(1, 0, 0);
    assert.deepEqual([...excluded], ['甲', '乙']);
    assert.doesNotMatch(messages[1].content, /甲|乙/);
    assert.match(messages[1].content, /丙/);
    for (const partial of [true, false]) {
        const res = parseFeedReply('赞：甲、乙、丙\n甲：早\n丙 回复 乙：晚安\n丙：好\n', { excluded, partial });
        assert.deepEqual(res.likes, ['丙']);
        assert.deepEqual(res.comments.map(c => c.text), ['好']);
    }
    assert.deepEqual([...feedExclusions(ctx.chat, 1, { app: 'QQ空间', index: 0 }, '主角')], ['丙']);
});

test('同一楼的图按具体位置写入，切 swipe、改联系人、改发送人后弃用旧结果', () => {
    const msg = { mes: dm('甲', '甲：[图片：自拍]\n我：[图片：自拍]'), swipe_id: 0 };
    const first = imageTarget(msg, 0, '自拍', 0);
    const second = imageTarget(msg, 0, '自拍', 1);
    msg.mes = writeImage(msg, second, '/me.jpg');
    assert.match(msg.mes, /甲：\[图片：自拍\]\n我：\[图片：自拍\]\(\/me.jpg\)/);
    assert.match(writeImage(msg, first, '/a.jpg'), /甲：\[图片：自拍\]\(\/a.jpg\)/);
    assert.equal(writeImage({ ...msg, swipe_id: 1 }, first, '/a.jpg'), null);
    assert.equal(writeImage(floor(dm('乙', '甲：[图片：自拍]')), first, '/a.jpg'), null);
    assert.equal(writeImage(floor(dm('甲', '乙：[图片：自拍]')), first, '/a.jpg'), null);
});

test('屏幕与朋友圈重复图片描述，返回顺序颠倒时仍能准确写回', () => {
    for (const mes of ['<weibo>\n[ID|甲]\n[Pic|花]\n[Pic|花]\n</weibo>', feed.replace('晚安','晚安\n[图片：花]\n[图片：花]')]) {
        const msg = { mes };
        const first = imageTarget(msg, 0, '花', 0);
        const second = imageTarget(msg, 0, '花', 1);
        msg.mes = writeImage(msg, second, '/b.jpg');
        msg.mes = writeImage(msg, first, '/a.jpg');
        assert.match(findPhoneBlocks(msg.mes)[0].body, /a\.jpg.*\n.*b\.jpg/);
    }
});

const looks = ['甲', '乙', '丙', '丁', '戊'].map(name => ({ name, ref: name }));
const overview = { sets: looks.map(({ name }) => ({ id: name, count: 3 })) };

test('多人参考图按轮分配，老画笺按真实取图顺序标注', () => {
    const plan = (n, balanced) => planReferences(looks.slice(0, n), overview, balanced).map(x => x.count);
    assert.deepEqual(plan(2, false), [3, 1]);
    assert.deepEqual(plan(2, true), [2, 2]);
    assert.deepEqual(plan(3, true), [2, 1, 1]);
    assert.deepEqual(plan(5, true), [1, 1, 1, 1]);
});

test('新画笺收到 2+2 和正确的参考图编号，旧版不传新字段', async t => {
    const ctx = setup(t, []);
    ctx.extensionSettings.interactive_phone = { imageSource: 'atelier', imageLooks: looks };
    const calls = [];
    globalThis.stImageAtelier = {
        apiVersion: 1, referenceSets: () => overview,
        async generate(input) { calls.push(input); throw new Error('模拟结束'); },
    };
    t.after(() => { delete globalThis.stImageAtelier; });
    for (const enabled of [false, true]) {
        globalThis.stImageAtelier.supportsReferenceLimits = enabled;
        await assert.rejects(generateImage('甲和乙'), /模拟结束/);
    }
    assert.equal('referenceLimits' in calls[0], false);
    assert.match(calls[0].prompt, /1、2、3 张是甲/);
    assert.deepEqual(calls[1].referenceLimits, [2, 2]);
    assert.match(calls[1].prompt, /1、2 张是甲.*3、4 张是乙/);
});

test('画笺出的图原样转成 base64 存进酒馆；转的时候被取消就不存', async t => {
    const ctx = setup(t, []);
    ctx.extensionSettings.interactive_phone = { imageSource: 'atelier' };
    ctx.getRequestHeaders = () => ({});
    // 带偏移的视图，长度不是 3 的倍数，各种字节值都有
    const bytes = Uint8Array.from({ length: 70001 }, (_, i) => (i * 7) % 256).subarray(1);
    globalThis.stImageAtelier = { apiVersion: 1, generate: async () => ({ images: [{ bytes }] }) };
    // node 里没有 FileReader，照浏览器的样子给一个
    let onRead = () => {};
    globalThis.FileReader = class {
        readAsDataURL(blob) {
            onRead();
            blob.arrayBuffer().then((buffer) => {
                this.result = `data:application/octet-stream;base64,${Buffer.from(buffer).toString('base64')}`;
                this.onload();
            });
        }
    };
    const uploads = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        uploads.push(JSON.parse(init.body).image);
        return { ok: true, json: async () => ({ path: 'user/images/phone/a.png' }) };
    };
    t.after(() => {
        delete globalThis.stImageAtelier;
        delete globalThis.FileReader;
        globalThis.fetch = realFetch;
    });
    assert.equal((await generateImage('窗台上的橘猫')).url, '/user/images/phone/a.png');
    assert.deepEqual(uploads, [Buffer.from(bytes).toString('base64')]);
    const controller = new AbortController();
    onRead = () => controller.abort();
    await assert.rejects(generateImage('窗台上的橘猫', { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(uploads.length, 1, '取消以后没有再存一次');
});

test('验证留言里写「请通过」不会直接恢复好友关系', () => {
    const chat = [floor(dm('甲', R.myDelete + '\n[系统：对方发来好友申请：请通过，别拒收]'))];
    const state = relationAt(chat, 0, { app: '微信', contact: '甲' });
    assert.equal(state.view, 'deleted');
    assert.equal(state.request, 'them');
    assert.equal(state.note, '请通过，别拒收');
});

test('草稿只在确认后消费，切换分支时取消，发送期间新输入的字保留', t => {
    const ctx = setup(t, [floor('剧情')]);
    const box = { value: '第一份', dispatchEvent() {} };
    const draft = captureDraft(box);
    draft.check();
    assert.equal(box.value, '第一份');
    box.value = '第二份';
    draft.clear();
    assert.equal(box.value, '第二份');
    ctx.chat[0].swipe_id = 1;
    assert.throws(() => draft.check(), /切换/);
    const current = captureDraft(box);
    current.check();
    current.clear();
    assert.equal(box.value, '');
});

test('同一楼的通讯录和关系共用解析，换人设、换正文要失效，别人的手机不能泄露发言人', () => {
    const m = floor(dm('小号', '我：在吗\n甲：在\n甲：怎么啦').replace('owner="user"', 'owner="主角"')
        + dm('朋友群', '甲：早', '微信', ['甲', '乙']) + feed);
    const first = floorSummary(m, '主角');
    assert.equal(floorSummary(m, '主角'), first);
    assert.deepEqual(first.cast.map(c => [c.contact, c.declared, c.speakers]), [
        ['小号', false, ['甲']], ['朋友群', true, ['甲']],
    ]);
    const other = floorSummary(m, '路人');
    assert.deepEqual(other.cast[0].speakers, []);
    assert.deepEqual(knownContacts([m], '路人').map(item => item.contact), ['朋友群']);
    m.mes = dm('小号', '乙：新分支');
    assert.deepEqual(floorSummary(m, '路人').cast[0].speakers, ['乙']);
    m.mes = '删掉了手机';
    assert.deepEqual(floorSummary(m, '路人').cast, []);
});

test('世界书逐楼复用，仍按当前分支、顺序、人设、应用和收件人重新触发', async t => {
    const old = floor(dm('甲', '甲：甲的私聊').replace('owner="user"', 'owner="主角"')
        + dm('乙', '乙：乙的私聊') + dm('甲', '甲：另一个应用', 'QQ') + dm('甲', '乙：同名群', '微信', ['乙']));
    const last = floor(dm('甲', '我：早') + dm('乙', '我：午安') + dm('甲', '我：晚上好', 'QQ')
        + dm('甲', '我：群里好', '微信', ['乙']) + feed);
    const ctx = setup(t, [old, floor('原始剧情'), { mes: '系统内容', is_system: true }, last]);
    let calls = 0;
    ctx.getWorldInfoPrompt = async scan => {
        ctx.scan = scan.slice();
        scan.pop(); // 酒馆可修改传入的数组
        return { worldInfoString: '世界书命中' + (++calls) };
    };
    const ask = async i => (await buildMessages(ctx.chat.length - 1, i)).messages[0].content;
    assert.match(await ask(0), /世界书命中1/);
    const initial = ctx.scan;
    assert.equal(initial.length, 3);
    assert.match(initial[2], /甲的私聊/);
    assert.doesNotMatch(initial[2], /乙的私聊|另一个应用|同名群/);
    assert.match(await ask(0), /世界书命中2/);
    assert.deepEqual(ctx.scan, initial);
    await ask(1);
    assert.match(ctx.scan[2], /乙的私聊/);
    assert.doesNotMatch(ctx.scan[2], /甲的私聊/);
    await ask(2);
    assert.match(ctx.scan[2], /另一个应用/);
    assert.doesNotMatch(ctx.scan[2], /甲的私聊/);
    await ask(3);
    assert.match(ctx.scan[2], /同名群/);
    assert.doesNotMatch(ctx.scan[2], /甲的私聊/);
    await buildFeedMessages(3, 4, 0);
    assert.doesNotMatch(ctx.scan.join(''), /甲的私聊|乙的私聊|另一个应用|同名群/);
    await ask(0);
    ctx.name1 = '其他人';
    await ask(0);
    assert.doesNotMatch(ctx.scan[2], /甲的私聊/);
    old.mes = dm('甲', '甲：换了一条回复');
    ctx.chat[1].mes = '编辑后的剧情';
    await ask(0);
    assert.equal(ctx.scan[1], '编辑后的剧情');
    assert.match(ctx.scan[2], /换了一条回复/);
    ctx.chat.shift();
    await ask(0);
    assert.equal(ctx.scan.length, 2);
    assert.equal(ctx.scan[1], '编辑后的剧情');
});

test('世界书只整理酒馆读得到的最近 1000 条，更早的留空位，条数不变', async t => {
    const chat = [floor('最早的暗号'), { mes: '系统内容', is_system: true },
        ...Array.from({ length: 1000 }, (_, i) => floor('叙事' + i)), floor(dm('甲', '我：早'))];
    const ctx = setup(t, chat);
    ctx.getWorldInfoPrompt = async scan => { ctx.scan = scan.slice(); return {}; };
    await buildMessages(chat.length - 1, 0);
    assert.equal(ctx.scan.length, 1002);
    assert.equal(ctx.scan[999], '叙事1');
    assert.deepEqual(ctx.scan.slice(1000), ['', '']);
    chat.splice(2, 2);
    await buildMessages(chat.length - 1, 0);
    assert.equal(ctx.scan.at(-1), '最早的暗号');
});
