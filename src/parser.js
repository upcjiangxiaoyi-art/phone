// <phone> 标签的解析与写回。纯函数，不依赖酒馆和 DOM，方便单测。

export const ME = '我';

const PHONE_RE = /<phone\b([^>]*)>([\s\S]*?)<\/phone\s*>/gi;
const ATTR_RE = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|“([^”]*)”|([^\s"'>]+))/g;
const TIMED_LINE_RE = /^[[【]\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*[\]】]\s*([^:：]{1,24}?)\s*[:：]\s*(.*)$/;
const PLAIN_LINE_RE = /^([^:：\s[\]【】][^:：]{0,23}?)\s*[:：]\s*(.*)$/;

const IMAGE_RE = /^[[【]\s*(?:图片|照片|image)\s*[:：]\s*([\s\S]*?)\s*[\]】](?:\(\s*([^()\s]*)\s*\))?$/i;
const IMAGE_URL_RE = /([[【]\s*(?:图片|照片|image)\s*[:：][^\]】\n]*[\]】])\([^()\s]*\)/gi;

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

/**
 * 找出正文里所有闭合的 <phone> 块。没闭合的（比如还在流式输出）不算。
 */
export function findPhoneBlocks(text) {
    const blocks = [];
    for (const m of String(text ?? '').matchAll(PHONE_RE)) {
        const openEnd = m.index + m[0].indexOf('>') + 1;
        const attrs = parseAttrs(m[1]);
        blocks.push({
            index: blocks.length,
            start: m.index,
            end: m.index + m[0].length,
            bodyStart: openEnd,
            bodyEnd: openEnd + m[2].length,
            body: m[2],
            app: attrs.app || '手机',
            owner: attrs.owner || '',
            contact: attrs.contact || '',
            attrs,
        });
    }
    return blocks;
}

/**
 * 图片消息写成 [图片：画面描述]，生成后在后面接上地址：[图片：画面描述](/user/images/...)。
 * @returns {{desc: string, url: string} | null}
 */
export function parseImage(text) {
    const m = String(text ?? '').trim().match(IMAGE_RE);
    if (!m || !m[1]) return null;
    let url = m[2] ?? '';
    try {
        url = decodeURI(url);
    } catch { /* 不是合法编码就原样用 */ }
    return { desc: m[1], url };
}

export function formatImage(desc, url = '') {
    const clean = String(desc ?? '').replace(/[\]】\r\n]+/g, ' ').trim();
    const link = url ? `(${encodeURI(url).replace(/\(/g, '%28').replace(/\)/g, '%29')})` : '';
    return `[图片：${clean}]${link}`;
}

/** 只显示存在酒馆本地的图，AI 自己编的外链不加载。 */
export function isLocalImageUrl(url) {
    const u = String(url ?? '');
    return /^\/?[^/\\:?#][^:?#\\]*\.(png|jpe?g|webp|gif)$/i.test(u) && !u.includes('..');
}

/** 给模型看的文本里不带图片地址，省 token 也免得它学着编链接。 */
export function stripImageUrls(text) {
    return String(text ?? '').replace(IMAGE_URL_RE, '$1');
}

function withImage(line) {
    const image = parseImage(line.text);
    if (image) line.image = image;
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
        const rows = block.body.split('\n');
        const at = rows.findIndex((row) => {
            const line = parseLine(row);
            return line?.image && line.image.desc === desc && !isLocalImageUrl(line.image.url);
        });
        if (at < 0) continue;
        const line = parseLine(rows[at]);
        rows[at] = formatLine({ ...line, text: formatImage(desc, url) });
        return src.slice(0, block.bodyStart) + rows.join('\n') + src.slice(block.bodyEnd);
    }
    return null;
}

/**
 * 编辑后块的序号可能变了：优先按原序号找，对不上就按 app + contact 找。
 */
export function locateBlock(text, blockIndex, ref) {
    const blocks = findPhoneBlocks(text);
    const same = (b) => b && b.contact === ref.contact && b.app === ref.app;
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

function stripWrappers(raw) {
    let s = String(raw ?? '');
    s = s.replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    s = s.replace(/^[\s\S]*<\/(think|thinking|reasoning)\s*>/i, '');
    const inner = findPhoneBlocks(s);
    if (inner.length) s = inner.map((b) => b.body).join('\n');
    s = s.replace(/<\/?phone\b[^>]*>?/gi, '');
    s = s.replace(/^\s*```[\w-]*\s*$/gm, '');
    return s;
}

/**
 * 把独立 API 的输出整理成对方的消息行。
 * - 模型代写的"我"行直接丢掉
 * - 没带名字的行算作 contact 说的
 * - 没带时间、而线程本身有时间的，接着线程最后一条往后排
 */
export function parseReply(raw, { contact, meNames = [ME], threadLines = [], maxLines = 8, partial = false } = {}) {
    const me = new Set(meNames.filter(Boolean));
    const rows = stripWrappers(raw).split(/\r?\n/);
    // 流式时最后一行可能还没写完，单独标出来给界面用
    const tailOpen = partial && rows.length > 0 && !/\n\s*$/.test(String(raw ?? ''));
    const base = lastTime(threadLines);
    const out = [];
    let dropped = 0;
    let clock = base;
    rows.forEach((row, i) => {
        const parsed = parseLine(row);
        if (!parsed) return;
        let line;
        if (parsed.type === 'msg') {
            if (me.has(parsed.sender)) {
                dropped++;
                return;
            }
            line = { type: 'msg', time: parsed.time, sender: parsed.sender, text: sanitizeText(parsed.text) };
        } else {
            // 流式途中还没写到冒号的半行，比如 "[22:59] 斯长"，先不显示
            if (partial && tailOpen && i === rows.length - 1 && /^[[【]/.test(parsed.text)) return;
            line = { type: 'msg', time: '', sender: contact || '对方', text: sanitizeText(parsed.text) };
        }
        if (!line.text) return;
        // 模型发的图片消息只留描述，地址等真的生成出来再补
        const image = parseImage(line.text);
        if (image) {
            line.text = formatImage(image.desc);
            line.image = { desc: parseImage(line.text).desc, url: '' };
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
    return { lines: out.slice(0, maxLines), dropped };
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
