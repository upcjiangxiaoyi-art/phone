// 拼独立 API 的 prompt：插件预设 + 角色卡 + 世界书 + 最近 N 楼正文 + 本线程。

import { platform } from './platforms.js';
import { groupDirectory, rememberThread, sameThread, threadKey, trimThread } from './threads.js';
import { photoPlan } from './image-slots.js';
import { lookNames, splitNames } from './compose.js';
import { formatComment, parseFeed } from './feed.js';
import { isModelError, ME, UNSEEN, deliveredLines, feedExclusions, isUserOwner, mayHaveBlocks, participants, findPhoneBlocks, formatLine, isFeedBlock, isMine, knownContacts, parseLines, parseRelation, relationAt, replaceBlocks, stripImageUrls } from './parser.js';
import { activeLooks, phoneBook } from './looks.js';
import { accountRule, findContact, nickRule } from './names.js';
import { DEFAULT_IMAGE_RULE, DEFAULT_PRESET, STICKER_RULE, getContext, getSettings } from './settings.js';

const RULES_RE = /<phone_rules>[\s\S]*?<\/phone_rules>/gi;

/** 特殊消息的规则：对方怎么发语音 / 定位 / 转账 / 红包 / 音乐 / 链接，怎么处理"我"发的转账和红包。 */
export const CARD_RULE = `除了文字，还可以发六种特殊消息。每条单独一行，整条消息的内容只写这一个方括号，前后不加别的字：
   [语音：说出口的原话]　[定位：地点｜详细地址]　[转账：金额｜备注]　[红包：祝福语｜金额]　[音乐：歌名｜歌手]　[链接：标题｜一句话说明]
   语音里只写这个人说出口的话，口语一点，不写动作和神态；懒得打字、腾不出手、情绪上来想直接说的时候才发，可以连着发两三条。定位在约见面、报平安、告诉对方自己在哪时发。金额只写数字。
   只在这个人此刻真的会这么做时才发（给钱、发红包、分享正在听的歌、甩一个链接来调侃或吐槽对方），不要每次都发；除了语音，一次回复最多一张。
   线程里"我"发来的语音，方括号里就是"我"说的话；"我"发来的定位就是"我"现在在的地方。
   线程里"我"发来的转账或红包：这个人收下，就单独一行写 [收款]（红包写 [领取]）；不肯收转账就写 [退还]；还没看到手机或还在犹豫就先不写。写完照常回消息。后面已经带着"已收款 / 已退还 / 已领取"的是处理完的，不要再处理。
   对方自己发出去的转账和红包，收不收由"我"决定，不要替"我"写结果。`;

/** 拉黑 / 删除好友的规则（只有单聊有）。 */
export const RELATION_RULE = `线程里 [系统：……] 这样的行是手机上的系统提示，是已经发生的事实（谁把谁拉黑、删除了，谁发了好友申请），不是谁发的消息；不要写系统提示。若刚发就后悔，可紧接着写 名字：[撤回]，仅限本人本轮上一句，款项除外。
   这个人可以把"我"拉黑或者删掉好友：单独一行写 [拉黑] 或 [删除好友]，写了之后这次就不再发别的消息。这是很重的举动，只有按人设和剧情，这个人此刻真的被气到、伤到、下了决心要断联系时才做，平常的拌嘴、冷战、赌气都不要用；一次回复最多一个。`;

