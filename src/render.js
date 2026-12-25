// 把楼层正文里的 <phone> 画成面板。mes 原文不动，只换这一楼 .mes_text 里的 DOM。

import { allows, menuItems, platform } from './platforms.js';
import { matchDrafts, panelKey } from './runtime.js';
import { groupAt } from './threads.js';
import { parseFeed } from './feed.js';
import { lookScope, phoneBook } from './looks.js';
import { displayName } from './names.js';
import { avatarDetails, phoneSender } from './avatars.js';
import { rerollStart, canRecall, groupChanges, formatLine, quotePrefix, DEFAULT_GREETING, ME, findPhoneBlocks, formatCard, formatImage, isFeedBlock, isLocalImageUrl, isMine, isUserOwner, mayHaveBlocks, parseAmount, parseLines, parseRelation, relationAt, replaceBlocks, splitMentions, systemText } from './parser.js';
import { parseScreen } from './screens.js';
import { renderScreen } from './screenview.js';
import { getContext, getSettings } from './settings.js';
import { findSticker, recentStickers } from './stickers.js';

const slotText = (i) => `STPHONESLOT${i}Z`;
const SLOT_RE = /STPHONESLOT(\d+)Z/;
const TIME_GAP_MIN = 5;

/** 每条消息对象上挂的临时状态（草稿、等待中、报错），不进存档。 */
const floorStates = new WeakMap();

export function blockState(message, blockIndex, block) {
    let floor = floorStates.get(message);
    if (!floor) floorStates.set(message, (floor = new Map()));
    let st = floor.get(blockIndex);
    if (!st) floor.set(blockIndex, (st = { draft: '', pending: null, waiting: null, preview: [], error: '', images: new Map(), voices: new Map(), target: null, feedPost: -1 }));
    if (block || !st.key) {
        block ??= findPhoneBlocks(message.mes)[blockIndex];
        st.key = panelKey(block, message.swipe_id, getContext().name1);
        st.body = block?.body;
    }
    return st;
}

function discard(st, cancelWait) {
    st.pending?.abort();
    st.pending = null;
    for (const task of st.images.values()) task.controller?.abort();
    cancelWait?.(st);
    clearTimeout(st.waiting?.timer);
    st.waiting = null;
}

export function reconcileFloor(message, cancelWait) {
    const floor = floorStates.get(message);
    if (!floor) return;
    const blocks = findPhoneBlocks(message.mes);
    const matches = matchDrafts(floor, blocks, message.swipe_id, getContext().name1);
    const kept = new Map();
    floorStates.set(message, kept);
    for (const [index, { st, unchanged }] of matches) {
        if (unchanged) kept.set(index, st);
        else if (st.draft && !isFeedBlock(blocks[index]) && !blocks[index].screen) {
            blockState(message, index, blocks[index]).draft = st.draft;
        }
    }
    for (const [index, st] of floor) if (kept.get(index) !== st) discard(st, cancelWait);
}

/** 这一楼换了内容（滑到别的 swipe、重 roll）：停掉还在等的回复，丢掉草稿和报错。 */
export function resetFloorState(message, cancelWait) {
    const floor = floorStates.get(message);
    if (!floor) return;
    for (const st of floor.values()) discard(st, cancelWait);
    floorStates.delete(message);
}

let handlers = { onAvatar() {}, onSend() {}, onTyping() {}, onReplyNow() {}, onRelation() {}, onContact() {}, onRetry() {}, onReroll() {}, onStop() {}, onImage() {}, onZoom() {}, onCard() {}, async onSendPhoto() {}, onLike() {}, onComment() {} };
let highlightCode = null;

export function setHandlers(h) {
    handlers = { ...handlers, ...h };
}

