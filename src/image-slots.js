// 每张图绑定到发起时的手机、位置和发送人。同一段里也可能有多张同名的「自拍」。
import { findImages, findPhoneBlocks, formatImage, formatLine, isFeedBlock, parseLine } from './parser.js';
import { parseFeed } from './feed.js';
import { parseFields, screenImages, setPicUrl } from './screens.js';

export function blockImages(block) {
    if (!block) return [];
    if (block.screen) return screenImages(block.screen, block.body);
    if (isFeedBlock(block)) {
        return parseFeed(block.body).posts.flatMap(post => post.images.map((image, offset) => ({
            ...image, sender: post.sender, post: post.index, offset, time: post.time, text: post.text,
        })));
    }
    const images = [];
    for (const [row, raw] of block.body.split('\n').entries()) {
        const line = parseLine(raw);
        if (line?.image) images.push({ ...line.image, row, sender: line.sender, time: line.time });
    }
    return images;
}

export function imageTarget(message, index, desc, slot) {
    const block = findPhoneBlocks(message.mes)[index];
    const images = blockImages(block);
    const at = slot ?? images.findIndex(img => img.desc === desc && !img.url);
    const image = images[at];
    if (!image || image.desc !== desc) return null;
    const { app, owner, contact, members, screen } = block;
    const key = JSON.stringify([message.swipe_id ?? 0, index, app, owner, contact, members, screen, at, image]);
    return { key, index, at, image };
}

export function writeImage(message, ref, url) {
    const { index, at, image } = ref;
    if (imageTarget(message, index, image.desc, at)?.key !== ref.key) return null;
    const src = message.mes;
    const block = findPhoneBlocks(src)[index];
    let body;
    if (block.screen) {
        const field = parseFields(block.screen, block.body).filter(f => f.key === 'Pic' && f.value)[at];
        if (!field) return null;
        const next = setPicUrl(block.screen, block.body.slice(field.start, field.end), image.desc, url);
        if (!next) return null;
        body = block.body.slice(0, field.start) + next + block.body.slice(field.end);
    } else {
        const rows = block.body.split('\n');
        if (isFeedBlock(block)) {
            const post = parseFeed(block.body).posts[image.post];
            const part = rows.slice(post.row, post.headEnd + 1).join('\n');
            const hit = findImages(part)[image.offset];
            if (!hit || hit.desc !== image.desc || hit.url !== image.url) return null;
            rows.splice(post.row, post.headEnd - post.row + 1,
                part.slice(0, hit.start) + formatImage(image.desc, url) + part.slice(hit.end));
        } else {
            rows[image.row] = formatLine({ ...image, text: formatImage(image.desc, url) });
        }
        body = rows.join('\n');
    }
    return src.slice(0, block.bodyStart) + body + src.slice(block.bodyEnd);
}
