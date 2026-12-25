// <phone> 标签的解析与写回。纯函数，不依赖酒馆和 DOM，方便单测。

import { allows, appName } from './platforms.js';
import { SCREEN_NAMES, SCREEN_TAGS, hasScreenFields, screenKindOfApp, setPicUrl, stripPicUrls } from './screens.js';

export const ME = '我';

// <phone> 是聊天和朋友圈；<weibo> <hot> 这些是「小手机·十二件套」的屏幕，只能看
const BLOCK_RE = new RegExp(`<(phone|${SCREEN_TAGS.join('|')})\\b([^>]*)>([\\s\\S]*?)<\\/\\1\\s*>`, 'gi');
const BLOCK_HINT_RE = new RegExp(`<(?:phone|${SCREEN_TAGS.join('|')})\\b`, 'i');
const ATTR_RE = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|“([^”]*)”|([^\s"'>]+))/g;
// 带时间的消息行和下面几条方括号记号（图片、卡片、识图、系统提示、好友申请、网名），「空白 + 内容 + 空白」的内容前面都跟着一个 (?!\s)：
// 前面的空白必须吃满，内容不能以空白开头。不加的话，一长串空白可以在这几段之间随便分，整行对不上时每种分法都要试一遍，
// 几百个空白就能卡住好几秒。匹配结果和不加时一样。
// 时间后面的 (?![:：]) 配合 {0,24}：发送者的位置上只有空白时发送者是空串，时间后面直接跟冒号的不算消息。
const TIMED_LINE_RE = /^[[【]\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*[\]】](?![:：])\s*(?!\s)([^:：]{0,24}?)\s*[:：]\s*(.*)$/;
const PLAIN_LINE_RE = /^([^:：\s[\]【】][^:：]{0,23}?)\s*[:：]\s*(.*)$/;

const IMAGE_RE = /^[[【]\s*(?:图片|照片|image|表情包|表情|sticker)\s*[:：]\s*(?!\s)([^\]】\n]*?)\s*[\]】](?:\(\s*([^()\s]*)\s*\))?$/i;
const IMAGE_URL_RE = /([[【]\s*(?:图片|照片|image|表情包|表情|sticker)\s*[:：][^\]】\n]*[\]】])\([^()\s]*\)/gi;

// 表情包也是一张图，只是记号不同：[表情包：样子]。画出来小一点，生成时用表情包的画风，同样的描述只生成一次
const STICKER_RE = /^[[【]\s*(?:表情包|表情|sticker)\s*[:：]/i;

// 正文里任意位置的图片记号（不要求独占一条消息），朋友圈的配图用
const IMAGE_TOKEN_RE = /[[【]\s*(?:图片|照片|image|表情包|表情|sticker)\s*[:：]\s*(?!\s)([^\]】\n]*?)\s*[\]】](?:\(\s*([^()\s]*)\s*\))?/gi;

// 朋友圈这类"动态流"的 app：一条条动态，下面挂着赞和评论，不是一问一答的聊天
const FEED_STRICT_RE = /朋友圈|moments|qq\s*空间|qzone/i;
const FEED_LOOSE_RE = /^(?:空间|动态|说说|微博|weibo|小红书|ins|instagram|推特|twitter)$/i;

// 卡片消息：转账 / 红包 / 音乐 / 链接 / 定位 / 语音。整条消息只写一个方括号，字段用 ｜ 隔开，处理结果接在最后一个字段。
const CARD_RE = /^[[【]\s*(转账|红包|音乐|歌曲|链接|分享|定位|位置|语音|语音消息)\s*[:：]\s*(?!\s)([^\]】]*?)\s*[\]】]$/;
const CARD_KINDS = { 转账: 'transfer', 红包: 'redpacket', 音乐: 'music', 歌曲: 'music', 链接: 'link', 分享: 'link', 定位: 'location', 位置: 'location', 语音: 'voice', 语音消息: 'voice' };
const CARD_LABELS = { transfer: '转账', redpacket: '红包', music: '音乐', link: '链接', location: '定位', voice: '语音' };
// 语音前面可以带时长：12″、12"、12秒、12s
const VOICE_LENGTH_RE = /^(\d{1,3})\s*(?:″|"|”|''|秒钟?|s|sec)$/i;
const CARD_STATES = {
    transfer: { 已收款: '已收款', 已接收: '已收款', 已被接收: '已收款', 已退还: '已退还', 已退回: '已退还', 已被退还: '已退还' },
    redpacket: { 已领取: '已领取', 已被领取: '已领取', 已领: '已领取', 已拆开: '已领取' },
};
export const DEFAULT_GREETING = '恭喜发财，大吉大利';
// 对方处理"我"发的转账 / 红包：回复里单独一行 [收款] [退还] [领取]
const ACTION_RE = /^[[【]\s*(已?收款|收下转账|已?退还|已?退回|已?领取|领取红包|收下红包)\s*[\]】]$/;

// user 发的图片在模型看过之前，描述先写这个；看过之后换成模型写的一句话
export const UNSEEN = '待识别';
// 模型看了 user 发的图之后单独写一行 [识图：图里有什么]
const SEEN_RE = /^[[【]\s*(?:识图|看图|图片描述)\s*[:：]\s*(?!\s)([^\]】]+?)\s*[\]】]$/;

function pad2(n) {
    return String(n).padStart(2, '0');
}

export function parseAttrs(str) {
    const attrs = {};
    for (const m of String(str ?? '').matchAll(ATTR_RE)) {
        attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    }
    return attrs;
}

export function splitMembers(text) {
    const seen = new Set();
    return String(text ?? '')
        .split(/[、,，;；/|]/)
        .map((name) => name.trim().replace(/^@/, ''))
        .filter((name) => name && !seen.has(name) && seen.add(name));
}

const AT_ALL = ['所有人', '全体成员', '全体', 'all', 'All'];

/**
 * 把一条消息按 @某人 切开，给界面高亮用。
 * 先认已知的名字（成员、说过话的人、user，名字里可以有空格），认不出的按"@ 后面到空白或标点为止"算。
 * @param {string} text
 * @param {string[]} names 已知的名字
 * @param {string[]} meNames 哪些名字是 user 自己（@所有人 也算 @ 到我）
 * @returns {{text: string, at?: boolean, me?: boolean}[]}
 */
export function splitMentions(text, names = [], meNames = []) {
    const src = String(text ?? '');
    if (!src.includes('@')) return [{ text: src }];
    const known = [...new Set([...names, ...meNames, ...AT_ALL].map((n) => String(n ?? '').trim()).filter(Boolean))]
        .sort((a, b) => b.length - a.length)
        .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`@(${known.join('|')}|[^\\s@,，。.!！?？:：;；、()（）\\[\\]【】]{1,16})`, 'g');
    const me = new Set([...meNames, ...AT_ALL]);
    const out = [];
    let last = 0;
    for (const m of src.matchAll(re)) {
        // "邮箱@域名" 这种前面紧挨着字母数字的不算
        if (m.index > 0 && /[A-Za-z0-9._-]/.test(src[m.index - 1])) continue;
        if (m.index > last) out.push({ text: src.slice(last, m.index) });
        out.push({ text: m[0], at: true, me: me.has(m[1]) });
        last = m.index + m[0].length;
    }
    if (last < src.length) out.push({ text: src.slice(last) });
    return out;
}

