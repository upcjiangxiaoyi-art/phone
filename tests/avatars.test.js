import test from 'node:test';
import assert from 'node:assert/strict';
import { changeAvatar, cropSquare } from '../src/avatar-editor.js';
import { avatarDetails, avatarKey, phoneSender, validAvatarPath } from '../src/avatars.js';
import { accountFields } from '../src/names.js';
import { findPhoneBlocks } from '../src/parser.js';

function avatarLookup(...args) {
    const face = avatarDetails(...args);
    return sender => face(sender).url;
}

const book = [
    { name: '严晋/晋', nick: '小鹿男', remark: '严经理', was: ['旧名字'] },
    { name: '蹦跳贵公子', person: '严晋', nick: '小鹿', face: '严晋', avatarName: '斯长留', myHandle: '清柳' },
];
const contacts = { book, myNick: '小水母' };
const context = () => ({
    name1: '衣翩翩', name2: '严晋', characterId: 1,
    characters: [
        { name: '严晋', avatar: 'other.png' },
        { name: '严晋', avatar: 'boss.png' },
        { name: '斯长留', avatar: 'friend.png' },
    ],
    powerUserSettings: { personas: { 'me.png': '衣翩翩' } },
    getThumbnailUrl: (type, file) => type + '/' + file,
});

test('头像按实际发言人选，查看别人的手机时「我」指手机主人', () => {
    const ctx = context();
    const [mine, theirs] = findPhoneBlocks('<phone app="微信" owner="user" contact="严晋">我：早</phone><phone app="QQ" owner="严晋" contact="衣翩翩">我：早</phone>');
    assert.equal(phoneSender('我', theirs.owner, ctx.name1), '严晋');
    const left = avatarLookup(ctx, contacts, mine);
    const right = avatarLookup(ctx, contacts, theirs);
    for (const name of ['衣翩翩', '小水母', 'user', '{{user}}']) {
        assert.equal(left(name), 'persona/me.png');
        assert.equal(right(name), 'persona/me.png');
    }
    assert.equal(left('我'), 'persona/me.png');
    assert.equal(right('我'), 'avatar/boss.png');
    assert.equal(avatarLookup(ctx, contacts, { owner: 'char' })('我'), 'avatar/boss.png');
});

test('帖子和评论认本名、别名、备注和旧网名，各自使用独立头像', () => {
    const url = avatarLookup(context(), contacts);
    for (const name of ['严晋', '晋', '严经理', '小鹿男', '旧名字', 'char', '{{char}}']) assert.equal(url(name), 'avatar/boss.png');
    for (const name of ['蹦跳贵公子', '小鹿', '斯长留']) assert.equal(url(name), 'avatar/friend.png');
    for (const name of ['热心网友', '匿名用户', '清柳', '小鹿的粉丝', 'https://example.test/x']) assert.equal(url(name), '');
});

test('小号不泄露本名或借用照片，私聊专属称呼不会影响群聊', () => {
    const ctx = context();
    const [dm, group] = findPhoneBlocks('<phone contact="严晋" account="蹦跳贵公子">严晋：好</phone><phone contact="群" members="严晋、蹦跳贵公子">严晋：嗯</phone>');
    const solo = avatarLookup(ctx, contacts, dm);
    assert.equal(solo('严晋'), 'avatar/friend.png');
    assert.equal(solo('清柳'), 'persona/me.png');
    const implicit = avatarLookup(ctx, contacts, { ...dm, group: true });
    assert.equal(implicit('严晋'), 'avatar/boss.png');
    const all = avatarLookup(ctx, contacts, group);
    assert.equal(all('严晋'), 'avatar/boss.png');
    assert.equal(all('蹦跳贵公子'), 'avatar/friend.png');
    assert.equal(all('清柳'), '');
    for (const avatarName of ['', '不存在']) {
        const get = avatarLookup(ctx, { book: [{ ...book[1], avatarName }] }, dm);
        assert.equal(get('小鹿'), '');
    }
});

test('重名优先选当前卡、当前群成员和当前人设，无从区分时不猜', () => {
    const ctx = context();
    ctx.powerUserSettings.personas['new.png'] = ctx.name1;
    assert.equal(avatarLookup(ctx, contacts, {}, 'new.png')('我'), 'persona/new.png');
    assert.equal(avatarLookup(ctx, contacts)('我'), '');
    ctx.groupId = '1';
    ctx.groups = [{ id: 1, members: ['other.png'] }];
    assert.equal(avatarLookup(ctx, contacts)('严晋'), 'avatar/other.png');
    ctx.groups[0].members.push('boss.png');
    assert.equal(avatarLookup(ctx, contacts)('严晋'), '');
    assert.equal(avatarLookup(ctx, contacts)('char'), '');
    const sameNick = { book: [{ name: '甲', nick: '同名', avatarName: '斯长留' }, { name: '乙', nick: '同名' }] };
    assert.equal(avatarLookup(ctx, sameNick)('同名'), '');
});

