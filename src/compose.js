// 把模型写的画面描述拼成真正发给生图接口的提示词：描述 + 画面里人物的固定长相 + 垫图说明 + 画风。
// 纯函数。正文里只存描述，画风和长相不进聊天记录。

// 只认明说是拍自己的图；「自己做的饭」这种不算
const SELFIE_RE = /自拍|selfie|对镜|本人/i;
const NAME_SPLIT_RE = /[\/、,，|]+/;
/** 一次请求最多带几张参考图（画笺的上限） */
export const MAX_REFERENCES = 4;

/** "斯长留/长留/老斯" -> ['斯长留', '长留', '老斯'] */
export function splitNames(value) {
    return String(value ?? '').split(NAME_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
}

/**
 * 画面里有谁：描述里提到名字（或别名）的；自拍类的图再算上发图的人。
 * 只写了长相或只选了垫图的条目都算，两样都没有的不算。
 * @param {string} desc 画面描述
 * @param {{name: string, look?: string, ref?: string}[]} looks 配好的人物
 * @param {string} [sender] 发这张图的人
 * @returns {{name: string, look: string, ref: string}[]}
 */
export function matchLooks(desc, looks, sender = '') {
    const text = String(desc ?? '').toLowerCase();
    const who = String(sender ?? '').trim().toLowerCase();
    const selfie = SELFIE_RE.test(text);
    const hits = [];
    for (const entry of Array.isArray(looks) ? looks : []) {
        const look = String(entry?.look ?? '').trim();
        const ref = String(entry?.ref ?? '').trim();
        const names = splitNames(entry?.name);
        if ((!look && !ref) || !names.length) continue;
        const lower = names.map((n) => n.toLowerCase());
        const mentioned = lower.some((n) => text.includes(n));
        const isSender = selfie && !!who && lower.includes(who);
        if (mentioned || isSender) hits.push({ name: names[0], look, ref });
    }
    return hits;
}

/**
 * 几份人物名单合成一份：排在前面的名单优先，后面名单里和前面重名的人不要（同一份名单里的不管）。
 * 用来让「这张卡的人物」盖过「所有卡通用」里同名的那条。
 * @param {...{name: string, look?: string, ref?: string}[]} lists
 */
export function mergeLooks(...lists) {
    const taken = new Set();
    const merged = [];
    for (const list of lists) {
        const mine = [];
        for (const entry of Array.isArray(list) ? list : []) {
            const names = splitNames(entry?.name).map((n) => n.toLowerCase());
            if (!names.length || names.some((n) => taken.has(n))) continue;
            mine.push(...names);
            merged.push(entry);
        }
        for (const name of mine) taken.add(name);
    }
    return merged;
}

/**
 * 画面里的人各自垫哪组参考图、实际能带几张。按人物顺序排，总共最多 MAX_REFERENCES 张，同一组不重复带。
 * @param {{name: string, ref: string}[]} hits matchLooks 的结果
 * @param {{sets?: {id: string, count: number, useReferences?: boolean}[], character?: string}} overview 画笺的参考图组清单
 * @param {boolean} balanced 画笺支持逐组限张时才按轮分配
 * @returns {{name: string, set: string, count: number}[]} set 是发给画笺的那个值（组 id 或 'character'）
 */
export function planReferences(hits, overview, balanced = false) {
    const sets = Array.isArray(overview?.sets) ? overview.sets : [];
    const used = new Set();
    const plan = [];
    let left = MAX_REFERENCES;
    for (const hit of Array.isArray(hits) ? hits : []) {
        if (!hit?.ref || left <= 0 || plan.length >= MAX_REFERENCES) continue;
        const follow = hit.ref === 'character';
        const set = sets.find((s) => s.id === (follow ? overview?.character : hit.ref));
        // 「跟随角色卡」照画笺那组的「自动带上」开关走；点名的组不看开关
        if (!set || used.has(set.id) || (follow && set.useReferences === false)) continue;
        const count = Math.min(Number(set.count) || 0, left);
        if (count <= 0) continue;
        used.add(set.id);
        if (!balanced) left -= count;
        plan.push({ name: hit.name, set: hit.ref, count });
    }
    if (balanced && plan.length > 1) {
        // 分轮分配，再按原人物顺序提交成组的图，保证提示词编号对应实际位置。
        const limits = plan.map(entry => entry.count);
        plan.forEach(entry => { entry.count = 0; });
        let remaining = MAX_REFERENCES;
        for (let round = 0; round < MAX_REFERENCES && remaining; round++) {
            for (const [i, entry] of plan.entries()) {
                if (remaining && entry.count < limits[i]) {
                    entry.count++;
                    remaining--;
                }
            }
        }
    }
    return plan;
}

function numbered(from, count) {
    return Array.from({ length: count }, (_, i) => from + i).join('、');
}

/** 告诉生图模型哪几张参考图是谁、该参考什么。没有参考图返回空串。 */
export function referenceHint(plan) {
    const list = (Array.isArray(plan) ? plan : []).filter((p) => p.count > 0);
    if (!list.length) return '';
    const rule = '只参考人物的脸和发型，画面内容和画风以文字为准。';
    if (list.length === 1) return `参考图是${list[0].name}的长相，${rule}`;
    let at = 1;
    const parts = list.map((p) => {
        const text = `第 ${numbered(at, p.count)} 张是${p.name}`;
        at += p.count;
        return text;
    });
    return `参考图：${parts.join('，')}。${rule}`;
}

/**
 * @param {string} desc 画面描述
 * @param {object} [opts]
 * @param {string} [opts.sender] 发这张图的人
 * @param {string} [opts.style] 画风，接在每张图后面
 * @param {{name: string, look?: string, ref?: string}[]} [opts.looks] 人物长相
 * @param {{name: string, count: number}[]} [opts.references] 这次带的参考图（planReferences 的结果）
 * @returns {string}
 */
export function composeImagePrompt(desc, { sender = '', style = '', looks = [], references = [] } = {}) {
    const parts = [String(desc ?? '').trim()];
    for (const hit of matchLooks(desc, looks, sender)) {
        if (hit.look) parts.push(`${hit.name}的长相：${hit.look}`);
    }
    parts.push(referenceHint(references));
    parts.push(String(style ?? '').trim());
    return parts.filter(Boolean).join('\n');
}

/**
 * 系统会自动补长相的人物名字（每人取第一个名字），告诉回短信的模型这些人不用描述长相。
 * @param {boolean} [withRefs] 只选了垫图、没写长相的也算（只有用画笺出图时垫图才生效）
 */
export function lookNames(looks, withRefs = false) {
    return (Array.isArray(looks) ? looks : [])
        .filter((entry) => String(entry?.look ?? '').trim() || (withRefs && String(entry?.ref ?? '').trim()))
        .map((entry) => splitNames(entry?.name)[0])
        .filter(Boolean);
}