/**
 * 这个 app 是不是朋友圈这类动态流。
 * 微博、小红书这些也能私信：写了 contact 的当聊天，没写的才当动态流。
 */
export function isFeedApp(app, contact = '') {
    const name = String(app ?? '').trim();
    return FEED_STRICT_RE.test(name) || (!String(contact ?? '').trim() && FEED_LOOSE_RE.test(name));
}

export function isFeedBlock(block) {
    return !!block && !block.screen && isFeedApp(block.app, block.contact);
}

/** 正文里可能有手机块（只是快速看一眼有没有标签，不保证闭合）。 */
export function mayHaveBlocks(text) {
    return typeof text === 'string' && BLOCK_HINT_RE.test(text);
}

/**
 * 找出正文里所有闭合的手机块：<phone>，还有 <weibo> <hot> 这些屏幕。没闭合的（比如还在流式输出）不算。
 * 屏幕块的 screen 是屏幕种类（weibo、hot……），聊天和朋友圈的 screen 是空串。
 */
export function findPhoneBlocks(text) {
    const blocks = [];
    for (const m of String(text ?? '').matchAll(BLOCK_RE)) {
        const tag = m[1].toLowerCase();
        const openEnd = m.index + m[0].indexOf('>') + 1;
        const attrs = parseAttrs(m[2]);
        // 也兼容 contact="严晋" account="蹦跳贵公子"；群名和成员名单各自独立。
        const account = tag === 'phone' && attrs.contact && !attrs.members && !attrs.member && !attrs.group && attrs.account;
        const contact = account || attrs.contact || '';
        let screen = '';
        if (tag === 'phone') {
            // <phone app="微博"> 里写的是 [ID|…] 这种字段：也当屏幕画
            const kind = contact ? '' : screenKindOfApp(attrs.app);
            if (kind && hasScreenFields(kind, m[3])) screen = kind;
        } else {
            // <mail>、<lock> 这种名字别的预设也可能用，里面不是字段就不管它
            if (!hasScreenFields(tag, m[3])) continue;
            screen = tag;
        }
        blocks.push({
            index: blocks.length,
            start: m.index,
            end: m.index + m[0].length,
            bodyStart: openEnd,
            bodyEnd: openEnd + m[3].length,
            body: m[3],
            app: tag === 'phone' ? appName(attrs.app) || '手机' : SCREEN_NAMES[tag],
            owner: tag === 'phone' ? attrs.owner || '' : '',
            contact: tag === 'phone' ? contact : '',
            // 群聊的成员名单：members="甲、乙、丙"。有名单就算群聊
            members: tag === 'phone' ? splitMembers(attrs.members || attrs.member || attrs.group) : [],
            screen,
            attrs,
        });
    }
    return blocks;
}

/**
 * 图片消息写成 [图片：画面描述]，生成后在后面接上地址：[图片：画面描述](/user/images/...)。
 * 表情包写成 [表情包：样子]，多一个 sticker: true。
 * @returns {{desc: string, url: string, sticker?: true} | null}
 */
export function parseImage(text) {
    const src = String(text ?? '').trim();
    const m = src.match(IMAGE_RE);
    if (!m || !m[1]) return null;
    let url = m[2] ?? '';
    try {
        url = decodeURI(url);
    } catch { /* 不是合法编码就原样用 */ }
    return STICKER_RE.test(src) ? { desc: m[1], url, sticker: true } : { desc: m[1], url };
}

export function formatImage(desc, url = '', sticker = false) {
    const clean = String(desc ?? '').replace(/[\]】\r\n]+/g, ' ').trim();
    const link = url ? `(${encodeURI(url).replace(/\(/g, '%28').replace(/\)/g, '%29')})` : '';
    return `[${sticker ? '表情包' : '图片'}：${clean}]${link}`;
}

/**
 * 一段文字里所有的图片记号，不管是不是独占一条消息。
 * @returns {{start: number, end: number, desc: string, url: string}[]}
 */
export function findImages(text) {
    const out = [];
    for (const m of String(text ?? '').matchAll(IMAGE_TOKEN_RE)) {
        if (!m[1]) continue;
        let url = m[2] ?? '';
        try {
            url = decodeURI(url);
        } catch { /* 不是合法编码就原样用 */ }
        const hit = { start: m.index, end: m.index + m[0].length, desc: m[1], url };
        if (STICKER_RE.test(m[0])) hit.sticker = true;
        out.push(hit);
    }
    return out;
}

/** 只显示存在酒馆本地的图，AI 自己编的外链不加载。 */
export function isLocalImageUrl(url) {
    const u = String(url ?? '');
    return /^\/?[^/\\:?#][^:?#\\]*\.(png|jpe?g|webp|gif)$/i.test(u) && !u.includes('..');
}

/** 给模型看的文本里不带图片地址，省 token 也免得它学着编链接。 */
export function stripImageUrls(text) {
    return stripPicUrls(String(text ?? '').replace(IMAGE_URL_RE, '$1'));
}

/** "520"、"¥520.5"、"520元" -> "520.00"；不是数字返回空串。 */
export function parseAmount(text) {
    const s = String(text ?? '').replace(/[¥￥$,，\s]/g, '').replace(/(元|块钱?|rmb|cny)$/i, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return '';
    const n = Number(s);
    return Number.isFinite(n) && n > 0 && n < 1e12 ? n.toFixed(2) : '';
}

/** 一段话念出来大概几秒：一秒四个字上下，最短 1 秒，最长按 60 秒算（微信语音的上限）。 */
export function voiceSeconds(text) {
    const spoken = String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '').length;
    return Math.min(60, Math.max(1, Math.ceil(spoken / 4)));
}

/**
 * 卡片消息：[转账：金额｜备注] [红包：祝福语｜金额] [音乐：歌名｜歌手] [链接：标题｜说明] [定位：地点｜地址] [语音：说的话]。
 * 处理过的转账 / 红包在最后多一个字段：｜已收款、｜已退还、｜已领取。
 * @returns {{kind: 'transfer'|'redpacket'|'music'|'link'|'location'|'voice', amount: string, title: string, note: string, state: string, seconds?: number} | null}
 *   amount 是两位小数的金额（认不出数字时为空）；title 是歌名 / 链接标题 / 地点 / 语音里说的话 / 认不出数字的金额原文；
 *   note 是备注、祝福语、歌手、说明或地址；seconds 只有语音有，是时长（没写就按字数估）。
 */
export function parseCard(text) {
    const m = String(text ?? '').trim().match(CARD_RE);
    if (!m) return null;
    const kind = CARD_KINDS[m[1]];
    const fields = m[2].split(/[｜|]/).map((f) => f.trim());
    let state = '';
    const states = CARD_STATES[kind];
    if (states && fields.length > 1 && states[fields.at(-1)]) state = states[fields.pop()];
    const rest = fields.filter(Boolean);
    if (!rest.length) return null;
    if (kind === 'voice') {
        const length = rest.length > 1 ? rest[0].match(VOICE_LENGTH_RE) : null;
        const said = (length ? rest.slice(1) : rest).join(' ');
        const seconds = length ? Math.min(60, Math.max(1, Number(length[1]))) : voiceSeconds(said);
        return { kind, amount: '', title: said, note: '', state: '', seconds };
    }
    if (kind === 'transfer' || kind === 'redpacket') {
        // 转账金额在前，红包金额在后；模型写反了也认
        const order = kind === 'transfer' ? rest.map((_, i) => i) : rest.map((_, i) => i).reverse();
        const at = order.find((i) => parseAmount(rest[i]));
        const amount = at === undefined ? '' : parseAmount(rest[at]);
        const others = rest.filter((_, i) => i !== at);
        if (kind === 'transfer' && !amount) return { kind, amount: '', title: others[0], note: others.slice(1).join(' '), state };
        return { kind, amount, title: '', note: others.join(' '), state };
    }
    if (kind === 'music' && rest.length === 1) {
        // "晴天 - 周杰伦" 这种写法
        const parts = rest[0].split(/\s+[-–—]\s+/);
        if (parts.length === 2) return { kind, amount: '', title: parts[0].trim(), note: parts[1].trim(), state: '' };
    }
    return { kind, amount: '', title: rest[0], note: rest.slice(1).join(' '), state: '' };
}

export function formatCard(card) {
    const clean = (v) => String(v ?? '').replace(/[\]】｜|\r\n]+/g, ' ').trim();
    const note = clean(card.note);
    let fields;
    if (card.kind === 'transfer') fields = [card.amount || clean(card.title), note];
    else if (card.kind === 'redpacket') fields = [note || DEFAULT_GREETING, card.amount];
    else fields = [clean(card.title), note];
    const state = CARD_STATES[card.kind]?.[card.state] ?? '';
    return `[${CARD_LABELS[card.kind]}：${[...fields, state].filter(Boolean).join('｜')}]`;
}

