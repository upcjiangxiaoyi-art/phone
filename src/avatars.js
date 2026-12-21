// 只处理显示。发送者、聊天归属和生图用的 face 都不改。
import { splitNames } from './compose.js';
import { findContact } from './names.js';
import { isLocalImageUrl, isUserOwner, ME } from './parser.js';

// 「我」随手机主人变化，和气泡在左还是在右无关。
export function phoneSender(sender, owner, userName) {
    if (sender !== ME) return sender;
    return owner && !isUserOwner(owner, userName) ? owner : userName || ME;
}

function uniquePersona(ctx) {
    const matches = Object.entries(ctx.powerUserSettings?.personas ?? {}).filter(([, name]) => name === ctx.name1);
    return matches.length === 1 ? matches[0][0] : '';
}

function cardAvatar(ctx, name) {
    if (!name) return '';
    const cards = Array.isArray(ctx.characters) ? ctx.characters : [];
    const current = !ctx.groupId && cards[ctx.characterId];
    if (current && (name === current.name || name === ctx.name2)) return current.avatar;
    const matches = cards.filter(c => c?.name === name);
    if (matches.length === 1) return matches[0].avatar;
    if (matches.length && ctx.groupId) {
        const members = ctx.groups?.find(g => String(g.id) === String(ctx.groupId))?.members ?? [];
        const local = matches.filter(c => members.includes(c.avatar));
        if (local.length === 1) return local[0].avatar;
    }
    return '';
}

// 头像只在本酒馆的扩展设置里保存路径。卡、酒馆群聊、固定账号分别隔开。
export function avatarKey(scope, id) {
    if (!scope?.id || !['group', 'card'].includes(scope.kind) || !id) return '';
    return JSON.stringify([scope.kind, scope.id, id]);
}

export function validAvatarPath(url) {
    return typeof url === 'string' && url.startsWith('/') && isLocalImageUrl(url)
        && /\/phone_avatars\/phone_avatar_[a-z0-9_]+\.jpe?g$/i.test(url);
}

/** 一次绘制按署名缓存头像。只有确定了固定账号才允许自定义。 */
export function avatarDetails(ctx, { book, myNick, scope, customAvatars }, { owner, contact, members, group } = {}, persona = '', faces = new Map()) {
    const account = !group && !members?.length && contact ? findContact(book, contact) : null;
    const thumbnail = (type, id) => {
        if (!id || id === 'none') return '';
        try {
            return ctx.getThumbnailUrl?.(type, id) || '';
        } catch {
            return '';
        }
    };
    function resolve(sender) {
        let name = phoneSender(String(sender ?? '').trim(), owner, ctx.name1);
        if (!name || name === '?' || name === '匿名用户') return '';
        if (name === ME || isUserOwner(name, ctx.name1)) {
            return thumbnail('persona', persona || uniquePersona(ctx));
        }
        if (/^(?:char|\{\{char\}\})$/i.test(name)) {
            if (ctx.groupId) return '';
            name = ctx.characters?.[ctx.characterId]?.name || ctx.name2;
            if (!name) return '';
        }
        // 单聊里写成了小号所属人的名字，仍按当前账号选头像。群里按每条消息的署名。
        const entry = account?.person === name ? account : findContact(book, name);
        const id = splitNames(entry?.name)[0];
        if (!entry && (name === myNick || name === account?.myHandle) && name !== ctx.name2) {
            return thumbnail('persona', persona || uniquePersona(ctx));
        }
        // 多个联系人共用同一个昵称时不猜。固定账号和明确指定的私聊账号优先。
        if (entry && id !== name && entry !== account && book.some(other =>
            other !== entry && splitNames(other?.name)[0] !== id && findContact([other], name))) return '';
        // 小号只用指定头像或账号自己的卡，不能拿所属人物或借用照片破坏马甲。
        const key = avatarKey(scope, id || name);
        const custom = key && customAvatars?.[key];
        const fallback = thumbnail('avatar', cardAvatar(ctx, entry?.avatarName || id || name));
        return { key, account: id || name, fallback, url: validAvatarPath(custom) ? custom : fallback };
    }
    return sender => {
        if (!faces.has(sender)) {
            const result = resolve(sender);
            faces.set(sender, typeof result === 'string' ? { key: '', url: result } : result);
        }
        return faces.get(sender);
    };
}
