// user 主动发消息用到的界面：发消息的小弹窗，和一键装快捷回复。

import { getContext, getSettings, saveSettings } from './settings.js';

export const QR_SET_NAME = '互动手机';

/** 发出去以后谁来回。 */
export const REPLY_MODES = [
    ['phone', '对方直接在手机里回我'],
    ['story', '交给主 AI 接着写剧情'],
    ['none', '先不回，我自己接着写'],
];

export function replyMode(value) {
    const v = String(value ?? '').trim().toLowerCase();
    return REPLY_MODES.some(([key]) => key === v) ? v : '';
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function field(label, input) {
    const wrap = el('label', 'stphone-compose-field');
    wrap.append(el('span', '', label), input);
    return wrap;
}

/**
 * 弹出"发消息"的小窗。
 * @param {object} init
 * @param {{contact: string, app: string, members: string[]}[]} init.contacts 可以直接点的联系人
 * @returns {Promise<{to: string, app: string, members: string[], text: string, reply: string} | null>} 取消了是 null
 */
export async function askCompose({ contacts = [], to = '', app = '', members = [], text = '', reply = 'phone' } = {}) {
    const ctx = getContext();
    const root = el('div', 'stphone-compose');
    root.append(el('h3', '', '📱 发消息'));

    const toInput = el('input', 'text_pole');
    toInput.type = 'text';
    toInput.placeholder = '名字，或者群名';
    toInput.value = to;
    const appInput = el('input', 'text_pole');
    appInput.type = 'text';
    appInput.placeholder = '微信';
    appInput.value = app;
    const membersInput = el('input', 'text_pole');
    membersInput.type = 'text';
    membersInput.placeholder = '群聊才填：群里有谁，用顿号隔开（不用写你自己）';
    membersInput.value = members.join('、');
    const textInput = el('textarea', 'text_pole');
    textInput.rows = 3;
    textInput.placeholder = '想说的话。一行一条消息';
    textInput.value = text;
    const replySelect = el('select', 'text_pole');
    for (const [value, label] of REPLY_MODES) {
        const option = el('option', '', label);
        option.value = value;
        replySelect.append(option);
    }
    replySelect.value = replyMode(reply) || 'phone';

    const pick = (c) => {
        toInput.value = c.contact;
        if (c.app) appInput.value = c.app;
        membersInput.value = (c.members ?? []).join('、');
        (textInput.value.trim() ? toInput : textInput).focus();
    };
    const chips = el('div', 'stphone-compose-chips');
    for (const c of contacts) {
        const chip = el('button', 'menu_button stphone-compose-chip', c.members?.length ? `${c.contact}（群）` : c.contact);
        chip.type = 'button';
        chip.addEventListener('click', () => pick(c));
        chips.append(chip);
    }
    // 手打名字时，认出是聊过的群就把成员名单带上
    toInput.addEventListener('change', () => {
        const known = contacts.find((c) => c.contact === toInput.value.trim());
        if (known && !membersInput.value.trim()) membersInput.value = (known.members ?? []).join('、');
    });

    const error = el('div', 'stphone-compose-error');
    root.append(
        field('发给谁', toInput),
        chips,
        field('说什么', textInput),
        field('用哪个 app', appInput),
        field('群成员', membersInput),
        field('发出去以后', replySelect),
        error,
    );

    // 改了内容，上一次的提示就不作数了
    root.addEventListener('input', () => { error.textContent = ''; });

    const read = () => ({
        to: toInput.value.trim(),
        app: appInput.value.trim(),
        members: membersInput.value.split(/[、,，;；\s]+/).map((s) => s.trim()).filter(Boolean),
        text: textInput.value.trim(),
        reply: replySelect.value,
    });
    const answer = await ctx.callGenericPopup(root, ctx.POPUP_TYPE.CONFIRM, '', {
        okButton: '发送',
        cancelButton: '取消',
        onOpen: () => (toInput.value ? textInput : toInput).focus(),
        onClosing: (popup) => {
            if (popup.result !== ctx.POPUP_RESULT.AFFIRMATIVE) return true;
            const v = read();
            error.textContent = !v.to ? '还没写发给谁' : !v.text ? '还没写要说的话' : '';
            if (error.textContent) (v.to ? textInput : toInput).focus();
            return !error.textContent;
        },
    });
    if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return null;
    const result = read();
    // 记住这次的选择，下次不用再选
    const settings = getSettings();
    settings.composeReply = result.reply;
    if (result.app) settings.composeApp = result.app;
    saveSettings();
    const shown = document.querySelector('.stphone-settings [data-k="composeReply"]');
    if (shown instanceof HTMLSelectElement) shown.value = result.reply;
    return result;
}

/**
 * 把插件自带的快捷回复装进酒馆，并设成全局启用。
 * @returns {Promise<boolean>} 用户在覆盖确认里点了取消时返回 false
 */
export async function importQuickReplies() {
    const ctx = getContext();
    const api = globalThis.quickReplyApi;
    if (!api?.createSet || !api.createQuickReply) {
        throw new Error('没找到酒馆的「快捷回复」扩展。到扩展管理里把 Quick Reply 打开，再点一次');
    }
    const res = await fetch(new URL(`../quickreply/${QR_SET_NAME}.json`, import.meta.url), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`读不到插件自带的快捷回复文件（HTTP ${res.status}）`);
    const data = await res.json();

    const old = api.getSetByName(data.name);
    if (old) {
        const answer = await ctx.callGenericPopup(
            `已经有一组叫「${data.name}」的快捷回复了。用插件自带的版本覆盖它吗？你在里面加的按钮会丢。`,
            ctx.POPUP_TYPE.CONFIRM,
        );
        if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return false;
        // 不换掉这一组本身（酒馆里"全局启用"认的是它），只把里面的按钮清掉重装
        for (const qr of [...old.qrList]) qr.delete();
    } else {
        await api.createSet(data.name, { disableSend: false, placeBeforeInput: false, injectInput: false });
    }
    for (const qr of data.qrList) {
        api.createQuickReply(data.name, qr.label, { icon: qr.icon, showLabel: qr.showLabel, message: qr.message, title: qr.title });
    }
    // 设成全局启用。以前删过同名的一组时，酒馆的全局列表里可能还挂着那个已经不在的旧组，先摘掉
    const set = api.getSetByName(data.name);
    const globals = api.settings?.config;
    if (Array.isArray(globals?.setList) && typeof globals.removeSet === 'function' && typeof globals.hasSet === 'function') {
        for (const link of [...globals.setList]) {
            if (link.set?.name === data.name && link.set !== set) globals.removeSet(link.set);
        }
        if (!globals.hasSet(set)) api.addGlobalSet(data.name, true);
    } else if (!api.listGlobalSets().includes(data.name)) {
        api.addGlobalSet(data.name, true);
    }
    // 快捷回复总开关没开的话，按钮不会显示
    const enable = document.querySelector('#qr--isEnabled');
    if (enable instanceof HTMLInputElement && !enable.checked) enable.click();
    return true;
}