/** 回复里的处理指令：[收款] -> accept，[退还] -> return，[领取] -> open；不是就返回空串。 */
export function parseAction(text) {
    const m = String(text ?? '').trim().match(ACTION_RE);
    if (!m) return '';
    if (/退/.test(m[1])) return 'return';
    return /领|红包/.test(m[1]) ? 'open' : 'accept';
}

// ───────── 拉黑 / 删除好友 ─────────
// 都记成线程里的一行系统提示。"我"是这部手机的主人，"对方"是联系人。

export const RELATION_MARKS = Object.freeze({
    myBlock: '[系统：我把对方拉黑了]',
    myUnblock: '[系统：我把对方移出了黑名单]',
    myDelete: '[系统：我把对方删除了]',
    theirBlock: '[系统：对方把我拉黑了]',
    theirUnblock: '[系统：对方把我移出了黑名单]',
    theirDelete: '[系统：对方把我删除了]',
    rejected: '[系统：消息已发出，但被对方拒收了]',
    notFriend: '[系统：对方开启了好友验证，我还不是对方的好友]',
    myAccept: '[系统：我通过了对方的好友申请]',
    theirAccept: '[系统：对方通过了我的好友申请]',
});

const SYSTEM_RE = /^[[【]\s*系统\s*[:：]\s*(?!\s)([\s\S]*?)\s*[\]】]$/;

/** 好友申请那一行。验证消息里放不得方括号和换行。 */
export function requestMark(by, note = '') {
    const said = String(note ?? '').replace(/[[\]【】\r\n]+/g, ' ').trim();
    return `[系统：${by === 'me' ? '我发送了好友申请' : '对方发来好友申请'}${said ? `：${said}` : ''}]`;
}

/** [系统：……] 里面的字；不是系统提示返回 null。 */
export function systemText(text) {
    const m = String(text ?? '').trim().match(SYSTEM_RE);
    return m ? m[1] : null;
}

/**
 * 系统提示里和拉黑 / 删除 / 好友申请有关的那些。
 * @returns {{kind: 'block'|'unblock'|'delete'|'accept'|'request'|'rejected'|'notFriend', by: 'me'|'them'|'', note: string} | null}
 */
export function parseRelation(text) {
    const raw = systemText(text);
    if (raw === null || /^.+?将群名改为「[^「」]+」$/.test(raw)) return null;
    // 验证留言里的「请通过」「别拒收」不构成系统操作。
    const cut = raw.search(/[:：]/);
    const s = cut < 0 ? raw : raw.slice(0, cut);
    if (/拒收/.test(s)) return { kind: 'rejected', by: '', note: '' };
    if (/(好友|朋友)验证/.test(s) && /不是/.test(s)) return { kind: 'notFriend', by: '', note: '' };
    const by = /^我/.test(s) ? 'me' : (/^对方/.test(s) ? 'them' : '');
    if (!by) return null;
    if (/(好友|朋友)(申请|验证)/.test(s)) {
        if (/不通过|没通过|没有通过|拒绝|忽略/.test(s)) return null;
        if (/通过|同意|接受/.test(s)) return { kind: 'accept', by, note: '' };
        return { kind: 'request', by, note: cut < 0 ? '' : raw.slice(cut + 1).trim() };
    }
    if (/黑名单|拉黑/.test(s)) return { kind: /移出|解除|取消|放出/.test(s) ? 'unblock' : 'block', by, note: '' };
    if (/删除|删掉|删了/.test(s)) return { kind: 'delete', by, note: '' };
    return null;
}

/**
 * 把一段线程（可以是好几楼接起来的）从头过一遍，得出现在两个人的关系。
 * 拉黑是各管各的；删除是好友关系断了，要有一方发申请、另一方通过才恢复。
 * view 是从"我"这边看到的样子：
 *   blocked 我拉黑了对方 / deleted 我删了对方 / blockedBy 对方拉黑了我 / deletedBy 对方删了我 / normal
 * @returns {{view: string, iBlocked: boolean, theyBlocked: boolean, deletedBy: string, request: string, note: string}}
 */
export function relationState(lines) {
    const st = { view: 'normal', iBlocked: false, theyBlocked: false, deletedBy: '', request: '', note: '' };
    for (const line of Array.isArray(lines) ? lines : []) {
        if (line?.type !== 'note') continue;
        const r = parseRelation(line.text);
        if (!r) continue;
        if (r.kind === 'block') st[r.by === 'me' ? 'iBlocked' : 'theyBlocked'] = true;
        else if (r.kind === 'unblock') st[r.by === 'me' ? 'iBlocked' : 'theyBlocked'] = false;
        else if (r.kind === 'delete') Object.assign(st, { deletedBy: r.by, request: '', note: '' });
        else if (r.kind === 'accept') Object.assign(st, { deletedBy: '', request: '', note: '' });
        else if (r.kind === 'request' && st.deletedBy) Object.assign(st, { request: r.by, note: r.note });
    }
    st.view = relationView(st);
    return st;
}

/** 从"我"这边看是什么样：我做的排在对方做的前面（我拉黑了对方，就看不到对方有没有拉黑我）。 */
export function relationView(st) {
    if (st.iBlocked) return 'blocked';
    if (st.deletedBy === 'me') return 'deleted';
    if (st.theyBlocked) return 'blockedBy';
    if (st.deletedBy === 'them') return 'deletedBy';
    return 'normal';
}

/** 有失败提示的那一条保留在本地界面，永远不当作已送达。 */
function failedAt(lines, i) {
    const next = lines[i + 1];
    return next?.type === 'note' && ['rejected', 'notFriend'].includes(parseRelation(next.text)?.kind);
}

