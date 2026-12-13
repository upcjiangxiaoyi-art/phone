// 只在撤销提示有效时，暂存自动认名改动过的片段。不会存进聊天元数据。
import { findPhoneBlocks } from './parser.js';
import { cleanWas } from './names.js';
import { splitNames } from './compose.js';

const signature = entry => entry && JSON.stringify([entry.name, entry.nick || '', cleanWas(entry.was)]);
const owner = (list, name) => list.find(e => splitNames(e.name).includes(name));

export function aliasUndo(name, aliases, before, after) {
    const original = owner(before, name);
    const expected = signature(owner(after, name));
    const edits = [];
    return {
        name, aliases,
        record(message, next) {
            const src = message.mes;
            const changed = findPhoneBlocks(next);
            for (const b of findPhoneBlocks(src)) {
                const c = changed[b.index];
                if (!aliases.includes(b.contact) || c?.contact !== name) continue;
                edits.push({ message, swipe: message.swipe_id, index: b.index,
                    from: src.slice(b.start, b.bodyEnd).trimEnd(), to: next.slice(c.start, c.bodyEnd).trimEnd() });
            }
        },
        restore(list, chat) {
            const entry = owner(list, name);
            if (!entry || signature(entry) !== expected) return null;
            const updates = new Map();
            for (const { message, swipe, index, from, to } of edits) {
                if (!chat.includes(message)) continue;
                if (swipe !== message.swipe_id) return null;
                const src = updates.get(message) ?? message.mes;
                const block = findPhoneBlocks(src)[index];
                if (!block || !src.startsWith(to, block.start)) return null;
                const end = block.start + to.length;
                if (end < block.bodyEnd && !/^\s*(?:\n|$)/.test(src.slice(end, block.bodyEnd))) return null;
                updates.set(message, src.slice(0, block.start) + from + src.slice(end));
            }
            const contacts = list.filter(e => e !== entry || original || entry.remark).map(e =>
                e === entry ? { ...e, nick: original?.nick ?? '', was: cleanWas(original?.was) } : e);
            return { contacts, updates };
        },
    };
}