/** 世界书里教主 AI 怎么输出 <phone> 的条目，对回短信的模型没用还会带偏，去掉。 */
export function stripPhoneRules(text) {
    return String(text ?? '').replace(RULES_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

function section(tag, body) {
    const s = String(body ?? '').trim();
    return s ? `<${tag}>\n${s}\n</${tag}>` : '';
}

// 世界书关键词扫描与最近剧情共用可见范围，避免他人的私聊从世界书触发词绕回。
function visibleStory(src, target, userName, current = false, onMatch = null) {
    if (!target || !mayHaveBlocks(src)) return src;
    return replaceBlocks(src, b => {
        if (b.screen) return ['weibo', 'hot', 'xhs', 'forum', 'douyin', 'douban'].includes(b.screen)
            ? src.slice(b.start, b.end) : '';
        if (!isUserOwner(b.owner, userName)) return '';
        if (current && b.index === target.index) return isFeedBlock(b)
            ? '（{{user}} 在这时拿起手机刷' + b.app + '，看到的内容见下方）'
            : '（{{user}} 在这时拿起手机，用' + b.app + '和' + (target.contact || '对方') + '聊天，内容见下方线程）';
        if (isFeedBlock(target) || isFeedBlock(b) || !b.contact || b.app !== target.app) return '';
        const lines = deliveredLines(parseLines(b.body));
        const other = participants(b, lines, userName);
        const same = sameThread({ ...b, group: other.group, members: other.members }, target);
        if (same && lines.length) onMatch?.();
        const shared = !target.group && other.group && other.members.includes(target.contact);
        if (!same && !shared) return '';
        return src.slice(b.start, b.bodyStart) + '\n' + lines.map(l => l.type === 'msg' ? formatLine(l) : l.text).join('\n') +
            '\n' + src.slice(b.bodyEnd, b.end);
    });
}

// 每楼只留最近一次的可见文本，跟随楼层对象回收。缓存不含世界书命中结果，酒馆仍按本次上下文触发。
// 没有手机标签的普通叙事不受收件人影响。有手机的楼层必须按人设、应用、收件人和单聊/群聊隔离。
const scanCache = new WeakMap();
function scanText(message, target, userName, scope) {
    const text = message.mes;
    const cached = scanCache.get(message);
    if (cached && cached.text === text && (cached.scope === null || cached.scope === scope)) return cached.value;
    const hasPhone = mayHaveBlocks(text);
    const value = stripImageUrls(hasPhone ? visibleStory(text, target, userName) : text);
    scanCache.set(message, { text, scope: hasPhone ? scope : null, value });
    return value;
}

// 酒馆的世界书扫描最多只读最近 1000 条（world-info.js 的 MAX_SCAN_DEPTH），更早的楼不用整理，也不占缓存。
// 但条数还被酒馆拿去算「延迟到第几楼才触发」和「最少触发条数」能回看多深，所以位置要留着，只把内容换成空串。
const SCAN_LIMIT = 1000;

async function collectWorldInfo(ctx, upto, fields, target) {
    if (typeof ctx.getWorldInfoPrompt !== 'function') return '';
    try {
        const scope = JSON.stringify([ctx.name1, target?.app, target?.contact, target?.group, target?.members, target?.aliases && [...target.aliases], target && isFeedBlock(target)]);
        const scan = [];
        for (let i = Math.min(upto, ctx.chat.length - 1); i >= 0; i--) {
            const message = ctx.chat[i];
            if (message && !message.is_system) scan.push(scan.length < SCAN_LIMIT ? scanText(message, target, ctx.name1, scope) : '');
        }
        const result = await ctx.getWorldInfoPrompt(scan, ctx.maxContext, true, {
            personaDescription: fields.persona ?? '',
            characterDescription: fields.description ?? '',
            characterPersonality: fields.personality ?? '',
            characterDepthPrompt: fields.charDepthPrompt ?? '',
            scenario: fields.scenario ?? '',
            creatorNotes: fields.creatorNotes ?? '',
            trigger: 'normal',
        });
        return stripPhoneRules(result?.worldInfoString);
    } catch (err) {
        console.warn('[互动手机] 读取世界书失败，这次不带世界书', err);
        return '';
    }
}

function recentStory(ctx, mesId, block, count, memory = false) {
    let matched = false;
    let before = mesId;
    if (count <= 0) return '';
    const parts = [];
    for (let i = mesId; i >= 0 && parts.length < count; i--) {
        const m = ctx.chat[i];
        if (!m || m.is_system) continue;
        const src = m.mes ?? '';
        // 本线程单独给，原位置只留一句说明
        before = i;
        const text = visibleStory(src, block, ctx.name1, i === mesId, () => { matched = true; }).trim();
        if (text) parts.unshift(`${m.name}：${stripImageUrls(text)}`);
    }
    if (memory && !matched) rememberThread(ctx, before, block, parts);
    return parts.join('\n\n');
}

/** 群聊的规则：谁来说话、@ 是什么意思。 */
export function groupRule(contact, members, allowRename = false) {
    const list = members.length ? `成员：${members.join('、')}和"我"。` : '';
    const rename = allowRename ? '确有缘由才改群名，单独写一行 姓名：[改群名：新名字]，限24字，每轮至多一次。' : '';
    return `群聊「${contact}」。${list}仅此刻会开口的1～3人发言，用本人姓名，不写群名。可接话、抬杠。"我"@谁谁回应，@所有人可多人回。点名写@姓名，点"我"写@{{user}}。后悔可紧接着写 姓名：[撤回]，仅限本人本轮上一句，款项除外。${rename}`;
}

// 只给本人单聊少量跨号记忆，限最近 12 楼、3 句本人发言，绝不把另一条完整线程混进来。
function accountMemory(ctx, mesId, block, book) {
    const person = findContact(book, block.contact)?.person || block.contact;
    const siblings = new Set(book.filter(e => e.person === person).map(e => splitNames(e.name)[0]));
    if (!siblings.size) return '';
    siblings.add(person);
    siblings.delete(block.contact);
    if (!siblings.size) return '';
    const snippets = [];
    for (let i = mesId; i >= Math.max(0, mesId - 11); i--) {
        const m = ctx.chat[i];
        if (!m || m.is_system || !mayHaveBlocks(m.mes)) continue;
        for (const other of findPhoneBlocks(m.mes).reverse()) {
            if (other.screen || other.members.length || isFeedBlock(other) || !isUserOwner(other.owner, ctx.name1)
                || other.app !== block.app || !siblings.has(other.contact)) continue;
            const lines = deliveredLines(parseLines(other.body));
            if (participants(other, lines, ctx.name1).group) continue;
            for (const line of lines.reverse()) {
                if (line.type !== 'msg' || line.sender !== other.contact || line.recalled || line.card || line.image) continue;
                snippets.unshift(`${line.sender}：${stripImageUrls(line.text).slice(0, 100)}`);
                if (snippets.length === 3) return snippets.join('\n');
            }
        }
    }
    return snippets.join('\n');
}

/**
 * @param {number} mesId 楼层号
 * @param {number} blockIndex 这一楼里第几个 <phone>
 * @returns {Promise<{messages: {role: string, content: string}[], block: object, lines: object[], replyAs: string, photos: string[], relation: object|null, allowCut: boolean}>}
 *   relation：两个人现在的关系（拉黑 / 删除），群聊是 null；allowCut：对方能不能主动拉黑、删除"我"
 *   replyAs：模型没写名字的行算谁说的（私聊是对方；群聊是最近说话的那个成员）
 *   photos："我"发的、模型还没看过的图片地址（开着识图时才有），调用方把图附在 user 消息后面
 */
export async function buildMessages(mesId, blockIndex, replacement) {
    const live = getContext();
    // 用临时视图构造重试上下文，世界书扫描也不读到待替换的回复。
    let ctx = live;
    if (replacement != null) {
        const chat = live.chat.slice();
        chat[mesId] = { ...chat[mesId], mes: replacement };
        ctx = Object.create(live, { chat: { value: chat } });
    }
    const settings = getSettings();
    const message = ctx.chat[mesId];
    const block = findPhoneBlocks(message?.mes)[blockIndex];
    if (!block) throw new Error('找不到这段手机对话，可能正文被改过了');
    const allLines = parseLines(block.body);
    const lines = deliveredLines(allLines).filter(l => isMine(l, block, ctx.name1) || !isModelError(l.text));
    const { group, members: roster, speakers } = participants(block, lines, ctx.name1);
    const ownGroup = group && block.contact && roster.length && isUserOwner(block.owner, ctx.name1);
    const info = ownGroup ? groupDirectory(ctx, mesId).get(threadKey({ ...block, members: roster })) : null;
    const contact = info?.name || block.contact || '对方';
    const allowRename = !!info && settings.groupRename !== false;

    const fill = (text) => ctx.substituteParams(
        String(text ?? '').replaceAll('{{app}}', block.app).replaceAll('{{contact}}', () => contact),
    );
    const fields = ctx.getCharacterCardFields?.() ?? {};

    // 群聊：标签里给了成员名单，或者线程里已经有两个以上的人说过话
    const allowedSenders = group ? roster : [contact];
    const view = { ...block, group, members: roster, aliases: info?.aliases, contact: info?.name ?? block.contact };

    const system = [fill(settings.preset?.trim() || DEFAULT_PRESET)];
    let ruleNo = 6;
    const channel = platform(block.app).id;
    if (settings.imageEnabled && channel !== 'sms') {
        ruleNo = 7;
        system[0] += `\n${fill(settings.imageRule?.trim() || DEFAULT_IMAGE_RULE)}`;
        // 配了长相的人由插件补长相，模型只要写出名字；没配的得模型自己写清外貌
        const known = lookNames(activeLooks(fill), settings.imageSource === 'atelier');
        system[0] += known.length
            ? `\n   这些人的固定长相系统会自动补上，画面描述里不用再写：${known.join('、')}。这些人也要在名字后面写明男女；其他人物请写清男女和外貌。`
            : '\n   画面里有人物时，把男女和外貌都写清楚。';
        if (settings.stickerEnabled !== false) system[0] += `\n   ${STICKER_RULE}`;
    }
    if (channel === 'sms') {
        system[0] += `\n${ruleNo++}. 短信只发简短文字${settings.cardsEnabled ? '或单独一条 [链接：标题｜说明]' : ''}。`;
    } else if (settings.cardsEnabled) {
        const rule = channel === 'imessage'
            ? '除文字外，可单独发 [语音：原话] [定位：地点｜地址] [音乐：歌名｜歌手] [链接：标题｜说明]，不发红包或转账。'
            : channel === 'alipay' ? CARD_RULE.replace('六种', '五种').replace('　[音乐：歌名｜歌手]', '').replace('、分享正在听的歌', '') : CARD_RULE;
        system[0] += `\n${ruleNo++}. ${rule}`;
        if (channel === 'qq' && !group) system[0] += ' QQ 也可单独发 [戳一戳]。';
    }
    if (group) system[0] += `\n${ruleNo++}. ${fill(groupRule(contact, roster, allowRename))}`;
    // 网名：对方和"我"在这个 app 上叫什么（备注是 user 私下起的，对方不知道，不给）
    const { book, myNick } = phoneBook();
    // 单聊里对方可以在剧情里自己起、自己改网名（设置里能关）
    const nickFor = !group && block.contact && settings.nickAuto !== false ? block.contact : '';
    const profile = !group && findContact(book, contact);
    const identities = accountRule(book, allowedSenders);
    if (identities) system.push(identities);
    if (!group && settings.threadMemory !== false && book.some(e => e.person)) {
        const memory = accountMemory(ctx, mesId, block, book);
        if (memory) system.push(section('本人其他账号近期发言（仅供回忆，不能据此认定两端是同一人）', memory));
    }
    const nicks = nickRule(book, allowedSenders, profile?.myHandle || myNick, { solo: nickFor });
    if (nicks) system[0] += `\n${ruleNo++}. ${nicks}`;
    // 两个人现在的关系（拉黑 / 删除）：前面楼里做的也算。群聊里没有这回事
    const relation = group ? null : relationAt(ctx.chat, mesId, { contact: block.contact, app: block.app, userName: ctx.name1, blockIndex });
    const allowCut = settings.relationEnabled !== false;
    if (relation && (allowCut || relation.view !== 'normal')) {
        system[0] += `\n${ruleNo++}. ${allowCut ? RELATION_RULE : RELATION_RULE.split('\n')[0]}`;
    }
    if (settings.includeCard) {
        const card = [fields.description, fields.personality && `性格：${fields.personality}`, fields.scenario && `情境：${fields.scenario}`]
            .filter(Boolean)
            .join('\n\n');
        system.push(section('角色卡', card && `${ctx.name2 ? `角色名：${ctx.name2}\n` : ''}${card}`));
        system.push(section('user设定', fields.persona && `名字：${ctx.name1}\n${fields.persona}`));
    }
    if (settings.includeWorldInfo) {
        system.push(section('世界书', await collectWorldInfo(ctx, mesId, fields, view)));
    }

    const lastMine = lines.findLast((l) => l.type === 'msg');
    const start = lines.findLastIndex(l => l.type === 'msg' && !isMine(l, block, ctx.name1)) + 1;
    const eligible = new Set(lines.slice(start).map(l => l.image).filter(Boolean));
    const imageLines = allLines.flatMap(l => l.inline ? l.inline.map(image => ({ ...l, image })) : l.image ? [l] : []);
    const plan = photoPlan(imageLines.map(l => l.image), eligible, settings.visionEnabled);
    const { photos, attached } = plan;
    const slots = plan.slots.filter(({ at }) => isMine(imageLines[at], block, ctx.name1));
    const rows = lines.map(l => {
        if (l.image?.desc === UNSEEN && !attached.has(l.image)) return formatLine({ ...l, text: '[图片：图片]' });
        return l.type === 'msg' ? formatLine(l) : l.text;
    });
    const thread = stripImageUrls(settings.threadMemory !== false ? trimThread(rows, start) : rows.join('\n'));
    let ask;
    if (group) {
        ask = lastMine?.sender === ME
            ? `现在由群「${contact}」里此刻会说话的成员回复"我"刚发的消息。只输出新的消息行。`
            : `现在由群「${contact}」里此刻会说话的成员接着聊。只输出新的消息行。`;
    } else {
        ask = lastMine?.sender === ME
            ? `现在以「${contact}」的身份回复"我"刚发的消息。只输出新的消息行。`
            : `现在以「${contact}」的身份接着发消息。只输出新的消息行。`;
    }
    // 好友关系断着的时候，对方能做的事不一样
    const lastNote = lines.at(-1)?.type === 'note' ? parseRelation(lines.at(-1).text) : null;
    if (relation?.view === 'normal' && lastNote?.kind === 'accept' && lastNote.by === 'me') {
        ask = `"我"刚通过了「${contact}」的好友申请，两个人又能聊天了。现在以「${contact}」的身份接着发消息。只输出新的消息行。`;
    } else if (relation?.deletedBy && relation.request === 'me') {
        ask = `"我"刚给「${contact}」发了好友申请${relation.note ? `，验证消息是"${relation.note}"` : ''}。现在以「${contact}」的身份决定：愿意加回来，就先单独一行写 [通过好友申请]，再接着发消息；按人设和此刻的心情不想理、还在气头上，就只写一行 [沉默]。除此之外不要输出别的。`;
    } else if (relation?.view === 'deleted') {
        ask = `"我"把「${contact}」从好友里删掉了。「${contact}」现在发消息"我"是收不到的（对方那边会提示还不是好友），只能发好友申请。现在以「${contact}」的身份决定：这个人发现以后想把"我"加回来，就单独一行写 [好友申请：验证消息]，验证消息是这个人会写的一句话，不超过 30 个字；${relation.request === 'them' ? '之前发过的申请"我"还没通过，可以再发一次，也可以不发；' : ''}按人设不会来加、还没发现、或者拉不下脸，就只写一行 [沉默]。除此之外不要输出别的。`;
    }
    if (photos.length) {
        ask += `\n线程里"我"发的、写着"${UNSEEN}"的图片有 ${photos.length} 张，按先后顺序附在这条消息后面。先为每张图单独写一行 [识图：用一两句话客观描述图里看得到的内容]，再照常回消息；回的时候要像这个人真的在手机上看到了这张图一样。`;
    }
    const user = [
        section('最近剧情', fill(recentStory(ctx, mesId, view, Number(settings.recentFloors) || 0, settings.threadMemory !== false))),
        section(`手机线程 app="${block.app}" 对方="${contact}"`, thread).replace(/<\/手机线程[^>]*>$/, '</手机线程>'),
        ask,
    ];

    return {
        block,
        lines,
        relation,
        allowCut,
        allowRename,
        nickFor,
        // 群名不是人：没写名字的行算最近说话的那个成员
        allowedSenders,
        replyAs: group ? (speakers.findLast(name => roster.includes(name)) ?? roster[0] ?? contact) : contact,
        photos, slots,
        messages: [
            { role: 'system', content: system.filter(Boolean).join('\n\n') },
            { role: 'user', content: user.filter(Boolean).join('\n\n') },
        ],
    };
}

/**
 * 让模型按人设给一个人起网名。
 * @param {string} name 本名（可以带别名，用 / 隔开）
 * @param {string} [app] 在哪个 app 上用
 */
export async function buildNickMessages(name, app = '') {
    const ctx = getContext();
    const who = splitNames(ctx.substituteParams(String(name ?? '')));
    if (!who.length) throw new Error('先填上名字');
    const fields = ctx.getCharacterCardFields?.() ?? {};
    const card = [fields.description, fields.personality && `性格：${fields.personality}`, fields.scenario && `情境：${fields.scenario}`]
        .filter(Boolean)
        .join('\n\n');
    const source = [
        accountRule(phoneBook().book, who),
        section('角色卡', card && `${ctx.name2 ? `角色名：${ctx.name2}\n` : ''}${card}`),
        section('世界书', await collectWorldInfo(ctx, ctx.chat.length - 1, fields)),
    ].filter(Boolean).join('\n\n');
    const where = app && !/^(手机|短信)$/.test(app) ? app : '微信';
    const system = `你在给一段互动小说里的人物起网名。根据给出的设定，写出「${who.join(' / ')}」自己会在${where}上用的网名（昵称）。
要像这个人自己起的：符合 TA 的性格、年龄、职业、审美和说话习惯。可以是英文、一个词、一句短话、符号、谐音、外号，也可以和本名毫无关系；话少的人可能只有一个字母或一个句号，长辈可能是"平安是福"这一类，爱玩的人可能很长很怪。一般不直接用本名。设定里已经写了这个人的网名就用设定里的。
只输出网名本身，不超过 12 个字，不加引号，不解释。`;
    return [
        { role: 'system', content: system },
        { role: 'user', content: `${source ? `${ctx.substituteParams(source)}\n\n` : ''}请写出「${who[0]}」的网名。` },
    ];
}

/** 朋友圈里好友来点赞、评论时用的预设。 */
export const FEED_PRESET = `你在一段互动小说里负责写手机【{{app}}】里的互动：别人给一条动态点的赞、写的评论。动态和评论里发送者为"我"的都是 {{user}} 自己发的。

要求：
1. 只写别人的赞和评论。绝对不要替"我"或 {{user}} 点赞、评论、回复。
2. 谁会出现：只有剧情里认识发这条动态的人、此刻刷得到并且真的会有反应的人。人设、关系、语气严格贴合角色卡、世界书和最近剧情；不认识的人不要编出来凑数，关系不好、正在忙、不爱玩手机的人可以不出现。
3. 像真人在朋友圈里留言：口语、很短，一条评论一句话，可以调侃、起哄、阴阳怪气、装没看见。不要旁白、动作、心理描写，不给内容加引号。
4. 输出格式，每项单独一行，都不写时间：
   赞：名字、名字　　　　　　　（这次新点赞的人；没有就不写这一行）
   名字：评论内容
   名字 回复 被回复的人：评论内容　（回复 {{user}} 写成：名字 回复 我：评论内容）
5. 已经有的赞和评论不要重复。除了这些行，不要输出任何别的文字、标签或解释。`;

/**
 * 朋友圈里一条动态需要别人回应时（user 刚发的动态、user 刚写的评论）拼 prompt。
 * @returns {Promise<{messages: {role: string, content: string}[], block: object, post: object, photos: string[]}>}
 *   photos：user 这条动态里模型还没看过的配图地址（开着识图时才有）
 */
export async function buildFeedMessages(mesId, blockIndex, postIndex) {
    const ctx = getContext();
    const settings = getSettings();
    const message = ctx.chat[mesId];
    const block = findPhoneBlocks(message?.mes)[blockIndex];
    const post = block && parseFeed(block.body).posts[postIndex];
    if (!post) throw new Error('找不到这条动态，可能正文被改过了');
    const isMe = (name) => name === ME || name === ctx.name1;
    const mine = isMe(post.sender);

    const fill = (text) => ctx.substituteParams(String(text ?? '').replaceAll('{{app}}', block.app));
    const fields = ctx.getCharacterCardFields?.() ?? {};
    const system = [fill(FEED_PRESET)];
    if (settings.includeCard) {
        const card = [fields.description, fields.personality && `性格：${fields.personality}`, fields.scenario && `情境：${fields.scenario}`]
            .filter(Boolean)
            .join('\n\n');
        system.push(section('角色卡', card && `${ctx.name2 ? `角色名：${ctx.name2}\n` : ''}${card}`));
        system.push(section('user设定', fields.persona && `名字：${ctx.name1}\n${fields.persona}`));
    }
    if (settings.includeWorldInfo) system.push(section('世界书', await collectWorldInfo(ctx, mesId, fields, block)));

    const { photos, slots, attached } = photoPlan(mine ? post.images : [], new Set(post.images), settings.visionEnabled);
    const detail = [
        `发布者：${mine ? `我（${ctx.name1}）` : post.sender}`,
        post.time && `时间：${post.time}`,
        `文字：${post.text || '（没写字）'}`,
        ...post.images.map((image) => `配图：${attached.has(image) ? '（见附图）' : image.desc === UNSEEN ? '图片' : image.desc}`),
        post.location && `位置：${post.location}`,
        post.likes.length && `已有的赞：${post.likes.join('、')}`,
        post.comments.length && `已有的评论：\n${post.comments.map(formatComment).join('\n')}`,
    ].filter(Boolean).join('\n');

    // user 手机里聊过的人，给模型提个醒：谁是 user 的好友
    const excluded = feedExclusions(ctx.chat, mesId, block, ctx.name1);
    const friends = [...new Set(knownContacts(ctx.chat.slice(0, mesId + 1), ctx.name1, 12)
        .filter(c => !c.members.length && !excluded.has(c.contact)).map(c => c.contact))];
    if (ctx.name2 && !excluded.has(ctx.name2) && !ctx.groupId && !friends.includes(ctx.name2)) friends.unshift(ctx.name2);
    const participantsHere = [post.sender, ...post.comments.flatMap(c => [c.sender, c.to]), ...(mine ? friends : [])];
    const accounts = accountRule(phoneBook().book, participantsHere);
    if (accounts) system.push(accounts);
    const lastComment = post.comments.at(-1);
    let ask;
    if (lastComment && isMe(lastComment.sender)) {
        const to = lastComment.to || (mine ? '' : post.sender);
        ask = to
            ? `"我"刚在这条动态下面${lastComment.to ? `回复了${to}` : '评论了'}。写出接下来的回应：通常是${to}回"我"一句（写成 ${to} 回复 我：内容），别人想插话也可以，一共不超过 3 条。${to}此刻不会回的话，可以只写别人的，或者只写一行新的赞。`
            : '"我"刚在自己这条动态下面补了一句。写出好友们接下来的回应，一共不超过 3 条，也可以只是多了几个赞。';
    } else if (mine) {
        ask = `这是"我"刚发的动态。写出接下来一段时间里好友们的反应：谁点了赞，谁评论了什么（1～4 条评论，好友之间也可以互相回复）。${friends.length ? `\n{{user}} 的手机里聊过的人有：${friends.join('、')}。只是提醒你有这些人，不是每个人都要出现；设定和剧情里别的熟人也可以出现。` : ''}`;
    } else {
        ask = '写出这条动态下面接下来新出现的赞和评论，一共不超过 3 条评论。';
    }
    if (photos.length) {
        ask += `\n这条动态的配图有 ${photos.length} 张，按顺序附在这条消息后面。先为每张图单独写一行 [识图：用一两句话客观描述图里看得到的内容]，再写赞和评论；评论要像这些人真的看到了图一样。`;
    }
    const user = [
        section('最近剧情', fill(recentStory(ctx, mesId, block, Number(settings.recentFloors) || 0))),
        section('这条动态', detail),
        fill(ask),
    ];
    return {
        block,
        post,
        excluded,
        photos, slots,
        messages: [
            { role: 'system', content: system.filter(Boolean).join('\n\n') },
            { role: 'user', content: user.filter(Boolean).join('\n\n') },
        ],
    };
}

/**
 * 让模型从角色卡 / user 设定 / 世界书里整理出某个人的固定长相，给生图用。
 * @param {string} name 人物名字（可以带别名，用 / 隔开）
 */
export async function buildLookMessages(name) {
    const ctx = getContext();
    const who = splitNames(ctx.substituteParams(String(name ?? '')));
    if (!who.length) throw new Error('先填上名字');
    const fields = ctx.getCharacterCardFields?.() ?? {};
    const card = [fields.description, fields.personality && `性格：${fields.personality}`, fields.scenario && `情境：${fields.scenario}`]
        .filter(Boolean)
        .join('\n\n');
    const source = [
        section('角色卡', card && `${ctx.name2 ? `角色名：${ctx.name2}\n` : ''}${card}`),
        section('user设定', fields.persona && `名字：${ctx.name1}\n${fields.persona}`),
        section('世界书', await collectWorldInfo(ctx, ctx.chat.length - 1, fields)),
    ].filter(Boolean).join('\n\n');
    if (!source) throw new Error('当前没有打开角色卡，没有设定可以读');
    const system = `你是资料整理助手。从给出的设定里找出「${who.join(' / ')}」固定不变的外貌，写成一段给 AI 画图用的描述：性别、大致年龄、发型发色、瞳色、脸部特征、肤色、体型、标志性特征（痣、疤、纹身、眼镜等）。
只写设定里有依据的内容，不要编；不写性格、身份、剧情，不写当下的衣着、表情和动作，不写画风。
只输出一段话，不超过 120 字，不分行，不加任何解释。设定里完全没有这个人的外貌信息就只回答：无`;
    return [
        { role: 'system', content: system },
        { role: 'user', content: `${ctx.substituteParams(source)}\n\n请写出「${who[0]}」的固定外貌。` },
    ];
}