export function setCodeHighlighter(fn) {
    highlightCode = fn;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function minutesOf(time) {
    const m = String(time).match(/^(\d{2}):(\d{2})$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function mesElement(mesId) {
    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
}

function isLatestFloor(mesId) {
    return mesId === getContext().chat.length - 1;
}

// 同一个表情包可以出现多次，每个位置各复用一个已有的节点。
function imagePool(body, selector) {
    const pool = new Map();
    for (const img of body.querySelectorAll(selector)) {
        const key = img.getAttribute('src');
        if (!pool.has(key)) pool.set(key, []);
        pool.get(key).push(img);
    }
    return pool;
}

/**
 * 图片消息的气泡。有本地地址就显示图；没有就显示描述卡片，
 * 开了生图时点一下卡片可以（重新）生成。
 */
function imageBubble(line, images) {
    const { st, pool, canGenerate } = images;
    const slot = images.slot ?? 0;
    images.slot = slot + 1;
    const { desc, sticker } = line.image;
    const url = line.image.url || (sticker && findSticker(getSettings().stickerBook, desc));
    // 表情包也是一张图：小一点，没有气泡底色
    const box = el('div', `stphone-bubble stphone-photo${sticker ? ' stphone-sticker' : ''}`);
    const card = () => {
        const state = st?.images.get(slot);
        box.classList.add('stphone-photo--empty');
        box.replaceChildren(el('div', 'stphone-photo-desc', `${sticker ? '😀' : '🖼'} ${desc}`));
        let status = '';
        if (state?.pending) status = sticker ? '表情包生成中…' : '图片生成中…';
        else if (state?.error) status = `生成失败：${state.error}${canGenerate ? '（点这里重试）' : ''}`;
        else if (canGenerate) status = sticker ? '点这里生成表情包' : '点这里生成图片';
        if (status) box.append(el('div', 'stphone-photo-status', status));
        if (state?.pending) box.classList.add('stphone-photo--pending');
        else if (canGenerate) {
            box.dataset.imgDesc = desc;
            box.dataset.imgSlot = String(slot);
        }
    };
    if (!isLocalImageUrl(url)) {
        card();
        return box;
    }
    let img = pool?.get(url)?.pop();
    if (!img) {
        img = el('img', 'stphone-loading');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = url;
    }
    img.alt = desc;
    img.title = desc;
    // 图片文件没了（或者地址是 AI 自己编的）就退回描述卡片
    img.onerror = card;
    img.onload = () => {
        img.classList.remove('stphone-loading');
        // 聊天里图片加载出来要跟着滚到底；朋友圈和屏幕是从上往下看的，不动
        const body = box.closest('.stphone:not(.stphone--feed):not(.stphone--screen) .stphone-body');
        if (body && body.scrollHeight - body.scrollTop - body.clientHeight < img.clientHeight + 80) scrollToEnd(body);
    };
    box.append(img);
    return box;
}

const CARD_ICONS = { transfer: '¥', redpacket: '🧧', music: '♪', link: '🔗', location: '📍' };
const CARD_FOOTS = { music: '音乐', link: '链接', location: '位置' };
const VOICE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none"/><path d="M10 8.2a5.4 5.4 0 0 1 0 7.6"/><path d="M13.6 5a10 10 0 0 1 0 14"/></svg>';

/**
 * 语音条：只显示时长，说了什么要点「转文字」才看得到。
 * @param {object} o
 * @param {boolean} o.open 文字现在是不是展开的
 * @param {number|null} o.index 这条消息在线程里的行号；还在流式预览里的没有行号，不能点
 */
function voiceBubble(line, { open, index }) {
    const { title, seconds } = line.card;
    const wrap = el('div', 'stphone-voice-wrap');
    const bar = el('div', 'stphone-bubble stphone-voice');
    bar.style.setProperty('--stphone-voice-len', String(seconds));
    const wave = el('span', 'stphone-voice-wave');
    wave.innerHTML = VOICE_ICON;
    bar.append(wave, el('span', 'stphone-voice-sec', `${seconds}″`));
    const text = el('div', 'stphone-voice-text', title);
    text.hidden = !open;
    wrap.append(bar, text);
    if (index !== null) {
        const toggle = el('button', 'stphone-voice-toggle', open ? '收起' : '转文字');
        toggle.type = 'button';
        toggle.dataset.voiceLine = String(index);
        bar.dataset.voiceLine = String(index);
        bar.title = '点一下转文字';
        wrap.append(toggle);
    }
    return wrap;
}

/**
 * 转账 / 红包 / 音乐 / 链接的卡片气泡。
 * 对方发来、还没处理的转账和红包，在能回复的面板里可以点：转账有「收款」「退还」，红包点一下拆开。
 * @param {object} line
 * @param {{mine: boolean, app: string, index: number, actionable: boolean}} opts index 是这条在 parseLines 里的序号
 */
function cardBubble(line, { mine, app, index, actionable }) {
    const { kind, amount, title, note, state } = line.card;
    const box = el('div', `stphone-bubble stphone-card stphone-card--${kind}`);
    if (state) box.classList.add('stphone-card--done');
    const wechat = /微信|wechat/i.test(app);
    let head = title;
    let sub = note;
    let foot = CARD_FOOTS[kind] ?? '';
    const canAct = actionable && !mine && !state;
    if (kind === 'transfer') {
        head = amount ? `¥${amount}` : title;
        sub = note || (mine ? '你发起了一笔转账' : '转账给你');
        const status = state ? (mine && state === '已收款' ? '已被接收' : mine ? '已被退还' : state) : (mine ? '待对方收款' : '待收款');
        foot = `${wechat ? '微信转账' : platform(app).id === 'alipay' ? '支付宝转账' : '转账'} · ${status}`;
    } else if (kind === 'redpacket') {
        head = note || DEFAULT_GREETING;
        // 对方的红包拆开前不知道多少钱
        if (state) sub = `${mine ? '已被领取' : '已领取'}${amount ? ` · ¥${amount}` : ''}`;
        else if (mine) sub = amount ? `¥${amount} · 待领取` : '待领取';
        else sub = canAct ? '点一下拆开' : '未领取';
        foot = wechat ? '微信红包' : '红包';
    }
    const main = el('div', 'stphone-card-main');
    const text = el('div', 'stphone-card-text');
    text.append(el('div', 'stphone-card-title', head));
    if (sub) text.append(el('div', 'stphone-card-sub', sub));
    main.append(el('div', 'stphone-card-icon', CARD_ICONS[kind]), text);
    box.append(main);
    if (canAct && kind === 'transfer') {
        const actions = el('div', 'stphone-card-actions');
        for (const [act, label] of [['accept', '收款'], ['return', '退还']]) {
            const btn = el('button', `stphone-card-btn stphone-card-btn--${act}`, label);
            btn.type = 'button';
            btn.dataset.cardAct = act;
            btn.dataset.cardLine = String(index);
            actions.append(btn);
        }
        box.append(actions);
    } else if (canAct && kind === 'redpacket') {
        box.dataset.cardAct = 'open';
        box.dataset.cardLine = String(index);
    }
    // 定位：下面垫一小块示意地图
    if (kind === 'location') box.append(el('div', 'stphone-card-map'));
    box.append(el('div', 'stphone-card-foot', foot));
    return box;
}

/** 这个面板里除了 user 以外的人：成员名单在前，再加上说过话但不在名单里的。 */
export function roster(block, lines, userName) {
    const names = new Set(block.members.filter((name) => name !== ME && name !== userName));
    for (const line of lines) {
        if (line.type === 'msg' && !isMine(line, block, userName)) names.add(line.sender);
    }
    return [...names];
}

/** 是不是群聊：标签里给了成员名单，或者已经有两个以上的人说过话。 */
export function isGroup(block, lines, userName) {
    return block.members.length > 0 || roster(block, lines, userName).length > 1;
}

// 只记录真正显示过的名字和头像，改备注、换头像时不碰无关面板。
const panelNames = new WeakMap();

function avatarBook() {
    return { ...phoneBook(), scope: lookScope(), customAvatars: getSettings().customAvatars };
}

function sameFaces(entries, faceFor) {
    for (const [name, old] of entries) {
        const next = faceFor(name);
        if (next.url !== old.url || next.key !== old.key || next.fallback !== old.fallback) return false;
    }
    return true;
}

function panelPeople(block, ctx, root, group = false) {
    const options = { ...avatarBook(), own: isUserOwner(block.owner, ctx.name1) };
    const seen = new Map();
    const faces = new Map();
    const { owner, contact, members } = block;
    const panel = { seen, faces, own: options.own, owner, contact, members, group, userName: ctx.name1 };
    panelNames.set(root, panel);
    const show = (name) => {
        if (!seen.has(name)) seen.set(name, shownName(name, options));
        return seen.get(name);
    };
    return { show, faceFor: avatarDetails(ctx, options, panel, handlers.persona?.(), faces) };
}

function shownName(name, options) {
    if (!options.book.length && !options.myNick) return name;
    return displayName(name, options) || name;
}

export function repaintContacts(changed) {
    const ctx = getContext();
    const book = avatarBook();
    const views = [{ ...book, own: false }, { ...book, own: true }];
    for (const root of document.querySelectorAll('#chat .mes[mesid] .stphone[data-block]')) {
        const previous = panelNames.get(root);
        if (!previous) continue;
        const message = ctx.chat[Number(root.closest('.mes').getAttribute('mesid'))];
        if (!message) continue;
        const options = views[Number(previous.own)];
        const index = Number(root.dataset.block);
        const renamed = changed.has(message) && previous.contact !== findPhoneBlocks(message.mes)[index]?.contact;
        const faceFor = avatarDetails(ctx, book, previous, handlers.persona?.());
        if (renamed || previous.userName !== ctx.name1 || [...previous.seen].some(([name, value]) => shownName(name, options) !== value)
            || !sameFaces(previous.faces, faceFor)) {
            refreshPanel(message, index);
        }
    }
}

/** 普通文字气泡；消息里的 @某人 单独包一层，点到 user 的再加一个类。 */
function textBubble(text, names, userName, show = (name) => name) {
    const bubble = el('div', 'stphone-bubble');
    const parts = splitMentions(text, names, [ME, userName].filter(Boolean));
    if (parts.length === 1 && !parts[0].at) {
        bubble.textContent = text;
        return bubble;
    }
    for (const part of parts) {
        if (!part.at) bubble.append(part.text);
        else bubble.append(el('span', `stphone-at${part.me ? ' stphone-at--me' : ''}`, `@${show(part.text.slice(1))}`));
    }
    return bubble;
}

/**
 * 拉黑 / 删除 / 好友申请的系统提示，在手机上显示成什么字。返回 null 的不显示：
 * 对方拉黑、删除了"我"，手机上是没有提示的，要等自己发消息被拒收才知道。
 */
function relationText(rel, contact) {
    const who = contact || '对方';
    const said = rel.note ? `："${rel.note}"` : '';
    if (rel.kind === 'rejected') return '消息已发出，但被对方拒收了。';
    if (rel.kind === 'notFriend') return `${who}开启了朋友验证，你还不是他（她）朋友。请先发送朋友验证请求，对方验证通过后，才能聊天。`;
    if (rel.by === 'them') {
        if (rel.kind === 'request') return `${who}请求添加你为朋友${said}`;
        if (rel.kind === 'accept') return `${who}通过了你的朋友验证请求，现在可以开始聊天了。`;
        return null;
    }
    if (rel.kind === 'block') return '你已将对方加入黑名单，对方发来的消息将被拒收。';
    if (rel.kind === 'unblock') return '你已将对方移出黑名单。';
    if (rel.kind === 'delete') return `你已删除${who}。`;
    if (rel.kind === 'request') return `你发送了朋友验证${said}，等待对方通过。`;
    return `你已添加了${who}，现在可以开始聊天了。`;
}

/** 这条消息画出来是不是居中的一行小字（撤回、QQ 戳一戳），不是气泡。 */
function isAsideLine(line, block, showNames) {
    return !!line.recalled || (block.app === 'QQ' && !showNames && line.text === '[戳一戳]');
}

/**
 * @param {object} o
 * @param {object | null} [o.before] 紧挨在这批前面的那一条（接着往后画时用），用来判断第一条是不是同一个人接着发的
 */
function buildRows(lines, block, userName, { showNames, lastShown, images, faceFor, facePool, actionable = false, names = [], voices = null, relation = null, offset = 0, show = (name) => name, before = null }) {
    const voiceOpen = !!getSettings().voiceShowText;
    const frag = document.createDocumentFragment();
    let shown = lastShown;
    let lastRow = null;
    // 同一个人接连发的几条，后面的带 stphone-row--cont：皮肤靠它收紧间距、只在最后一条画尾巴（iMessage 那样）。
    // 中间隔了时间或系统提示就算重新开始。
    let run = before?.type === 'msg' && !isAsideLine(before, block, showNames) ? before : null;
    // 这个标记只有短信 / iMessage 的皮肤用，别的平台不打。Safari 18.2 到 26（看的 WebKit 源码）里，页面上每插入、摘掉一个带它的行，
    // 样式表里的 :not(:has(+ .stphone-row--cont)) 就让整个页面的样式重算一遍，微信、QQ 的面板不该跟着付这个代价。
    const joins = ['sms', 'imessage'].includes(platform(block.app).id);
    const relations = lines.map((line) => (line.type === 'note' ? parseRelation(line.text) : null));
    // 「发送朋友验证」「通过」只挂在最后一条对应的提示上
    const lastNotFriend = relations.findLastIndex((r) => r?.kind === 'notFriend');
    const lastAsk = relations.findLastIndex((r) => r?.kind === 'request' && r.by === 'them');
    const lastMyAsk = relations.findLastIndex((r) => r?.kind === 'request' && r.by === 'me');
    for (const [index, line] of lines.entries()) {
        if (line.type === 'note') {
            const rel = relations[index];
            if (!rel) {
                frag.append(el('div', 'stphone-note', systemText(line.text) ?? line.text));
                run = null;
                continue;
            }
            // 被拒收的那条消息旁边挂一个红色感叹号
            if ((rel.kind === 'rejected' || rel.kind === 'notFriend') && lastRow && !lastRow.classList.contains('stphone-row--failed')) {
                lastRow.classList.add('stphone-row--failed');
                const mark = el('span', 'stphone-fail', '!');
                mark.title = '没发出去';
                lastRow.prepend(mark);
            }
            const text = relationText(rel, show(block.contact));
            // 还不是好友的那一大段提示只留最后一条，前面的只挂感叹号
            if (text === null || (rel.kind === 'notFriend' && index !== lastNotFriend)) continue;
            const note = el('div', 'stphone-note stphone-note--system', text);
            let act = '';
            if (actionable && relation) {
                if (rel.kind === 'notFriend' && index === lastNotFriend && relation.view === 'deletedBy' && index > lastMyAsk) act = 'request';
                if (rel.kind === 'request' && rel.by === 'them' && index === lastAsk && relation.view === 'deleted' && relation.request === 'them') act = 'accept';
            }
            if (act) {
                const btn = el('button', 'stphone-rel-act', act === 'request' ? '发送朋友验证' : '通过');
                btn.type = 'button';
                btn.dataset.relAct = act;
                note.append(' ', btn);
            }
            frag.append(note);
            run = null;
            continue;
        }
        const t = minutesOf(line.time);
        if (t !== null && (shown === null || Math.abs(t - shown) >= TIME_GAP_MIN)) {
            frag.append(el('div', 'stphone-time', line.time));
            shown = t;
            run = null;
        }
        const mine = isMine(line, block, userName);
        const row = el('div', `stphone-row ${mine ? 'stphone-row--me' : 'stphone-row--them'}`);
        const aside = isAsideLine(line, block, showNames);
        const poke = aside && !line.recalled;
        if (joins && run && !aside && (run.sender === line.sender || (mine && isMine(run, block, userName)))) row.classList.add('stphone-row--cont');
        run = aside ? null : line;
        if (actionable) row.dataset.line = String(offset + index);
        if (line.open) row.classList.add('stphone-row--open');
        const wrap = el('div', 'stphone-msg');
        if (!mine && showNames) {
            const label = el('div', 'stphone-name', show(line.sender));
            // 点名字 @他 的时候要用本名
            label.dataset.name = line.sender;
            wrap.append(label);
        }
        let bubble;
        if (poke) {
            row.classList.add('stphone-recalled');
            bubble = el('div', 'stphone-note', mine ? '你戳了戳对方' : `${show(line.sender)}戳了戳你`);
        } else if (line.recalled) {
            row.classList.add('stphone-recalled');
            bubble = el('div', 'stphone-note', `${mine ? '你' : show(line.sender)}撤回了一条消息${line.text.slice(4, -1)}`);
        } else if (line.image) bubble = imageBubble(line, images ?? {});
        else if (line.inline) {
            let at = 0;
            for (const hit of line.inline) {
                const text = line.text.slice(at, hit.start).trim();
                if (text) wrap.append(textBubble(text, names, userName, show));
                wrap.append(imageBubble({ image: hit }, images ?? {}));
                at = hit.end;
            }
            const tail = line.text.slice(at).trim();
            if (tail) wrap.append(textBubble(tail, names, userName, show));
        }
        else if (line.card?.kind === 'voice') bubble = voiceBubble(line, { open: voices?.get(offset + index) ?? voiceOpen, index: voices ? offset + index : null });
        else if (line.card) bubble = cardBubble(line, { mine, app: block.app, index: offset + index, actionable });
        else {
            const quote = line.text.match(/^\[引用 ([^\]]+)\]\s*(.+)$/);
            bubble = textBubble(quote?.[2] ?? line.text, names, userName, show);
            if (quote) bubble.prepend(el('span', 'stphone-quoted', quote[1]));
        }
        if (bubble) {
            if (line.time && !line.image) bubble.title = line.time;
            wrap.append(bubble);
        }
        row.append(wrap);
        if (!line.recalled && !poke) {
            const sender = phoneSender(line.sender, block.owner, userName);
            const face = avatarNode(show(sender), faceFor(line.sender), facePool);
            if (mine) row.append(face);
            else row.prepend(face);
        }
        frag.append(row);
        lastRow = row;
    }
    return { frag, lastShown: shown };
}

function typingRow() {
    const row = el('div', 'stphone-row stphone-row--them stphone-typing');
    const bubble = el('div', 'stphone-bubble');
    bubble.append(el('i'), el('i'), el('i'));
    row.append(bubble);
    return row;
}

// 流式片段只更新末尾。完整重画（例如图片返回、改备注）会换掉这个面板的预览位置。
const previews = new WeakMap();

export function refreshPreview(message, index) {
    const ctx = getContext();
    if (ctx.chat.at(-1) !== message) return;
    const root = mesElement(ctx.chat.length - 1)?.querySelector(`.stphone[data-block="${index}"]`);
    const view = previews.get(root);
    const st = blockState(message, index);
    if (!st.pending || st.pending.signal.aborted) return;
    if (view?.controller === st.pending && view.text === message.mes && view.user === ctx.name1 && view.update(st.preview)) return;
    refreshPanel(message, index);
}

// 模型有时会回退、改写已输出的行。保留相同的前缀，时间标签与气泡一起增删。
function chatPreview(body, block, user, baseNames, names, showNames, show, faceFor, lastShown, lastLine = null) {
    const rows = [];
    const typing = typingRow();
    return (lines, initial = false) => {
        const rosterNow = [...new Set([...baseNames, ...roster(block, lines, user)])];
        if (names.length !== rosterNow.length || names.some((n, i) => n !== rosterNow[i])) return false;
        const stick = !initial && body.scrollHeight - body.scrollTop - body.clientHeight < 40;
        let i = 0;
        for (; i < lines.length && i < rows.length; i++) {
            const next = lines[i];
            const prev = rows[i].line;
            if (next.sender !== prev.sender || next.time !== prev.time) break;
            const row = rows[i].nodes.at(-1);
            if (next.text !== prev.text) {
                if (prev.card || next.card || prev.image || next.image || prev.inline || next.inline) break;
                const bubble = row.querySelector('.stphone-bubble');
                if (!bubble || prev.recalled || next.recalled) break;
                if (prev.text.includes('@') || next.text.includes('@')) {
                    const replacement = textBubble(next.text, names, user, show);
                    if (next.time) replacement.title = next.time;
                    bubble.replaceWith(replacement);
                } else bubble.textContent = next.text;
            }
            if (next.open !== prev.open) row.classList.toggle('stphone-row--open', !!next.open);
            rows[i].line = next;
        }
        for (const old of rows.splice(i)) for (const node of old.nodes) node.remove();
        for (; i < lines.length; i++) {
            const line = lines[i];
            const built = buildRows([line], block, user, { showNames, names, show, faceFor, lastShown: rows.at(-1)?.lastShown ?? lastShown, before: rows.at(-1)?.line ?? lastLine });
            rows.push({ line, nodes: [...built.frag.childNodes], lastShown: built.lastShown });
            body.insertBefore(built.frag, typing.parentNode ? typing : null);
        }
        if (lines.some(l => l.open)) typing.remove();
        else if (!typing.parentNode) body.append(typing);
        if (stick) scrollToEnd(body);
        return true;
    };
}

// 只在可回复的面板保留上一次行信息。末尾标记之后是临时的等待、报错、流式预览。
const painted = new WeakMap();

function paintHistory(root, body, lines, block, user, options) {
    const { images, actionable, names, show, relation } = options;
    const prev = painted.get(root);
    const signature = JSON.stringify([images.st.key, names, relation, images.canGenerate, !!getSettings().voiceShowText]);
    let append = actionable && prev?.signature === signature && prev.end.parentNode === body
        && prev.lines.length <= lines.length && prev.labels.every(([name, old]) => show(name) === old)
        && sameFaces(prev.faces, options.faceFor);
    let slot = 0;
    const patches = [];
    if (append) {
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const old = prev.lines[i];
            if (!old) {
                if (line.type !== 'msg' && parseRelation(line.text)) append = false;
                continue;
            }
            if (line.type !== old.type || line.time !== old.time || line.sender !== old.sender || !!line.image !== !!old.image) {
                append = false;
                break;
            }
            const count = line.image ? 1 : line.inline?.length ?? 0;
            const changed = line.image ? prev.states.get(slot) !== images.st.images.get(slot)
                : line.inline?.some((_, j) => prev.states.get(slot + j) !== images.st.images.get(slot + j));
            if (line.text !== old.text || changed) {
                if (line.type !== 'msg' || (!count && !line.card) || lines[i + 1]?.type === 'note') {
                    append = false;
                    break;
                }
                const row = body.querySelector(`.stphone-row[data-line="${i}"]`);
                if (!row) { append = false; break; }
                patches.push({ row, line, slot, i });
            }
            slot += count;
        }
    }
    const end = append ? prev.end : document.createComment('phone');
    if (append) {
        while (end.nextSibling) end.nextSibling.remove();
        for (const patch of patches) {
            const { row, line, slot, i } = patch;
            const pool = imagePool(row, '.stphone-photo img');
            const built = buildRows([line], block, user, { ...options, offset: i, facePool: imagePool(row, '.stphone-avatar img'), images: { ...images, pool, slot } });
            const fresh = built.frag.lastChild;
            // 只换了这一条的内容，它是不是接着上一条发的没变
            fresh.classList.toggle('stphone-row--cont', row.classList.contains('stphone-row--cont'));
            row.replaceWith(fresh);
        }
        images.slot = slot;
    } else {
        images.pool = imagePool(body, '.stphone-photo img');
        options.facePool = imagePool(body, '.stphone-avatar img');
    }
    const offset = append ? prev.lines.length : 0;
    const main = buildRows(lines.slice(offset), block, user, { ...options, offset, lastShown: append ? prev.lastShown : null, before: offset ? lines[offset - 1] : null });
    if (append) end.before(main.frag);
    else body.replaceChildren(main.frag, end);
    if (actionable) {
        const { seen, faces } = panelNames.get(root);
        painted.set(root, { signature, lines, end, lastShown: main.lastShown, states: new Map(images.st.images), labels: [...seen], faces: [...faces] });
    } else painted.delete(root);
    return main.lastShown;
}

/** 重画消息区和状态，输入框不动（不丢焦点）。 */
function paintPanel(root, mesId, message, block) {
    if (root.classList.contains('stphone--screen')) {
        paintScreen(root, message, block);
        return;
    }
    if (root.classList.contains('stphone--feed')) {
        paintFeed(root, mesId, message, block);
        return;
    }
    const ctx = getContext();
    const st = blockState(message, block.index, block);
    const lines = parseLines(block.body);
    const baseNames = roster(block, lines, ctx.name1);
    const names = st.preview.length ? [...new Set([...baseNames, ...roster(block, st.preview, ctx.name1)])] : baseNames;
    const group = block.members.length > 0 || names.length > 1;
    const showNames = group || (names.length === 1 && block.contact && !names.includes(block.contact));
    root.classList.toggle('stphone--group', group);

    const body = root.querySelector('.stphone-body');
    const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    // 已经加载过的图片节点留着复用，重画时不闪
    const images = { st, canGenerate: !!getSettings().imageEnabled };
    // 只有还能回复的面板（最新一楼、user 自己的手机）才能收款、拆红包
    const actionable = !!root.dataset.canReply && !root.classList.contains('stphone--frozen');
    // 和这个人现在的关系（拉黑 / 删除）：只有还能操作的单聊面板要看，前面楼里做的也算
    // 对方正在回的那会儿（流式一帧帧重画）关系不会变，用上一次算好的
    if (!actionable || group) st.relation = null;
    else if (!st.pending || !st.relation) st.relation = relationAt(ctx.chat, mesId, { contact: block.contact, app: block.app, userName: ctx.name1, blockIndex: block.index });
    const relation = st.relation;
    const { show, faceFor } = panelPeople(block, ctx, root, group);
    const lastShown = paintHistory(root, body, lines, block, ctx.name1, { showNames, images, actionable, names, voices: st.voices, relation, show, faceFor });
    const children = [];
    if (block.app === 'iMessage' && lines.length && isMine(lines.at(-1), block, ctx.name1)
        && !lines.at(-1).recalled && (!relation || relation.view === 'normal')) {
        children.push(el('div', 'stphone-receipt', '已送达'));
    }
    if (!lines.length && !st.pending) children.push(el('div', 'stphone-note', '还没有消息'));
    // 发出去了，对方还没开始回：这会儿接着发就是连发
    if (st.waiting && !st.pending) {
        const wait = el('div', 'stphone-waiting');
        wait.append(el('span', '', '还想说就接着发，停一会儿对方再回'));
        const go = el('button', 'stphone-reply-now', '发完了');
        go.type = 'button';
        go.title = '不等了，现在就让对方回';
        wait.append(go);
        children.push(wait);
    }
    if (actionable && !st.pending && !st.waiting && !st.error && rerollStart(block, lines, ctx.name1) < lines.length) {
        const roll = el('button', 'stphone-reroll', '↻ 重 Roll');
        roll.type = 'button';
        roll.onclick = () => {
            if (root.isConnected && !root.classList.contains('stphone--frozen')) handlers.onReroll(message, block.index);
        };
        children.push(roll);
    }
    if (st.error && !st.pending) {
        const err = el('div', 'stphone-error');
        err.append(el('span', '', `没收到回复：${st.error}`));
        const retry = el('button', 'stphone-retry', '重试');
        retry.type = 'button';
        err.append(retry);
        children.push(err);
    }
    if (children.length) body.append(...children);
    if (st.pending) {
        const update = chatPreview(body, block, ctx.name1, baseNames, names, showNames, show, faceFor, lastShown, lines.at(-1) ?? null);
        previews.set(root, { text: message.mes, user: ctx.name1, controller: st.pending, update });
        update(st.preview, true);
    } else previews.delete(root);

    root.classList.toggle('stphone--busy', !!st.pending);
    root.classList.toggle('stphone--waiting', !!st.waiting && !st.pending);
    // 群聊标题后面带人数（名单里没写 user 的话把 user 也算上）
    const headcount = block.members.length ? `（${block.members.length + (block.members.some((n) => n === ME || n === ctx.name1) ? 0 : 1)}）` : '';
    const title = root.querySelector('.stphone-title');
    // 群名不用个人备注。旧楼保留当时的名字，最新楼也能认回标签里写的旧名。
    const own = isUserOwner(block.owner, ctx.name1);
    const groupTitle = group && own && !st.pending
        ? (actionable ? groupAt(ctx, block.index)?.name : groupChanges(lines, names).at(-1)) : '';
    const display = group ? groupTitle || block.contact : show(block.contact);
    const avatar = root.querySelector('.stphone-monogram');
    if (avatar) {
        const face = !group && faceFor(block.contact);
        if (face?.url || face?.key) avatar.replaceChildren(avatarNode(display, face, imagePool(avatar, 'img')));
        else avatar.textContent = Array.from(display || block.app)[0];
    }
    title.textContent = st.pending ? (group ? '有人正在输入…' : '对方正在输入…') : `${display || block.app}${headcount}`;
    const editable = !!block.contact && own && (!group || (actionable && !st.pending && !!groupTitle));
    title.classList.toggle('stphone-title--tap', editable);
    title.title = !editable ? '' : group ? '点一下修改群名'
        : display === block.contact ? '点一下改备注、起网名' : `${block.contact}（点一下改备注、网名）`;
    if (group && groupTitle && actionable) {
        const input = root.querySelector('.stphone-input-host')?.shadowRoot?.querySelector('textarea');
        input?.setAttribute('aria-label', '发消息给' + groupTitle);
    }
    const sendBtn = root.querySelector('.stphone-send');
    if (sendBtn) {
        sendBtn.textContent = st.pending ? '停止' : avatar ? '↑' : '发送';
        sendBtn.setAttribute('aria-label', st.pending ? '停止' : '发送');
        sendBtn.classList.toggle('stphone-send--stop', !!st.pending);
    }
    // 我把对方拉黑 / 删除了：输入框换成一条提示，带一个撤回的按钮
    const bar = root.querySelector('.stphone-relbar');
    if (bar) {
        const barred = relation?.view === 'blocked' || relation?.view === 'deleted';
        root.dataset.relation = relation?.view ?? 'normal';
        bar.hidden = !barred;
        root.querySelector('.stphone-foot').hidden = barred;
        if (!barred) bar.replaceChildren();
        else {
            const blocked = relation.view === 'blocked';
            const btn = el('button', 'stphone-rel-act', blocked ? '解除拉黑' : '重新添加');
            btn.type = 'button';
            btn.dataset.relAct = blocked ? 'unblock' : 'request';
            btn.disabled = !!st.pending;
            bar.replaceChildren(el('span', '', blocked ? '已拉黑，收不到对方的消息' : (relation.request === 'me' ? '已发送朋友验证，等对方通过' : '已删除好友')), btn);
        }
    }
    if (stick) scrollToEnd(body);
}

const scrollQueue = new Set();
function scrollToEnd(body) {
    if (!scrollQueue.size) {
        requestAnimationFrame(() => {
            for (const b of scrollQueue) b.scrollTop = b.scrollHeight;
            scrollQueue.clear();
        });
    }
    scrollQueue.add(body);
}

// 输入框在 shadow root 里，外面的样式表管不到，样式跟着元素走；颜色还是用 .stphone 上的 CSS 变量
const INPUT_CSS = `
:host {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
}
textarea {
    box-sizing: border-box;
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    min-height: 2.2em;
    max-height: 96px;
    margin: 0;
    padding: 0.4em 0.6em;
    border: 1px solid var(--stphone-border);
    border-radius: 8px;
    outline: none;
    background: var(--stphone-input-bg);
    color: var(--stphone-text);
    font: inherit;
    line-height: 1.4;
    resize: none;
    text-shadow: none;
    -webkit-appearance: none;
    appearance: none;
}
@media (pointer: coarse) {
    /* 44px 高的输入框里，一行字上下居中 */
    textarea { font-size: max(16px, 1em); min-height: 44px; padding-block: calc(21px - 0.7em); }
}
textarea:focus {
    border-color: var(--stphone-accent);
}
textarea::placeholder {
    color: var(--stphone-muted);
    opacity: 0.8;
}
`;

// 只在软键盘挡住输入栏时挪动页面。输入框被重画移走时也要释放监听。
function keepInputVisible(input) {
    const viewport = window.visualViewport;
    if (!viewport || !window.matchMedia('(pointer: coarse)').matches) return;
    let frame = 0;
    const clear = () => {
        viewport.removeEventListener('resize', adjust);
        cancelAnimationFrame(frame);
    };
    const adjust = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
            if (!input.isConnected || !input.matches(':focus')) return clear();
            const rect = input.getBoundingClientRect();
            if (rect.bottom > viewport.offsetTop + viewport.height - 8 || rect.top < viewport.offsetTop) {
                input.scrollIntoView({ block: 'center', inline: 'nearest' });
            }
        });
    };
    input.addEventListener('focus', () => {
        viewport.addEventListener('resize', adjust);
        adjust();
    });
    input.addEventListener('blur', clear);
}