export function deliveredLines(lines) {
    return lines.filter((line, i) => line.type === 'msg'
        ? !failedAt(lines, i)
        : !['rejected', 'notFriend'].includes(parseRelation(line.text)?.kind));
}

/** 兼容没有 members 的旧群聊。新回复不能靠写错名字把私聊变成群聊。 */
export function participants(block, lines, userName) {
    const speakers = [...new Set(lines.filter((l) => l.type === 'msg' && !isMine(l, block, userName)).map((l) => l.sender))];
    const declared = block.members.filter((name) => name !== ME && name !== userName);
    const group = block.members.length > 0 || speakers.length > 1;
    return { group, speakers, members: group ? (declared.length ? declared : speakers) : [] };
}

// 群名会同时出现在标签和系统提示里。不接受分隔符、宏和控制符，避免破坏正文格式。
export function groupName(value) {
    const name = String(value ?? '').trim();
    if (!name || [...name].length > 24 || /[\u0000-\u001f\u007f<>"“”\[\]【】「」{}]/.test(name)) return '';
    return name;
}

export function renameNote(actor, name) {
    const title = groupName(name);
    if (!actor || !title || /[<>\[\]【】「」{}\r\n]/.test(actor)) return '';
    return `[系统：${actor}将群名改为「${title}」]`;
}

export function groupChanges(lines, members) {
    const names = [];
    for (const line of lines) {
        if (line.type !== 'note') continue;
        const hit = systemText(line.text)?.match(/^(.+?)将群名改为「([^「」]+)」$/);
        if (!hit || (hit[1] !== ME && !members.includes(hit[1]))) continue;
        const name = groupName(hit[2]);
        if (name) names.push(name);
    }
    return names;
}

// 只缓存每楼解析结果。按当前 chat 的顺序读取，所以删楼、编辑、切卡、切 swipe 都不用维护另一份存档。
const floorCache = new WeakMap();
const emptyFloor = { entries: [], cast: [] };

/** 通讯录与好友关系共用解析。带成员名单的群、别人手机上的联系人也能辅助认名，但不计入自己的好友关系。 */
export function floorSummary(message, userName) {
    const text = message?.mes;
    if (!text || typeof text !== 'string') return emptyFloor;
    const cached = floorCache.get(message);
    if (cached?.text === text && cached.userName === userName) return cached;
    const summary = { text, userName, ...emptyFloor };
    if (mayHaveBlocks(text)) {
        summary.entries = [];
        summary.cast = [];
        for (const block of findPhoneBlocks(text)) {
            if (block.screen || isFeedBlock(block) || !block.contact) continue;
            const { contact, app, index } = block;
            const declared = block.members.length > 0;
            const own = isUserOwner(block.owner, userName);
            const lines = own ? parseLines(block.body) : [];
            const { group, members, speakers } = participants(block, lines, userName);
            summary.cast.push({ contact, app, declared: declared || group, speakers });
            if (!own) continue;
            const events = group ? [] : lines.filter(l => l.type === 'note' && parseRelation(l.text));
            const entry = { contact, app, index, group, members, events };
            if (group && block.body.includes('将群名改为')) entry.renames = groupChanges(lines, members);
            summary.entries.push(entry);
        }
    }
    floorCache.set(message, summary);
    return summary;
}

function indexedFloor(message, userName) {
    return floorSummary(message, userName).entries;
}

/** 同一应用、同一个人的关系追溯至当前分支开头。指定楼层和块之后的事件不提前生效。 */
export function relationAt(chat, mesId, { contact, app, userName = '', blockIndex = Infinity, lookBack = Infinity }) {
    const lines = [];
    for (let i = Math.max(0, mesId - lookBack); i <= mesId; i++) {
        for (const entry of indexedFloor(chat?.[i], userName)) {
            if (i === mesId && entry.index > blockIndex) break;
            if (entry.app === app && entry.contact === contact) lines.push(...entry.events);
        }
    }
    return relationState(lines);
}

/** 朋友圈跟微信好友关系走，QQ 空间跟 QQ 走。公开平台之间不互相套用黑名单。 */
export function feedExclusions(chat, mesId, block, userName) {
    const platform = /朋友圈|moments/i.test(block.app) ? '微信' : /qq\s*空间|qzone|^空间$|^说说$/i.test(block.app) ? 'QQ' : block.app;
    const events = new Map();
    for (let i = 0; i <= mesId; i++) {
        for (const item of indexedFloor(chat[i], userName)) {
            if (i === mesId && item.index > block.index) break;
            if (!item.events.length || item.app !== platform) continue;
            if (!events.has(item.contact)) events.set(item.contact, []);
            events.get(item.contact).push(...item.events);
        }
    }
    const excluded = new Set();
    for (const [name, lines] of events) if (relationState(lines).view !== 'normal') excluded.add(name);
    return excluded;
}

const RELATION_ACTS = [
    [/^[[【]\s*(?:解除拉黑|取消拉黑|移出黑名单)\s*[\]】]$/, 'unblock'],
    [/^[[【]\s*(?:拉黑|加入黑名单)\s*[\]】]$/, 'block'],
    [/^[[【]\s*(?:删除好友|删好友|删除对方)\s*[\]】]$/, 'delete'],
    [/^[[【]\s*(?:不通过|不同意|拒绝|沉默|无|不回)\s*[\]】]$/, 'silent'],
    [/^[[【]\s*(?:通过好友申请|通过申请|通过验证|通过|同意)\s*[\]】]$/, 'accept'],
];
// 冒号可有可无，但写了就必须算作冒号，不能留给后面的验证消息
const REQUEST_ACT_RE = /^[[【]\s*(?:好友申请|朋友验证|加好友)\s*(?:[:：]\s*|(?![:：]))(?!\s)([^\]】]*?)\s*[\]】]$/;

/**
 * 回复里对方自己做的事：[拉黑] [解除拉黑] [删除好友] [通过好友申请] [好友申请：验证消息] [沉默]。
 * @returns {{kind: string, note: string} | null}
 */
export function parseRelationAct(text) {
    const s = String(text ?? '').trim();
    for (const [re, kind] of RELATION_ACTS) if (re.test(s)) return { kind, note: '' };
    const m = s.match(REQUEST_ACT_RE);
    return m ? { kind: 'request', note: m[1].trim() } : null;
}

/**
 * "我"发出去、对方收不到的消息：每条后面跟一行系统提示（被拉黑是拒收，被删除是还不是好友）。
 * 关系正常时原样返回。返回的都是能直接写进正文的一行行字。
 */
export function markUndelivered(lines, state) {
    const mark = state?.view === 'blockedBy' ? RELATION_MARKS.rejected : (state?.view === 'deletedBy' ? RELATION_MARKS.notFriend : '');
    return lines.flatMap((l) => (mark ? [formatLine(l), mark] : [formatLine(l)]));
}

/**
 * 对方这次回复里做的事，放到现在的关系里看哪些算数、哪些消息真的能到"我"手机上。
 * @param {ReturnType<typeof relationState> | null} state 发请求时两人的关系；群聊给 null（群里没有拉黑删除）
 * @param {object[]} lines parseReply 出来的消息行
 * @param {{kind: string, note: string, at: number}[]} relations parseReply 出来的关系动作
 * @param {boolean} [allowCut] 对方能不能主动拉黑 / 删除"我"
 * @returns {{entries: (object|string)[], quiet: boolean}} entries：按顺序写进正文的消息行和系统提示；quiet：对方什么也没做，是正常结果
 */
export function settleRelationReply(state, lines, relations, allowCut = true) {
    const has = (kind) => relations.some((r) => r.kind === kind);
    if (!state) return { entries: lines, quiet: false };
    // 我发了好友申请在等对方：通过了才能说话。没写通过却直接发了消息的，也算通过了
    if (state.deletedBy && state.request === 'me' && !state.iBlocked && !state.theyBlocked) {
        if (has('accept') || (!has('silent') && lines.length)) return { entries: [RELATION_MARKS.theirAccept, ...lines], quiet: false };
        return { entries: [], quiet: true };
    }
    // 我把对方删了：对方的消息到不了，只能发好友申请
    if (state.view === 'deleted') {
        const ask = relations.filter((r) => r.kind === 'request').at(-1);
        return ask ? { entries: [requestMark('them', ask.note)], quiet: false } : { entries: [], quiet: true };
    }
    if (state.view !== 'normal') return { entries: [], quiet: true };
    const cut = allowCut ? relations.find((r) => r.kind === 'block' || r.kind === 'delete') : null;
    if (!cut) return { entries: lines, quiet: !lines.length && has('silent') };
    // 拉黑 / 删除之后就不会再发消息了
    return { entries: [...lines.slice(0, cut.at), cut.kind === 'block' ? RELATION_MARKS.theirBlock : RELATION_MARKS.theirDelete], quiet: false };
}

const RECALLED = /^\[已撤回(?:·尚未交给对方|·对方可能已读)?\]$/;

export function canRecall(line) {
    return line?.type === 'msg' && !RECALLED.test(line.text) && !['transfer', 'redpacket'].includes(line.card?.kind);
}

export function quotePrefix(line) {
    const clean = text => sanitizeText(text).replace(/[\[\]【】<>{}]/g, ' ').replace(/\s+/g, ' ').trim();
    const text = clean(stripImageUrls(line.text).replace(/^\[引用 [^\]]*\]\s*/, ''));
    const chars = Array.from(text);
    return `[引用 ${clean(line.sender)}：${chars.slice(0, 60).join('')}${chars.length > 60 ? '…' : ''}] `;
}

