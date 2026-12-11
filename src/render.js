// 把楼层正文里的 <phone> 画成面板。mes 原文不动，只换这一楼 .mes_text 里的 DOM。

import { parseFeed } from './feed.js';
import { DEFAULT_GREETING, ME, findPhoneBlocks, formatCard, isFeedBlock, isLocalImageUrl, isMine, isUserOwner, mayHaveBlocks, parseAmount, parseLines, replaceBlocks, splitMentions } from './parser.js';
import { parseScreen } from './screens.js';
import { renderScreen } from './screenview.js';
import { getContext, getSettings } from './settings.js';

const slotText = (i) => `STPHONESLOT${i}Z`;
const SLOT_RE = /STPHONESLOT(\d+)Z/;
const TIME_GAP_MIN = 5;

/** 每条消息对象上挂的临时状态（草稿、等待中、报错），不进存档。 */
const floorStates = new WeakMap();

export function blockState(message, blockIndex) {
    let floor = floorStates.get(message);
    if (!floor) floorStates.set(message, (floor = new Map()));
    let st = floor.get(blockIndex);
    if (!st) floor.set(blockIndex, (st = { draft: '', pending: null, waiting: null, preview: [], error: '', images: new Map(), voices: new Map(), target: null, feedPost: -1 }));
    return st;
}

/** 这一楼换了内容（滑到别的 swipe、重 roll）：停掉还在等的回复，丢掉草稿和报错。 */
export function resetFloorState(message) {
    const floor = floorStates.get(message);
    if (!floor) return;
    for (const st of floor.values()) {
        st.pending?.abort();
        // 还在等 user 说完的也不等了
        clearTimeout(st.waiting?.timer);
        st.waiting = null;
    }
    floorStates.delete(message);
}

let handlers = { onSend() {}, onTyping() {}, onReplyNow() {}, onRetry() {}, onStop() {}, onImage() {}, onZoom() {}, onCard() {}, async onSendPhoto() {}, onLike() {}, onComment() {} };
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

/**
 * 图片消息的气泡。有本地地址就显示图；没有就显示描述卡片，
 * 开了生图时点一下卡片可以（重新）生成。
 */