// 输入框跟着内容长高，最高 96px。
// 把高度放开再量，每敲一个字都要多排两遍版，楼层多的时候卡。
// 在末尾接着打字（含输入法组字、回车换行）只会让内容变多，这时不动高度，只看内容有没有顶出框，就只剩按键本来要排的那一遍；
// 别的改法（删字、粘贴、撤销、选中一段换掉、往中间插字、代码改的）都可能变矮，照旧放开重量。
// 往中间插字也算：折了行的长单词中间插一个空格，行数反而会少。
const TYPING = new Set(['insertText', 'insertCompositionText', 'insertFromComposition', 'insertLineBreak', 'insertParagraph']);
const sized = new WeakMap(); // 输入框 → { length: 上次量的时候有多少字, swap: 下一次输入会换掉一段选中的字 }
export function autosize(input, inputType = '') {
    const last = sized.get(input);
    const length = input.value.length;
    sized.set(input, { length, swap: false });
    const fit = () => `${Math.min(input.scrollHeight, 96)}px`;
    const grew = last && !last.swap && length >= last.length && TYPING.has(inputType) && input.selectionStart === length;
    // 可能变矮，但已经只有一行高的时候没有可缩的；量不出一行多高就照旧放开重量
    if (!last || (!grew && input.offsetHeight > (parseFloat(getComputedStyle(input).minHeight) || 0) + 1)) {
        input.style.height = 'auto';
        input.style.height = fit();
        return;
    }
    if (input.scrollHeight <= input.clientHeight) return;
    const next = fit();
    if (input.style.height !== next) input.style.height = next;
}

