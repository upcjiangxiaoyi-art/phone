// 列表与续聊都从当前分支读取，不另存消息。成员不同的同名群分开。
import { deliveredLines, findPhoneBlocks, floorSummary, formatLine, parseLines, stripImageUrls } from './parser.js';

export function threadKey({ app, contact, members = [] }) {
    return JSON.stringify([app, contact, [...new Set(members)].sort()]);
}

export function* threadRefs(ctx, before = ctx.chat.length, target = null) {
    for (let id = before - 1; id >= 0; id--) {
        const message = ctx.chat[id];
        if (!message || message.is_system) continue;
        const { entries } = floorSummary(message, ctx.name1);
        for (let i = entries.length - 1; i >= 0; i--) {
            const item = entries[i];
            if (target && (item.app !== target.app || item.contact !== target.contact)) continue;
            const key = threadKey(item);
            if (target && key !== threadKey(target)) continue;
            yield { ...item, id, key };
        }
    }
}

export function readThread(ctx, ref, delivered = false) {
    const message = ctx.chat[ref.id];
    const entry = floorSummary(message, ctx.name1).entries.find(e => e.index === ref.index);
    if (!entry || message.is_system || threadKey(entry) !== ref.key) return [];
    const lines = parseLines(findPhoneBlocks(message.mes)[ref.index].body);
    return (delivered ? deliveredLines(lines) : lines).map(l => stripImageUrls(l.type === 'msg' ? formatLine(l) : l.text));
}

// 最近正文没有这段对话时，从最早的剧情位置借字符，保留完整的最新楼和消息。
export function rememberThread(ctx, before, view, parts) {
    if (!view.contact || before <= 0 || parts.length < 2) return;
    const budget = Math.min(420, parts.slice(0, -1).join('\n\n').length);
    if (budget < 7) return;
    for (const ref of threadRefs(ctx, before, view)) {
        const lines = readThread(ctx, ref, true);
        if (!lines.length) continue;
        let excerpt = '';
        for (const line of lines.slice(-6).reverse()) {
            const next = line + (excerpt ? '\n' + excerpt : '');
            if (next.length + 4 > budget) break;
            excerpt = next;
        }
        if (!excerpt) return;
        const intro = '上次：' + excerpt;
        let space = 0;
        while (parts.length > 1 && space < intro.length + 2) space += parts.shift().length + 2;
        parts.unshift(intro);
        return;
    }
}

// 只限制给回信模型的超长线程，正文、历史和本轮连续发送的消息保持完整。
export function trimThread(rows, start, limit = 6000) {
    let used = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
        used += rows[i].length + 1;
        if (used > limit && i < start - 1 && i < rows.length - 2) return ['（早前消息略）', ...rows.slice(i + 1)].join('\n');
    }
    return rows.join('\n');
}
