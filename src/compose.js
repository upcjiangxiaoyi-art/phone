// 把模型写的画面描述拼成真正发给生图接口的提示词：描述 + 画面里人物的固定长相 + 画风。
// 纯函数。正文里只存描述，画风和长相不进聊天记录。

// 只认明说是拍自己的图；「自己做的饭」这种不算
const SELFIE_RE = /自拍|selfie|对镜|本人/i;
const NAME_SPLIT_RE = /[\/、,，|]+/;

/** "斯长留/长留/老斯" -> ['斯长留', '长留', '老斯'] */
export function splitNames(value) {
    return String(value ?? '').split(NAME_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
}

/**
 * 画面里有谁：描述里提到名字（或别名）的；自拍类的图再算上发图的人。
 * @param {string} desc 画面描述
 * @param {{name: string, look: string}[]} looks 配好的人物长相
 * @param {string} [sender] 发这张图的人
 */
export function matchLooks(desc, looks, sender = '') {
    const text = String(desc ?? '').toLowerCase();
    const who = String(sender ?? '').trim().toLowerCase();
    const selfie = SELFIE_RE.test(text);
    const hits = [];
    for (const entry of Array.isArray(looks) ? looks : []) {
        const look = String(entry?.look ?? '').trim();
        const names = splitNames(entry?.name);
        if (!look || !names.length) continue;
        const lower = names.map((n) => n.toLowerCase());
        const mentioned = lower.some((n) => text.includes(n));
        const isSender = selfie && !!who && lower.includes(who);
        if (mentioned || isSender) hits.push({ name: names[0], look });
    }
    return hits;
}

/**
 * @param {string} desc 画面描述
 * @param {object} [opts]
 * @param {string} [opts.sender] 发这张图的人
 * @param {string} [opts.style] 画风，接在每张图后面
 * @param {{name: string, look: string}[]} [opts.looks] 人物长相
 * @returns {string}
 */
export function composeImagePrompt(desc, { sender = '', style = '', looks = [] } = {}) {
    const parts = [String(desc ?? '').trim()];
    for (const hit of matchLooks(desc, looks, sender)) {
        parts.push(`${hit.name}的长相：${hit.look}`);
    }
    const tail = String(style ?? '').trim();
    if (tail) parts.push(tail);
    return parts.filter(Boolean).join('\n');
}

/** 配了长相的人物名字（每人取第一个名字），告诉回短信的模型这些人不用描述长相。 */
export function lookNames(looks) {
    return (Array.isArray(looks) ? looks : [])
        .filter((entry) => String(entry?.look ?? '').trim())
        .map((entry) => splitNames(entry?.name)[0])
        .filter(Boolean);
}