/** 选中一段再打字：字数不一定变少，行数却可能少了，下一次量高度时要按“可能变矮”来。 */
function watchSwaps(input) {
    input.addEventListener('beforeinput', () => {
        const last = sized.get(input);
        if (last && input.selectionStart !== input.selectionEnd) last.swap = true;
    });
}

function sendOnEnter() {
    const fn = getContext().shouldSendOnEnter;
    return typeof fn === 'function' ? !!fn() : !window.matchMedia('(pointer: coarse)').matches;
}

// 输入框旁边的「＋」：发图片、转账、红包、音乐、链接。后四种每种两个格子，第二个可以不填。
const COMPOSE = [
    { kind: 'voice', label: '语音', icon: '🎤', first: '说的话（对方听到的内容）', second: '' },
    { kind: 'location', label: '定位', icon: '📍', first: '地点', second: '详细地址（可不写）' },
    { kind: 'transfer', label: '转账', icon: '¥', first: '金额', second: '备注（可不写）', money: true },
    { kind: 'redpacket', label: '红包', icon: '🧧', first: '金额', second: '祝福语（可不写）', money: true },
    { kind: 'music', label: '音乐', icon: '♪', first: '歌名', second: '歌手（可不写）' },
    { kind: 'link', label: '链接', icon: '🔗', first: '标题', second: '一句话说明（可不写）' },
];

/**
 * @param {(text: string) => boolean} send 把一条卡片消息发出去；这会儿发不了返回 false
 * @param {() => string[]} members 群聊里能 @ 的人；不是群聊返回空数组
 * @param {(name: string) => void} mention 往输入框里放一个 @名字
 * @param {(file: File, caption: string) => Promise<void>} sendPhoto 发一张图片；发不出去就抛错
 * @returns {{tray: HTMLElement, toggle: () => void}}
 */
/**
 * @param {{view: () => string, act: (kind: string, note?: string) => void} | null} [relation] 单聊才有：拉黑、删除好友、发朋友验证
 */
