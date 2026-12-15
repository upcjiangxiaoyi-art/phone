// 每张图绑定到发起时的手机、发送人和"第几张"。同一段里也可能有多张同名的「自拍」。
// 等图的时候正文还会变（user 接着回消息、评论、点赞，别的图先生成好……），
// 所以写回时重新找一遍这张图，不要求它还在原来那一行。
import { UNSEEN, findImages, findPhoneBlocks, formatImage, formatLine, isFeedBlock, isLocalImageUrl, parseLine } from './parser.js';
import { parseFeed } from './feed.js';
import { parseFields, screenImages, setPicUrl } from './screens.js';

export function blockImages(block) {
    if (!block) return [];
    if (block.screen) return screenImages(block.screen, block.body);
    if (isFeedBlock(block)) {
        return parseFeed(block.body).posts.flatMap(post => post.images.map((image, offset) => ({
            ...image, sender: post.sender, post: post.index, offset, time: post.time, text: post.text,
            row: post.imageRows[offset],
            // 同一行里的第几张（动态正文里夹着好几张图的时候）
            inRow: post.imageRows.slice(0, offset).filter(row => row === post.imageRows[offset]).length,
        })));
    }
    const images = [];
    for (const [row, raw] of block.body.split('\n').entries()) {
        const line = parseLine(raw);
        if (line?.inline) line.inline.forEach(({ desc, url, sticker }, inRow) => {
            images.push({ desc, url, ...(sticker ? { sticker } : {}), inRow, row, sender: line.sender, time: line.time });
        });
        if (line?.image) images.push({ ...line.image, row, sender: line.sender, time: line.time });
    }
    return images;
}

const twinOf = (image) => (other) => other.desc === image.desc && other.sender === image.sender
    && !!other.sticker === !!image.sticker;
const sameBlock = (ref) => (b) => !!b && b.app === ref.app && b.owner === ref.owner && b.contact === ref.contact && b.screen === ref.screen
    && JSON.stringify(b.members) === JSON.stringify(ref.members);

/**
 * 发起生图时记下这张图是谁：哪个 swipe、哪个手机、谁发的、同名图里的第几张。
 * slot 是它在这个块所有图片里的序号；没给、或者对不上描述（面板是旧的）就按描述找第一张还没出图的。
 */
export function imageTarget(message, index, desc, slot) {
    const block = findPhoneBlocks(message.mes)[index];
    const images = blockImages(block);
    let at = Number.isInteger(slot) ? slot : -1;
    if (images[at]?.desc !== desc) at = images.findIndex(img => img.desc === desc && !isLocalImageUrl(img.url));
    const image = images[at];
    if (!image) return null;
    const { app, owner, contact, members, screen } = block;
    return {
        swipe: message.swipe_id ?? 0, index, at, image,
        nth: images.slice(0, at).filter(twinOf(image)).length,
        block: { app, owner, contact, members, screen },
    };
}

/**
 * 图生成好了，回头找它该写到哪。
 * @returns {{block: object, at: number, image: object} | {reason: 'branch' | 'gone' | 'filled'}}
 *   branch：这一楼已经换成别的 swipe；gone：这张图的描述不在了（被编辑、被删）；filled：已经有图了，不用再写
 */
export function locateImage(message, ref) {
    if ((message.swipe_id ?? 0) !== ref.swipe) return { reason: 'branch' };
    const blocks = findPhoneBlocks(message.mes);
    const same = sameBlock(ref.block);
    const twin = twinOf(ref.image);
    // 还是发起时的样子（一般是空的；模型自己编的外链也算）
    const open = (img) => img.url === ref.image.url;
    let filled = false;
    for (const block of [blocks[ref.index], ...blocks.filter(b => b.index !== ref.index)]) {
        if (!same(block)) continue;
        const twins = blockImages(block).map((image, at) => ({ image, at })).filter(t => twin(t.image));
        if (!twins.length) continue;
        // 先认"同名图里的第几张"；那一张没了（前面的被删了）再认剩下还空着的
        const hit = twins[ref.nth] ?? twins.find(t => open(t.image));
        if (hit && open(hit.image)) return { block, ...hit };
        filled = true;
    }
    return { reason: filled ? 'filled' : 'gone' };
}

/** 把生成好的图写到它原来那条图片消息上，返回新的楼层正文；写不了（见 locateImage）返回 null。 */
export function writeImage(message, ref, url) {
    const spot = locateImage(message, ref);
    if (spot.reason) return null;
    const { block, at, image } = spot;
    const src = message.mes;
    let body;
    if (block.screen) {
        const field = parseFields(block.screen, block.body).filter(f => f.key === 'Pic' && f.value)[at];
        if (!field) return null;
        const next = setPicUrl(block.screen, block.body.slice(field.start, field.end), image.desc, url);
        if (!next) return null;
        body = block.body.slice(0, field.start) + next + block.body.slice(field.end);
    } else {
        const rows = block.body.split('\n');
        if (isFeedBlock(block) || image.inRow != null) {
            const hit = findImages(rows[image.row])[image.inRow];
            if (!hit || hit.desc !== image.desc) return null;
            rows[image.row] = rows[image.row].slice(0, hit.start) + formatImage(image.desc, url, image.sticker) + rows[image.row].slice(hit.end);
        } else {
            rows[image.row] = formatLine({ ...image, text: formatImage(image.desc, url, image.sticker) });
        }
        body = rows.join('\n');
    }
    return src.slice(0, block.bodyStart) + body + src.slice(block.bodyEnd);
}

// 只给本轮附图。用原消息对象对应的图序号定位，即使两张图的文件名一样也各自回填。
export function photoPlan(images, eligible, enabled) {
    const pending = images.filter(image => image.desc === UNSEEN && isLocalImageUrl(image.url));
    const selected = enabled ? pending.filter(image => eligible.has(image)).slice(-3) : [];
    return {
        photos: selected.map(image => image.url),
        attached: new Set(selected),
        slots: images.flatMap((image, at) => image.desc === UNSEEN && isLocalImageUrl(image.url)
            ? [{ at, url: image.url, order: selected.indexOf(image) }] : []),
    };
}

// 成功时才消耗这一轮。失败和中止时原文不动，重试仍能看到图。
export function finishPhotos(text, index, slots, seen, post = undefined) {
    if (!slots.length) return text;
    const block = findPhoneBlocks(text)[index];
    const images = blockImages(block).filter(img => img.post === post);
    const rows = block.body.split('\n');
    for (const { at, url, order } of slots) {
        const image = images[at];
        if (image?.url !== url || image.desc !== UNSEEN) continue;
        const desc = order < 0 || !seen[order] || seen[order] === UNSEEN ? '图片' : seen[order];
        const raw = rows[image.row];
        const hit = findImages(raw)[image.inRow ?? 0];
        if (hit?.url !== url || hit.desc !== UNSEEN) continue;
        rows[image.row] = raw.slice(0, hit.start) + formatImage(desc, url, image.sticker) + raw.slice(hit.end);
    }
    return text.slice(0, block.bodyStart) + rows.join('\n') + text.slice(block.bodyEnd);
}