function imageBubble(line, { st, pool, canGenerate }) {
    const { desc, url } = line.image;
    const box = el('div', 'stphone-bubble stphone-photo');
    const card = () => {
        const state = st?.images.get(desc);
        box.classList.add('stphone-photo--empty');
        box.replaceChildren(el('div', 'stphone-photo-desc', `🖼 ${desc}`));
        let status = '';
        if (state?.pending) status = '图片生成中…';
        else if (state?.error) status = `生成失败：${state.error}${canGenerate ? '（点这里重试）' : ''}`;
        else if (canGenerate) status = '点这里生成图片';
        if (status) box.append(el('div', 'stphone-photo-status', status));
        if (state?.pending) box.classList.add('stphone-photo--pending');
        else if (canGenerate) box.dataset.imgDesc = desc;
    };
    if (!isLocalImageUrl(url)) {
        card();
        return box;
    }
    let img = pool?.get(url);
    if (img) {
        pool.delete(url);
    } else {
        img = el('img');
        img.alt = desc;
        img.title = desc;
        img.decoding = 'async';
        img.src = url;
    }
    // 图片文件没了（或者地址是 AI 自己编的）就退回描述卡片
    img.onerror = card;
    img.onload = () => {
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
        foot = `${wechat ? '微信转账' : '转账'} · ${status}`;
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

/** 普通文字气泡；消息里的 @某人 单独包一层，点到 user 的再加一个类。 */
function textBubble(text, names, userName) {
    const bubble = el('div', 'stphone-bubble');
    const parts = splitMentions(text, names, [ME, userName].filter(Boolean));
    if (parts.length === 1 && !parts[0].at) {
        bubble.textContent = text;
        return bubble;
    }
    for (const part of parts) {
        if (!part.at) bubble.append(part.text);
        else bubble.append(el('span', `stphone-at${part.me ? ' stphone-at--me' : ''}`, part.text));
    }
    return bubble;
}

function buildRows(lines, block, userName, { showNames, lastShown, images, actionable = false, names = [], voices = null }) {
    const voiceOpen = !!getSettings().voiceShowText;
    const frag = document.createDocumentFragment();
    let shown = lastShown;
    for (const [index, line] of lines.entries()) {
        if (line.type === 'note') {
            frag.append(el('div', 'stphone-note', line.text));
            continue;
        }
        const t = minutesOf(line.time);
        if (t !== null && (shown === null || Math.abs(t - shown) >= TIME_GAP_MIN)) {
            frag.append(el('div', 'stphone-time', line.time));
            shown = t;
        }
        const mine = isMine(line, block, userName);
        const row = el('div', `stphone-row ${mine ? 'stphone-row--me' : 'stphone-row--them'}`);
        if (line.open) row.classList.add('stphone-row--open');
        const wrap = el('div', 'stphone-msg');
        if (!mine && showNames) wrap.append(el('div', 'stphone-name', line.sender));
        let bubble;
        if (line.image) bubble = imageBubble(line, images ?? {});
        else if (line.card?.kind === 'voice') bubble = voiceBubble(line, { open: voices?.get(index) ?? voiceOpen, index: voices ? index : null });
        else if (line.card) bubble = cardBubble(line, { mine, app: block.app, index, actionable });
        else bubble = textBubble(line.text, names, userName);
        if (line.time && !line.image) bubble.title = line.time;
        wrap.append(bubble);
        row.append(wrap);
        frag.append(row);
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
    const st = blockState(message, block.index);
    const lines = parseLines(block.body);
    const others = new Set(lines.concat(st.preview).filter((l) => l.type === 'msg' && !isMine(l, block, ctx.name1)).map((l) => l.sender));
    const group = isGroup(block, lines.concat(st.preview), ctx.name1);
    const showNames = group || (others.size === 1 && block.contact && !others.has(block.contact));
    const names = roster(block, lines.concat(st.preview), ctx.name1);
    root.classList.toggle('stphone--group', group);

    const body = root.querySelector('.stphone-body');
    const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    // 已经加载过的图片节点留着复用，重画时不闪
    const pool = new Map([...body.querySelectorAll('.stphone-photo img')].map((img) => [img.getAttribute('src'), img]));
    const images = { st, pool, canGenerate: !!getSettings().imageEnabled };
    // 只有还能回复的面板（最新一楼、user 自己的手机）才能收款、拆红包
    const actionable = !!root.dataset.canReply && !root.classList.contains('stphone--frozen');
    const main = buildRows(lines, block, ctx.name1, { showNames, lastShown: null, images, actionable, names, voices: st.voices });
    const children = [main.frag];
    if (!lines.length && !st.pending) children.push(el('div', 'stphone-note', '还没有消息'));
    if (st.pending) {
        const preview = buildRows(st.preview, block, ctx.name1, { showNames, lastShown: main.lastShown, names });
        children.push(preview.frag);
        if (!st.preview.some((l) => l.open)) children.push(typingRow());
    }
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
    if (st.error && !st.pending) {
        const err = el('div', 'stphone-error');
        err.append(el('span', '', `没收到回复：${st.error}`));
        const retry = el('button', 'stphone-retry', '重试');
        retry.type = 'button';
        err.append(retry);
        children.push(err);
    }
    body.replaceChildren(...children);

    root.classList.toggle('stphone--busy', !!st.pending);
    root.classList.toggle('stphone--waiting', !!st.waiting && !st.pending);
    // 群聊标题后面带人数（名单里没写 user 的话把 user 也算上）
    const headcount = block.members.length ? `（${block.members.length + (block.members.some((n) => n === ME || n === ctx.name1) ? 0 : 1)}）` : '';
    root.querySelector('.stphone-title').textContent = st.pending ? (group ? '有人正在输入…' : '对方正在输入…') : `${block.contact || block.app}${headcount}`;
    const sendBtn = root.querySelector('.stphone-send');
    if (sendBtn) {
        sendBtn.textContent = st.pending ? '停止' : '发送';
        sendBtn.classList.toggle('stphone-send--stop', !!st.pending);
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
textarea:focus {
    border-color: var(--stphone-accent);
}
textarea::placeholder {
    color: var(--stphone-muted);
    opacity: 0.8;
}
`;

function autosize(input) {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 96)}px`;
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
function buildTray(send, members, mention, sendPhoto) {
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
        const error = el('div', 'stphone-tray-error');
        const ok = el('button', 'stphone-tray-ok', '发图片');
        const back = el('button', 'stphone-tray-back', '取消');
        ok.type = 'button';
        back.type = 'button';
        let file = null;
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
            if (!file) {
                error.textContent = '先选一张图片';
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
        note.addEventListener('input', () => {
            error.textContent = '';
        });
        note.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                submit();
            }
        });
        const buttons = el('div', 'stphone-tray-buttons');
        buttons.append(back, ok);
        const hint = el('div', 'stphone-tray-hint', vision ? '对方会真的看到这张图（回短信的模型要能看图）' : '没开识图：对方看不到图，只知道你写的这句话');
        box.append(el('div', 'stphone-tray-title', '📷 图片'), picker, pick, note, hint, error, buttons);
        tray.replaceChildren(box);
    };
    const menu = () => {
        const row = el('div', 'stphone-tray-menu');
        const photo = el('button', 'stphone-tray-chip');
        photo.type = 'button';
        photo.append(el('span', 'stphone-tray-icon', '📷'), el('span', '', '图片'));
        photo.addEventListener('click', photoForm);
        row.append(photo);
        for (const item of COMPOSE) {
            const chip = el('button', 'stphone-tray-chip');
            chip.type = 'button';
            chip.append(el('span', 'stphone-tray-icon', item.icon), el('span', '', item.label));
            chip.addEventListener('click', () => form(item));
            row.append(chip);
        }
        tray.replaceChildren(row);
        const people = members();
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
    return { tray, toggle };
}

// ───────── 朋友圈 ─────────

/** 名字 -> 0~359 的色相：没有头像的人用首字加底色，同一个人每次颜色一样。 */
function hueOf(name) {
    let h = 0;
    for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) % 360;
    return h;
}

/** 酒馆里有这个人的头像就用：角色卡的头像，或者 user 当前人设的头像。 */
function avatarUrl(name, mine) {
    const ctx = getContext();
    try {
        if (typeof ctx.getThumbnailUrl !== 'function') return '';
        if (mine) {
            const id = Object.entries(ctx.powerUserSettings?.personas ?? {}).find(([, n]) => n === ctx.name1)?.[0];
            return id ? ctx.getThumbnailUrl('persona', id) : '';
        }
        const who = ctx.characters?.find((c) => c.name === name);
        return who?.avatar && who.avatar !== 'none' ? ctx.getThumbnailUrl('avatar', who.avatar) : '';
    } catch {
        return '';
    }
}

function avatarNode(name, mine, pool) {
    const box = el('div', 'stphone-avatar', [...String(name)][0] ?? '?');
    box.style.setProperty('--stphone-avatar-hue', String(hueOf(name)));
    const url = avatarUrl(name, mine);
    if (!url) return box;
    let img = pool?.get(url)?.pop();
    if (!img) {
        img = el('img');
        img.alt = '';
        img.decoding = 'async';
        img.src = url;
    }
    // 头像文件没了就露出下面的首字
    img.onerror = () => img.remove();
    box.append(img);
    return box;
}

/** 评论框（只有能回复的朋友圈有）：点「评论」或点某条评论才出来。 */
const feedComposers = new WeakMap();

function paintFeed(root, mesId, message, block) {
    const ctx = getContext();
    const st = blockState(message, block.index);
    const { posts } = parseFeed(block.body);
    const live = !!root.dataset.canReply && !root.classList.contains('stphone--frozen');
    const body = root.querySelector('.stphone-body');
    // 已经加载过的图片和头像留着复用，重画时不闪
    const pool = new Map([...body.querySelectorAll('.stphone-photo img')].map((img) => [img.getAttribute('src'), img]));
    const faces = new Map();
    for (const img of body.querySelectorAll('.stphone-avatar img')) {
        const key = img.getAttribute('src');
        if (faces.has(key)) faces.get(key).push(img);
        else faces.set(key, [img]);
    }
    const images = { st, pool, canGenerate: !!getSettings().imageEnabled };
    const isMe = (name) => name === ME || name === ctx.name1;
    const show = (name) => (name === ME ? ctx.name1 || ME : name);
    const who = (name) => el('span', 'stphone-post-who', show(name));
    const commentNode = (c, { replyable }) => {
        const row = el('div', 'stphone-post-comment');
        row.append(who(c.sender));
        if (c.to) row.append(' 回复 ', who(c.to));
        row.append(`：${c.text}`);
        if (c.open) row.classList.add('stphone-post-comment--open');
        if (replyable && !isMe(c.sender)) {
            row.dataset.replyTo = c.sender;
            row.title = '点一下回复';
        }
        return row;
    };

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
                for (const c of st.preview) social.append(commentNode(c, { replyable: false }));
                const wait = el('div', 'stphone-post-wait stphone-typing');
                const dots = el('span', 'stphone-bubble');
                dots.append(el('i'), el('i'), el('i'));
                const stop = el('button', 'stphone-feed-stop', '停止');
                stop.type = 'button';
                wait.append(dots, stop);
                social.append(wait);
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
        item.append(avatarNode(show(post.sender), isMe(post.sender), faces), main);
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
    const st = blockState(message, block.index);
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
                input.placeholder = target.to ? `回复 ${target.to}…` : `评论 ${poster === ME ? '自己的动态' : poster}…`;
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
            input.value = '';
            now.draft = '';
            now.target = null;
            autosize(input);
            foot.hidden = true;
            handlers.onComment(message, block.index, post, text, to);
        };
        input.addEventListener('input', () => {
            st.draft = input.value;
            autosize(input);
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
        if (card) handlers.onImage(message, block.index, card.dataset.imgDesc);
        const img = e.target.closest('.stphone-photo img');
        if (img) handlers.onZoom(img.getAttribute('src'), img.alt);
        if (e.target.closest('.stphone-retry')) handlers.onRetry(message, block.index);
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
    const st = blockState(message, block.index);
    const body = root.querySelector('.stphone-body');
    // 已经加载过的图片和头像留着复用，重画时不闪
    const pool = new Map([...body.querySelectorAll('.stphone-photo img')].map((img) => [img.getAttribute('src'), img]));
    const faces = new Map();
    for (const img of body.querySelectorAll('.stphone-avatar img')) {
        const key = img.getAttribute('src');
        if (faces.has(key)) faces.get(key).push(img);
        else faces.set(key, [img]);
    }
    const images = { st, pool, canGenerate: !!getSettings().imageEnabled };
    const top = body.scrollTop;
    body.replaceChildren(...renderScreen(block.screen, parseScreen(block.screen, block.body), {
        photo: (image) => imageBubble({ image }, images),
        avatar: (name) => avatarNode(name || '?', !!name && name === ctx.name1, faces),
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
        if (card) handlers.onImage(message, block.index, card.dataset.imgDesc);
        const img = e.target.closest('.stphone-photo img');
        if (img) handlers.onZoom(img.getAttribute('src'), img.alt);
    });
    paintScreen(root, message, block);
    return root;
}

function buildPanel(mesId, message, block) {
    if (block.screen) return buildScreenPanel(mesId, message, block);
    if (isFeedBlock(block)) return buildFeedPanel(mesId, message, block);
    const ctx = getContext();
    const st = blockState(message, block.index);
    const canReply = isUserOwner(block.owner, ctx.name1);
    const live = canReply && isLatestFloor(mesId);

    let mention = null;
    const root = el('div', 'stphone');
    root.dataset.app = block.app;
    root.dataset.block = String(block.index);
    if (canReply) root.dataset.canReply = '1';
    if (!live) root.classList.add('stphone--frozen');

    const head = el('div', 'stphone-head');
    head.append(el('span', 'stphone-app', block.app), el('span', 'stphone-title', block.contact || block.app));
    head.append(el('span', 'stphone-badge', live ? '' : (canReply ? '旧楼 · 只读' : '只读')));
    root.append(head, el('div', 'stphone-body'));

    if (live) {
        const foot = el('div', 'stphone-foot');
        // 输入框放进 shadow root：别的扩展（比如画笺）看到楼层正文里有 textarea 会当成"这一楼正在被编辑"而不敢动它
        const host = el('div', 'stphone-input-host');
        const shadow = host.attachShadow({ mode: 'open' });
        const input = el('textarea', 'stphone-input');
        input.setAttribute('part', 'input');
        input.rows = 1;
        input.placeholder = '发消息…';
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
        const { tray, toggle } = buildTray((text) => {
            if (blockState(message, block.index).pending) return false;
            handlers.onSend(message, block.index, text);
            return true;
        }, people, (name) => mention(name), async (file, caption) => {
            if (blockState(message, block.index).pending) throw new Error('对方正在回消息，等一下再发');
            await handlers.onSendPhoto(message, block.index, file, caption);
        });
        const plus = el('button', 'stphone-plus', '＋');
        plus.type = 'button';
        plus.title = '图片、语音、定位、转账、红包、音乐、链接';
        plus.addEventListener('click', toggle);
        foot.append(plus, host, send);
        // user 自己发起的对话记在 user 楼层里，那里没有重 roll
        root.append(tray, foot);
        if (!message.is_user) root.append(el('div', 'stphone-hint', '重 roll 这一楼会丢掉这里的短信'));

        const submit = () => {
            if (blockState(message, block.index).pending) return;
            const text = input.value;
            if (!text.trim()) return;
            input.value = '';
            st.draft = '';
            autosize(input);
            handlers.onSend(message, block.index, text);
        };
        input.addEventListener('input', () => {
            st.draft = input.value;
            autosize(input);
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
        if (e.target.closest('.stphone-retry')) handlers.onRetry(message, block.index);
        if (e.target.closest('.stphone-reply-now')) handlers.onReplyNow(message, block.index);
        const card = e.target.closest('.stphone-photo[data-img-desc]');
        if (card) handlers.onImage(message, block.index, card.dataset.imgDesc);
        const img = e.target.closest('.stphone-photo img');
        if (img) handlers.onZoom(img.getAttribute('src'), img.alt);
        // 群聊里点别人的名字 = @他
        const who = e.target.closest('.stphone-name');
        if (who && mention && root.classList.contains('stphone--group') && !root.classList.contains('stphone--frozen')) mention(who.textContent);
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

/**
 * 重画一楼。这一楼没有 <phone> 或正在被编辑时什么都不做。
 * @returns {boolean} 有没有画出面板
 */
export function renderFloor(mesId) {
    const ctx = getContext();
    const message = ctx.chat[mesId];
    const mesEl = mesElement(mesId);
    const textEl = mesEl?.querySelector('.mes_text');
    if (!message || !textEl) return false;
    if (!getSettings().enabled) return false;
    if (textEl.querySelector('.edit_textarea')) return false;
    if (!mayHaveBlocks(message.mes)) return false;
    const blocks = findPhoneBlocks(message.mes);
    if (!blocks.length) return false;

    // 正文其余部分照常走酒馆的格式化（markdown、正则、净化），<phone> 先换成占位符
    const display = message.extra?.display_text;
    const base = typeof display === 'string' && findPhoneBlocks(display).length === blocks.length ? display : message.mes;
    const marked = replaceBlocks(base, (b) => `\n\n${slotText(b.index)}\n\n`);
    textEl.innerHTML = ctx.messageFormatting(marked, message.name, message.is_system, message.is_user, mesId, {}, false);

    const panels = new Map(blocks.map((b) => [b.index, buildPanel(mesId, message, b)]));
    placePanels(textEl, panels);
    try {
        highlightCode?.(mesEl);
    } catch (err) {
        console.debug('[互动手机] 代码块高亮失败', err);
    }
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
    paintPanel(root, mesId, message, block);
}

/** 扫一遍已经加载到页面上、还没画过的楼层。 */
export function renderAll() {
    for (const mesEl of document.querySelectorAll('#chat .mes[mesid]')) {
        if (!mesEl.querySelector('.stphone')) renderFloor(Number(mesEl.getAttribute('mesid')));
    }
}

/** 关掉插件时把画过的楼层还原成酒馆自己的渲染。 */
export function restoreAll() {
    const ctx = getContext();
    for (const mesEl of document.querySelectorAll('#chat .mes[mesid]')) {
        if (!mesEl.querySelector('.stphone')) continue;
        const mesId = Number(mesEl.getAttribute('mesid'));
        if (ctx.chat[mesId]) ctx.updateMessageBlock(mesId, ctx.chat[mesId]);
    }
}

function freezePanel(root) {
    root.classList.add('stphone--frozen');
    root.querySelector('.stphone-foot')?.remove();
    root.querySelector('.stphone-tray')?.remove();
    root.querySelector('.stphone-hint')?.remove();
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
        if (mesId !== latest && !frozen) freezePanel(root);
        else if (mesId === latest && frozen) renderFloor(mesId);
    }
}
