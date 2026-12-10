// 拼独立 API 的 prompt：插件预设 + 角色卡 + 世界书 + 最近 N 楼正文 + 本线程。

import { lookNames, splitNames } from './compose.js';
import { ME, UNSEEN, findPhoneBlocks, formatLine, isLocalImageUrl, isMine, parseLines, replaceBlocks, stripImageUrls } from './parser.js';
import { DEFAULT_IMAGE_RULE, DEFAULT_PRESET, getContext, getSettings } from './settings.js';

const RULES_RE = /<phone_rules>[\s\S]*?<\/phone_rules>/gi;

/** 特殊消息的规则：对方怎么发语音 / 定位 / 转账 / 红包 / 音乐 / 链接，怎么处理"我"发的转账和红包。 */
export const CARD_RULE = `除了文字，还可以发六种特殊消息。每条单独一行，整条消息的内容只写这一个方括号，前后不加别的字：
   [语音：说出口的原话]　[定位：地点｜详细地址]　[转账：金额｜备注]　[红包：祝福语｜金额]　[音乐：歌名｜歌手]　[链接：标题｜一句话说明]
   语音里只写这个人说出口的话，口语一点，不写动作和神态；懒得打字、腾不出手、情绪上来想直接说的时候才发，可以连着发两三条。定位在约见面、报平安、告诉对方自己在哪时发。金额只写数字。
   只在这个人此刻真的会这么做时才发（给钱、发红包、分享正在听的歌、甩一个链接来调侃或吐槽对方），不要每次都发；除了语音，一次回复最多一张。
   线程里"我"发来的语音，方括号里就是"我"说的话；"我"发来的定位就是"我"现在在的地方。
   线程里"我"发来的转账或红包：这个人收下，就单独一行写 [收款]（红包写 [领取]）；不肯收转账就写 [退还]；还没看到手机或还在犹豫就先不写。写完照常回消息。后面已经带着"已收款 / 已退还 / 已领取"的是处理完的，不要再处理。
   对方自己发出去的转账和红包，收不收由"我"决定，不要替"我"写结果。`;