export function recallMine(text, index, lineIndex, user, expected, waiting) {
    const block = findPhoneBlocks(text)[index];
    if (!block || block.screen || isFeedBlock(block) || !isUserOwner(block.owner, user)) return null;
    const rows = block.body.split('\n');
    let i = 0;
    for (const [at, row] of rows.entries()) {
        const line = parseLine(row);
        if (!line || i++ !== lineIndex) continue;
        if (!isMine(line, block, user) || !canRecall(line) || formatLine(line) !== expected || failedAt(parseLines(block.body), lineIndex)) return null;
        rows[at] = formatLine({ ...line, text: waiting ? '[已撤回·尚未交给对方]' : '[已撤回·对方可能已读]' });
        return text.slice(0, block.bodyStart) + rows.join('\n') + text.slice(block.bodyEnd);
    }
    return null;
}

// 同一物理行只保留一个行号（引用、撤回、重试都按整条消息处理）。
function inlineMedia(line) {
    if (!line.card && !line.recalled && /[[【]/.test(line.text)) {
        const hits = findImages(line.text);
        if (hits.length) line.inline = hits;
    }
}

// 仅校验新消息，不改变旧楼里的卡片和图片。
export function supportsText(app, text) {
    if (!/[[【]/.test(text)) return true;
    const card = parseCard(text);
    return card ? allows(app, card.kind) : allows(app, 'image') || !findImages(text).length;
}

function withImage(line) {
    if (RECALLED.test(line.text)) line.recalled = true;
    const image = parseImage(line.text);
    if (image) line.image = image;
    else {
        const card = parseCard(line.text);
        if (card) line.card = card;
        else inlineMedia(line);
    }
    return line;
}

export function parseLine(line) {
    const s = String(line ?? '').trim();
    if (!s) return null;
    let m = s.match(TIMED_LINE_RE);
    if (m) {
        return withImage({ type: 'msg', time: `${pad2(m[1])}:${m[2]}`, sender: m[3].trim(), text: m[4].trim() });
    }
    m = s.match(PLAIN_LINE_RE);
    if (m) {
        return withImage({ type: 'msg', time: '', sender: m[1].trim(), text: m[2].trim() });
    }
    return { type: 'note', text: s };
}

export function parseLines(body) {
    return String(body ?? '').split(/\r?\n/).map(parseLine).filter(Boolean);
}

export function formatLine({ time, sender, text }) {
    return `${time ? `[${time}] ` : ''}${sender}：${text}`;
}

/** 把每个 <phone> 块换成占位符，返回剩下的正文。 */
export function replaceBlocks(text, replacer) {
    const src = String(text ?? '');
    let out = '';
    let last = 0;
    for (const block of findPhoneBlocks(src)) {
        out += src.slice(last, block.start) + replacer(block);
        last = block.end;
    }
    return out + src.slice(last);
}

/** 在第 blockIndex 个块的末尾追加若干行，返回新的正文；找不到块时返回 null。 */
export function appendLines(text, blockIndex, lines) {
    const src = String(text ?? '');
    const block = findPhoneBlocks(src)[blockIndex];
    if (!block || !lines.length) return block ? src : null;
    const body = block.body.replace(/\s+$/, '');
    return `${src.slice(0, block.bodyStart)}${body}\n${lines.join('\n')}\n${src.slice(block.bodyEnd)}`;
}

/**
 * 图片生成好之后，把地址补到那条 [图片：描述] 后面。
 * 先找第 blockIndex 个块，找不到再找别的块；都没有返回 null。
 */
export function setImageUrl(text, blockIndex, desc, url) {
    const src = String(text ?? '');
    const blocks = findPhoneBlocks(src);
    const order = [blocks[blockIndex], ...blocks.filter((b) => b.index !== blockIndex)].filter(Boolean);
    for (const block of order) {
        if (block.screen) {
            // 屏幕的配图：[Pic|描述]
            const body = setPicUrl(block.screen, block.body, desc, url, isLocalImageUrl);
            if (body !== null) return src.slice(0, block.bodyStart) + body + src.slice(block.bodyEnd);
            continue;
        }
        const rows = block.body.split('\n');
        const at = rows.findIndex((row) => {
            const line = parseLine(row);
            return line?.image && line.image.desc === desc && !isLocalImageUrl(line.image.url);
        });
        if (at < 0) continue;
        const line = parseLine(rows[at]);
        rows[at] = formatLine({ ...line, text: formatImage(desc, url, line.image.sticker) });
        return src.slice(0, block.bodyStart) + rows.join('\n') + src.slice(block.bodyEnd);
    }
    // 不是整条消息的图片（朋友圈的配图单独一行、没有发送者）：直接按记号找
    for (const block of order) {
        if (block.screen) continue;
        const hit = findImages(block.body).find((t) => t.desc === desc && !isLocalImageUrl(t.url));
        if (hit) return src.slice(0, block.bodyStart + hit.start) + formatImage(desc, url, hit.sticker) + src.slice(block.bodyStart + hit.end);
    }
    return null;
}

/** 模型回复里的识图结果：[识图：一只橘猫趴在键盘上] -> "一只橘猫趴在键盘上"；不是就返回空串。 */
export function parseSeen(text) {
    return String(text ?? '').trim().match(SEEN_RE)?.[1]?.trim() ?? '';
}

/** 给地址是 url 的那条图片消息换描述（user 发的图被模型看过之后用）。找不到返回 null。 */
export function setImageDesc(text, blockIndex, url, desc) {
    const src = String(text ?? '');
    const block = findPhoneBlocks(src)[blockIndex];
    if (!block) return null;
    const rows = block.body.split('\n');
    const at = rows.findIndex((row) => parseLine(row)?.image?.url === url);
    if (at < 0) {
        // 朋友圈的配图：单独一行，没有发送者
        const hit = findImages(block.body).find((t) => t.url === url);
        return hit ? src.slice(0, block.bodyStart + hit.start) + formatImage(desc, url, hit.sticker) + src.slice(block.bodyStart + hit.end) : null;
    }
    const line = parseLine(rows[at]);
    rows[at] = formatLine({ ...line, text: formatImage(desc, url, line.image.sticker) });
    return src.slice(0, block.bodyStart) + rows.join('\n') + src.slice(block.bodyEnd);
}

/**
 * 给第 blockIndex 个块里第 lineIndex 条消息（parseLines 的序号）的转账 / 红包记上处理结果。
 * 那条不是卡片、已经处理过、或者状态对不上这种卡片时返回 null。
 */
export function setCardState(text, blockIndex, lineIndex, state) {
    const src = String(text ?? '');
    const block = findPhoneBlocks(src)[blockIndex];
    if (!block) return null;
    const rows = block.body.split('\n');
    let seen = -1;
    for (let i = 0; i < rows.length; i++) {
        const line = parseLine(rows[i]);
        if (!line) continue;
        seen++;
        if (seen !== lineIndex) continue;
        if (!line.card || line.card.state || CARD_STATES[line.card.kind]?.[state] !== state) return null;
        rows[i] = formatLine({ ...line, text: formatCard({ ...line.card, state }) });
        return src.slice(0, block.bodyStart) + rows.join('\n') + src.slice(block.bodyEnd);
    }
    return null;
}

/**
 * 对方处理了"我"发的转账 / 红包：找这个块里我发的、最近一条还没处理的，记上结果。
 * 收款 / 退还先找转账，领取先找红包；找不到对应的就用另一种（模型常把"收红包"也写成收款）。
 * @param {'accept'|'return'|'open'} action
 * @param {(line: object) => boolean} mine 这条是不是"我"发的
 * @returns {string | null} 新的正文；没有可处理的返回 null
 */
export function settleMine(text, blockIndex, action, mine) {
    const block = findPhoneBlocks(text)[blockIndex];
    if (!block) return null;
    const lines = parseLines(block.body);
    const pending = (kind) => lines.findLastIndex((l, i) => l.card?.kind === kind && !l.card.state && mine(l) && !failedAt(lines, i));
    const stateOf = { transfer: action === 'return' ? '已退还' : '已收款', redpacket: '已领取' };
    const kinds = action === 'open' ? ['redpacket', 'transfer'] : ['transfer', 'redpacket'];
    for (const kind of kinds) {
        // 红包不能退
        if (kind === 'redpacket' && action === 'return') continue;
        const at = pending(kind);
        if (at >= 0) return setCardState(text, blockIndex, at, stateOf[kind]);
    }
    return null;
}

/**
 * 编辑后块的序号可能变了：优先按原序号找，对不上就按 app + contact 找。
 */
export function locateBlock(text, blockIndex, ref) {
    const blocks = findPhoneBlocks(text);
    const same = (b) => b && b.contact === ref.contact && b.app === ref.app && (ref.owner === undefined || b.owner === ref.owner)
        && (ref.screen === undefined || b.screen === ref.screen)
        && (!ref.members || JSON.stringify(b.members) === JSON.stringify(ref.members));
    if (same(blocks[blockIndex])) return blocks[blockIndex];
    return blocks.find(same) ?? null;
}

export function addMinutes(time, delta) {
    const m = String(time ?? '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return '';
    const total = (((Number(m[1]) * 60 + Number(m[2]) + delta) % 1440) + 1440) % 1440;
    return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

export function lastTime(lines) {
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].type === 'msg' && lines[i].time) return lines[i].time;
    }
    return '';
}

/** 去掉会破坏标签结构的内容，压成单行。 */
export function sanitizeText(text) {
    return String(text ?? '')
        .replace(/<\/?phone\b[^>]*>?/gi, '')
        .replace(/[\r\n]+/g, ' ')
        .trim();
}

/**
 * 点「发给TA」「语音」这类直接发的按钮时：输入框里已经打好的字，像是剧情正文（旁白、带引号的对白、动作），还是一句要发出去的短信。
 * 有引号、星号，写着"拿起手机"之类的动作，或者比较长的，算正文；短短的几句算短信。猜错了弹窗里可以一键对调。
 */
export function looksLikeNarration(text) {
    const s = String(text ?? '').trim();
    if (!s) return false;
    if (/[“”"「」『』*＊]/.test(s)) return true;
    if (/(拿起|拿出|掏出|摸出|打开|解锁|点开|划开)了?手机/.test(s)) return true;
    return [...s.replace(/\s/g, '')].length > 50;
}

/** user 在输入框里打的字 -> 要写进正文的"我"行。换行拆成多条。 */
export function buildMyLines(input, threadLines) {
    const base = lastTime(threadLines);
    const time = base ? addMinutes(base, 1) : '';
    return String(input ?? '')
        .split(/\r?\n/)
        .map(sanitizeText)
        .filter(Boolean)
        .map((text) => ({ type: 'msg', time, sender: ME, text }));
}

export function stripWrappers(raw, partial = false) {
    let s = String(raw ?? '');
    s = s.replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    s = s.replace(/^[\s\S]*<\/(think|thinking|reasoning)\s*>/i, '');
    // partial：流式途中的半截输出。开头的思考块还没写到闭合标签，到这里为止全是思考，当作还没有正文，
    // 免得把思考一行行当成对方的消息显示。写完以后的整理不走这一步：模型到最后也没写闭合标签的话，照旧按正文处理。
    if (partial) s = s.replace(/^\s*<(?:think|thinking|reasoning)\b[\s\S]*/i, '');
    const inner = findPhoneBlocks(s).filter((b) => !b.screen);
    if (inner.length) s = inner.map((b) => b.body).join('\n');
    s = s.replace(/<\/?phone\b[^>]*>?/gi, '');
    // 围栏那一行连同它前后的空行一起去掉。第二支把「后面没有围栏」的一串空行整段原样放回，免得从每个空行开头都把这一串重新扫一遍
    s = s.replace(/^\s*```[\w-]*\s*$|^(\s+)/gm, '$1');
    return s;
}

/** 回复里对方给自己起 / 改网名：[网名：xxx]、[改网名：xxx]。冒号后面得有东西：只有空白也算（网名是空串），紧跟右括号的不算 */
const NICK_ACT_RE = /^[[【]\s*改?网名\s*[:：](?![\]】])\s*(?!\s)([^\]】]*?)\s*[\]】]$/;

/**
 * 把独立 API 的输出整理成对方的消息行。
 * - 模型代写的"我"行直接丢掉
 * - 没带名字的行算作 contact 说的
 * - 没带时间、而线程本身有时间的，接着线程最后一条往后排
 * - [收款] [退还] [领取] 这种处理指令不算消息，收进 actions
 * - [识图：……] 是模型看了 user 发的图之后写的描述，也不算消息，按顺序收进 seen
 */
export function parseReply(raw, { app = '', contact, meNames = [ME], threadLines = [], maxLines = 8, partial = false, allowedSenders = null, aliases = null, allowRename = false } = {}) {
    const me = new Set(meNames.filter(Boolean));
    const rows = stripWrappers(raw, partial).split(/\r?\n/);
    // 流式时最后一行可能还没写完，单独标出来给界面用
    const tailOpen = partial && rows.length > 0 && !/\n[^\S\n]*$/.test(String(raw ?? ''));
    const base = lastTime(threadLines);
    const out = [];
    const actions = [];
    const seen = [];
    const relations = [];
    let dropped = 0;
    let clock = base;
    // 没写名字的行算谁的：回复里上一个写了名字的人，还没有就算 contact
    let speaker = contact || '对方';
    let rename = null;
    let nick = '';
    const allowed = allowedSenders && new Set(allowedSenders);
    let ignoring = false;
    rows.forEach((row, i) => {
        let parsed = parseLine(row);
        if (parsed?.type === 'msg' && /[[【](?:表情包|表情|图片|照片|sticker|image)\s*$/i.test(parsed.sender)) {
            parsed = { type: 'note', text: row.trim() };
        }
        if (!parsed) return;
        let line;
        if (parsed.type === 'msg') {
            // 模型把发送者写成了这个人的网名、备注：换回本名
            if (me.has(parsed.sender)) { ignoring = true; dropped++; return; }
            if (aliases?.has(parsed.sender)) parsed.sender = aliases.get(parsed.sender);
            ignoring = me.has(parsed.sender) || (allowed && !allowed.has(parsed.sender));
            if (ignoring) {
                dropped++;
                return;
            }
            speaker = parsed.sender;
            line = { type: 'msg', time: parsed.time, sender: parsed.sender, text: sanitizeText(parsed.text) };
        } else {
            if (ignoring && allowed) return;
            // 流式途中还没写到冒号的半行，比如 "[22:59] 斯长"，先不显示
            if (partial && tailOpen && i === rows.length - 1 && /^[[【]/.test(parsed.text)) return;
            line = { type: 'msg', time: '', sender: speaker, text: sanitizeText(parsed.text) };
        }
        if (!line.text) return;
        // 必须由有署名的本群成员明确发起。流式预览、引用、私聊均不执行。
        if (partial && tailOpen && i === rows.length - 1 && /^[[【]\s*改(?:群名?)?$/.test(line.text)) return;
        if (/^[[【]\s*改群名\s*[:：]/.test(line.text)) {
            const match = line.text.match(/^[[【]\s*改群名\s*[:：]([^\]】]+)[\]】]$/);
            const name = match && groupName(match[1]);
            if (allowRename && !partial && !rename && parsed.type === 'msg' && allowed?.has(line.sender)
                && out.length < maxLines && name && renameNote(line.sender, name)) {
                rename = { actor: line.sender, name, at: out.length };
            }
            return;
        }
        // 对方只可撤回自己本次输出中的上一句，不能操作旧记录、别人或款项。
        if (line.text === '[撤回]') {
            const previous = out.at(-1);
            if (previous?.sender === line.sender && canRecall(previous) && out.length <= maxLines) {
                out[out.length - 1] = { type: 'msg', sender: line.sender, time: previous.time, text: '[已撤回]', recalled: true };
            }
            return;
        }
        const action = parseAction(line.text);
        if (action) {
            if (allows(app, 'transfer')) actions.push(action);
            return;
        }
        const look = parseSeen(line.text);
        if (look) {
            seen.push(look);
            return;
        }
        // 对方给自己起网名、改网名：[网名：xxx]，不算消息，留最后一个
        const named = line.text.match(NICK_ACT_RE);
        if (named) {
            nick = named[1].trim();
            return;
        }
        // 对方拉黑、删除、发好友申请、通过申请：记下是在第几条消息后面做的
        const act = parseRelationAct(line.text);
        if (act) {
            relations.push({ ...act, at: out.length });
            return;
        }
        // 系统提示不是谁发的消息，模型学着写的不要
        if (systemText(line.text) !== null) return;
        // 模型发的图片消息只留描述，地址等真的生成出来再补
        if (!allows(app, 'image') && !allows(app, 'sticker')) {
            for (const hit of findImages(line.text).reverse()) {
                line.text = line.text.slice(0, hit.start) + line.text.slice(hit.end);
            }
            if (!(line.text = line.text.trim())) return;
        }
        line.text = stripImageUrls(line.text);
        const image = parseImage(line.text);
        if (image) {
            line.text = formatImage(image.desc, '', image.sticker);
            line.image = parseImage(line.text);
        } else {
            // 对方发的转账 / 红包收没收由 user 决定，模型自己写的"已收款"不算
            const card = parseCard(line.text);
            if (card) {
                if (!allows(app, card.kind)) return;
                line.text = formatCard({ ...card, state: '' });
                line.card = parseCard(line.text);
            } else inlineMedia(line);
        }
        if (base) {
            if (!line.time) line.time = addMinutes(clock, clock === base ? 1 : 0);
            clock = line.time;
        } else {
            line.time = '';
        }
        line.open = tailOpen && i === rows.length - 1;
        out.push(line);
    });
    return { lines: out.slice(0, maxLines), dropped, actions, seen, relations, nick, rename };
}

export function isUserOwner(owner, userName) {
    const o = String(owner ?? '').trim();
    if (!o) return false;
    return o.toLowerCase() === 'user' || o === '{{user}}' || (!!userName && o === userName);
}

/** 这一行是不是"手机主人"自己发的（显示在右边）。 */
export function isMine(line, block, userName) {
    if (line.type !== 'msg') return false;
    if (line.sender === ME) return true;
    if (isUserOwner(block.owner, userName)) return !!userName && line.sender === userName;
    return !!block.owner && line.sender === block.owner;
}

/** 标签属性里放不得引号、尖括号和换行。 */
function attrValue(value) {
    return String(value ?? '').replace(/["<>\r\n]/g, '').trim();
}

/** 剧情里的时间写成 HH:MM；写得不像时间就当没写。 */
export function normalizeTime(text) {
    const m = String(text ?? '').trim().replace('：', ':').match(/^(\d{1,2}):(\d{2})$/);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return '';
    return `${pad2(Number(m[1]))}:${m[2]}`;
}

/**
 * user 主动发起一段手机对话：拼出一整个 <phone> 块。
 * @param {object} thread
 * @param {string} thread.contact 发给谁（人名或群名）
 * @param {string} [thread.app]
 * @param {string[]} [thread.members] 群聊的成员名单，不含 user
 * @param {{time: string, sender: string, text: string}[]} thread.lines
 */
export function buildPhoneBlock({ app, contact, members = [], lines }) {
    const attrs = [`app="${attrValue(appName(app)) || '微信'}"`, 'owner="user"', `contact="${attrValue(contact)}"`];
    const list = members.map(attrValue).filter(Boolean);
    if (list.length) attrs.push(`members="${list.join('、')}"`);
    // lines 里可以直接放写好的一行字（系统提示）
    return `<phone ${attrs.join(' ')}>\n${lines.map((l) => (typeof l === 'string' ? l : formatLine(l))).join('\n')}\n</phone>`;
}

const CONTACT_ATTR_RE = /(\bcontact\s*=\s*)(?:"[^"]*"|'[^']*'|“[^”]*”|[^\s"'>]+)/i;
const LINE_HEAD_RE = /^\s*(?:[[【][^\]】]*[\]】])?\s*/;

/**
 * 主 AI 把网名、备注写进了单聊标签的 contact（连同那个人发言前面的名字）：换回本名。
 * 认人、拉黑、接着聊、长相都靠本名，写成别的就成了"另一个人"。群聊、朋友圈、屏幕不动。
 * @param {(name: string) => string} real 这个名字的本名；不认识就原样返回
 * @returns {string} 新的正文；没有要改的就是原来那一份
 */
export function canonContacts(text, real, userName = '') {
    const src = String(text ?? '');
    if (!mayHaveBlocks(src)) return src;
    let out = '';
    let last = 0;
    for (const block of findPhoneBlocks(src)) {
        if (block.screen || isFeedBlock(block) || !block.contact || block.members.length || block.attrs.account) continue;
        const alias = block.contact;
        const name = attrValue(real(alias));
        if (!name || name === alias) continue;
        if (participants(block, parseLines(block.body), userName).group) continue;
        const open = src.slice(block.start, block.bodyStart).replace(CONTACT_ATTR_RE, (m, head) => `${head}"${name}"`);
        const body = block.body.split('\n').map((line) => {
            const parsed = parseLine(line);
            if (parsed?.type !== 'msg' || parsed.sender !== alias) return line;
            const head = line.match(LINE_HEAD_RE)[0].length;
            return line.startsWith(alias, head) ? line.slice(0, head) + name + line.slice(head + alias.length) : line;
        }).join('\n');
        out += src.slice(last, block.start) + open + body;
        last = block.bodyEnd;
    }
    return last ? out + src.slice(last) : src;
}

/**
 * 这段聊天里 user 的手机上出现过的联系人和群，最近聊过的排前面。
 * @param {Array<string|{mes:string}>} texts 各楼正文或酒馆消息（后者可复用索引）
 */
export function knownContacts(texts, userName, limit = 8) {
    const seen = new Map();
    for (let i = texts.length - 1; i >= 0 && seen.size < limit; i--) {
        const item = texts[i];
        const entries = indexedFloor(typeof item === 'string' ? { mes: item } : item, userName);
        for (let j = entries.length - 1; j >= 0 && seen.size < limit; j--) {
            const { app, contact, members } = entries[j];
            const key = JSON.stringify([app, contact]);
            if (!seen.has(key)) seen.set(key, { contact, app, members: [...members] });
        }
    }
    return [...seen.values()];
}

/** 这几楼的手机里最后出现的时间；一个都没有就是空串。 */
export function recentPhoneTime(texts) {
    for (let i = texts.length - 1; i >= 0; i--) {
        const blocks = findPhoneBlocks(texts[i]);
        for (let j = blocks.length - 1; j >= 0; j--) {
            if (blocks[j].screen) continue;
            const time = lastTime(parseLines(blocks[j].body));
            if (time) return time;
        }
    }
    return '';
}

const KIND_NAMES = { text: 'text', 文字: 'text', 消息: 'text', image: 'image', 图片: 'image', 照片: 'image', sticker: 'sticker', 表情包: 'sticker', 表情: 'sticker', ...CARD_KINDS, ...Object.fromEntries(Object.keys(CARD_LABELS).map((k) => [k, k])) };
const MONEY_KINDS = new Set(['transfer', 'redpacket']);

/** "语音"、"voice"、"红包"…… -> 消息种类；"文字" 和 "text" 是普通消息，"图片"是 image，"表情包"是 sticker；不认识返回空串。 */
export function messageKind(name) {
    return KIND_NAMES[String(name ?? '').trim().toLowerCase()] ?? '';
}

/**
 * 用两个格子里填的内容拼一条卡片消息（语音只有第一格）。填得不对返回空串：金额不是正数，或者第一格空着。
 * @param {string} kind transfer / redpacket / music / link / location / voice
 */
export function composeCard(kind, first, second = '') {
    if (!CARD_LABELS[kind]) return '';
    const a = String(first ?? '').trim();
    const b = String(second ?? '').trim();
    if (MONEY_KINDS.has(kind)) {
        const amount = parseAmount(a);
        return amount ? formatCard({ kind, amount, title: '', note: b, state: '' }) : '';
    }
    return a ? formatCard({ kind, amount: '', title: a, note: kind === 'voice' ? '' : b, state: '' }) : '';
}

/**
 * 把一句话当成某种卡片的内容来读：字段用 ｜ 隔开，和写在方括号里一样（"88｜晚安"、"晴天 - 周杰伦"）。
 * @returns {{first: string, second: string, ready: boolean}} 两个格子里该填什么；ready 表示已经能直接发了
 */
export function cardFields(kind, text) {
    const raw = String(text ?? '').replace(/[[\]【】\r\n]+/g, ' ').trim();
    if (!raw || !CARD_LABELS[kind]) return { first: '', second: '', ready: false };
    const card = parseCard(`[${CARD_LABELS[kind]}：${raw}]`);
    if (!card) return { first: '', second: '', ready: false };
    if (MONEY_KINDS.has(kind)) {
        // 没写金额的话，整句当成备注 / 祝福语，金额留给 user 填
        return card.amount ? { first: card.amount, second: card.note, ready: true } : { first: '', second: [card.title, card.note].filter(Boolean).join(' '), ready: false };
    }
    return { first: card.title, second: card.note, ready: true };
}

// 重 Roll 只替换本轮对方的消息；系统变更、款项和撤回记录不回滚。
export function rerollStart(block, lines, userName) {
    let i = lines.length;
    while (i) {
        const line = lines[i - 1];
        if (line.type !== 'msg' || isMine(line, block, userName) || line.recalled
            || ['redpacket', 'transfer'].includes(line.card?.kind)) break;
        i--;
    }
    // 主 AI 直接写的开场没有用户回合，只换最后一条。
    return i === 0 && lines.length ? lines.length - 1 : i;
}

export function rerollPlan(text, index, userName) {
    const block = findPhoneBlocks(text)[index];
    if (!block || block.screen || isFeedBlock(block) || !isUserOwner(block.owner, userName)) return null;
    const lines = parseLines(block.body);
    const start = rerollStart(block, lines, userName);
    if (start >= lines.length) return null;
    const rows = block.body.split('\n');
    let keep = start;
    const cut = rows.findIndex(row => row.trim() && keep-- === 0);
    return { body: block.body, keep: rows.slice(0, cut).join('\n'), count: lines.length - start };
}

export function withoutReply(text, index, plan) {
    const block = findPhoneBlocks(text)[index];
    if (!block || block.body !== plan.body) return null;
    return text.slice(0, block.bodyStart) + plan.keep + '\n' + text.slice(block.bodyEnd);
}

export function isModelError(text) {
    return /^(?:I encountered an error doing what you asked\.\s*Could you try again\?|I['’]m having a hard time fulfilling your request\.\s*Can I help you with something else instead\?)$/i.test(String(text).trim());
}
