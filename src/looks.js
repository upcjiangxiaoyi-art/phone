// 人物长相、通讯录（网名和备注）存在哪、现在该用哪些。
// 这张卡的存在角色卡自己身上（data.extensions.interactive_phone 的 looks 和 contacts），换卡自动换，改名、复制、导出都跟着卡走；
// 群聊没有单独的卡，群自己的存在插件设置里；长相另外有一份所有卡通用的（settings.imageLooks）。
// user 自己的网名跟着人设名走，存在插件设置里（settings.userNicks）。
import { mergeLooks } from './compose.js';
import { accountFields, cleanWas } from './names.js';
import { getContext, getSettings, saveSettings } from './settings.js';

const CARD_KEY = 'interactive_phone';
const MAX_LOOKS = 60;
const SAVE_DELAY = 700;
/** 还没写进卡里的改动：角色卡文件名 -> { looks?, contacts?, timer, rev }，没改过的那样是 undefined */
const pending = new Map();
/** 通讯录改了以后要通知谁（重画面板、更新给主 AI 的那段话） */
const contactListeners = new Set();

const clean = (entry) => ({ name: String(entry?.name ?? ''), look: String(entry?.look ?? ''), ref: String(entry?.ref ?? '') });
/** 卡是别人做的，里面的东西不一定规矩：只认 名字 / 长相 / 垫图 三样，都当成字。 */
const cleanList = (raw) => (Array.isArray(raw) ? raw.filter((entry) => entry && typeof entry === 'object').slice(0, MAX_LOOKS).map(clean) : []);
/** 用过的网名（改名之前的旧楼里还写着）：只认字，最多十来个。没有就不带这一项。 */
const cleanContact = (entry) => {
    const was = cleanWas(entry?.was);
    return { ...accountFields(entry), name: String(entry?.name ?? ''), nick: String(entry?.nick ?? ''), remark: String(entry?.remark ?? ''), ...(was.length ? { was } : {}) };
};
/** 通讯录同理：只认 本名 / 网名 / 备注。 */
const cleanContacts = (raw) => (Array.isArray(raw) ? raw.filter((entry) => entry && typeof entry === 'object').slice(0, MAX_LOOKS).map(cleanContact) : []);
const storedIn = (avatar) => getContext().characters?.find((c) => c.avatar === avatar)?.data?.extensions?.[CARD_KEY] ?? {};

/**
 * 现在开着的是哪张卡 / 哪个群。
 * @returns {{kind: 'card'|'group'|'none', id: string, label: string}}
 */
export function lookScope() {
    const ctx = getContext();
    if (ctx.groupId) {
        const group = ctx.groups?.find((g) => String(g.id) === String(ctx.groupId));
        return { kind: 'group', id: String(ctx.groupId), label: String(group?.name ?? '群聊') };
    }
    const card = ctx.characterId !== undefined && ctx.characterId !== null ? ctx.characters?.[ctx.characterId] : null;
    if (card?.avatar) return { kind: 'card', id: String(card.avatar), label: String(card.name ?? '') };
    return { kind: 'none', id: '', label: '' };
}

function cardLooks(avatar) {
    return pending.get(avatar)?.looks ?? cleanList(storedIn(avatar).looks);
}

function cardContacts(avatar) {
    return pending.get(avatar)?.contacts ?? cleanContacts(storedIn(avatar).contacts);
}

/** 记下这张卡要改的东西，攒一下再写，免得打一个字发一次请求。 */
function queueCard(avatar, patch) {
    const waiting = pending.get(avatar);
    if (waiting) clearTimeout(waiting.timer);
    pending.set(avatar, { looks: waiting?.looks, contacts: waiting?.contacts, ...patch, rev: (waiting?.rev ?? 0) + 1, timer: setTimeout(() => flushCard(avatar), SAVE_DELAY) });
}

async function flushCard(avatar) {
    const waiting = pending.get(avatar);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    const { rev } = waiting;
    const ctx = getContext();
    const index = ctx.characters?.findIndex((c) => c.avatar === avatar) ?? -1;
    try {
        // 卡已经不在了（删了）就不写；酒馆的函数会同时改内存里的卡和服务器上的文件
        // 酒馆是把这一项整个换掉的，所以长相和通讯录每次都一起写，没改的那样照抄卡里现有的
        if (index >= 0) {
            const stored = storedIn(avatar);
            await ctx.writeExtensionField(index, CARD_KEY, { looks: cleanList(waiting.looks ?? stored.looks), contacts: cleanContacts(waiting.contacts ?? stored.contacts) });
        }
    } catch (err) {
        console.error('[互动手机] 人物长相 / 通讯录没能存进角色卡', err);
        globalThis.toastr?.error('人物长相 / 通讯录没能存进角色卡，刷新前再改一下试试', '互动手机');
    } finally {
        // 写的时候又改过，就留着等下一次
        if (pending.get(avatar)?.rev === rev) pending.delete(avatar);
    }
}

