// 通讯录：每个人在手机上的网名、user 给 TA 改的备注。
// 纯函数，不碰酒馆。正文里的 <phone> 标签永远写本名（认人、长相、拉黑都靠它），这里只管"显示成什么"。
import { splitNames } from './compose.js';
import { ME } from './parser.js';

const MAX_NAME = 24;

/** 网名、备注里放不得的字：换行、尖括号、引号、方括号（会搅乱标签和系统提示）。 */
export function cleanName(value) {
    return String(value ?? '').replace(/[\r\n<>"[\]【】]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

// 联系人第一格是稳定账号名。人物只用于身份/记忆和外貌，绝不参与会话归并。
export function accountFields(entry) {
    if (!entry) return {};
    const person = cleanName(entry.person);
    // 仅指定头像也能生效，不必把普通联系人改成独立账号。
    const fields = person ? { person } : {};
    for (const key of person ? ['face', 'myHandle', 'tone', 'avatarName'] : ['avatarName']) {
        const value = String(entry[key] ?? '').replace(/[\r\n<>{}]/g, ' ').trim().slice(0, key === 'tone' ? 80 : 24);
        if (value) fields[key] = value;
    }
    return fields;
}

export function accountRule(book, people) {
    const rows = [];
    for (const e of book) {
        if (!e?.person) continue;
        const id = splitNames(e.name)[0];
        if (!id || (people && !people.includes(id))) continue;
        rows.push(`${id} 属于 ${e.person}` + (e.tone ? `（${e.tone}）` : '')
            + (e.myHandle ? `，此号认识的“我”叫${e.myHandle}` : '')
            + (e.face ? `，发自拍使用${e.face}的照片` : ''));
    }
    return rows.length ? `账号幕后设定：${rows.join('；')}。同一人物记得自身经历。身份按剧情保密，不得凭此识破对方马甲或泄露其他账号私聊。contact、members、发言及动态署名均用对应固定账号名，改昵称不改账号名。` : '';
}

const MAX_WAS = 30;

/** 用过的网名、别名：只留字，去掉空的和重复的，最多留最近的 30 个。 */
export function cleanWas(raw) {
    const out = [];
    for (const item of Array.isArray(raw) ? raw : []) {
        const nick = cleanName(item);
        if (nick && !out.includes(nick)) out.push(nick);
    }
    return out.slice(-MAX_WAS);
}

/**
 * 这个名字是通讯录里的哪一条：先按本名（可以写别名，用 / 隔开），再按网名、备注
 * （主 AI 偶尔会把网名、备注直接写进标签里），最后按以前用过的网名（改名之前写下的旧楼）。
 * @param {{name: string, nick?: string, remark?: string, was?: string[]}[]} book
 */
export function findContact(book, name) {
    const key = String(name ?? '').trim();
    const list = Array.isArray(book) ? book : [];
    if (!key) return null;
    return list.find((entry) => entry?.person && splitNames(entry.name)[0] === key)
        ?? list.find((entry) => splitNames(entry?.name).includes(key))
        ?? list.find((entry) => cleanName(entry?.nick) === key || cleanName(entry?.remark) === key)
        ?? list.find((entry) => cleanWas(entry?.was).includes(key))
        ?? null;
}

/**
 * 标签里写的名字到底是谁：是本名就原样返回；是某个人的网名、备注、用过的网名，返回那个人的本名；
 * 通讯录里没有这个人，也原样返回。
 */
export function realName(book, name) {
    const key = String(name ?? '').trim();
    const entry = findContact(book, key);
    if (!entry) return key;
    const names = splitNames(entry.name);
    return names.includes(key) ? key : (names[0] ?? key);
}

/** 给这个人换网名，旧的记进"用过的网名"里：以后旧楼里写着旧网名的，还认得出是 TA。直接改 entry。 */
export function setNick(entry, nick) {
    const next = cleanName(nick);
    const old = cleanName(entry.nick);
    const was = cleanWas(entry.was).filter((item) => item !== next);
    if (old && old !== next && !was.includes(old)) was.push(old);
    entry.nick = next;
    entry.was = was.slice(-MAX_WAS);
    return entry;
}

/**
 * user 手动说"这个名字其实是 TA"：把 alias 记成 target 的别名（放进用过的网名里），返回新的名单。
 * target 还不在通讯录里就加一条；alias 就是 TA 的本名、现在的网名、备注时不用记。
 * @returns {object[]} 新的名单（不改传进来的）
 */
export function addAlias(raw, target, alias) {
    const list = (Array.isArray(raw) ? raw : []).map((entry) => ({ ...entry }));
    const name = String(target ?? '').trim();
    const other = cleanName(alias);
    if (!name || !other || name === other) return list;
    let entry = list.find((item) => splitNames(item.name).includes(name));
    if (!entry) {
        entry = { name, nick: '', remark: '' };
        list.push(entry);
    }
    if (splitNames(entry.name).includes(other) || cleanName(entry.nick) === other || cleanName(entry.remark) === other) return list;
    entry.was = cleanWas([...cleanWas(entry.was).filter((item) => item !== other), other]);
    return list;
}

/**
 * user 手动合并：alias 这个名字其实是 target。记成别名；alias 自己在通讯录里占着一条的（以前被当成一个人），
 * 那一条并进 target：它的网名、用过的网名都算 target 用过的，备注 target 没有才拿过来。
 * @returns {object[]} 新的名单（不改传进来的）
 */
export function mergeInto(raw, target, alias) {
    const name = String(target ?? '').trim();
    const other = cleanName(alias);
    const list = (Array.isArray(raw) ? raw : []).map((entry) => ({ ...entry }));
    if (!name || !other || name === other) return list;
    if (list.some(e => e.person && splitNames(e.name).includes(other))) throw new Error('独立账号不能作为别名合并，请先解除关联');
    const ghost = list.find((entry) => splitNames(entry.name).includes(other) && !splitNames(entry.name).includes(name));
    if (ghost && splitNames(ghost.name).length > 1) throw new Error(`「${other}」是通讯录里「${ghost.name}」的别名，先到设置的通讯录里把它拿掉`);
    if (ghost) list.splice(list.indexOf(ghost), 1);
    const next = addAlias(list, name, other);
    const owner = next.find((entry) => splitNames(entry.name).includes(name));
    if (ghost && owner) {
        const mine = [cleanName(owner.nick), cleanName(owner.remark), ...splitNames(owner.name)];
        owner.was = cleanWas([...cleanWas(ghost.was), cleanName(ghost.nick), ...cleanWas(owner.was)].filter((item) => item && !mine.includes(item)));
        if (!cleanName(owner.remark) && cleanName(ghost.remark)) owner.remark = cleanName(ghost.remark);
    }
    return mendBook(next).list;
}

/** 名字的"样子"：一串数字算一个 #。「166000」和「289000」一个样子，「存款166000」和「存款289000」也是。 */
function nameShape(name) {
    return cleanName(name).replace(/\d+/g, '#');
}

/**
 * 通讯录里不认识的单聊名字，其实是谁：主 AI 在剧情里给角色换了网名，没写 nick，直接把新网名写进了 contact。
 * 两种线索，都没有就不猜：
 * - 这个名字的对话里，对方发言前面写的一直是另一个认识的人（speakers 里只有 TA）：是 TA 的别名；
 * - 这个名字带着三位以上的数字，样子和通讯录里某一个人的网名、用过的网名一样（纯数字还要一样长）：是 TA 的新网名。
 * 两种线索指着不同的人、样子对得上好几个人，都不猜。
 * @param {object[]} book
 * @param {string} name 标签里写的名字
 * @param {object} [o]
 * @param {string[]} [o.speakers] 这个名字的单聊里，对方发言前面写过的名字
 * @param {string[]} [o.known] 认识的人和群（这张卡的角色、群成员、群名）：它们不会是别人的别名
 * @returns {{name: string, nick: boolean} | null} name 是本名；nick 为真表示它像是 TA 新换的网名
 */
export function aliasOwner(book, name, { speakers = [], known = [] } = {}) {
    const key = cleanName(name);
    const list = Array.isArray(book) ? book : [];
    if (!key || key !== String(name ?? '').trim() || key === ME || known.includes(key) || findContact(list, key)) return null;
    let bySpeaker = '';
    const others = [...new Set(speakers.map((item) => String(item ?? '').trim()).filter(Boolean))];
    if (others.length === 1 && others[0] !== key && (findContact(list, others[0]) || known.includes(others[0]))) bySpeaker = realName(list, others[0]);
    let byShape = '';
    const shape = nameShape(key);
    if ((key.match(/\d/g) ?? []).length >= 3) {
        const owners = list.filter((entry) => [cleanName(entry?.nick), ...cleanWas(entry?.was)]
            .some((alias) => alias && nameShape(alias) === shape && (shape !== '#' || alias.length === key.length)));
        if (owners.length === 1) byShape = splitNames(owners[0].name)[0] ?? '';
    }
    if (bySpeaker && byShape && bySpeaker !== byShape) return null;
    const owner = bySpeaker || byShape;
    if (!owner || owner === key || owner === ME) return null;
    return { name: owner, nick: !!byShape };
}

/**
 * 修通讯录里串起来的"假人"：以前主 AI 把网名写进标签的 contact 时，网名被当成了一个新的人，
 * 又给这个"人"起了网名，一个接一个（斯长留→156500，156500→160500，160500→164500）。
 * 本名正好是另一个人的网名 / 用过的网名 / 备注、自己又没有备注的那一条，并回那个人身上。
 * @returns {{list: object[], changed: boolean}} 新的名单（不改传进来的）
 */
export function mendBook(raw) {
    const list = (Array.isArray(raw) ? raw : []).map((entry) => ({ ...entry, was: cleanWas(entry?.was) }));
    let changed = false;
    for (let guard = list.length; guard > 0; guard--) {
        let merged = false;
        for (const ghost of list) {
            const names = splitNames(ghost.name);
            if (ghost.person || list.some(e => e.person === names[0]) || names.length !== 1 || cleanName(ghost.remark)) continue;
            const key = names[0];
            const owner = list.find((entry) => entry !== ghost && !splitNames(entry.name).includes(key)
                && (cleanName(entry.nick) === key || cleanName(entry.remark) === key || entry.was.includes(key)));
            if (!owner) continue;
            const trail = [...ghost.was, cleanName(ghost.nick)].filter(Boolean);
            if (owner.was.includes(key) && cleanName(owner.nick) && cleanName(owner.nick) !== key) {
                // 假人顶着的是这个人早就不用的网名：它后来起的那些也都算用过的，现在的网名不动
                owner.was = cleanWas([...trail.filter((item) => item !== cleanName(owner.nick)), ...owner.was]);
            } else {
                // 假人顶着的是这个人现在的网名（或者备注）：假人后来起的网名更新，一个个接上去
                for (const nick of trail) setNick(owner, nick);
            }
            list.splice(list.indexOf(ghost), 1);
            merged = changed = true;
            break;
        }
        if (!merged) break;
    }
    return { list: changed ? list : (Array.isArray(raw) ? raw : []), changed };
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
        for (const alias of [cleanName(entry.nick), cleanName(entry.remark), ...splitNames(entry.name), ...cleanWas(entry.was)]) {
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
 * @param {object} [o]
 * @param {boolean} [o.auto] 角色可以在剧情里自己起网名、改网名：教主 AI 用标签上的 nick 写
 */
export function bookPrompt(book, { userName = '', myNick = '', auto = false } = {}) {
    const user = userName || 'user';
    const rows = named(book).map((entry) => `- ${entry.name}：${[entry.nick && `网名「${entry.nick}」`, entry.remark && `备注「${entry.remark}」`].filter(Boolean).join('；')}`);
    const mine = cleanName(myNick);
    const accounts = accountRule(book);
    if (!accounts && !rows.length && !mine && !auto) return '';
    return [
        '<手机通讯录>',
        `网名公开。${user} 的手机优先显示备注，否则显示网名。备注仅本人可见，旁人除非亲眼看到手机才知道。`,
        ...rows,
        !rows.length && '（现在还没有人有网名或备注）',
        mine && `${user} 自己的网名：「${mine}」`,
        accounts ? '普通联系人用本名，多账号用固定账号名，均不用备注。' : '正文可用上述称呼。<phone> 的 contact、members 和发送者永远写本名，不要写网名和备注。',
        auto && accounts && '单聊可用 nick="网名"。普通联系人没有网名时按人设起名，多账号沿用当前网名或账号名。已有网名只在本人确实改名时更新，账号名不变。',
        auto && !accounts && '仅单聊用 nick="网名" 标记 contact 自取的网名。还没有网名的人第一次发来消息时按性格、年龄、审美起名，12 字以内，通常不用本名。已有网名只在剧情中本人确实改名时写新 nick，contact 仍写本名。',
        accounts,
        '</手机通讯录>',
    ].filter(Boolean).join('\n');
}

/**
 * 主 AI 在标签上写的 nick：这个人自己起 / 改的网名。只认单聊；写的就是本名、或者是 user 自己的不算。
 * @returns {{name: string, nick: string} | null}
 */
export function storyNick(block, userName = '') {
    const name = String(block?.contact ?? '').trim();
    const nick = cleanName(block?.attrs?.nick ?? block?.attrs?.nickname);
    if (!block || block.screen || block.members?.length || !name || !nick || nick === name) return null;
    if (name === ME || (userName && name === userName)) return null;
    return { name, nick };
}

/**
 * 给回短信的模型看的：只有网名（备注是 user 私下起的，对方不知道）。没有网名时返回空字符串。
 * @param {string[]} people 这段对话里除了"我"以外的人（本名）
 */
export function nickRule(book, people, myNick = '', { solo = '' } = {}) {
    const parts = [];
    let soloNick = '';
    for (const real of people) {
        const entry = findContact(book, real);
        const nick = entry && splitNames(entry.name).includes(real) ? cleanName(entry.nick || (entry.person ? real : '')) : '';
        if (nick) parts.push(`「${real}」的网名是「${nick}」`);
        if (real === solo) soloNick = nick;
    }
    const mine = cleanName(myNick);
    if (mine) parts.push(`"我"的网名是「${mine}」`);
    // 单聊里对方可以自己起、自己改
    const own = !solo ? ''
        : soloNick ? `「${solo}」想换网名的时候（很少，心情或处境有了大变化才会），单独一行写 [网名：新的网名]。`
            : `「${solo}」在这个 app 上还没有网名：按人设替 TA 给自己起一个，在这次回复的最前面单独一行写 [网名：起的名字]，要像 TA 自己会起的，符合性格、年龄和审美，不超过 12 个字，一般不直接用本名；写完照常回消息。`;
    if (!parts.length && !own) return '';
    const known = parts.length ? `这个 app 上${parts.join('，')}。网名是各人自己起的，聊天里可以提到、拿来调侃。` : '';
    return `网名：${known}${own}消息行开头的发送者照旧写本名，不要写网名。`;
}

/** 模型起的网名：去掉思考、引号、解释，只要第一行。 */
export function tidyNick(raw) {
    const text = String(raw ?? '').replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').trim();
    const first = text.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';
    return cleanName(first.replace(/^(?:网名|昵称)\s*[:：]\s*/, '').replace(/^[「『“"'‘《]+|[」』”"'’》]+$/g, ''));
}
