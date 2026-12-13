// 表情包库：样子的描述 -> 生成好的图。同样的描述再发就直接用这张，不再生成（纯函数，库本身存在设置里）。
import { findImages, isLocalImageUrl, mayHaveBlocks } from './parser.js';

export const STICKER_BOOK_MAX = 200;

/** 认"同一个表情包"只看描述：去掉首尾空白，中间的空白压成一个，不分全角半角标点太细的差别就不管了。 */
export function stickerKey(desc) {
    return String(desc ?? '').replace(/\s+/g, ' ').trim();
}

/** 库里有没有这个表情包。 */
export function findSticker(book, desc) {
    const url = book && typeof book === 'object' ? book[stickerKey(desc)] : '';
    return isLocalImageUrl(url) ? url : '';
}

// 每楼只记带本地地址的表情包，不复制整段聊天。编辑和切换分支后按正文失效。
const stickersByFloor = new WeakMap();
const noStickers = [];
function floorStickers(message) {
    const text = message?.mes;
    if (!text) return noStickers;
    const cached = stickersByFloor.get(message);
    if (cached?.text === text) return cached.items;
    const items = mayHaveBlocks(text) ? findImages(text)
        .filter(t => t.sticker && isLocalImageUrl(t.url))
        .map(t => ({ key: stickerKey(t.desc), url: t.url })) : noStickers;
    stickersByFloor.set(message, { text, items });
    return items;
}

/**
 * 这段聊天里发过的同一个表情包（库被清过、或者是别的设备上生成的，聊天记录里还有）。
 * 从最近的楼往前找。
 */
export function findStickerInChat(chat, desc) {
    const key = stickerKey(desc);
    if (!key || !Array.isArray(chat)) return '';
    for (let i = chat.length - 1; i >= 0; i--) {
        for (const item of floorStickers(chat[i])) if (item.key === key) return item.url;
    }
    return '';
}

/**
 * 记一个表情包，返回新的库。最近用的排在后面，超过上限丢最早的。
 * @param {Record<string, string>} book
 */
export function rememberSticker(book, desc, url, max = STICKER_BOOK_MAX) {
    const key = stickerKey(desc);
    const next = { ...(book && typeof book === 'object' ? book : {}) };
    if (!key || !isLocalImageUrl(url)) return next;
    delete next[key];
    next[key] = url;
    const keys = Object.keys(next);
    for (const old of keys.slice(0, Math.max(0, keys.length - max))) delete next[old];
    return next;
}

/** 从库里拿掉一个（图片文件没了、或者 user 要重画）。 */
export function forgetSticker(book, desc) {
    const next = { ...(book && typeof book === 'object' ? book : {}) };
    delete next[stickerKey(desc)];
    return next;
}

/** 最近用过的几个，最新的在前：[{desc, url}] */
export function recentStickers(book, count = 12) {
    return Object.entries(book && typeof book === 'object' ? book : {})
        .filter(([, url]) => isLocalImageUrl(url))
        .slice(-count)
        .reverse()
        .map(([desc, url]) => ({ desc, url }));
}

/**
 * 一段对话里哪些图自动出：照片只出第一张（按张花钱）；表情包库里有的全都直接贴上（不花钱），
 * 库里没有的只出第一个。屏幕（微博、小红书……）的配图都出。
 * @param {{desc: string, url: string, sticker?: boolean}[]} images 候选的图，按顺序
 * @param {(desc: string) => boolean} known 这个表情包库里有没有
 * @returns {number[]} 要出的那几张在 images 里的序号
 */
export function autoPicks(images, known = () => false, { all = false } = {}) {
    const picks = [];
    let photo = false;
    let fresh = '';
    images.forEach((image, at) => {
        // 已经带着地址的不自动碰（不管是生成好的，还是模型自己编的外链）
        if (image.url) return;
        if (all) picks.push(at);
        else if (image.sticker) {
            // 和这次要画的那个是同一个表情包的，跟着一起贴（只画一次）
            if (known(image.desc) || (fresh && stickerKey(image.desc) === fresh)) picks.push(at);
            else if (!fresh) {
                fresh = stickerKey(image.desc);
                picks.push(at);
            }
        } else if (!photo) {
            photo = true;
            picks.push(at);
        }
    });
    return picks;
}