function buildTray(send, members, mention, sendPhoto, relation = null, app = '') {
    const tray = el('div', 'stphone-tray');
    tray.hidden = true;
    const photoForm = () => {
        const vision = !!getSettings().visionEnabled;
        const box = el('div', 'stphone-tray-form');
        const picker = el('input');
        picker.type = 'file';
        picker.accept = 'image/*';
        picker.hidden = true;
        const pick = el('button', 'stphone-tray-pick', '选一张图片');
        pick.type = 'button';
        const note = el('input', 'stphone-field');
        note.type = 'text';
        note.autocomplete = 'off';
        note.placeholder = vision ? '想说的话（可不写）' : '图片里是什么（必填，对方只能靠这句话知道）';
        // 开着生图：也可以不选图，写一句画面描述，让生图接口画一张
        const canDraw = !!getSettings().imageEnabled;
        const draw = el('input', 'stphone-field');
        draw.type = 'text';
        draw.autocomplete = 'off';
        draw.placeholder = '或者不选图：写画面描述，让 AI 画一张';
        draw.dataset.photoDraw = '1';
        draw.hidden = !canDraw;
        const error = el('div', 'stphone-tray-error');
        const ok = el('button', 'stphone-tray-ok', '发图片');
        const back = el('button', 'stphone-tray-back', '取消');
        ok.type = 'button';
        back.type = 'button';
        let file = null;
        // 没开识图时那一格是"图片里是什么"，画出来的图有画面描述了，用不着
        const layout = () => {
            draw.hidden = !canDraw || !!file;
            note.hidden = !vision && !file && canDraw && !!draw.value.trim();
        };
        let preview = '';
        let busy = false;
        const drop = () => {
            if (preview) URL.revokeObjectURL(preview);
            preview = '';
        };
        pick.addEventListener('click', () => picker.click());
        picker.addEventListener('change', () => {
            file = picker.files?.[0] ?? null;
            drop();
            error.textContent = '';
            layout();
            if (!file) {
                pick.replaceChildren('选一张图片');
                return;
            }
            preview = URL.createObjectURL(file);
            const thumb = el('img', 'stphone-tray-thumb');
            thumb.src = preview;
            thumb.alt = '';
            pick.replaceChildren(thumb, el('span', '', '换一张'));
        });
        const submit = async () => {
            if (busy) return;
            const scene = canDraw ? draw.value.replace(/[[\]【】]/g, ' ').replace(/\s+/g, ' ').trim() : '';
            if (!file && scene) {
                // 画面描述就是这条图片消息；想说的话跟在后面另起一条
                const words = vision ? note.value.trim() : '';
                if (send(words ? `${formatImage(scene)}\n${words}` : formatImage(scene))) close();
                else error.textContent = '对方正在回消息，等一下再发';
                return;
            }
            if (!file) {
                error.textContent = canDraw ? '先选一张图片，或者写一句画面描述' : '先选一张图片';
                return;
            }
            if (!vision && !note.value.trim()) {
                error.textContent = '写一句图片里是什么';
                note.focus();
                return;
            }
            busy = true;
            ok.disabled = true;
            ok.textContent = '正在发…';
            try {
                await sendPhoto(file, note.value);
                drop();
                close();
            } catch (err) {
                error.textContent = String(err?.message ?? err);
                ok.textContent = '发图片';
            } finally {
                busy = false;
                ok.disabled = false;
            }
        };
        ok.addEventListener('click', submit);
        back.addEventListener('click', () => {
            drop();
            menu();
        });
        for (const input of [note, draw]) {
            input.addEventListener('input', () => {
                error.textContent = '';
                layout();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault();
                    submit();
                }
            });
        }
        const buttons = el('div', 'stphone-tray-buttons');
        buttons.append(back, ok);
        const hint = el('div', 'stphone-tray-hint', (vision ? '选的图：对方会真的看到（回短信的模型要能看图）。' : '选的图：没开识图，对方看不到图，只知道你写的这句话。')
            + (canDraw ? '画的图：对方知道的就是你写的画面描述。' : ''));
        box.append(el('div', 'stphone-tray-title', '📷 图片'), picker, pick, draw, note, hint, error, buttons);
        tray.replaceChildren(box);
    };
    /** 表情包：点一个发过的直接发；或者写一句样子，让生图接口画（同样的描述只画一次） */
    const stickerForm = () => {
        const canDraw = !!getSettings().imageEnabled;
        const box = el('div', 'stphone-tray-form');
        const error = el('div', 'stphone-tray-error');
        const busy = () => {
            error.textContent = '对方正在回消息，等一下再发';
        };
        const recent = recentStickers(getSettings().stickerBook, 12);
        const grid = el('div', 'stphone-tray-stickers');
        for (const item of recent) {
            const pick = el('button', 'stphone-tray-sticker');
            pick.type = 'button';
            pick.title = item.desc;
            pick.dataset.sticker = item.desc;
            const img = el('img');
            // 先说懒加载再给地址：Safari 一拿到地址就去取图，后说的不算
            img.loading = 'lazy';
            img.src = item.url;
            img.alt = item.desc;
            // 图片文件没了的不摆出来
            img.onerror = () => pick.remove();
            pick.append(img);
            pick.addEventListener('click', () => {
                if (send(formatImage(item.desc, item.url, true))) close();
                else busy();
            });
            grid.append(pick);
        }
        const look = el('input', 'stphone-field');
        look.type = 'text';
        look.autocomplete = 'off';
        look.placeholder = '表情包的样子，比如：流泪猫猫头，配字“我不活了”';
        const ok = el('button', 'stphone-tray-ok', '发表情包');
        const back = el('button', 'stphone-tray-back', '取消');
        ok.type = 'button';
        back.type = 'button';
        const submit = () => {
            const desc = look.value.replace(/[[\]【】]/g, ' ').replace(/\s+/g, ' ').trim();
            if (!desc) {
                error.textContent = recent.length ? '点上面的一个，或者写一句表情包的样子' : '写一句表情包的样子';
                look.focus();
                return;
            }
            if (send(formatImage(desc, '', true))) close();
            else busy();
        };
        ok.addEventListener('click', submit);
        back.addEventListener('click', menu);
        look.addEventListener('input', () => {
            error.textContent = '';
        });
        look.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                submit();
            }
        });
        const buttons = el('div', 'stphone-tray-buttons');
        buttons.append(back, ok);
        const hint = el('div', 'stphone-tray-hint', canDraw ? '画好的会记在表情包库里：同样的描述以后直接用，不再画。' : '没开生图：发出去的是这句描述，不会变成图。');
        box.append(el('div', 'stphone-tray-title', '😀 表情包'));
        if (recent.length) box.append(grid);
        box.append(look, hint, error, buttons);
        tray.replaceChildren(box);
        if (!recent.length) look.focus();
    };
    const menu = () => {
        const row = el('div', 'stphone-tray-menu');
        const photo = el('button', 'stphone-tray-chip');
        photo.type = 'button';
        photo.append(el('span', 'stphone-tray-icon', '📷'), el('span', '', '图片'));
        photo.addEventListener('click', photoForm);
        const sticker = el('button', 'stphone-tray-chip');
        sticker.type = 'button';
        sticker.dataset.trayKind = 'sticker';
        sticker.append(el('span', 'stphone-tray-icon', '😀'), el('span', '', '表情包'));
        sticker.addEventListener('click', stickerForm);
        if (allows(app, 'image')) row.append(photo);
        if (allows(app, 'sticker')) row.append(sticker);
        const people = members();
        if (app === 'QQ' && !people.length) {
            const poke = el('button', 'stphone-tray-chip');
            poke.type = 'button';
            poke.append(el('span', 'stphone-tray-icon', '☞'), el('span', '', '戳一戳'));
            poke.onclick = () => { if (send('[戳一戳]')) close(); };
            row.append(poke);
        }
        for (const item of menuItems(app, COMPOSE)) {
            const chip = el('button', 'stphone-tray-chip');
            chip.type = 'button';
            chip.append(el('span', 'stphone-tray-icon', item.icon), el('span', '', item.label));
            chip.addEventListener('click', () => form(item));
            chip.dataset.trayKind = item.kind;
            if (app === '支付宝' && item.kind === 'transfer') row.prepend(chip);
            else row.append(chip);
        }
        tray.replaceChildren(row);
        // 单聊里还能拉黑、删除对方（已经拉黑 / 删除了的时候输入栏整个换掉了，到不了这里）
        if (!people.length && relation) {
            for (const [kind, icon, label] of [['block', '🚫', '拉黑'], ['delete', '🗑', '删除好友']]) {
                const chip = el('button', 'stphone-tray-chip stphone-tray-chip--rel');
                chip.type = 'button';
                chip.dataset.rel = kind;
                chip.append(el('span', 'stphone-tray-icon', icon), el('span', '', label));
                chip.addEventListener('click', () => confirmForm(kind, icon, label));
                row.append(chip);
            }
        }
        if (!people.length) return;
        const ats = el('div', 'stphone-tray-ats');
        for (const name of ['所有人', ...people]) {
            const chip = el('button', 'stphone-tray-at', `@${name}`);
            chip.type = 'button';
            chip.addEventListener('click', () => {
                close();
                mention(name);
            });
            ats.append(chip);
        }
        tray.append(ats);
    };
    const form = (item) => {
        const box = el('div', 'stphone-tray-form');
        const a = el('input', 'stphone-field');
        const b = el('input', 'stphone-field');
        for (const input of [a, b]) {
            input.type = 'text';
            input.autocomplete = 'off';
        }
        a.placeholder = item.first;
        b.placeholder = item.second;
        // 语音只有一栏
        b.hidden = !item.second;
        if (item.money) a.inputMode = 'decimal';
        const error = el('div', 'stphone-tray-error');
        const ok = el('button', 'stphone-tray-ok', `发${item.label}`);
        const back = el('button', 'stphone-tray-back', '取消');
        ok.type = 'button';
        back.type = 'button';
        const submit = () => {
            const first = a.value.trim();
            const second = b.value.trim();
            const amount = item.money ? parseAmount(first) : '';
            if (item.money && !amount) {
                error.textContent = '金额要填一个大于 0 的数字';
                a.focus();
                return;
            }
            if (!item.money && !first) {
                error.textContent = `${item.first}不能空着`;
                a.focus();
                return;
            }
            const text = formatCard({ kind: item.kind, amount, title: item.money ? '' : first, note: second, state: '' });
            if (send(text)) close();
            else error.textContent = '对方正在回消息，等一下再发';
        };
        ok.addEventListener('click', submit);
        back.addEventListener('click', menu);
        for (const input of [a, b]) {
            // 改了内容就把上一次的提示收掉
            input.addEventListener('input', () => {
                error.textContent = '';
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault();
                    submit();
                }
            });
        }
        const buttons = el('div', 'stphone-tray-buttons');
        buttons.append(back, ok);
        box.append(el('div', 'stphone-tray-title', `${item.icon} ${item.label}`), a, b, error, buttons);
        tray.replaceChildren(box);
        a.focus();
    };
    const confirmForm = (kind, icon, label) => {
        const box = el('div', 'stphone-tray-form');
        const hint = el('div', 'stphone-tray-hint', kind === 'block'
            ? '拉黑后对方发来的消息你都收不到，对方不会收到通知，要等他自己发消息被拒收才知道。之后可以解除。'
            : '删除后对方发不了消息，要重新加好友、你通过了才能再聊。对方不会收到通知。');
        const ok = el('button', 'stphone-tray-ok stphone-tray-ok--danger', label);
        const back = el('button', 'stphone-tray-back', '取消');
        ok.type = 'button';
        back.type = 'button';
        ok.addEventListener('click', () => {
            close();
            relation.act(kind);
        });
        back.addEventListener('click', menu);
        const buttons = el('div', 'stphone-tray-buttons');
        buttons.append(back, ok);
        box.append(el('div', 'stphone-tray-title', `${icon} ${label}`), hint, buttons);
        tray.replaceChildren(box);
    };
    /** 发朋友验证：写一句验证消息 */
    const requestForm = () => {
        const box = el('div', 'stphone-tray-form');
        const note = el('input', 'stphone-field');
        note.type = 'text';
        note.autocomplete = 'off';
        note.maxLength = 60;
        note.placeholder = '验证消息（可不写）';
        const ok = el('button', 'stphone-tray-ok', '发送');
        const back = el('button', 'stphone-tray-back', '取消');
        ok.type = 'button';
        back.type = 'button';
        const submit = () => {
            const said = note.value;
            close();
            relation.act('request', said);
        };
        ok.addEventListener('click', submit);
        back.addEventListener('click', close);
        note.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                submit();
            }
        });
        const buttons = el('div', 'stphone-tray-buttons');
        buttons.append(back, ok);
        box.append(el('div', 'stphone-tray-title', '👋 发送朋友验证'), note, buttons);
        tray.replaceChildren(box);
        tray.hidden = false;
        note.focus();
    };
    const close = () => {
        tray.hidden = true;
        tray.replaceChildren();
    };
    const toggle = () => {
        if (tray.hidden) {
            menu();
            tray.hidden = false;
        } else {
            close();
        }
    };
    return { tray, toggle, requestForm };
}

// ───────── 朋友圈 ─────────

/** 名字 -> 0~359 的色相：没有头像的人用首字加底色，同一个人每次颜色一样。 */
function hueOf(name) {
    let h = 0;
    for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) % 360;
    return h;
}

// 头像按钮只改个人显示，不触发气泡长按或评论回复。
const avatarTargets = new WeakMap();
function editAvatar(event) {
    event.stopPropagation();
    const target = avatarTargets.get(event.currentTarget);
    if (target) handlers.onAvatar(target.name, target.face);
}

function avatarNode(name, face, pool) {
    const { key, url } = face;
    const box = el(key ? 'button' : 'span', 'stphone-avatar', [...String(name)][0] ?? '?');
    if (key) {
        box.type = 'button';
        box.title = '设置' + name + '的头像';
        box.setAttribute('aria-label', box.title);
        avatarTargets.set(box, { name, face });
        box.addEventListener('click', editAvatar);
    } else box.setAttribute('aria-hidden', 'true');
    box.style.setProperty('--stphone-avatar-hue', String(hueOf(name)));
    if (!url) return box;
    let img = pool?.get(url)?.pop();
    if (!img) {
        img = el('img');
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = url;
    }
    // 自选图片丢失时还有酒馆头像，再失败才露出首字。
    img.onerror = () => {
        if (face.fallback && img.getAttribute('src') !== face.fallback) img.src = face.fallback;
        else img.remove();
    };
    box.append(img);
    return box;
}

/** 评论框（只有能回复的朋友圈有）：点「评论」或点某条评论才出来。 */
const feedComposers = new WeakMap();

