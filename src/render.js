// 把楼层正文里的 <phone> 画成面板。mes 原文不动，只换这一楼 .mes_text 里的 DOM。

import { findPhoneBlocks, isLocalImageUrl, isMine, isUserOwner, parseLines, replaceBlocks } from './parser.js';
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
    if (!st) floor.set(blockIndex, (st = { draft: '', pending: null, preview: [], error: '', images: new Map() }));
    return st;
}

/** 这一楼换了内容（滑到别的 swipe、重 roll）：停掉还在等的回复，丢掉草稿和报错。 */
export function resetFloorState(message) {
    const floor = floorStates.get(message);
    if (!floor) return;
    for (const st of floor.values()) st.pending?.abort();
    floorStates.delete(message);
}

let handlers = { onSend() {}, onRetry() {}, onStop() {}, onImage() {}, onZoom() {} };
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
        const body = box.closest('.stphone-body');
        if (body && body.scrollHeight - body.scrollTop - body.clientHeight < img.clientHeight + 80) scrollToEnd(body);
    };
    box.append(img);
    return box;
}

function buildRows(lines, block, userName, { showNames, lastShown, images }) {
    const frag = document.createDocumentFragment();
    let shown = lastShown;
    for (const line of lines) {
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
        const bubble = line.image ? imageBubble(line, images ?? {}) : el('div', 'stphone-bubble', line.text);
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
    const ctx = getContext();
    const st = blockState(message, block.index);
    const lines = parseLines(block.body);
    const others = new Set(lines.concat(st.preview).filter((l) => l.type === 'msg' && !isMine(l, block, ctx.name1)).map((l) => l.sender));
    const showNames = others.size > 1 || (others.size === 1 && block.contact && !others.has(block.contact));

    const body = root.querySelector('.stphone-body');
    const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    // 已经加载过的图片节点留着复用，重画时不闪
    const pool = new Map([...body.querySelectorAll('.stphone-photo img')].map((img) => [img.getAttribute('src'), img]));
    const images = { st, pool, canGenerate: !!getSettings().imageEnabled };
    const main = buildRows(lines, block, ctx.name1, { showNames, lastShown: null, images });
    const children = [main.frag];
    if (!lines.length && !st.pending) children.push(el('div', 'stphone-note', '还没有消息'));
    if (st.pending) {
        const preview = buildRows(st.preview, block, ctx.name1, { showNames, lastShown: main.lastShown });
        children.push(preview.frag);
        if (!st.preview.some((l) => l.open)) children.push(typingRow());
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
    root.querySelector('.stphone-title').textContent = st.pending ? '对方正在输入…' : (block.contact || block.app);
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

function buildPanel(mesId, message, block) {
    const ctx = getContext();
    const st = blockState(message, block.index);
    const canReply = isUserOwner(block.owner, ctx.name1);
    const live = canReply && isLatestFloor(mesId);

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
        foot.append(host, send);
        root.append(foot, el('div', 'stphone-hint', '重 roll 这一楼会丢掉这里的短信'));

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
        const card = e.target.closest('.stphone-photo[data-img-desc]');
        if (card) handlers.onImage(message, block.index, card.dataset.imgDesc);
        const img = e.target.closest('.stphone-photo img');
        if (img) handlers.onZoom(img.getAttribute('src'), img.alt);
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
    if (typeof message.mes !== 'string' || !/<phone\b/i.test(message.mes)) return false;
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
    if (!root || !block) {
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
    root.querySelector('.stphone-hint')?.remove();
    root.querySelector('.stphone-badge').textContent = '旧楼 · 只读';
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
