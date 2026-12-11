// 人物长相存在哪、现在该用哪些。
// 这张卡的人物存在角色卡自己身上（data.extensions.interactive_phone.looks），换卡自动换，改名、复制、导出都跟着卡走；
// 群聊没有单独的卡，群自己的人物存在插件设置里；另外有一份所有卡通用的（settings.imageLooks）。
import { mergeLooks } from './compose.js';
import { getContext, getSettings, saveSettings } from './settings.js';

const CARD_KEY = 'interactive_phone';
const MAX_LOOKS = 60;
const SAVE_DELAY = 700;
/** 还没写进卡里的改动：角色卡文件名 -> { list, timer, rev } */
const pending = new Map();

const clean = (entry) => ({ name: String(entry?.name ?? ''), look: String(entry?.look ?? ''), ref: String(entry?.ref ?? '') });
/** 卡是别人做的，里面的东西不一定规矩：只认 名字 / 长相 / 垫图 三样，都当成字。 */
const cleanList = (raw) => (Array.isArray(raw) ? raw.filter((entry) => entry && typeof entry === 'object').slice(0, MAX_LOOKS).map(clean) : []);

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
    const waiting = pending.get(avatar);
    if (waiting) return waiting.list;
    const card = getContext().characters?.find((c) => c.avatar === avatar);
    return cleanList(card?.data?.extensions?.[CARD_KEY]?.looks);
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
        if (index >= 0) await ctx.writeExtensionField(index, CARD_KEY, { looks: cleanList(waiting.list) });
    } catch (err) {
        console.error('[互动手机] 人物长相没能存进角色卡', err);
        globalThis.toastr?.error('人物长相没能存进角色卡，刷新前再改一下试试', '互动手机');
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
        const waiting = pending.get(scope.id);
        if (waiting) clearTimeout(waiting.timer);
        pending.set(scope.id, { list, rev: (waiting?.rev ?? 0) + 1, timer: setTimeout(() => flushCard(scope.id), SAVE_DELAY) });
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