function paintFeed(root, mesId, message, block) {
    const ctx = getContext();
    const st = blockState(message, block.index, block);
    const { posts } = parseFeed(block.body);
    const live = !!root.dataset.canReply && !root.classList.contains('stphone--frozen');
    const body = root.querySelector('.stphone-body');
    // 已经加载过的图片和头像留着复用，重画时不闪
    const pool = imagePool(body, '.stphone-photo img');
    const faces = imagePool(body, '.stphone-avatar img');
    const images = { st, pool, canGenerate: !!getSettings().imageEnabled };
    const isMe = (name) => name === ME || name === ctx.name1;
    const { show: display, faceFor } = panelPeople(block, ctx, root);
    const show = (name) => display(phoneSender(name, block.owner, ctx.name1));
    const avatar = (name) => avatarNode(show(name), faceFor(name), faces);
    const who = (name) => el('span', 'stphone-post-who', show(name));
    const commentNode = (c, { replyable }) => {
        const row = el('div', 'stphone-post-comment');
        row.append(avatar(c.sender), who(c.sender));
        if (c.to) row.append(' 回复 ', who(c.to));
        row.append(`：${c.text}`);
        if (c.open) row.classList.add('stphone-post-comment--open');
        if (replyable && !isMe(c.sender)) {
            row.dataset.replyTo = c.sender;
            row.title = '点一下回复';
        }
        return row;
    };

    previews.delete(root);
    const nodes = posts.map((post) => {
        const item = el('div', 'stphone-post');
        item.dataset.post = String(post.index);
        const main = el('div', 'stphone-post-main');
        main.append(el('div', 'stphone-post-name', show(post.sender)));
        if (post.text) main.append(el('div', 'stphone-post-text', post.text));
        if (post.images.length) {
            const photos = el('div', `stphone-post-photos${post.images.length > 1 ? ' stphone-post-photos--many' : ''}`);
            for (const image of post.images) photos.append(imageBubble({ image }, images));
            main.append(photos);
        }
        if (post.location) main.append(el('div', 'stphone-post-loc', `📍 ${post.location}`));

        const meta = el('div', 'stphone-post-meta');
        meta.append(el('span', 'stphone-post-time', post.time));
        if (live) {
            const liked = post.likes.some(isMe);
            const actions = el('span', 'stphone-post-actions');
            const like = el('button', `stphone-post-act${liked ? ' stphone-post-act--on' : ''}`, liked ? '♥ 已赞' : '♡ 赞');
            like.type = 'button';
            like.dataset.feedLike = '1';
            const comment = el('button', 'stphone-post-act', '💬 评论');
            comment.type = 'button';
            comment.dataset.feedComment = '1';
            actions.append(like, comment);
            meta.append(actions);
        }
        main.append(meta);

        const busy = !!st.pending && st.feedPost === post.index;
        if (post.likes.length || post.comments.length || busy) {
            const social = el('div', 'stphone-post-social');
            if (post.likes.length) social.append(el('div', 'stphone-post-likes', `♡ ${post.likes.map(show).join('，')}`));
            for (const c of post.comments) social.append(commentNode(c, { replyable: live }));
            if (busy) {
                const wait = el('div', 'stphone-post-wait stphone-typing');
                const dots = el('span', 'stphone-bubble');
                dots.append(el('i'), el('i'), el('i'));
                const stop = el('button', 'stphone-feed-stop', '停止');
                stop.type = 'button';
                wait.append(dots, stop);
                social.append(wait);
                const rows = [];
                const update = comments => {
                    let i = 0;
                    while (i < rows.length && i < comments.length) {
                        const { sender, to, text, open } = rows[i].comment;
                        const next = comments[i];
                        if (next.sender !== sender || next.to !== to || next.text !== text || next.open !== open) break;
                        i++;
                    }
                    for (const row of rows.splice(i)) row.node.remove();
                    for (; i < comments.length; i++) {
                        const comment = comments[i];
                        const node = commentNode(comment, { replyable: false });
                        wait.before(node);
                        rows.push({ comment, node });
                    }
                    return true;
                };
                previews.set(root, { text: message.mes, user: ctx.name1, controller: st.pending, update });
                update(st.preview);
            }
            main.append(social);
        }
        if (st.error && !st.pending && st.feedPost === post.index) {
            const err = el('div', 'stphone-error');
            err.append(el('span', '', `没等到回应：${st.error}`));
            const retry = el('button', 'stphone-retry', '重试');
            retry.type = 'button';
            err.append(retry);
            main.append(err);
        }
        item.append(avatar(post.sender), main);
        return item;
    });
    if (!posts.length) nodes.push(el('div', 'stphone-note', '还没有动态'));
    body.replaceChildren(...nodes);

    root.classList.toggle('stphone--busy', !!st.pending);
    root.querySelector('.stphone-title').textContent = st.pending ? '有人正在评论…' : block.app;
    feedComposers.get(root)?.sync(posts);
}

function buildFeedPanel(mesId, message, block) {
    const ctx = getContext();
    const st = blockState(message, block.index, block);
    const canReply = isUserOwner(block.owner, ctx.name1);
    const live = canReply && isLatestFloor(mesId);

    const root = el('div', 'stphone stphone--feed');
    root.dataset.app = block.app;
    root.dataset.block = String(block.index);
    if (canReply) root.dataset.canReply = '1';
    if (!live) root.classList.add('stphone--frozen');

    const head = el('div', 'stphone-head');
    head.append(el('span', 'stphone-app', ''), el('span', 'stphone-title', block.app));
    head.append(el('span', 'stphone-badge', live ? '' : (canReply ? '旧楼 · 只读' : '只读')));
    root.append(head, el('div', 'stphone-body'));

    // 评论对着哪条动态、回复谁
    const openComposer = (post, to) => {
        st.target = { post, to: to || '' };
        feedComposers.get(root)?.sync();
        feedComposers.get(root)?.focus();
    };

    if (live) {
        const foot = el('div', 'stphone-foot stphone-feed-foot');
        foot.hidden = true;
        const host = el('div', 'stphone-input-host');
        const shadow = host.attachShadow({ mode: 'open' });
        const input = el('textarea', 'stphone-input');
        input.setAttribute('part', 'input');
        input.setAttribute('aria-label', isFeedBlock(block) ? '写评论' : '发消息给' + block.contact);
        keepInputVisible(input);
        watchSwaps(input);
        input.rows = 1;
        input.value = st.draft;
        shadow.append(Object.assign(document.createElement('style'), { textContent: INPUT_CSS }), input);
        const cancel = el('button', 'stphone-plus stphone-feed-cancel', '×');
        cancel.type = 'button';
        cancel.title = '不评论了';
        const send = el('button', 'stphone-send', '发送');
        send.type = 'button';
        foot.append(cancel, host, send);
        root.append(foot);
        if (!message.is_user) root.append(el('div', 'stphone-hint', '重 roll 这一楼会丢掉你在这里点的赞和评论'));

        let known = [];
        feedComposers.set(root, {
            sync(posts) {
                if (posts) known = posts;
                const target = st.target && known[st.target.post] ? st.target : null;
                foot.hidden = !target;
                if (!target) return;
                const poster = known[target.post].sender;
                const options = phoneBook();
                const show = name => shownName(name, options);
                input.placeholder = target.to ? `回复 ${show(target.to)}…` : `评论 ${poster === ME ? '自己的动态' : show(poster)}…`;
            },
            focus() {
                autosize(input);
                input.focus();
            },
        });
        const submit = () => {
            const now = blockState(message, block.index);
            if (now.pending || !now.target) return;
            const text = input.value;
            if (!text.trim()) return;
            const { post, to } = now.target;
            if (!handlers.onComment(message, block.index, post, text, to)) return;
            input.value = '';
            now.draft = '';
            now.target = null;
            autosize(input);
            foot.hidden = true;
        };
        input.addEventListener('input', (e) => {
            st.draft = input.value;
            autosize(input, e.inputType);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && sendOnEnter()) {
                e.preventDefault();
                submit();
            }
        });
        send.addEventListener('click', submit);
        cancel.addEventListener('click', () => {
            st.target = null;
            foot.hidden = true;
        });
    }

    root.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!(e.target instanceof Element)) return;
        const card = e.target.closest('.stphone-photo[data-img-desc]');
        if (card) handlers.onImage(message, block.index, card.dataset.imgDesc, Number(card.dataset.imgSlot));
        const img = e.target.closest('.stphone-photo img');
        if (img) handlers.onZoom(img.getAttribute('src'), img.alt);
        if (!root.classList.contains('stphone--frozen') && e.target.closest('.stphone-retry')) handlers.onRetry(message, block.index);
        if (e.target.closest('.stphone-feed-stop')) handlers.onStop(message, block.index);
        const post = e.target.closest('.stphone-post');
        if (!post || root.classList.contains('stphone--frozen') || !root.dataset.canReply) return;
        const index = Number(post.dataset.post);
        const now = blockState(message, block.index);
        if (e.target.closest('[data-feed-like]')) handlers.onLike(message, block.index, index);
        else if (now.pending) return;
        else if (e.target.closest('[data-feed-comment]')) openComposer(index, '');
        else {
            const reply = e.target.closest('[data-reply-to]');
            if (reply) openComposer(index, reply.dataset.replyTo);
        }
    });
    for (const type of ['keydown', 'keyup', 'keypress']) {
        root.addEventListener(type, (e) => e.stopPropagation());
    }

    paintFeed(root, mesId, message, block);
    return root;
}

// ───────── 屏幕（微博、热搜榜、论坛……只能看） ─────────

function paintScreen(root, message, block) {
    const ctx = getContext();
    const st = blockState(message, block.index, block);
    const body = root.querySelector('.stphone-body');
    // 已经加载过的图片和头像留着复用，重画时不闪
    const pool = imagePool(body, '.stphone-photo img');
    const faces = imagePool(body, '.stphone-avatar img');
    const images = { st, pool, canGenerate: !!getSettings().imageEnabled };
    const top = body.scrollTop;
    const { faceFor } = panelPeople(block, ctx, root);
    body.replaceChildren(...renderScreen(block.screen, parseScreen(block.screen, block.body), {
        photo: (image) => imageBubble({ image }, images),
        avatar: (name, imageOnly = false) => {
            const face = faceFor(name);
            return imageOnly && !face.url ? null : avatarNode(name || '?', face, faces);
        },
    }));
    body.scrollTop = top;
}

function buildScreenPanel(mesId, message, block) {
    const root = el('div', 'stphone stphone--screen');
    root.dataset.app = block.app;
    root.dataset.block = String(block.index);
    root.dataset.screen = block.screen;
    root.append(el('div', `stphone-body stphone-scr stphone-scr--${block.screen}`));
    root.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!(e.target instanceof Element)) return;
        const card = e.target.closest('.stphone-photo[data-img-desc]');
        if (card) handlers.onImage(message, block.index, card.dataset.imgDesc, Number(card.dataset.imgSlot));
        const img = e.target.closest('.stphone-photo img');
        if (img) handlers.onZoom(img.getAttribute('src'), img.alt);
    });
    paintScreen(root, message, block);
    return root;
}

// 输入框里的灰字照各家 app 的来
const PLACEHOLDERS = { imessage: 'iMessage信息', sms: '短信/彩信', qq: '发消息' };

// 一块面板共用手势监听。手指移动或离开就取消，不拦截滚动和普通点按。
function bindMessageActions(root, message, index, input) {
    const body = root.querySelector('.stphone-body');
    let timer, start, suppress = false;
    const cancel = () => { clearTimeout(timer); start = null; };
    const close = () => root.querySelector('.stphone-actions')?.remove();
    const open = row => {
        if (!row?.isConnected || !root.contains(row) || root.classList.contains('stphone--frozen')
            || row.classList.contains('stphone-row--failed') || row.classList.contains('stphone-recalled')) return;
        const at = Number(row.dataset.line);
        const block = findPhoneBlocks(message.mes)[index];
        const line = painted.get(root)?.lines[at];
        if (!block || line?.type !== 'msg') return;
        const valid = () => {
            const now = findPhoneBlocks(message.mes)[index];
            const latest = now && parseLines(now.body)[at];
            return row.isConnected && latest?.type === 'msg' && formatLine(latest) === formatLine(line)
                && getContext().chat.at(-1) === message && !root.classList.contains('stphone--frozen');
        };
        if (!valid()) return;
        close();
        const actions = el('div', 'stphone-actions');
        const action = (label, run) => {
            const button = el('button', '', label);
            button.type = 'button';
            button.onclick = () => { suppress = false; close(); if (valid()) run(); };
            actions.append(button);
        };
        action('引用回复', () => {
            input.value = quotePrefix(line) + input.value.replace(/^\[引用 [^\]]*\]\s*/, '');
            input.dispatchEvent(new Event('input'));
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        });
        if (isMine(line, block, getContext().name1) && canRecall(line)) {
            action('撤回', () => handlers.onRecall(message, index, at, formatLine(line)));
        }
        action('取消', close);
        root.querySelector('.stphone-foot')?.before(actions);
        suppress = true;
    };
    body.addEventListener('pointerdown', e => {
        cancel();
        close();
        suppress = false;
        const row = e.target.closest('.stphone-row[data-line]');
        if (!row || e.button !== 0 || !e.isPrimary || e.target.closest('button')) return;
        start = e;
        timer = setTimeout(() => { cancel(); open(row); }, 500);
    }, { passive: true });
    body.addEventListener('pointermove', e => {
        if (start && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 9) cancel();
    }, { passive: true });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) body.addEventListener(type, cancel, { passive: true });
    body.addEventListener('contextmenu', e => {
        if (e.target.closest('.stphone-avatar')) return;
        const row = e.target.closest('.stphone-row[data-line]');
        if (!row || root.classList.contains('stphone--frozen')) return;
        e.preventDefault();
        cancel();
        open(row);
    });
    body.addEventListener('click', e => {
        if (suppress) { suppress = false; e.preventDefault(); e.stopPropagation(); }
    }, true);
}

