// 通讯录：每个人在手机上的网名、user 给 TA 改的备注。
// 纯函数，不碰酒馆。正文里的 <phone> 标签永远写本名（认人、长相、拉黑都靠它），这里只管"显示成什么"。
import { splitNames } from './compose.js';
import { ME } from './parser.js';

const MAX_NAME = 24;

/** 网名、备注里放不得的字：换行、尖括号、引号、方括号（会搅乱标签和系统提示）。 */
export function cleanName(value) {
    return String(value ?? '').replace(/[\r\n<>"[\]【】]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

/**
 * 这个名字是通讯录里的哪一条：先按本名（可以写别名，用 / 隔开），再按网名、备注
 * （主 AI 偶尔会把网名、备注直接写进标签里）。
 * @param {{name: string, nick?: string, remark?: string}[]} book
 */
export function findContact(book, name) {
    const key = String(name ?? '').trim();
    const list = Array.isArray(book) ? book : [];
    if (!key) return null;
    return list.find((entry) => splitNames(entry?.name).includes(key))
        ?? list.find((entry) => cleanName(entry?.nick) === key || cleanName(entry?.remark) === key)
        ?? null;
}

/**
 * 手机上显示成什么名字。
 * user 自己的手机上：备注 > 网名 > 本名。别人的手机上看不到 user 起的备注，只有网名。
 * user 自己：网名 > 本名。
 * @param {object} [o]
 * @param {object[]} [o.book] 通讯录
 * @param {string} [o.userName] user 的本名
 * @param {string} [o.myNick] user 自己的网名
 * @param {boolean} [o.own] 这是不是 user 自己的手机
 */
export function displayName(name, { book = [], userName = '', myNick = '', own = true } = {}) {
    const key = String(name ?? '').trim();
    if (!key) return '';
    if (key === ME || (userName && key === userName)) return cleanName(myNick) || userName || key;
    const entry = findContact(book, key);
    if (!entry) return key;
    return (own && cleanName(entry.remark)) || cleanName(entry.nick) || key;
}

/** 模型把发送者写成了网名或备注时，换回本名用的对照表。只收这次允许说话的人。 */
export function senderAliases(book, allowed = []) {
    const map = new Map();
    for (const real of allowed) {
        const entry = findContact(book, real);
        if (!entry || !splitNames(entry.name).includes(real)) continue;
        for (const alias of [cleanName(entry.nick), cleanName(entry.remark), ...splitNames(entry.name)]) {
            if (alias && alias !== real && !allowed.includes(alias) && !map.has(alias)) map.set(alias, real);
        }
    }
    return map;
}

const named = (book) => (Array.isArray(book) ? book : [])
    .map((entry) => ({ name: splitNames(entry?.name)[0] ?? '', nick: cleanName(entry?.nick), remark: cleanName(entry?.remark) }))
    .filter((entry) => entry.name && (entry.nick || entry.remark));

/**
 * 给主 AI 看的通讯录：谁的网名是什么、user 给谁改了什么备注。没东西可说时返回空字符串。
 */
export function bookPrompt(book, { userName = '', myNick = '' } = {}) {
    const user = userName || 'user';
    const rows = named(book).map((entry) => `- ${entry.name}：${[entry.nick && `网名「${entry.nick}」`, entry.remark && `${user} 给的备注「${entry.remark}」`].filter(Boolean).join('；')}`);
    const mine = cleanName(myNick);
    if (!rows.length && !mine) return '';
    return [
        '<手机通讯录>',
        `${user} 手机上各人的名字。网名是各人自己起的，谁看到的都是它；备注是 ${user} 自己改的，只有 ${user} 的手机上看得到，对方并不知道，除非亲眼看到 ${user} 的手机。`,
        ...rows,
        mine && `${user} 自己的网名：「${mine}」`,
        `这些名字只在正文叙述里自然地用：${user} 手机上亮起来的是备注，没有备注的是网名；别人搜到、看到的是网名。<phone> 标签里的 contact、members 和每一行的发送者照旧写本名，不要写网名和备注。`,
        '</手机通讯录>',
    ].filter(Boolean).join('\n');
}

/**
 * 给回短信的模型看的：只有网名（备注是 user 私下起的，对方不知道）。没有网名时返回空字符串。
 * @param {string[]} people 这段对话里除了"我"以外的人（本名）
 */
export function nickRule(book, people, myNick = '') {
    const parts = [];
    for (const real of people) {
        const entry = findContact(book, real);
        const nick = entry && splitNames(entry.name).includes(real) ? cleanName(entry.nick) : '';
        if (nick) parts.push(`「${real}」的网名是「${nick}」`);
    }
    const mine = cleanName(myNick);
    if (mine) parts.push(`"我"的网名是「${mine}」`);
    if (!parts.length) return '';
    return `网名：这个 app 上${parts.join('，')}。网名是各人自己起的，聊天里可以提到、拿来调侃。消息行开头的发送者照旧写本名，不要写网名。`;
}

/** 模型起的网名：去掉思考、引号、解释，只要第一行。 */
export function tidyNick(raw) {
    const text = String(raw ?? '').replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').trim();
    const first = text.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';
    return cleanName(first.replace(/^(?:网名|昵称)\s*[:：]\s*/, '').replace(/^[「『“"'‘《]+|[」』”"'’》]+$/g, ''));
}