/** 世界书里教主 AI 怎么输出 <phone> 的条目，对回短信的模型没用还会带偏，去掉。 */
export function stripPhoneRules(text) {
    return String(text ?? '').replace(RULES_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

function section(tag, body) {
    const s = String(body ?? '').trim();
    return s ? `<${tag}>\n${s}\n</${tag}>` : '';
}

async function collectWorldInfo(ctx, upto, fields) {
    if (typeof ctx.getWorldInfoPrompt !== 'function') return '';
    try {
        const scan = ctx.chat
            .slice(0, upto + 1)
            .filter((m) => m && !m.is_system)
            .map((m) => m.mes)
            .reverse();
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

function recentStory(ctx, mesId, block, count) {
    if (count <= 0) return '';
    const parts = [];
    for (let i = mesId; i >= 0 && parts.length < count; i--) {
        const m = ctx.chat[i];
        if (!m || m.is_system) continue;
        const src = m.mes ?? '';
        // 本线程单独给，原位置只留一句说明
        const text = (i === mesId
            ? replaceBlocks(src, (b) => (b.index === block.index
                ? `（{{user}} 在这时拿起手机，用${b.app}和${b.contact || '对方'}聊天，内容见下方线程）`
                : src.slice(b.start, b.end)))
            : src).trim();
        if (text) parts.unshift(`${m.name}：${stripImageUrls(text)}`);
    }
    return parts.join('\n\n');
}

/** 群聊的规则：谁来说话、@ 是什么意思。 */
export function groupRule(contact, members) {
    const list = members.length ? `群成员有：${members.join('、')}，还有"我"。` : '';
    return `这是群聊「${contact}」。${list}发送者写发言成员自己的名字，不要写群名；每次只让此刻真的会开口的 1～3 个成员说话，不必人人发言，成员之间可以互相接话、抬杠。
   消息里的 @名字 是点名：被"我"@到的成员要出来回应，"我"@所有人 时可以多几个人回；成员想点名谁，就在消息里写 @那个人的名字，点名"我"写 @{{user}}。`;
}

/**
 * @param {number} mesId 楼层号
 * @param {number} blockIndex 这一楼里第几个 <phone>
 * @returns {Promise<{messages: {role: string, content: string}[], block: object, lines: object[], replyAs: string, photos: string[]}>}
 *   replyAs：模型没写名字的行算谁说的（私聊是对方；群聊是最近说话的那个成员）
 *   photos："我"发的、模型还没看过的图片地址（开着识图时才有），调用方把图附在 user 消息后面
 */
export async function buildMessages(mesId, blockIndex) {
    const ctx = getContext();
    const settings = getSettings();
    const message = ctx.chat[mesId];
    const block = findPhoneBlocks(message?.mes)[blockIndex];
    if (!block) throw new Error('找不到这段手机对话，可能正文被改过了');
    const lines = parseLines(block.body);
    const contact = block.contact || '对方';

    const fill = (text) => ctx.substituteParams(
        String(text ?? '').replaceAll('{{app}}', block.app).replaceAll('{{contact}}', contact),
    );
    const fields = ctx.getCharacterCardFields?.() ?? {};

    // 群聊：标签里给了成员名单，或者线程里已经有两个以上的人说过话
    const speakers = [...new Set(lines.filter((l) => l.type === 'msg' && !isMine(l, block, ctx.name1)).map((l) => l.sender))];
    const members = block.members.filter((name) => name !== ME && name !== ctx.name1);
    const group = block.members.length > 0 || speakers.length > 1;
    const roster = [...new Set([...members, ...speakers])];

    const system = [fill(settings.preset?.trim() || DEFAULT_PRESET)];
    let ruleNo = 6;
    if (settings.imageEnabled) {
        ruleNo = 7;
        system[0] += `\n${fill(settings.imageRule?.trim() || DEFAULT_IMAGE_RULE)}`;
        // 配了长相的人由插件补长相，模型只要写出名字；没配的得模型自己写清外貌
        const known = lookNames(settings.imageLooks.map((entry) => ({ ...entry, name: fill(entry.name) })), settings.imageSource === 'atelier');
        system[0] += known.length
            ? `\n   这些人的固定长相系统会自动补上，画面描述里不用再写：${known.join('、')}。其他人物请写清外貌。`
            : '\n   画面里有人物时，把外貌也写清楚。';
    }
    if (settings.cardsEnabled) system[0] += `\n${ruleNo++}. ${CARD_RULE}`;
    if (group) system[0] += `\n${ruleNo++}. ${fill(groupRule(contact, roster))}`;
    if (settings.includeCard) {
        const card = [fields.description, fields.personality && `性格：${fields.personality}`, fields.scenario && `情境：${fields.scenario}`]
            .filter(Boolean)
            .join('\n\n');
        system.push(section('角色卡', card && `${ctx.name2 ? `角色名：${ctx.name2}\n` : ''}${card}`));
        system.push(section('user设定', fields.persona && `名字：${ctx.name1}\n${fields.persona}`));
    }
    if (settings.includeWorldInfo) {
        system.push(section('世界书', await collectWorldInfo(ctx, mesId, fields)));
    }

    const thread = stripImageUrls(lines.map((l) => (l.type === 'msg' ? formatLine(l) : l.text)).join('\n'));
    const lastMine = [...lines].reverse().find((l) => l.type === 'msg');
    // "我"发的图片里还没被看过的（最多带最近 3 张），这次附给模型看
    const photos = settings.visionEnabled
        ? lines.filter((l) => l.image?.desc === UNSEEN && isLocalImageUrl(l.image.url) && isMine(l, block, ctx.name1)).map((l) => l.image.url).slice(-3)
        : [];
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
    if (photos.length) {
        ask += `\n线程里"我"发的、写着"${UNSEEN}"的图片有 ${photos.length} 张，按先后顺序附在这条消息后面。先为每张图单独写一行 [识图：用一两句话客观描述图里看得到的内容]，再照常回消息；回的时候要像这个人真的在手机上看到了这张图一样。`;
    }
    const user = [
        section('最近剧情', fill(recentStory(ctx, mesId, block, Number(settings.recentFloors) || 0))),
        section(`手机线程 app="${block.app}" 对方="${contact}"`, thread).replace(/<\/手机线程[^>]*>$/, '</手机线程>'),
        ask,
    ];

    return {
        block,
        lines,
        // 群名不是人：没写名字的行算最近说话的那个成员
        replyAs: group ? (speakers.at(-1) ?? roster[0] ?? contact) : contact,
        photos,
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
