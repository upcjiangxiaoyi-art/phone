// 列表与续聊都从当前分支读取，不另存消息。成员不同的同名群分开。
import { deliveredLines, findPhoneBlocks, floorSummary, formatLine, parseLines, stripImageUrls } from './parser.js';

export function threadKey({ app, contact, members = [] }) {
    return JSON.stringify([app, contact, [...new Set(members)].sort()]);
}

// 只从当前分支按时间顺序读群名变动。最初的 key 继续用于置顶，旧标签和新标签都能找到它。
// 同名私聊、不同应用和不同成员互不影响。两个已经存在的群不能通过改名合并。
const directories = new WeakMap();
const stamps = new WeakMap();
function groupStamp(ctx, id) {
    const message = ctx.chat[id];
    if (!message || message.is_system) return '';
    const summary = floorSummary(message, ctx.name1);
    if (!summary.entries.length) return '';
    if (!stamps.has(summary)) {
        const groups = summary.entries.filter(e => e.group).map(e => [e.app, e.contact, e.members, e.renames]);
        stamps.set(summary, groups.length ? JSON.stringify(groups) : '');
    }
    return stamps.get(summary);
}

// 普通发言、图片回填不重建整份索引。手改、换分支、删楼和换人设时核对各楼已有解析。
export function groupDirectory(ctx, last = ctx.chat.length - 1) {
    const cached = directories.get(ctx.chat);
    if (cached?.marks.length === last + 1) {
        let i = 0;
        while (i <= last && cached.marks[i] === groupStamp(ctx, i)) i++;
        if (i > last) return cached.groups;
    }
    const marks = [];
    const groups = new Map();
    for (let id = 0; id <= last; id++) {
        marks.push(groupStamp(ctx, id));
        if (!marks[id]) continue;
        for (const item of floorSummary(ctx.chat[id], ctx.name1).entries) {
            if (!item.group || !item.members.length) continue;
            const key = threadKey(item);
            let group = groups.get(key);
            if (!group) {
                group = { key, name: item.contact, aliases: new Set([item.contact]) };
                groups.set(key, group);
            }
            for (const name of item.renames ?? []) {
                const next = threadKey({ ...item, contact: name });
                if (groups.has(next) && groups.get(next) !== group) continue;
                groups.set(next, group);
                group.aliases.add(name);
                group.name = name;
            }
        }
    }
    directories.set(ctx.chat, { marks, groups });
    return groups;
}

// 操作前重新核对群成员和原名；同一个群可以改回以前用过的名字。
export function groupAt(ctx, index) {
    const message = ctx.chat.at(-1);
    const item = floorSummary(message, ctx.name1).entries.find(e => e.index === index);
    if (!item?.group || !item.members.length) return null;
    const groups = groupDirectory(ctx);
    const group = groups.get(threadKey(item));
    if (!group) return null;
    return {
        ...group,
        members: item.members,
        conflict(name) {
            const taken = groups.get(threadKey({ ...item, contact: name }));
            return taken && taken !== group;
        },
    };
}

export function* threadRefs(ctx, before = ctx.chat.length, target = null) {
    let groups;
    for (let id = before - 1; id >= 0; id--) {
        const message = ctx.chat[id];
        if (!message || message.is_system) continue;
        const { entries } = floorSummary(message, ctx.name1);
        for (let i = entries.length - 1; i >= 0; i--) {
            const item = entries[i];
            if (target && (item.app !== target.app || item.group !== target.group)) continue;
            const rawKey = threadKey(item);
            if (target) {
                if (!sameThread(item, target)) continue;
                yield { ...item, id, key: rawKey };
                continue;
            }
            if (item.group) groups ??= groupDirectory(ctx);
            const group = item.group && groups.get(rawKey);
            yield group ? { ...item, id, rawKey, key: group.key, contact: group.name, aliases: group.aliases }
                : { ...item, id, key: rawKey };
        }
    }
}

export function sameThread(item, target) {
    if (item.app !== target.app || item.group !== target.group) return false;
    if (!item.group) return item.contact === target.contact;
    if (item.contact !== target.contact && !target.aliases?.has(item.contact)) return false;
    return threadKey({ ...item, contact: target.contact }) === threadKey(target);
}

export function readThread(ctx, ref, delivered = false) {
    const message = ctx.chat[ref.id];
    const entry = floorSummary(message, ctx.name1).entries.find(e => e.index === ref.index);
    if (!entry || message.is_system || threadKey(entry) !== (ref.rawKey ?? ref.key)) return [];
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
