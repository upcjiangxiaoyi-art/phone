// 保存按聊天串行。第一批立即写，写盘期间的改动共用一次尾写，各自等待所属那批。
export function saveQueue(write) {
    const queues = new WeakMap();
    return (chat, message) => {
        let q = queues.get(chat);
        if (!q) {
            q = { tail: Promise.resolve() };
            queues.set(chat, q);
        }
        if (!q.next) {
            const batch = new Set();
            q.next = batch;
            q.tail = q.tail.catch(() => {}).then(() => {
                q.next = null;
                return write(chat, batch);
            });
        }
        q.next.add(message);
        return q.tail;
    };
}

export function panelKey(block, swipe, user) {
    return block && JSON.stringify([swipe, user, block.app, block.owner, block.contact, block.screen, block.members]);
}

// 编辑楼层后只恢复能唯一对应的草稿。重复的同名面板必须连正文也相符。
export function matchDrafts(old, blocks, swipe, user) {
    const matches = new Map();
    const keys = blocks.map(b => panelKey(b, swipe, user));
    for (const [i, st] of old) {
        if (!st.key) continue;
        const same = blocks.filter(b => keys[b.index] === st.key);
        const exact = same.filter(b => b.body === st.body);
        const peers = [...old.values()].filter(s => s.key === st.key);
        const target = same.length === 1 && peers.length === 1 ? same[0]
            : exact.length === 1 && peers.filter(s => s.body === st.body).length === 1 ? exact[0] : null;
        if (target) matches.set(target.index, { st, unchanged: i === target.index && target.body === st.body });
    }
    return matches;
}