function buildPanel(mesId, message, block) {
    if (block.screen) return buildScreenPanel(mesId, message, block);
    if (isFeedBlock(block)) return buildFeedPanel(mesId, message, block);
    const ctx = getContext();
    const st = blockState(message, block.index, block);
    const canReply = isUserOwner(block.owner, ctx.name1);
    const live = canReply && isLatestFloor(mesId);

    let mention = null;
    let askRequest = null;
    const root = el('div', 'stphone');
    root.dataset.platform = platform(block.app).id;
    const ios = ['sms', 'imessage'].includes(root.dataset.platform);
    root.dataset.app = block.app;
    root.dataset.block = String(block.index);
    if (canReply) root.dataset.canReply = '1';
    if (!live) root.classList.add('stphone--frozen');

    const head = el('div', 'stphone-head');
    head.append(el('span', 'stphone-app', block.app), el('span', 'stphone-title', block.contact || block.app));
    if (ios) head.append(el('span', 'stphone-monogram'));
    head.append(el('span', 'stphone-badge', live ? '' : (canReply ? '旧楼 · 只读' : '只读')));
    root.append(head, el('div', 'stphone-body'));

    if (live) {
        const foot = el('div', 'stphone-foot');
        // 输入框放进 shadow root：别的扩展（比如画笺）看到楼层正文里有 textarea 会当成"这一楼正在被编辑"而不敢动它
        const host = el('div', 'stphone-input-host');
        const shadow = host.attachShadow({ mode: 'open' });
        const input = el('textarea', 'stphone-input');
        input.setAttribute('part', 'input');
        input.setAttribute('aria-label', isFeedBlock(block) ? '写评论' : '发消息给' + block.contact);
        keepInputVisible(input);
        watchSwaps(input);
        input.rows = 1;
        input.placeholder = PLACEHOLDERS[root.dataset.platform] ?? '发消息…';
        input.value = st.draft;
        shadow.append(Object.assign(document.createElement('style'), { textContent: INPUT_CSS }), input);
        const send = el('button', 'stphone-send', '发送');
        send.type = 'button';
        // 往输入框光标处放一个 @名字
        mention = (name) => {
            const at = `@${name} `;
            const start = input.selectionStart ?? input.value.length;
            const end = input.selectionEnd ?? start;
            const before = input.value.slice(0, start);
            const gap = before && !/\s$/.test(before) ? ' ' : '';
            input.value = `${before}${gap}${at}${input.value.slice(end)}`;
            st.draft = input.value;
            autosize(input);
            input.focus();
            const caret = before.length + gap.length + at.length;
            input.setSelectionRange(caret, caret);
        };
        const people = () => {
            const now = findPhoneBlocks(message.mes)[block.index] ?? block;
            const lines = parseLines(now.body);
            return isGroup(now, lines, ctx.name1) ? roster(now, lines, ctx.name1) : [];
        };
        const { tray, toggle, requestForm } = buildTray((text) => {
            if (blockState(message, block.index).pending) return false;
            return !!handlers.onSend(message, block.index, text);
        }, people, (name) => mention(name), async (file, caption) => {
            if (blockState(message, block.index).pending) throw new Error('对方正在回消息，等一下再发');
            await handlers.onSendPhoto(message, block.index, file, caption);
        }, {
            act: (kind, note) => handlers.onRelation(message, block.index, kind, note),
        }, block.app);
        askRequest = requestForm;
        const plus = el('button', 'stphone-plus', '＋');
        plus.type = 'button';
        plus.title = block.app + ' · 更多操作';
        plus.addEventListener('click', toggle);
        foot.append(plus, host, send);
        // 拉黑 / 删除了对方时，这一条顶替输入栏
        const bar = el('div', 'stphone-relbar');
        bar.hidden = true;
        // user 自己发起的对话记在 user 楼层里，那里没有重 roll
        root.append(tray, foot, bar);
        bindMessageActions(root, message, block.index, input);
        if (!message.is_user) root.append(el('div', 'stphone-hint', '酒馆重 Roll 整楼会丢掉这里的消息'));

        const submit = () => {
            if (blockState(message, block.index).pending) return;
            const text = input.value;
            if (!text.trim()) return;
            if (!handlers.onSend(message, block.index, text)) return;
            input.value = '';
            st.draft = '';
            autosize(input);
        };
        input.addEventListener('input', (e) => {
            st.draft = input.value;
            autosize(input, e.inputType);
            handlers.onTyping(message, block.index);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && sendOnEnter()) {
                e.preventDefault();
                submit();
            }
        });
        send.addEventListener('click', () => {
            if (blockState(message, block.index).pending) handlers.onStop(message, block.index);
            else submit();
        });
    }

    root.addEventListener('click', (e) => {
        // 不让点击冒到酒馆（点击即编辑、滑动等）
        e.stopPropagation();
        if (!(e.target instanceof Element)) return;
        if (!root.classList.contains('stphone--frozen') && e.target.closest('.stphone-retry')) handlers.onRetry(message, block.index);
        if (e.target.closest('.stphone-reply-now')) handlers.onReplyNow(message, block.index);
        // 解除拉黑、通过申请直接做；发朋友验证先写一句话
        const rel = e.target.closest('[data-rel-act]');
        if (rel && !rel.disabled && !root.classList.contains('stphone--frozen')) {
            if (rel.dataset.relAct === 'request') askRequest?.();
            else handlers.onRelation(message, block.index, rel.dataset.relAct);
        }
        const card = e.target.closest('.stphone-photo[data-img-desc]');
        if (card) handlers.onImage(message, block.index, card.dataset.imgDesc, Number(card.dataset.imgSlot));
        const img = e.target.closest('.stphone-photo img');
        if (img) handlers.onZoom(img.getAttribute('src'), img.alt);
        // 群聊里点别人的名字 = @他
        const who = e.target.closest('.stphone-name');
        if (who && mention && root.classList.contains('stphone--group') && !root.classList.contains('stphone--frozen')) mention(who.dataset.name || who.textContent);
        // 单聊改备注，最新一楼的群聊改群名。
        if (e.target.closest('.stphone-title--tap')) handlers.onContact(message, block.index);
        // 语音转文字：旧楼也能点，只是展开收起，不改正文
        const voice = e.target.closest('[data-voice-line]');
        if (voice) {
            const wrap = voice.closest('.stphone-voice-wrap');
            const said = wrap.querySelector('.stphone-voice-text');
            said.hidden = !said.hidden;
            wrap.querySelector('.stphone-voice-toggle').textContent = said.hidden ? '转文字' : '收起';
            blockState(message, block.index).voices.set(Number(voice.dataset.voiceLine), !said.hidden);
        }
        const act = e.target.closest('[data-card-act]');
        if (act) handlers.onCard(message, block.index, Number(act.dataset.cardLine), act.dataset.cardAct);
    });
    for (const type of ['keydown', 'keyup', 'keypress']) {
        root.addEventListener(type, (e) => e.stopPropagation());
    }

    paintPanel(root, mesId, message, block);
    scrollToEnd(root.querySelector('.stphone-body'));
    return root;
}

// ---- 离得远的只读面板只占位，不画 ----
// 每个面板的消息区都是一块单独的滚动区域，浏览器要给它单开合成层。加载的楼层一多就是两三百层，
// 之后页面上不管哪里出一帧（在酒馆输入框里打字、主 AI 流式出字），都得把这些层过一遍。
// 所以离聊天区上下各两屏以外的只读面板交给 content-visibility 跳过，原地留一个同样高的空位，滚近了再照常画。
// 正在聊的那个面板不参与。
const FAR = 'stphone--far';
const FAR_SETTLE = 400; // 翻动停下这么久（毫秒），才把翻过去的面板收起来
let farWatch; // undefined：还没试过；null：这个浏览器用不了
const farFresh = new WeakSet(); // 刚交给观察器、还没听到第一次回报的面板
const farLeaving = new Set(); // 已经离远了、等翻动停下再收起来的面板
let farTimer = 0;

function farObserver() {
    if (farWatch !== undefined) return farWatch;
    const chat = document.getElementById('chat');
    // 认 content-visibility 却不认 contain-intrinsic-height 的旧内核留不住空位的高度，整套不用
    const able = chat && typeof IntersectionObserver === 'function' && typeof globalThis.CSSStyleSheet?.prototype.replaceSync === 'function'
        && globalThis.CSS?.supports?.('content-visibility', 'auto') && CSS.supports('contain-intrinsic-height', 'auto 1px');
    farWatch = able ? new IntersectionObserver(markFar, { root: chat, rootMargin: '200% 0px' }) : null;
    if (able) {
        // 这条规则不写进 style.css：html2canvas 这类截图工具会把页面连同样式表复制到一个屏幕外的 iframe 里再画，
        // 规则跟过去的话，带着标记的面板在那边照样被跳过，而且高度是错的（html2canvas 1.4.1 会截出一大截空白）。
        // 挂在 adoptedStyleSheets 上的样式表不在 DOM 里，复制不走，副本里的面板就照常画。
        // 用 auto 不用 hidden：万一标记没来得及摘，浏览器自己也会在滚到跟前时画出来。
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(`.${FAR} { content-visibility: auto; }`);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    if (able && typeof ResizeObserver === 'function') {
        // 聊天区变宽变窄（转屏、拖了聊天宽度）以后每个面板的高度都变了，记下的空位高度作废，全部重新量
        let width = -1;
        let timer = 0;
        new ResizeObserver(([entry]) => {
            const now = Math.round(entry.contentRect.width);
            if (width >= 0 && now !== width) {
                clearTimeout(timer);
                timer = setTimeout(syncFar, 200);
            }
            width = now;
        }).observe(chat);
    }
    return farWatch;
}

function markFar(entries) {
    // 一批里同一个面板可能有好几条，只认最后一条
    const settled = [];
    for (const { target, isIntersecting } of new Map(entries.map(entry => [entry.target, entry])).values()) {
        const first = farFresh.delete(target);
        if (!target.isConnected) {
            farWatch.unobserve(target);
            farLeaving.delete(target);
        } else if (isIntersecting) {
            farLeaving.delete(target);
            target.classList.remove(FAR);
        } else if (first) settled.push(target);
        else farLeaving.add(target);
    }
    // 刚画出来的（打开聊天、加载更多）离得远就马上收；
    // 翻动中翻过去的先记着，等停下来再一起收：正在翻的时候只干「把翻近的画出来」这一件事
    skipFar(settled);
    clearTimeout(farTimer);
    if (farLeaving.size) farTimer = setTimeout(() => {
        const panels = [...farLeaving];
        farLeaving.clear();
        skipFar(panels);
    }, FAR_SETTLE);
}

/** 把这些面板换成同样高的空位。先量完再统一改，免得量一个排一次版。 */
function skipFar(panels) {
    const sized = panels.filter(panel => panel.isConnected && !panel.classList.contains(FAR)).map(panel => [panel, panel.clientHeight]);
    for (const [panel, height] of sized) {
        if (!height) continue;
        // 浏览器记得上次画出来多高就用它记的，记不住才用这个数
        panel.style.containIntrinsicHeight = `auto ${height}px`;
        panel.classList.add(FAR);
    }
}

/** 面板放到页面上以后交给它盯着。能打字的那个不管：它就在眼前，输入栏还要跟着键盘动。 */
function watchFar(panel) {
    if (!getSettings().lazyPanels) return;
    if (panel.dataset.canReply && !panel.classList.contains('stphone--frozen')) return;
    const watch = farObserver();
    if (!watch) return;
    farFresh.add(panel);
    watch.observe(panel);
}

/** 要重画一个被跳过的面板：先让它照常画出来，下一帧再重新判断远近、重新记高度。 */
function wakeFar(panel) {
    if (!panel.classList.contains(FAR)) return;
    panel.classList.remove(FAR);
    farWatch?.unobserve(panel);
    watchFar(panel);
}

/** 不再盯任何面板（标记留给调用的地方自己收拾）。 */
function forgetFar() {
    farWatch?.disconnect();
    clearTimeout(farTimer);
    farLeaving.clear();
}

/** 设置里开关这一项，或者所有面板的高度一起变了（换了面板高度、聊天区变宽）以后，全部重新来一遍。 */
export function syncFar() {
    forgetFar();
    for (const panel of document.querySelectorAll('#chat .stphone')) {
        panel.classList.remove(FAR);
        watchFar(panel);
    }
}

function placePanels(textEl, panels) {
    const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
    const hits = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (SLOT_RE.test(node.nodeValue)) hits.push(node);
    }
    const placed = new Set();
    for (let node of hits) {
        for (let m = node.nodeValue.match(SLOT_RE); m; m = node.nodeValue.match(SLOT_RE)) {
            const panel = panels.get(Number(m[1]));
            const parent = node.parentElement;
            if (panel && !placed.has(panel) && parent !== textEl && parent.tagName === 'P' && parent.textContent.trim() === m[0]) {
                parent.replaceWith(panel);
                placed.add(panel);
                break;
            }
            const rest = node.splitText(m.index);
            rest.nodeValue = rest.nodeValue.slice(m[0].length);
            if (panel && !placed.has(panel)) {
                rest.parentNode.insertBefore(panel, rest);
                placed.add(panel);
            }
            node = rest;
        }
    }
    for (const panel of panels.values()) {
        if (!placed.has(panel)) textEl.append(panel);
    }
}