test('普通联系人可只指定头像，头像与自拍独立', () => {
    const fields = accountFields({ avatarName: ' 斯长留 ', face: '严晋', tone: '私人' });
    assert.deepEqual(fields, { avatarName: '斯长留' });
    assert.equal(avatarLookup(context(), { book: [{ name: '路人', ...fields }] })('路人'), 'avatar/friend.png');
});

test('长聊天同一人只查一次，缩略图服务缺失或异常时仍能显示首字', () => {
    const ctx = context();
    let calls = 0;
    ctx.getThumbnailUrl = () => { calls++; throw Error('unavailable'); };
    const get = avatarLookup(ctx, contacts);
    for (let i = 0; i < 200; i++) assert.equal(get('严晋'), '');
    assert.equal(calls, 1);
    delete ctx.getThumbnailUrl;
    assert.equal(avatarLookup(ctx, contacts)('我'), '');
    ctx.characters[1].avatar = 'none';
    assert.equal(avatarLookup(ctx, contacts)('严晋'), '');
});

const photo = '/user/images/phone_avatars/phone_avatar_1234_abcd.jpg';
const scope = { kind: 'card', id: 'boss.png' };

test('自选头像优先，跨平台沿用固定账号，不跟随网名或借用照片串到其他账号', () => {
    const ctx = context();
    const customAvatars = { [avatarKey(scope, '蹦跳贵公子')]: photo };
    const options = { ...contacts, scope, customAvatars };
    for (const app of ['微信', 'QQ', '短信', '支付宝', '小红书', '抖音', '微博']) {
        const get = avatarDetails(ctx, options, { app });
        assert.equal(get('小鹿').url, photo);
        assert.equal(get('蹦跳贵公子').url, photo);
        assert.equal(get('严晋').url, 'avatar/boss.png');
        assert.equal(get('小鹿').fallback, 'avatar/friend.png');
    }
    const dm = avatarDetails(ctx, options, { contact: '蹦跳贵公子' });
    assert.equal(dm('严晋').url, photo);
    delete customAvatars[dm('严晋').key];
    assert.equal(avatarDetails(ctx, options)('小鹿').url, 'avatar/friend.png');
});

test('没有角色卡的 NPC 可以换头像，按卡、酒馆群聊与固定账号隔离，改备注和刷新仍保留', () => {
    const ctx = context();
    const options = { ...contacts, scope, customAvatars: {} };
    const original = avatarDetails(ctx, options)('石丁冬');
    assert.equal(original.url, '');
    assert.ok(original.key);
    options.customAvatars[original.key] = photo;
    options.book = [...book, { name: '石丁冬/丁冬', remark: '冬冬', nick: '丁', was: ['旧名'] }];
    const after = avatarDetails(ctx, JSON.parse(JSON.stringify(options)));
    for (const sender of ['冬冬', '石丁冬', '丁冬', '丁', '旧名']) assert.equal(after(sender).url, photo);
    assert.equal(after('石头').url, '');
    for (const other of [{ kind: 'group', id: scope.id }, { kind: 'card', id: 'other.png' }]) {
        assert.equal(avatarDetails(ctx, { ...options, scope: other })('冬冬').url, '');
    }
    assert.equal(avatarKey({ kind: 'none', id: '' }, '石丁冬'), '');
});

test('当前人设和匿名用户不开放头像按钮，角色手机里的「我」取角色的账号', () => {
    const opts = { ...contacts, scope };
    const get = avatarDetails(context(), opts);
    for (const sender of ['我', '衣翩翩', '小水母', 'user', '匿名用户', '?']) assert.equal(get(sender).key, '');
    assert.equal(avatarDetails(context(), opts, { owner: '严晋' })('我').key, avatarKey(scope, '严晋'));
});

test('只读酒馆头像目录里的自选小图，标记或链接不能覆盖默认头像', () => {
    assert.equal(validAvatarPath(photo), true);
    for (const raw of ['https://example.test' + photo, '/' + photo, '/user/images/other.jpg', '/user/../images' + photo, 'data:image/jpeg;base64,abc', null]) {
        assert.equal(validAvatarPath(raw), false);
        const customAvatars = { [avatarKey(scope, '严晋')]: raw };
        assert.equal(avatarDetails(context(), { ...contacts, scope, customAvatars })('严晋').url, 'avatar/boss.png');
    }
});

test('竖图上下移动、横图左右移动，方图原样取景', () => {
    assert.deepEqual(cropSquare(320, 1000, 0), { x: 0, y: 0, size: 320 });
    assert.deepEqual(cropSquare(320, 1000, 100), { x: 0, y: 680, size: 320 });
    assert.deepEqual(cropSquare(1000, 320, 50), { x: 340, y: 0, size: 320 });
    assert.deepEqual(cropSquare(400, 400, 50), { x: 0, y: 0, size: 400 });
});

test('旧卡残留的头像按钮不能改变新卡的设置', async t => {
    const ctx = context();
    ctx.extensionSettings = {};
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => { delete globalThis.SillyTavern; });
    const target = avatarDetails(ctx, { ...contacts, scope })('石丁冬');
    ctx.characterId = 0;
    await assert.rejects(changeAvatar('石丁冬', target), /已切换/);
    assert.deepEqual(ctx.extensionSettings, {});
});
