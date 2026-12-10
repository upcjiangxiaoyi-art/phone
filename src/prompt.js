// 拼独立 API 的 prompt：插件预设 + 角色卡 + 世界书 + 最近 N 楼正文 + 本线程。

import { ME, findPhoneBlocks, formatLine, parseLines, replaceBlocks, stripImageUrls } from './parser.js';
import { DEFAULT_IMAGE_RULE, DEFAULT_PRESET, getContext, getSettings } from './settings.js';

const RULES_RE = /<phone_rules>[\s\S]*?<\/phone_rules>/gi;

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

/**
 * @param {number} mesId 楼层号
 * @param {number} blockIndex 这一楼里第几个 <phone>
 * @returns {Promise<{messages: {role: string, content: string}[], block: object, lines: object[]}>}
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

    const system = [fill(settings.preset?.trim() || DEFAULT_PRESET)];
    if (settings.imageEnabled) system[0] += `\n${fill(settings.imageRule?.trim() || DEFAULT_IMAGE_RULE)}`;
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
    const ask = lastMine?.sender === ME
        ? `现在以「${contact}」的身份回复"我"刚发的消息。只输出新的消息行。`
        : `现在以「${contact}」的身份接着发消息。只输出新的消息行。`;
    const user = [
        section('最近剧情', fill(recentStory(ctx, mesId, block, Number(settings.recentFloors) || 0))),
        section(`手机线程 app="${block.app}" 对方="${contact}"`, thread).replace(/<\/手机线程[^>]*>$/, '</手机线程>'),
        ask,
    ];

    return {
        block,
        lines,
        messages: [
            { role: 'system', content: system.filter(Boolean).join('\n\n') },
            { role: 'user', content: user.filter(Boolean).join('\n\n') },
        ],
    };
}