// ---- 代码块（状态栏之类）不重复猜语言 ----
// 酒馆画这一楼时已经给代码块上过色。没写语言的代码块，高亮库要把一百多种语言挨个试一遍，一块就是十几毫秒，
// 比画面板本身贵得多；正文重排以后同样的内容再猜一遍，结果还是那一种。
// 所以重排前记下每块猜出来的是什么，重排后直接写在新的代码块上，高亮库照着上色就行，画出来的东西不变。
const LANGUAGE_CLASS = /\blang(?:uage)?-/i; // 高亮库按这个认「写明了语言」，代码块自己和外面那层的 class 都算
const NO_LANGUAGE = 'language-undefined'; // 什么语言都不像的，高亮库留下的是这个
const PLAIN = 'language-plaintext';

/** @returns {Map<string, string>} 代码原文 → 上次猜出来的语言（class 名）。本来就写明语言的不记。 */
function codeLanguages(textEl) {
    const guessed = new Map();
    for (const code of textEl.querySelectorAll('pre code')) {
        const name = code.dataset.highlighted && [...code.classList].find(cls => cls.startsWith('language-'));
        if (!name) continue;
        const rest = `${[...code.classList].filter(cls => cls !== name).join(' ')} ${code.parentElement.className}`;
        if (!LANGUAGE_CLASS.test(rest)) guessed.set(code.textContent, name);
    }
    return guessed;
}

/**
 * 把猜过的语言告诉高亮库：暂时写在代码块外面那层上（高亮库两层的 class 都看），代码块自己不碰。
 * 返回一个函数，高亮完以后调一下把外面那层还原，这样代码块连属性的先后都和高亮库自己猜的时候一样。
 */
function hintCodeLanguages(textEl, guessed) {
    const hinted = [];
    if (guessed.size) {
        // 「什么都不像」不能原样写回去（会被当成不认识的语言而整块不上色），按纯文本上色，结果是一样的
        const canPlain = !!globalThis.hljs?.getLanguage?.('plaintext');
        for (const code of textEl.querySelectorAll('pre code')) {
            const outer = code.parentElement;
            const name = guessed.get(code.textContent);
            if (!name || LANGUAGE_CLASS.test(`${code.className} ${outer.className}`)) continue;
            const hint = name !== NO_LANGUAGE ? name : canPlain ? PLAIN : '';
            if (!hint) continue;
            hinted.push([code, outer, outer.getAttribute('class'), name]);
            outer.classList.add(hint);
        }
    }
    return () => {
        for (const [code, outer, before, name] of hinted) {
            if (before === null) outer.removeAttribute('class');
            else outer.setAttribute('class', before);
            if (name === NO_LANGUAGE) code.classList.replace(PLAIN, NO_LANGUAGE);
        }
    };
}

/**
 * 重画一楼。这一楼没有 <phone> 或正在被编辑时什么都不做。
 * @returns {boolean} 有没有画出面板
 */
export function renderFloor(mesId, mesEl = mesElement(mesId)) {
    const ctx = getContext();
    const message = ctx.chat[mesId];
    const textEl = mesEl?.querySelector('.mes_text');
    if (!message || !textEl) return false;
    if (!getSettings().enabled) return false;
    if (textEl.querySelector('.edit_textarea')) return false;
    const blocks = mayHaveBlocks(message.mes) ? findPhoneBlocks(message.mes) : [];
    if (!blocks.length) {
        plainFloors.set(mesEl, message.mes);
        return false;
    }
    plainFloors.delete(mesEl);

    // 正文其余部分照常走酒馆的格式化（markdown、正则、净化），<phone> 先换成占位符
    const display = message.extra?.display_text;
    const base = typeof display === 'string' && findPhoneBlocks(display).length === blocks.length ? display : message.mes;
    const marked = replaceBlocks(base, (b) => `\n\n${slotText(b.index)}\n\n`);
    const guessed = codeLanguages(textEl);
    textEl.innerHTML = ctx.messageFormatting(marked, message.name, message.is_system, message.is_user, mesId, {}, false);

    const panels = new Map(blocks.map((b) => [b.index, buildPanel(mesId, message, b)]));
    placePanels(textEl, panels);
    for (const panel of panels.values()) watchFar(panel);
    const tidyCode = hintCodeLanguages(textEl, guessed);
    try {
        highlightCode?.(mesEl);
    } catch (err) {
        console.debug('[互动手机] 代码块高亮失败', err);
    }
    tidyCode();
    return true;
}

/** 只更新一个面板的消息区；面板不在页面上（比如楼层没加载）就跳过。 */
export function refreshPanel(message, blockIndex) {
    const ctx = getContext();
    const mesId = ctx.chat.indexOf(message);
    if (mesId < 0) return;
    const root = mesElement(mesId)?.querySelector(`.stphone[data-block="${blockIndex}"]`);
    const block = findPhoneBlocks(message.mes)[blockIndex];
    if (!root || !block || isFeedBlock(block) !== root.classList.contains('stphone--feed') || block.screen !== (root.dataset.screen ?? '')) {
        renderFloor(mesId);
        return;
    }
    wakeFar(root);
    paintPanel(root, mesId, message, block);
}

// 酒馆上翻时会保留已加载的楼层。普通正文原样留在同一个节点上，就不再查子节点、解析标签。
const plainFloors = new WeakMap();
export function renderAll() {
    if (!getSettings().enabled) return;
    const { chat } = getContext();
    for (const mesEl of document.querySelectorAll('#chat .mes[mesid]')) {
        const id = Number(mesEl.getAttribute('mesid'));
        if (plainFloors.get(mesEl) === chat[id]?.mes || mesEl.querySelector('.stphone')) continue;
        renderFloor(id, mesEl);
    }
}

/**
 * 设置、通讯录变了以后，只把页面上已有的手机面板就地重画一遍。
 * 不重排整楼正文：楼里别的东西（状态栏、别的扩展画上去的内容）原样留着，输入框里打了一半的字也在。
 */
export function repaintPanels() {
    const ctx = getContext();
    for (const root of document.querySelectorAll('#chat .mes[mesid] .stphone[data-block]')) {
        const message = ctx.chat[Number(root.closest('.mes').getAttribute('mesid'))];
        if (message) refreshPanel(message, Number(root.dataset.block));
    }
}

/** 关掉插件时把画过的楼层还原成酒馆自己的渲染。 */
export function restoreAll() {
    const ctx = getContext();
    forgetFar();
    for (const mesEl of document.querySelectorAll('#chat .mes[mesid]')) {
        if (!mesEl.querySelector('.stphone')) continue;
        const mesId = Number(mesEl.getAttribute('mesid'));
        if (ctx.chat[mesId]) ctx.updateMessageBlock(mesId, ctx.chat[mesId]);
    }
}

function freezePanel(root) {
    painted.delete(root);
    previews.delete(root);
    if (root.classList.contains('stphone--group')) {
        const title = root.querySelector('.stphone-title');
        title?.classList.remove('stphone-title--tap');
        if (title) title.title = '';
    }
    root.querySelector('.stphone-actions')?.remove();
    root.classList.add('stphone--frozen');
    root.querySelector('.stphone-foot')?.remove();
    root.querySelectorAll('.stphone-retry, .stphone-waiting, .stphone-reroll').forEach(node => node.remove());
    root.querySelector('.stphone-tray')?.remove();
    root.querySelector('.stphone-hint')?.remove();
    // 旧楼里不能再解除拉黑、发朋友验证、通过申请
    root.querySelector('.stphone-relbar')?.remove();
    root.querySelectorAll('.stphone-rel-act').forEach((node) => node.remove());
    // 旧楼的转账和红包不能再点了
    root.querySelectorAll('.stphone-card-actions').forEach((node) => node.remove());
    root.querySelectorAll('[data-card-act]').forEach((node) => {
        delete node.dataset.cardAct;
        const sub = node.querySelector('.stphone-card-sub');
        if (sub?.textContent === '点一下拆开') sub.textContent = '未领取';
    });
    root.querySelector('.stphone-badge').textContent = '旧楼 · 只读';
    // 朋友圈：赞和评论的按钮是跟着动态一起画的，重画一遍就没了
    if (root.classList.contains('stphone--feed')) {
        const mesId = Number(root.closest('.mes')?.getAttribute('mesid'));
        const message = getContext().chat[mesId];
        const st = message && blockState(message, Number(root.dataset.block));
        if (st) st.target = null;
        if (message) refreshPanel(message, Number(root.dataset.block));
    }
}

/**
 * 只有最新一楼能回复。最新楼变了之后：旧楼的面板就地冻结，
 * 删楼后重新变成最新楼的那一楼重画成可回复。
 */
export function syncLiveFloor() {
    const latest = getContext().chat.length - 1;
    for (const root of document.querySelectorAll('#chat .mes[mesid] .stphone[data-can-reply]')) {
        const mesId = Number(root.closest('.mes').getAttribute('mesid'));
        const frozen = root.classList.contains('stphone--frozen');
        if (mesId !== latest && !frozen) {
            freezePanel(root);
            watchFar(root);
        }
        else if (mesId === latest && frozen) {
            // 只换这一个面板，不重排整楼（楼里别的扩展画的东西留着）
            const message = getContext().chat[mesId];
            const block = message && findPhoneBlocks(message.mes)[Number(root.dataset.block)];
            if (block) root.replaceWith(buildPanel(mesId, message, block));
            else renderFloor(mesId);
        }
    }
}