/** 把还没写进卡里的改动马上写掉（输入框失去焦点、换卡的时候）。 */
export function flushLooks() {
    return Promise.all([...pending.keys()].map(flushCard));
}

/**
 * 这张卡 / 这个群自己的人物，可以直接改；改完调 saveScopeLooks。
 * @param {{kind: string, id: string}} scope lookScope() 的结果
 */
export function scopeLooks(scope) {
    if (scope.kind === 'card') return cardLooks(scope.id);
    if (scope.kind === 'group') {
        const store = getSettings().imageLooksByGroup;
        return Array.isArray(store[scope.id]) ? store[scope.id] : [];
    }
    return [];
}

/** 存这张卡 / 这个群的人物。卡的那份攒一下再写，免得打一个字发一次请求。 */
export function saveScopeLooks(scope, list) {
    if (scope.kind === 'card') {
        queueCard(scope.id, { looks: list });
    } else if (scope.kind === 'group') {
        const store = getSettings().imageLooksByGroup;
        if (list.length) store[scope.id] = list;
        else delete store[scope.id];
        saveSettings();
    }
}

/**
 * 现在生图该用的人物：这张卡的在前，所有卡通用的在后，重名时用这张卡的。
 * 群聊里是群自己的、群里每张卡的、通用的。
 * @param {(text: string) => string} [fill] 替换 {{char}} {{user}} 这类宏
 * @returns {{name: string, look: string, ref: string}[]}
 */
export function activeLooks(fill = (text) => text) {
    const ctx = getContext();
    const scope = lookScope();
    const lists = [scopeLooks(scope)];
    if (scope.kind === 'group') {
        const group = ctx.groups?.find((g) => String(g.id) === scope.id);
        for (const avatar of Array.isArray(group?.members) ? group.members : []) lists.push(cardLooks(avatar));
    }
    lists.push(getSettings().imageLooks);
    return mergeLooks(...lists.map((list) => list.map((entry) => ({ name: fill(entry.name ?? ''), look: fill(entry.look ?? ''), ref: entry.ref ?? '' }))));
}

// ───────── 通讯录：网名和备注 ─────────

/** 通讯录改了（或者 user 的网名改了）就叫一声。返回取消的函数。 */
export function onContactsChange(listener) {
    contactListeners.add(listener);
    return () => contactListeners.delete(listener);
}

/** 改完一格（不是每打一个字）叫一次：面板重画，给主 AI 的那段话跟着换。 */
export function contactsChanged() {
    for (const listener of contactListeners) {
        try {
            listener();
        } catch (err) {
            console.error('[互动手机] 通讯录更新后刷新失败', err);
        }
    }
}

/** 这张卡 / 这个群自己的通讯录，可以直接改；改完调 saveScopeContacts。 */
export function scopeContacts(scope) {
    if (scope.kind === 'card') return cardContacts(scope.id);
    if (scope.kind === 'group') {
        const store = getSettings().contactsByGroup;
        return Array.isArray(store[scope.id]) ? store[scope.id] : [];
    }
    return [];
}

export function saveScopeContacts(scope, list) {
    if (scope.kind === 'card') {
        queueCard(scope.id, { contacts: list });
    } else if (scope.kind === 'group') {
        const store = getSettings().contactsByGroup;
        if (list.length) store[scope.id] = list;
        else delete store[scope.id];
        saveSettings();
    }
}

/** user 自己的网名：跟着人设名走。 */
export function myNick() {
    const name = getContext().name1 ?? '';
    return String(getSettings().userNicks[name] ?? '');
}

export function setMyNick(value) {
    const name = getContext().name1 ?? '';
    if (!name) return;
    const store = getSettings().userNicks;
    const nick = String(value ?? '').trim();
    if (nick) store[name] = nick;
    else delete store[name];
    saveSettings();
}

/**
 * 现在这段聊天用的通讯录：这张卡的；群聊里是群自己的，再加上群里每张卡的。前面的优先。
 * @returns {{book: {name: string, nick: string, remark: string, was: string[]}[], userName: string, myNick: string}}
 */
export function phoneBook() {
    const ctx = getContext();
    const scope = lookScope();
    const lists = [scopeContacts(scope)];
    if (scope.kind === 'group') {
        const group = ctx.groups?.find((g) => String(g.id) === scope.id);
        for (const avatar of Array.isArray(group?.members) ? group.members : []) lists.push(cardContacts(avatar));
    }
    const fill = (text) => (text.includes('{{') ? ctx.substituteParams(text) : text);
    return {
        book: lists.flat().map((entry) => ({ ...accountFields(entry), name: fill(String(entry?.name ?? '')), nick: String(entry?.nick ?? ''), remark: String(entry?.remark ?? ''), was: cleanWas(entry?.was) })),
        userName: ctx.name1 ?? '',
        myNick: myNick(),
    };
}
