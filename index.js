// 互动手机：把主 AI 正文里的 <phone> 标签画成可回复的手机面板。
// 数据只存在楼层正文里：user 发的消息和对方的回复都追加回该楼的 <phone> 块。

import { changeAvatar } from './src/avatar-editor.js';
import { allows, appName } from './src/platforms.js';
import { fetchCustomModels, generate } from './src/api.js';
import { atelierPresets, atelierReferenceSets, generateImage, getAtelier, photoDataUrl, saveUserPhoto } from './src/images.js';
import { addComments, addLikes, buildFeedBlock, locatePost, parseFeed, parseFeedReply, toggleLike } from './src/feed.js';
import { splitNames } from './src/compose.js';
import { activeLooks, contactsChanged, flushLooks, lookScope, onContactsChange, phoneBook, saveScopeContacts, scopeContacts } from './src/looks.js';
import { accountFields, addAlias, aliasOwner, bookPrompt, cleanName, cleanWas, findContact, mendBook, mergeInto, realName, senderAliases, setNick, storyNick, tidyNick } from './src/names.js';
import { askCompose, askContact, askGroupName, askMoment, captureDraft, importQuickReplies, putInBox, replyMode } from './src/outbox.js';
import {
    isModelError, rerollPlan, withoutReply, ME, RELATION_MARKS, UNSEEN, addMinutes, appendLines, buildMyLines, buildPhoneBlock, findPhoneBlocks, formatImage, formatLine, isFeedBlock, isUserOwner, renameNote,
    supportsText, floorSummary, canonContacts, cardFields, composeCard, lastTime, locateBlock, looksLikeNarration, markUndelivered, mayHaveBlocks, messageKind, normalizeTime, parseImage, parseLines, parseReply, recentPhoneTime, relationAt, relationView, requestMark, recallMine, sanitizeText, setCardState, participants, settleMine, settleRelationReply, splitMembers, stripImageUrls, stripWrappers,
} from './src/parser.js';
import { buildFeedMessages, buildLookMessages, buildMessages, buildNickMessages } from './src/prompt.js';
import { aliasUndo } from './src/undo.js';
import { groupAt, groupDirectory, threadKey, threadRefs } from './src/threads.js';
import { panelKey, saveQueue } from './src/runtime.js';
import { reconcileFloor, blockState, refreshPanel, refreshPreview, renderAll, renderFloor, repaintContacts, repaintPanels, resetFloorState, restoreAll, setCodeHighlighter, setHandlers, syncFar, syncLiveFloor } from './src/render.js';
import { blockImages, finishPhotos, imageTarget, locateImage, writeImage } from './src/image-slots.js';
import { autoImageJobs, findSticker, findStickerInChat, forgetSticker, rememberSticker, stickerKey } from './src/stickers.js';
import { applySkin, getContext, getSettings, mountSettings, refreshContactsList } from './src/settings.js';

const LOG = '[互动手机]';
// 跟随实际加载的入口脚本，避免更新后旧页面读到新清单的版本号。
const VERSION = '0.29.1';
const controllers = new Set();
/** 发出去了、还在等 user 说完再让对方回的那些面板状态 */
const waiters = new Set();
/** 输入框里还有没发出去的字时，最多再等这么久（从最后一次敲键算起） */
const TYPING_HOLD_MS = 30000;

function notify(kind, text) {
    globalThis.toastr?.[kind]?.(text, '互动手机');
}

/** 写回楼层正文。当前 swipe 也同步，不然滑走再滑回来就丢了。 */
function commit(message, text) {
    message.mes = text;
    if (Array.isArray(message.swipes) && typeof message.swipes[message.swipe_id] === 'string') {
        message.swipes[message.swipe_id] = text;
    }
}

/** 同一段聊天内的后台存档依序写入。失败只重试存档，不重新发消息或付费生成。 */
const enqueueSave = saveQueue(async (chat, batch) => {
    const ctx = getContext();
    if (ctx.chat !== chat) return false;
    const message = [...batch].find(m => chat.includes(m));
    if (!message) return false;
    try {
        await ctx.saveChat();
        return true;
    } catch (err) {
        console.error(LOG, '保存聊天失败', err);
        if (getContext().chat.includes(message)) {
            globalThis.toastr?.error('当前页面的改动还没保存。点此重试保存，先别刷新或切换聊天。', '互动手机', {
                timeOut: 0,
                extendedTimeOut: 0,
                closeButton: true,
                onclick: async () => {
                    if (!getContext().chat.includes(message)) return;
                    if (await saveChanges(message)) notify('success', '聊天已保存');
                },
            });
        }
    }
    return false;
});

function saveChanges(message) {
    return enqueueSave(getContext().chat, message);
}

// 只让原来的聊天和分支接手剧情。停止、切换、重新开写都会使旧预约失效。
let storyEpoch = 0;
function storyOrigin() {
    const { chatId, chat, name1, characterId, groupId } = getContext();
    const epoch = storyEpoch;
    return () => {
        const now = getContext();
        return epoch === storyEpoch && now.chat === chat && now.chatId === chatId && now.name1 === name1
            && now.characterId === characterId && now.groupId === groupId && getSettings().enabled && !document.body.dataset.generating;
    };
}

function cancelDelayedReplies() {
    for (const st of [...waiters]) {
        const { message, blockIndex } = st.waiting;
        cancelWait(st);
        if (getContext().chat.at(-1) === message && getSettings().enabled) refreshPanel(message, blockIndex);
    }
}

function scheduleStory(message, current) {
    if (!current()) return;
    const swipe = message.swipe_id;
    const original = stripImageUrls(message.mes);
    cancelDelayedReplies();
    setTimeout(async () => {
        if (!current() || !stillLive(message, swipe) || stripImageUrls(message.mes) !== original) return;
        storyEpoch++;
        try { await getContext().generate('normal'); }
        catch (err) { notify('error', `消息已写入，主 AI 没能接着写。${err?.message ?? err}`); }
    }, 100);
}

/** 对话和动态只在原来的最新楼接收回复，图片可以补到旧楼，但不能跨分支。 */
function stillLive(message, swipe) {
    return getContext().chat.at(-1) === message && message.swipe_id === swipe && getSettings().enabled;
}

// 模型读上下文、读图、流式输出期间，聊天或人设都可能被切换。
// 正文没变时不重复解析长线程；图回填等变动只重新校验一次收件人。
function replyGuard(message, index, swipe, controller) {
    const { chat, chatId, name1, characterId, groupId } = getContext();
    let text = message.mes;
    const key = panelKey(findPhoneBlocks(text)[index], swipe, name1);
    return () => {
        const now = getContext();
        if (!key || controller.signal.aborted || now.chat !== chat || now.chatId !== chatId || now.name1 !== name1
            || now.characterId !== characterId || now.groupId !== groupId || !stillLive(message, swipe)) return false;
        if (message.mes === text) return true;
        if (panelKey(findPhoneBlocks(message.mes)[index], swipe, name1) !== key) return false;
        text = message.mes;
        return true;
    };
}

/** 表情包库里（或者这段聊天里）有没有同样描述的表情包，有就返回那张图的地址。 */
function knownSticker(desc) {
    return findSticker(getSettings().stickerBook, desc) || findStickerInChat(getContext().chat, desc);
}

/** 正在画的表情包：同一个描述同时要好几张（一楼里连发两个一样的）时只画一次，大家等同一张 */
const stickerJobs = new Map();
function drawSticker(desc, signal) {
    const key = stickerKey(desc);
    let job = stickerJobs.get(key);
    if (!job) {
        // 多个面板在等同一张图。只有最后一个也取消了才停；迟到的旧图不能进库。
        const controller = new AbortController();
        job = { users: 0 };
        job.promise = generateImage(desc, { sticker: true, signal: controller.signal })
            .then((res) => {
                if (!controller.signal.aborted) keepSticker(desc, res.url);
                return res;
            })
            .finally(() => {
                if (stickerJobs.get(key) === job) stickerJobs.delete(key);
            });
        job.cancel = () => {
            if (--job.users > 0 || stickerJobs.get(key) !== job) return;
            stickerJobs.delete(key);
            controller.abort();
        };
        stickerJobs.set(key, job);
    }
    job.users++;
    signal.addEventListener('abort', job.cancel, { once: true });
    return job.promise.finally(() => signal.removeEventListener('abort', job.cancel));
}

function keepSticker(desc, url) {
    const settings = getSettings();
    settings.stickerBook = rememberSticker(settings.stickerBook, desc, url);
    getContext().saveSettingsDebounced();
}

/** "我"要发的几行里的表情包：库里（或这段聊天里）有的直接带上图，不用再画。 */
function fillStickers(text) {
    return String(text ?? '').split(/\r?\n/).map((line) => {
        const image = parseImage(line);
        const url = image?.sticker && !image.url ? knownSticker(image.desc) : '';
        return url ? formatImage(image.desc, url, true) : line;
    }).join('\n');
}

/** 同一轮里，同步命中的表情包随本楼一次存好。异步生图各自完成、校验分支、存档。 */
function requestImages(message, jobs, withReply = false) {
    const batch = { panels: new Set(), changed: false };
    for (const { index, desc, slot, cached } of jobs) requestImage(message, index, desc, slot, batch, cached);
    // 手机回复马上会 release 并保存整楼，不再重复刷一次。
    if (withReply) return;
    for (const index of batch.panels) refreshPanel(message, index);
    if (batch.changed) saveChanges(message);
}

/** 只取“我”刚发出、尚未有图的消息。 */
function mineJobs(block, from = 0) {
    const { name1 } = getContext();
    if (!block || block.screen || isFeedBlock(block) || !isUserOwner(block.owner, name1)) return [];
    return blockImages(block).flatMap((image, slot) =>
        slot >= from && !image.url && (image.sender === ME || image.sender === name1)
            ? [{ index: block.index, desc: image.desc, slot }] : []);
}

function drawMine(message, blockIndex, from = 0) {
    if (!getSettings().enabled || !getSettings().imageEnabled) return;
    requestImages(message, mineJobs(findPhoneBlocks(message.mes)[blockIndex], from));
}

/** user 刚发出去的一楼（放进输入框、自己接着写了正文再发的那种）：里面"我"写的图片、表情包开始画。 */
function drawSent(mesId) {
    const ctx = getContext();
    const message = ctx.chat[mesId];
    if (!message?.is_user || mesId !== ctx.chat.length - 1 || !mayHaveBlocks(message.mes)) return;
    if (!getSettings().enabled || !getSettings().imageEnabled) return;
    requestImages(message, findPhoneBlocks(message.mes).flatMap(block => mineJobs(block)));
}

/**
 * 让回短信的模型看一眼 user 选的图，写一两句图里是什么。
 * 交给主 AI 接着写、或者放进输入框的图片用：主 AI 读到的是这句说明。
 */
async function describePhoto(url) {
    const raw = await generate([
        { role: 'system', content: '你在给一张图片写说明。用一两句话客观写出图里看得到的内容（人物、物品、场景、图上的文字），不评价、不猜测。只输出这段说明，不加引号、前缀和方括号。' },
        { role: 'user', content: [{ type: 'text', text: '请描述这张图片。' }, { type: 'image_url', image_url: { url: await photoDataUrl(url) } }] },
    ], { maxTokens: 400 });
    const desc = stripWrappers(raw).replace(/^\s*[[【]\s*(?:识图|看图|图片描述|图片)\s*[:：]\s*/, '').replace(/[[\]【】\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!desc) throw new Error('模型没说出图里是什么。在「图片里是什么」里自己写一句再发');
    return desc;
}

async function requestImage(message, blockIndex, desc, slot, batch = null, knownUrl) {
    const ref = imageTarget(message, blockIndex, desc, slot);
    if (!ref || !getSettings().enabled || !getSettings().imageEnabled) return;
    const st = blockState(message, blockIndex);
    if (st.images.get(ref.at)?.pending) return;
    const controller = new AbortController();
    controllers.add(controller);
    st.images.set(ref.at, { pending: true, controller });
    try {
        const sender = ref.image.sender === ME ? getContext().name1 : ref.image.sender;
        const sticker = !!ref.image.sticker;
        // 表情包：同样的描述以前生成过就直接用那张，不再花钱。
        // 这张本来带着地址（图片文件没了才退回卡片）的，是 user 点了重新生成：不用那张坏的
        const cached = sticker ? knownUrl ?? knownSticker(desc) : '';
        let url = cached && cached !== ref.image.url ? cached : '';
        if (!url) {
            if (batch) batch.panels.add(blockIndex);
            else refreshPanel(message, blockIndex);
            // 只有 await 之前同步拿到的图能参加这一批。
            batch = null;
            if (sticker && cached) {
                getSettings().stickerBook = forgetSticker(getSettings().stickerBook, desc);
            }
            ({ url } = sticker ? await drawSticker(desc, controller.signal) : await generateImage(desc, { sender, signal: controller.signal }));
        } else if (!findSticker(getSettings().stickerBook, desc)) {
            // 聊天记录里找到的：顺手记进库里
            keepSticker(desc, url);
        }
        if (controller.signal.aborted || !getContext().chat.includes(message)) return;
        // 等图的时候正文多半变过（接着聊了几句、评论了、别的图先好了）：重新找这张图，找得到就写
        const next = writeImage(message, ref, url);
        const spot = next === null ? locateImage(message, ref) : null;
        if (spot && spot.reason !== 'filled') {
            console.warn(LOG, '图生成好了但写不回去', { reason: spot.reason ?? 'write', ref, swipe: message.swipe_id, blocks: findPhoneBlocks(message.mes).map((b) => ({ app: b.app, owner: b.owner, contact: b.contact, images: blockImages(b) })) });
            throw new Error(spot.reason === 'branch' ? '这一楼已经换成另一条回复了（重 roll 或滑走了），这张图没放进去'
                : '正文里找不到这张图的描述了（被编辑或删掉了），这张图没放进去');
        }
        // 已经有图了（比如同一张点了两次）：不重复写，也不算失败
        if (next !== null) commit(message, next);
        st.images.delete(ref.at);
        if (batch) {
            batch.panels.add(blockIndex);
            if (next !== null) batch.changed = true;
        } else {
            refreshPanel(message, blockIndex);
            if (next !== null) await saveChanges(message);
        }
    } catch (err) {
        if (controller.signal.aborted) return;
        const text = String(err?.message ?? err);
        console.error(LOG, '生图失败', err);
        // 报错挂在那张图的卡片上；那个位置已经不是这张图了（正文被改过），就弹一句提示，免得挂到别的图上
        const there = blockImages(findPhoneBlocks(message.mes)[blockIndex])[ref.at];
        if (there?.desc === desc) st.images.set(ref.at, { pending: false, error: text });
        else {
            st.images.delete(ref.at);
            notify('warning', `「${desc}」${text}`);
        }
        refreshPanel(message, blockIndex);
    } finally {
        controllers.delete(controller);
        if (st.images.get(ref.at)?.controller === controller) st.images.delete(ref.at);
    }
}

// 自动出图的上限：主 AI 刚写完的一楼、回短信的模型的一次回复，里面还没有图的照片和表情包按顺序出，
// 到设置里「最多自动出几张」（默认 3）为止，其余的留成卡片，想看再点。
// 能复用的表情包（库里有的、聊天里发过的）直接贴上，不花钱、不占名额。
const AUTO_IMAGES_LIMIT = 12;

function autoImageLimit() {
    const max = Math.round(Number(getSettings().autoImageMax));
    return Number.isFinite(max) ? Math.min(AUTO_IMAGES_LIMIT, Math.max(1, max)) : 3;
}
const autoTried = new WeakMap();

/**
 * 主 AI 刚写完一楼，里面有对方发的图片消息：直接去生成，不用 user 再点一下。
 * 只管刚生成出来的最新一楼；打开旧聊天、翻旧楼都不会触发，免得一进聊天就花钱。
 */
function autoImages(mesId) {
    const settings = getSettings();
    if (!settings.enabled || !settings.imageEnabled || !settings.autoImage) return;
    const ctx = getContext();
    const message = ctx.chat[mesId];
    if (!message || message.is_user || message.is_system || mesId !== ctx.chat.length - 1) return;
    const panels = findPhoneBlocks(message.mes).map(block => ({
        index: block.index, images: blockImages(block),
    })).filter(panel => panel.images.length);
    if (!panels.length) return;
    let attempts = autoTried.get(message);
    if (!attempts) autoTried.set(message, (attempts = new Map()));
    const swipe = message.swipe_id ?? 0;
    if (!attempts.has(swipe)) attempts.set(swipe, { tried: new Set(), spent: 0 });
    requestImages(message, autoImageJobs(panels, {
        chat: ctx.chat, book: settings.stickerBook, pending: stickerJobs, limit: autoImageLimit(), state: attempts.get(swipe),
    }));
}

async function zoomImage(src, desc, caption = '') {
    const ctx = getContext();
    const box = document.createElement('div');
    const img = document.createElement('img');
    img.src = src;
    img.alt = desc;
    img.title = desc;
    img.className = 'stphone-zoom';
    box.append(img);
    if (caption) {
        const note = document.createElement('pre');
        note.className = 'stphone-zoom-caption';
        note.textContent = caption;
        box.append(note);
    }
    await ctx.callGenericPopup(box, ctx.POPUP_TYPE.DISPLAY, '', { wide: true, large: true, allowVerticalScrolling: true });
}

/**
 * @param {object} message 楼层消息对象
 * @param {number} blockIndex 这一楼里第几个 <phone>
 * @param {Promise<void>} [earlierSave] 还在进行中的存档，写回复前先等它
 */
function onReroll(message, blockIndex) {
    const st = blockState(message, blockIndex);
    if (st.pending || st.waiting || document.body.dataset.generating || !stillLive(message, message.swipe_id)) return;
    if ([...st.images.values()].some(task => task.pending)) return notify('warning', '这段对话还有图片在生成，等画完再重 Roll');
    const plan = rerollPlan(message.mes, blockIndex, getContext().name1);
    if (!plan || !window.confirm(`重 Roll 对方最后 ${plan.count} 条消息？会重新请求一次，成功后才替换原回复。`)) return;
    return requestReply(message, blockIndex, null, plan);
}

async function requestReply(message, blockIndex, earlierSave, plan = null) {
    const st = blockState(message, blockIndex);
    const swipe = message.swipe_id;
    if (st.pending || !stillLive(message, swipe)) return;
    const controller = new AbortController();
    controllers.add(controller);
    const current = replyGuard(message, blockIndex, swipe, controller);
    st.pending = controller;
    st.retryRoll = !!plan;
    st.preview = [];
    st.error = '';
    refreshPanel(message, blockIndex);

    let frame = 0;
    let latest = '';
    let written = false;
    let renamed = null;
    let withPhotos = false;
    const release = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        controllers.delete(controller);
        if (st.pending !== controller) return;
        st.pending = null;
        st.preview = [];
        if (getSettings().enabled && getContext().chat.includes(message)) refreshPanel(message, blockIndex);
    };

    try {
        const ctx = getContext();
        const mesId = ctx.chat.indexOf(message);
        if (mesId < 0) return;
        const replacement = plan && withoutReply(message.mes, blockIndex, plan);
        if (plan && replacement == null) throw new Error('对话已变，原回复已保留');
        const { messages, block, lines, replyAs, allowedSenders, photos: attached, slots, relation, allowCut, allowRename, nickFor } = await buildMessages(mesId, blockIndex, replacement);
        if (!current()) return;
        const replyOptions = { app: block.app, allowRename, contact: replyAs, allowedSenders, aliases: senderAliases(phoneBook().book, allowedSenders), meNames: [ME, ctx.name1], threadLines: lines };
        // "我"发的、模型还没看过的图片附在 user 消息后面（OpenAI 的多模态格式）
        if (attached.length) {
            withPhotos = true;
            const urls = await Promise.all(attached.map(photoDataUrl));
            const last = messages.at(-1);
            last.content = [{ type: 'text', text: last.content }, ...urls.map((url) => ({ type: 'image_url', image_url: { url } }))];
        }

        if (!current()) return;
        const raw = await generate(messages, {
            signal: controller.signal,
            onText: (full) => {
                latest = full;
                frame ||= requestAnimationFrame(() => {
                    frame = 0;
                    if (st.pending !== controller || !current()) return;
                    st.preview = parseReply(latest, { ...replyOptions, partial: true }).lines;
                    refreshPreview(message, blockIndex);
                });
            },
        });
        if (!current()) return;

        const parsed = parseReply(raw, replyOptions);
        if (isModelError(raw) || parsed.lines.some(line => isModelError(line.text))) throw new Error('模型返回了错误提示，请重试');
        if (plan && !parsed.lines.length) throw new Error('未收到新的回复，原回复已保留');
        const { dropped, actions, seen } = parsed;
        // 拉黑 / 删除着的时候，对方的消息不一定到得了；对方自己也可能拉黑、删除、发好友申请
        const { entries, quiet } = settleRelationReply(relation, parsed.lines, parsed.relations, allowCut);
        // 指令只有在整轮成功后才生效，按发言顺序插入。改名本身不会再发起请求。
        if (parsed.rename && allowRename && getSettings().groupRename !== false) {
            const { name, actor, at } = parsed.rename;
            const group = groupAt(ctx, blockIndex);
            if (group?.members.includes(actor) && name !== group.name && !group.conflict(name)) {
                entries.splice(at, 0, renameNote(actor, name));
            }
        }
        const reply = entries.filter((e) => typeof e !== 'string');
        // 只回了一个 [收款] 也算数：对方收了钱没说话；对方不理（没通过申请、没来加好友）也是正常结果
        // 对方这次给自己起了 / 改了网名（只回了这一行也算数）
        if (nickFor && cleanName(parsed.nick)) renamed = { name: nickFor, nick: cleanName(parsed.nick) };
        if (!entries.length && !actions.length && !seen.length && !quiet && !renamed) {
            if (parsed.rename) return;
            throw new Error(dropped ? '回复里的发言人不属于这段对话，已丢弃' : '模型没有返回可用的消息');
        }
        // 等回复期间聊天可能被切走、正文可能被改过
        if (getContext().chat.indexOf(message) < 0) return;
        const target = locateBlock(message.mes, blockIndex, block);
        if (!target || target.index !== blockIndex) throw new Error('正文被改过，找不到这段对话了');
        // 对方收下 / 退还了"我"发的转账、红包：先记在那条卡片上，再接新消息
        let text = plan ? withoutReply(message.mes, blockIndex, plan) : message.mes;
        if (plan && (text == null || !reply.length || [...st.images.values()].some(task => task.pending))) {
            throw new Error('对话变化或新回复无效，原回复已保留');
        }
        const mineLine = (l) => l.sender === ME || l.sender === ctx.name1;
        for (const action of actions) text = settleMine(text, target.index, action, mineLine) ?? text;
        // 这次附给模型看的图：按顺序记上它写的描述。它没写描述的也不再重发，免得每次回复都带着图
        text = finishPhotos(text, target.index, slots, seen);
        commit(message, appendLines(text, target.index, entries.map((e) => (typeof e === 'string' ? e : formatLine(e)))));
        if (plan) {
            st.images.clear();
            st.voices.clear();
            st.retryRoll = false;
        }
        written = true;
        // 这次回复里的照片、表情包按顺序自动出，到设置的上限为止（库里有的表情包直接贴上，不占名额）；
        // 再多的留成描述卡片，想看再点
        if (getSettings().imageEnabled) {
            const images = reply.flatMap(l => l.image ? [l.image] : l.inline ?? []);
            if (images.length) {
                const panel = { index: target.index, images, offset: blockImages(plan ? block : target).length };
                requestImages(message, autoImageJobs([panel], {
                    chat: ctx.chat, book: getSettings().stickerBook, pending: stickerJobs, limit: autoImageLimit(),
                }), true);
            }
        }
    } catch (err) {
        if (current() && st.pending === controller && err?.name !== 'AbortError') {
            st.error = String(err?.message ?? err) + (withPhotos ? '（这次带了你发的图片：回短信的模型要能看图，不能的话到设置里关掉「识图」）' : '');
            console.error(LOG, '回复失败', err);
        }
    } finally {
        // 回复一写进正文就放开输入框，存档在后面慢慢做
        release();
    }

    if (written && renamed) await setStoryNick(renamed.name, renamed.nick);
    if (written) {
        await earlierSave;
        if (getContext().chat.includes(message)) await saveChanges(message);
    }
}

/** 发完以后等几秒再让对方回（毫秒）。0 = 发一句回一句。 */
function replyDelayMs() {
    const n = Number(getSettings().replyDelay);
    return (Number.isFinite(n) ? Math.min(Math.max(n, 0), 60) : 5) * 1000;
}

function cancelWait(st) {
    if (!st.waiting) return;
    clearTimeout(st.waiting.timer);
    st.waiting = null;
    waiters.delete(st);
}

/** 不等了，现在就让对方回（时间到了，或者 user 点了「发完了」）。 */
function replyNow(message, blockIndex) {
    const st = blockState(message, blockIndex);
    const waiting = st.waiting;
    if (!waiting) return;
    cancelWait(st);
    if (waiting.key !== panelKey(findPhoneBlocks(message.mes)[blockIndex], message.swipe_id, getContext().name1)
        || document.body.dataset.generating || !getSettings().enabled) {
        reconcileFloor(message, cancelWait);
        if (getSettings().enabled) refreshPanel(message, blockIndex);
        return;
    }
    const ctx = getContext();
    // 等的这会儿剧情已经往下走了（发了新楼层）或者这一楼没了：这几条交给主 AI，不再单独回
    if (ctx.chat.at(-1) !== message) {
        refreshPanel(message, blockIndex);
        return;
    }
    requestReply(message, blockIndex, waiting.saved);
}

/**
 * user 的消息已经写进正文：过几秒再让对方回。这几秒里接着发，就攒在一起回，像对方一次发好几条那样。
 * 输入框里还有字（正在打下一条）时继续等，停手半分钟才回。
 */
function scheduleReply(message, blockIndex, saved, start) {
    const st = blockState(message, blockIndex);
    const delay = replyDelayMs();
    if (!delay) {
        cancelWait(st);
        return requestReply(message, blockIndex, saved);
    }
    const fire = () => {
        const waiting = st.waiting;
        if (!waiting) return;
        const idle = Date.now() - waiting.typedAt;
        if (st.draft.trim() && idle < TYPING_HOLD_MS) {
            waiting.timer = setTimeout(fire, Math.max(TYPING_HOLD_MS - idle, 500));
            return;
        }
        if (st.waiting?.fire === fire) replyNow(message, blockIndex);
    };
    clearTimeout(st.waiting?.timer);
    st.waiting = { start: st.waiting?.start ?? start, saved, fire, message, blockIndex, key: panelKey(findPhoneBlocks(message.mes)[blockIndex], message.swipe_id, getContext().name1), typedAt: st.waiting?.typedAt ?? 0, timer: setTimeout(fire, delay) };
    waiters.add(st);
    refreshPanel(message, blockIndex);
    return undefined;
}

/** user 在面板的输入框里打字：还在等的话，从头再等。 */
function onTyping(message, blockIndex) {
    const waiting = blockState(message, blockIndex).waiting;
    if (!waiting) return;
    waiting.typedAt = Date.now();
    clearTimeout(waiting.timer);
    waiting.timer = setTimeout(waiting.fire, replyDelayMs());
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.now] 不等 user 接着发，马上让对方回（从弹窗、命令发出来的）
 */
function onSend(message, blockIndex, input, { now = false } = {}) {
    const ctx = getContext();
    const mesId = ctx.chat.indexOf(message);
    // 这一楼的标签里写着网名、备注（手改的正文、别处塞进来的楼）：先换回本名再接着聊
    if (mesId >= 0) canonFloor(message, phoneBook().book);
    const block = findPhoneBlocks(message.mes)[blockIndex];
    if (mesId < 0 || !block) {
        notify('warning', '这段手机对话已经不在了，消息没发出去');
        return;
    }
    if (mesId !== ctx.chat.length - 1) {
        notify('info', '只有最新一楼的手机可以回复');
        syncLiveFloor();
        return;
    }
    if (!getSettings().enabled || block.screen || isFeedBlock(block) || !isUserOwner(block.owner, ctx.name1) || blockState(message, blockIndex).pending) return false;
    if (document.body.dataset.generating) {
        notify('info', '主 AI 正在写，等它写完再发');
        return false;
    }
    // input 是输入框里的字；也可以直接给已经拼好的"我"行（发图片时用）
    const existing = parseLines(block.body);
    const mine = Array.isArray(input) ? input : buildMyLines(input, existing);
    if (!mine.length) return;
    if (mine.some(line => !supportsText(block.app, line.text))) {
        notify('info', '这个平台不支持该消息类型，请换个平台或改发文字');
        return false;
    }
    // "我"写的 [图片：画面描述]、[表情包：样子]：发出去就开始画；库里有的表情包直接带上图
    const drawing = getSettings().imageEnabled;
    const firstSlot = blockImages(block).length;
    const mineImages = [];
    for (const line of mine) {
        const image = parseImage(line.text);
        if (!image) continue;
        const ready = drawing && image.sticker && !image.url ? knownSticker(image.desc) : '';
        if (ready) line.text = formatImage(image.desc, ready, true);
        mineImages.push({ desc: image.desc, todo: drawing && !image.url && !ready });
    }
    const relation = threadRelation(mesId, block);
    if (relation?.view === 'blocked' || relation?.view === 'deleted') {
        notify('info', relation.view === 'blocked' ? '你把对方拉黑了，先解除拉黑再发' : '你把对方删除了，先重新添加再发');
        refreshPanel(message, blockIndex);
        return;
    }

    commit(message, appendLines(message.mes, blockIndex, markUndelivered(mine, relation)));
    blockState(message, blockIndex).error = '';
    mineImages.forEach((image, i) => {
        if (image.todo) requestImage(message, blockIndex, image.desc, firstSlot + i);
    });
    // 被对方拉黑 / 删除了：消息发不过去，对方也就不会回
    if (relation && relation.view !== 'normal') {
        cancelWait(blockState(message, blockIndex));
        refreshPanel(message, blockIndex);
        saveChanges(message);
        return true;
    }
    const saved = saveChanges(message);
    if (now) {
        cancelWait(blockState(message, blockIndex));
        requestReply(message, blockIndex, saved);
    } else {
        scheduleReply(message, blockIndex, saved, existing.length);
    }
    return true;
}

/** 这段对话里两个人现在的关系（拉黑 / 删除）；群聊、别人的手机没有这回事，返回 null。 */
function threadRelation(mesId, block) {
    const ctx = getContext();
    if (!block || block.screen || isFeedBlock(block) || participants(block, parseLines(block.body), ctx.name1).group || !isUserOwner(block.owner, ctx.name1)) return null;
    return relationAt(ctx.chat, mesId, { contact: block.contact, app: block.app, userName: ctx.name1, blockIndex: block.index });
}

/**
 * user 在面板里拉黑 / 解除拉黑 / 删除好友 / 发朋友验证 / 通过对方的申请。
 * 记成一行系统提示写进正文；该对方有反应的（被删了来加好友、收到申请、申请被通过）接着请求回复。
 * @param {'block'|'unblock'|'delete'|'request'|'accept'} act
 * @param {string} [note] 朋友验证里写的话
 */
async function onRelation(message, blockIndex, act, note = '') {
    const ctx = getContext();
    const mesId = ctx.chat.indexOf(message);
    const block = findPhoneBlocks(message.mes)[blockIndex];
    if (mesId < 0 || !block) return;
    if (mesId !== ctx.chat.length - 1) {
        notify('info', '只有最新一楼的手机可以操作');
        syncLiveFloor();
        return;
    }
    const st = blockState(message, blockIndex);
    if (st.pending) {
        notify('info', '对方正在回消息，等一下');
        return;
    }
    const rel = threadRelation(mesId, block);
    if (!rel) return;
    let mark = '';
    let reply = false;
    // 对方的申请还挂着的时候点「重新添加」，就是通过
    const accepting = rel.view === 'deleted' && rel.request === 'them' && (act === 'accept' || act === 'request');
    if (accepting) {
        mark = RELATION_MARKS.myAccept;
        reply = true;
    } else if (act === 'block' && !rel.iBlocked) {
        mark = RELATION_MARKS.myBlock;
    } else if (act === 'unblock' && rel.iBlocked) {
        mark = RELATION_MARKS.myUnblock;
    } else if (act === 'delete' && rel.deletedBy !== 'me') {
        mark = RELATION_MARKS.myDelete;
        // 对方发现被删了，可能来加好友；本来就被对方拉黑 / 删除着的，对方不会来
        reply = !rel.iBlocked && !rel.theyBlocked && !rel.deletedBy;
    } else if (act === 'request' && rel.deletedBy && !rel.iBlocked) {
        mark = requestMark('me', sanitizeText(note).slice(0, 60));
        reply = !rel.theyBlocked;
    }
    if (!mark) return;
    cancelWait(st);
    commit(message, appendLines(message.mes, blockIndex, [mark]));
    st.error = '';
    refreshPanel(message, blockIndex);
    const saved = saveChanges(message);
    if (reply) await requestReply(message, blockIndex, saved);
    else await saved;
}

/** user 点了对方发来的转账（收款 / 退还）或红包（拆开）：把结果记在那条卡片上，不另外请求回复。 */
async function onCard(message, blockIndex, lineIndex, act) {
    const ctx = getContext();
    const mesId = ctx.chat.indexOf(message);
    if (mesId < 0) return;
    if (mesId !== ctx.chat.length - 1) {
        notify('info', '只有最新一楼的手机可以操作');
        syncLiveFloor();
        return;
    }
    const block = findPhoneBlocks(message.mes)[blockIndex];
    const line = block && parseLines(block.body)[lineIndex];
    // 自己发的要等对方处理，不能自己点
    if (!line?.card || line.sender === ME || line.sender === ctx.name1) return;
    const state = { accept: '已收款', return: '已退还', open: '已领取' }[act];
    const next = setCardState(message.mes, blockIndex, lineIndex, state);
    if (next === null) return;
    commit(message, next);
    refreshPanel(message, blockIndex);
    await saveChanges(message);
}

/**
 * user 发一张图片：缩小后存进酒馆，写成"我"的图片消息，再去请求回复。
 * 开着识图时描述先写"待识别"，由回短信的模型看图后补上；关着时描述就是 user 自己写的说明。
 * @param {string} caption 开着识图时是跟着图一起发的一句话（可空）；关着时是图片说明（必填）
 */
async function onSendPhoto(message, blockIndex, file, caption) {
    const ctx = getContext();
    const vision = !!getSettings().visionEnabled;
    const note = String(caption ?? '').trim();
    if (!vision && !note) throw new Error('没开识图时要写一句图片里是什么，对方只能靠这句话知道');
    if (ctx.chat.indexOf(message) !== ctx.chat.length - 1) throw new Error('只有最新一楼的手机可以发消息');
    const swipe = message.swipe_id;
    const before = findPhoneBlocks(message.mes)[blockIndex];
    const url = await saveUserPhoto(file);
    const block = findPhoneBlocks(message.mes)[blockIndex];
    if (!stillLive(message, swipe) || !before || !block || locateBlock(message.mes, blockIndex, before)?.index !== blockIndex) {
        throw new Error('对话或分支已改变，图片没发出去');
    }
    const thread = parseLines(block.body);
    const base = lastTime(thread);
    const time = base ? addMinutes(base, 1) : '';
    const lines = [{ type: 'msg', time, sender: ME, text: formatImage(vision ? UNSEEN : note, url) }];
    if (vision && note) lines.push(...buildMyLines(note, thread));
    // 不等回复：图片一写进正文就算发出去了
    if (!onSend(message, blockIndex, lines)) throw new Error('现在无法发送，图片仍在这里');
}

// ───────── 朋友圈 ─────────

/** 这一楼还是不是最新一楼、这个块还是不是朋友圈；不是就提示一句。 */
function liveFeed(message, blockIndex) {
    const ctx = getContext();
    const mesId = ctx.chat.indexOf(message);
    const block = findPhoneBlocks(message.mes)[blockIndex];
    if (mesId < 0 || !block || !isFeedBlock(block)) {
        notify('warning', '这条动态已经不在了');
        return null;
    }
    if (mesId !== ctx.chat.length - 1) {
        notify('info', '只有最新一楼的手机可以操作');
        syncLiveFloor();
        return null;
    }
    return block;
}

/** user 给一条动态点赞 / 取消赞：只记在正文里，不请求回复。 */
async function onLike(message, blockIndex, postIndex) {
    if (!liveFeed(message, blockIndex)) return;
    const next = toggleLike(message.mes, blockIndex, postIndex, ME);
    if (next === null) return;
    commit(message, next);
    refreshPanel(message, blockIndex);
    await saveChanges(message);
}

/** user 在一条动态下面写评论（to 不空就是回复某个人），写进正文后去请求别人的回应。 */
function onComment(message, blockIndex, postIndex, input, to) {
    if (!liveFeed(message, blockIndex)) return;
    const text = sanitizeText(input);
    if (!text) return;
    const next = addComments(message.mes, blockIndex, postIndex, [{ sender: ME, to: sanitizeText(to).replace(/[:：]/g, ''), text }]);
    if (next === null) {
        notify('warning', '这条动态已经不在了，评论没发出去');
        return;
    }
    commit(message, next);
    blockState(message, blockIndex).error = '';
    const saved = saveChanges(message);
    requestFeedReply(message, blockIndex, postIndex, saved);
    return true;
}

/**
 * 请回短信的模型写一条动态下面的新反应：别人点的赞、写的评论。
 * user 刚发的动态、user 刚写的评论都走这里。
 */
async function requestFeedReply(message, blockIndex, postIndex, earlierSave) {
    const st = blockState(message, blockIndex);
    const swipe = message.swipe_id;
    if (st.pending || !stillLive(message, swipe)) return;
    const controller = new AbortController();
    controllers.add(controller);
    const current = replyGuard(message, blockIndex, swipe, controller);
    st.pending = controller;
    st.feedPost = postIndex;
    st.preview = [];
    st.error = '';
    refreshPanel(message, blockIndex);

    let frame = 0;
    let latest = '';
    let written = false;
    let withPhotos = false;
    const release = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        controllers.delete(controller);
        if (st.pending !== controller) return;
        st.pending = null;
        st.preview = [];
        if (getSettings().enabled && getContext().chat.includes(message)) refreshPanel(message, blockIndex);
    };

    try {
        const ctx = getContext();
        const mesId = ctx.chat.indexOf(message);
        if (mesId < 0) return;
        const { messages, post, photos, slots, excluded, block: original } = await buildFeedMessages(mesId, blockIndex, postIndex);
        if (!current()) return;
        const options = { meNames: [ME, ctx.name1], excluded };
        if (photos.length) {
            withPhotos = true;
            const urls = await Promise.all(photos.map(photoDataUrl));
            const last = messages.at(-1);
            last.content = [{ type: 'text', text: last.content }, ...urls.map((url) => ({ type: 'image_url', image_url: { url } }))];
        }
        if (!current()) return;
        const raw = await generate(messages, {
            signal: controller.signal,
            onText: (full) => {
                latest = full;
                frame ||= requestAnimationFrame(() => {
                    frame = 0;
                    if (st.pending !== controller || !current()) return;
                    st.preview = parseFeedReply(latest, { ...options, partial: true }).comments;
                    refreshPreview(message, blockIndex);
                });
            },
        });
        if (!current()) return;

        const { likes, comments, seen, dropped, hidden } = parseFeedReply(raw, options);
        if (!likes.length && !comments.length && !seen.length) {
            if (hidden) return;
            throw new Error(dropped ? '模型只替"我"写了评论，已丢弃' : '模型没有返回可用的赞或评论');
        }
        if (getContext().chat.indexOf(message) < 0) return;
        const block = findPhoneBlocks(message.mes)[blockIndex];
        const at = block && block.owner === original.owner && block.app === original.app && isFeedBlock(block) ? locatePost(block.body, postIndex, post) : -1;
        if (at < 0) throw new Error('正文被改过，找不到这条动态了');
        st.feedPost = at;
        let text = message.mes;
        // 这次附给模型看的配图：记上它写的描述；它没写的也不再重发
        text = finishPhotos(text, blockIndex, slots, seen, at);
        const old = new Set(parseFeed(block.body).posts[at].likes);
        text = addLikes(text, blockIndex, at, likes.filter((name) => !old.has(name))) ?? text;
        text = addComments(text, blockIndex, at, comments.map(({ sender, to, text: said }) => ({ sender, to, text: said }))) ?? text;
        commit(message, text);
        written = true;
    } catch (err) {
        if (current() && st.pending === controller && err?.name !== 'AbortError') {
            st.error = String(err?.message ?? err) + (withPhotos ? '（这次带了你配的图：回短信的模型要能看图，不能的话到设置里关掉「识图」）' : '');
            console.error(LOG, '朋友圈回应失败', err);
        }
    } finally {
        release();
    }
    if (written) {
        await earlierSave;
        if (getContext().chat.includes(message)) await saveChanges(message);
    }
}

/**
 * user 发一条朋友圈：新开一楼（user 楼层），里面是一整个 <phone app="朋友圈">。
 * @param {object} o
 * @param {File} [o.file] 配的照片
 * @param {string} [o.photoNote] 没开识图时，照片里是什么
 * @param {string} [o.imageDesc] 没配照片时，让生图接口画一张的画面描述
 * @param {string} o.reply phone：好友们直接来点赞评论；story：交给主 AI 接着写；none：放进输入框
 */
async function postMoment({ text, file, photoNote, imageDesc, location, reply, time, app, narration = '', draft }) {
    const ctx = getContext();
    const settings = getSettings();
    if (!settings.enabled) throw new Error('互动手机没启用，先到设置里打开');
    if (ctx.characterId === undefined && !ctx.groupId) throw new Error('先打开一段聊天');
    if (document.body.dataset.generating) throw new Error('主 AI 正在写，等它写完再发');
    const mode = replyMode(reply) || replyMode(settings.momentReply) || 'phone';
    const said = sanitizeText(text);
    const drawn = file ? '' : sanitizeText(imageDesc).replace(/[[\]【】]/g, ' ').trim();
    if (!said && !file && !drawn) throw new Error('还没写要发什么');

    const current = storyOrigin();
    const origin = captureDraft(null);
    const images = [];
    if (file) {
        const vision = !!settings.visionEnabled;
        const note = sanitizeText(photoNote).replace(/[[\]【】]/g, ' ').trim();
        if (!vision && !note) throw new Error('没开识图时要写一句照片里是什么，好友只能靠这句话知道');
        const url = await saveUserPhoto(file);
        origin.check();
        // 主 AI / 草稿模式不另发识图请求，也不留待下次评论补传的标记。
        const desc = vision && mode === 'phone' ? UNSEEN : note || '图片';
        images.push({ desc, url });
    } else if (drawn) {
        images.push({ desc: drawn });
    }
    const recent = recentPhoneTime(ctx.chat.slice(-6).map((m) => m.mes));
    const stamp = normalizeTime(time) || (recent ? addMinutes(recent, 1) : '');
    const lead = String(narration ?? '').trim();
    const feed = buildFeedBlock({ app: app || '朋友圈', time: stamp, text: said, images, location });
    // 前面的正文（旁白、对白）和这条动态发在同一楼，正文在前
    const block = lead ? `${lead}\n\n${feed}` : feed;

    if (!current()) throw new Error('聊天状态已改变，未发送');
    if (mode === 'none') {
        putInBox(block, draft);
        return;
    }
    if (mode === 'story') cancelDelayedReplies();
    const { message, saved } = await postUserFloor(block);
    if (!current() || !saved) return;
    const posted = findPhoneBlocks(message?.mes ?? '').at(-1);
    if (!posted || !isFeedBlock(posted) || ctx.chat.at(-1) !== message) throw new Error('动态发出去了，但没能变成朋友圈（可能被别的正则或扩展改过）');
    // 让生图接口画的配图：发出去就开始画，不用再点
    if (drawn && settings.imageEnabled) requestImage(message, posted.index, drawn);
    if (mode === 'phone') requestFeedReply(message, posted.index, parseFeed(posted.body).posts.length - 1);
    else scheduleStory(message, current);
}

/** /moment 命令：写了内容就直接发，没写就弹窗（可以配图、写位置）。 */
async function momentCommand(args, value) {
    const arg = (v) => (typeof v === 'string' ? v.trim() : '');
    try {
        const settings = getSettings();
        const reply = replyMode(arg(args?.reply));
        if (arg(args?.reply) && !reply) throw new Error('reply 只能写 phone、story 或 none');
        const common = { time: arg(args?.time), app: arg(args?.app) };
        const direct = arg(value);
        if (direct) {
            await postMoment({ text: direct, location: arg(args?.location), reply, ...common });
            return '';
        }
        // 没写内容：弹窗。输入框里已经打好的字是剧情正文，放在动态前面那一格；其实是动态的文字的话，弹窗里点一下对调
        const box = document.querySelector('#send_textarea');
        const snapshot = captureDraft(box);
        const boxText = box instanceof HTMLTextAreaElement && !box.value.trimStart().startsWith('/') ? box.value.trim() : '';
        const picked = await askMoment({
            text: '',
            narration: boxText,
            fromBox: !!boxText,
            location: arg(args?.location),
            reply: reply || settings.momentReply,
            vision: !!settings.visionEnabled,
            canDraw: !!settings.imageEnabled,
        });
        if (!picked) return '';
        snapshot.check();
        const draft = boxText ? snapshot : null;
        await postMoment({ ...picked, ...common, draft });
        draft?.clear();
    } catch (err) {
        notify('error', String(err?.message ?? err));
        console.error(LOG, '发朋友圈失败', err);
    }
    return '';
}

/** 往聊天里加一条 user 楼层，不触发主 AI 生成。优先用酒馆自己的发送函数：头像、正则、事件都和手打的一样。 */
async function postUserFloor(text) {
    const ctx = getContext();
    const origin = captureDraft(null);
    let tavern;
    try {
        tavern = await import('../../../../script.js');
    } catch (err) {
        console.warn(LOG, '用不了酒馆的发送函数，改成自己写楼层', err);
    }
    origin.check();
    // 发送函数本身失败时不再重复追加一楼。
    if (!getSettings().enabled || document.body.dataset.generating) throw new Error('聊天状态已改变，未发送');
    if (typeof tavern?.sendMessageAsUser === 'function') {
        const oldLength = ctx.chat.length;
        const sent = await tavern.sendMessageAsUser(text, '');
        const message = sent?.mes ? sent : ctx.chat.length === oldLength + 1 ? ctx.chat[oldLength] : null;
        if (!message?.is_user) throw new Error('酒馆没有确认发送，请先检查当前楼层');
        return { message, saved: true };
    }
    const message = { name: ctx.name1, is_user: true, is_system: false, send_date: ctx.humanizedDateTime?.() ?? new Date().toISOString(), mes: text, extra: {} };
    ctx.chat.push(message);
    const mesId = ctx.chat.length - 1;
    const swipe = message.swipe_id;
    const saved = await saveChanges(message);
    if (!stillLive(message, swipe)) return { message, saved: false };
    const events = ctx.event_types ?? ctx.eventTypes;
    await ctx.eventSource.emit(events.MESSAGE_SENT, mesId);
    if (!stillLive(message, swipe)) return { message, saved: false };
    ctx.addOneMessage(message);
    await ctx.eventSource.emit(events.USER_MESSAGE_RENDERED, mesId);
    return { message, saved: !!saved && stillLive(message, swipe) };
}

const HIDDEN_KEY = 'stphone_hidden_contacts';

/** 这段聊天里 user 不想在「发消息」里看到的名字（存在这段聊天自己的元数据里）。 */
function hiddenContacts() {
    const raw = getContext().chatMetadata?.[HIDDEN_KEY];
    return Array.isArray(raw) ? raw.filter((name) => typeof name === 'string') : [];
}

function setContactHidden(name, hidden) {
    const ctx = getContext();
    if (!ctx.chatMetadata) throw new Error('先打开一段聊天');
    const list = hiddenContacts().filter((item) => item !== name);
    if (hidden) list.push(name);
    if (list.length) ctx.chatMetadata[HIDDEN_KEY] = list.slice(-200);
    else delete ctx.chatMetadata[HIDDEN_KEY];
    (ctx.saveMetadataDebounced ?? ctx.saveMetadata)?.();
}

/**
 * 这段聊天里能直接点的联系人：手机里聊过的人和群，再加上当前角色（群聊卡是各个成员）。
 * @param {object} [o]
 * @param {boolean} [o.all] 整理的时候用：多列一些，user 去掉的也带上（hidden: true）
 */
function contactChoices({ all = false } = {}) {
    const ctx = getContext();
    // 旧楼里写着网名、备注的（主 AI 写的）：认回本名，同一个人只留一个
    const { book } = phoneBook();
    const gone = new Set(hiddenContacts());
    const seen = new Map();
    for (const c of threadRefs(ctx)) {
        const contact = c.group ? c.contact : realName(book, c.contact);
        const key = c.group ? c.key : threadKey({ ...c, contact });
        if (seen.has(key)) continue;
        const hiddenAs = c.aliases ? [...c.aliases].find(name => gone.has(name)) ?? c.aliases.values().next().value : contact;
        seen.set(key, { app: c.app, members: c.members, aliases: c.aliases, contact, hiddenAs, hidden: gone.has(hiddenAs) });
        if (seen.size >= 40) break;
    }
    const list = all ? [...seen.values()] : [...seen.values()].filter((c) => !c.hidden).slice(0, 8);
    for (const entry of book) {
        if (!entry.person) continue;
        const contact = splitNames(entry.name)[0];
        if (contact && (all || !gone.has(contact)) && !list.some(c => c.contact === contact && !c.members.length)) {
            list.push({ contact, app: '', members: [], hidden: gone.has(contact) });
        }
    }
    const names = ctx.groupId
        ? (ctx.groups?.find((g) => g.id === ctx.groupId)?.members ?? []).map((avatar) => ctx.characters?.find((c) => c.avatar === avatar)?.name)
        : [ctx.characters?.[ctx.characterId]?.name];
    for (const name of names) {
        if (name && !list.some((c) => c.contact === name && !c.members.length) && (all || !gone.has(name))) list.push({ contact: name, app: '', members: [], hidden: gone.has(name) });
    }
    if (all) for (const contact of gone) {
        if (!list.some(c => c.contact === contact || c.hiddenAs === contact)) list.push({ contact, app: '', members: [], hidden: true });
    }
    return list;
}

/**
 * user 手动说"这个名字其实是 TA"：记成 TA 的别名，旧楼的标签换回 TA 的本名。
 * 主 AI 自己在剧情里给角色改了网名、又把网名写进 contact 的时候，插件认不出来，靠这个。
 */
async function mergeContact(alias, target) {
    const scope = lookScope();
    if (scope.kind === 'none') throw new Error('先打开一段聊天');
    const other = cleanName(alias);
    // 填的也可能是 TA 的网名、备注：认回本名
    const real = realName(phoneBook().book, String(target ?? '').replace(/["<>\r\n]/g, '').trim());
    if (!other || !real) throw new Error('写上 TA 的本名');
    if (real === other) throw new Error('这就是 TA 的本名，不用合并');
    const { name1 } = getContext();
    if (real === ME || real === name1) throw new Error('不能并到你自己身上');
    saveScopeContacts(scope, mergeInto(scopeContacts(scope), real, other));
    await flushLooks();
    if (hiddenContacts().includes(other)) setContactHidden(other, false);
    // 通讯录变了：旧楼里写着这个名字的标签换回本名（canonChat），面板重画
    contactsChanged();
}

/** 猜这个名字是谁：写着这个名字的对话里，对方的发言前面要是一直写着另一个认识的人，就是 TA。 */
function guessOwner(name) {
    const ctx = getContext();
    const speakers = new Set();
    for (const message of ctx.chat) {
        if (!mayHaveBlocks(message?.mes)) continue;
        for (const block of findPhoneBlocks(message.mes)) {
            if (block.screen || isFeedBlock(block) || block.members.length || block.contact !== name) continue;
            for (const line of parseLines(block.body)) {
                if (line.type === 'msg' && line.sender !== ME && line.sender !== ctx.name1) speakers.add(line.sender);
            }
        }
    }
    speakers.delete(name);
    if (speakers.size === 1) return realName(phoneBook().book, [...speakers][0]);
    // 没线索：单人卡多半就是这张卡的角色
    return ctx.groupId ? '' : (ctx.characters?.[ctx.characterId]?.name ?? '');
}

/**
 * user 主动拿起手机给人发消息。
 * 最新一楼已经有和这个人的对话，就接着那段发；没有就新开一楼（user 楼层），里面是一整个 <phone>。
 * @param {object} o
 * @param {string} o.reply phone：回短信的模型直接在面板里回；story：交给主 AI 接着写；none：不发出去，放进输入框让 user 接着写正文
 */
async function startThread({ to, app, members = [], text, file = null, photoNote = '', reply, time, narration = '', draft }) {
    const ctx = getContext();
    const settings = getSettings();
    if (!settings.enabled) throw new Error('互动手机没启用，先到设置里打开');
    if (ctx.characterId === undefined && !ctx.groupId) throw new Error('先打开一段聊天');
    if (document.body.dataset.generating) throw new Error('主 AI 正在写，等它写完再发');
    app = appName(app);
    const current = storyOrigin();
    const typed = String(to ?? '').replace(/["<>\r\n]/g, '').trim();
    if (!typed) throw new Error('还没写发给谁');
    // 私聊认回本名。群聊按应用和成员认回改过名的同一个群。
    if (members.length && members.every(n => n === ME || n === ctx.name1)) throw new Error('群聊里还需要其他成员');
    members = members.filter(n => n !== ME && n !== ctx.name1);
    const groups = members.length ? groupDirectory(ctx) : null;
    const requested = groups?.get(threadKey({ app: app || settings.composeApp || '微信', contact: typed, members }));
    const contact = members.length ? requested?.name ?? typed : realName(phoneBook().book, typed);
    const mode = replyMode(reply) || replyMode(settings.composeReply) || 'phone';
    // 从手机里选的图片：先存进酒馆，图片那一行排在要说的话前面
    if (file) {
        const note = sanitizeText(photoNote).replace(/[[\]【】]/g, ' ').trim();
        if (!settings.visionEnabled && !note) throw new Error('没开识图时要写一句图片里是什么，对方只能靠这句话知道');
        const origin = captureDraft(null);
        const url = await saveUserPhoto(file);
        origin.check();
        // 写了说明就用说明。没写：对方直接在手机里回的，回短信的模型看图时顺手补上；
        // 交给主 AI、放进输入框的，先让模型看图写好，主 AI 读到的是这句说明
        let desc = note;
        if (!desc && mode === 'phone') desc = UNSEEN;
        if (!desc) {
            notify('info', '正在看图…');
            try {
                desc = await describePhoto(url);
            } catch (err) {
                throw new Error(`看图失败：${err?.message ?? err}`);
            }
            origin.check();
        }
        text = [formatImage(desc, url), String(text ?? '').trim()].filter(Boolean).join('\n');
    }
    // 库里有的表情包直接带上图
    if (!current()) throw new Error('聊天状态已改变，未发送');
    if (settings.imageEnabled) text = fillStickers(text);
    const lastId = ctx.chat.length - 1;
    const last = ctx.chat[lastId];
    // 手机前面的正文（旁白、对白）：和手机消息发在同一楼，正文在前
    const lead = String(narration ?? '').trim();
    const withLead = (block) => (lead ? `${lead}\n\n${block}` : block);

    // 前面带着正文的，总是新开一楼：正文没法塞进上一楼里
    const live = (!lead && last && findPhoneBlocks(last.mes).findLast((b) => {
        if (b.screen || isFeedBlock(b) || !isUserOwner(b.owner, ctx.name1) || (app && b.app !== app)) return false;
        if (b.contact !== contact && !requested?.aliases.has(b.contact)) return false;
        const roster = participants(b, parseLines(b.body), ctx.name1).members;
        const key = threadKey({ ...b, members: roster });
        return requested ? groups.get(key) === requested : key === threadKey({ app: b.app, contact, members });
    })) || null;
    const useApp = appName(live?.app || app || settings.composeApp || '微信');
    if (String(text ?? '').split(/\r?\n/).some(line => !supportsText(useApp, line.trim()))) {
        throw new Error('这个平台不支持该消息类型，请换个平台或改发文字');
    }
    // 和这个人现在的关系（拉黑 / 删除），群聊没有
    const relation = members.length || (live && participants(live, parseLines(live.body), ctx.name1).group) ? null : relationAt(ctx.chat, lastId, { contact, app: useApp, userName: ctx.name1 });
    // 对方收得到吗：被对方拉黑 / 删除着、或者我发的只是一条好友申请时，回短信的模型不用回这几句话
    let reachable = !relation || relation.view === 'normal';

    // 新开一段对话时的整块 <phone>
    const freshBlock = () => {
        // 时间：自己写了就用自己的；不然接着最近几楼手机里的时间往后一分钟；都没有就不写
        const recent = recentPhoneTime(ctx.chat.slice(-6).map((m) => m.mes));
        const stamp = normalizeTime(time) || (recent ? addMinutes(recent, 1) : '');
        const mine = String(text ?? '').split(/\r?\n/).map(sanitizeText).filter(Boolean).map((t) => ({ type: 'msg', time: stamp, sender: ME, text: t }));
        if (!mine.length) throw new Error('还没写要说的话');
        const lines = [];
        const notes = [];
        let rel = relation;
        if (rel?.iBlocked) {
            // 之前把对方拉黑了：又主动找对方，就是放出来了
            lines.push(RELATION_MARKS.myUnblock);
            rel = { ...rel, iBlocked: false };
            rel.view = relationView(rel);
            notes.push(`之前把${contact}拉黑了，已经顺手解除`);
        }
        if (rel?.view === 'deleted' && rel.request === 'them') {
            // 之前把对方删了，对方的好友申请还挂着：通过了再说话
            lines.push(RELATION_MARKS.myAccept, ...mine.map(formatLine));
            reachable = !rel.theyBlocked;
            notes.push(`已经通过${contact}的好友申请`);
        } else if (rel?.view === 'deleted') {
            // 之前把对方删了：这句话当成朋友验证发过去
            lines.push(requestMark('me', mine[0].text.slice(0, 60)));
            reachable = !rel.theyBlocked;
            notes.push(`之前把${contact}删除了，这句话当成朋友验证发过去了`);
        } else {
            lines.push(...markUndelivered(mine, rel));
            reachable = !rel || rel.view === 'normal';
        }
        return { text: buildPhoneBlock({ app: useApp, contact, members, lines }), notes };
    };

    // 先不回、自己接着写：不发出去，把这段手机消息放进输入框，user 接着写正文，自己点发送
    if (mode === 'none') {
        putInBox(withLead(freshBlock().text), draft);
        return;
    }

    if (live) {
        if (blockState(last, live.index).pending) throw new Error('对方正在回消息，等一下再发');
        if (relation?.view === 'blocked') throw new Error(`你把${contact}拉黑了，先在手机面板里点「解除拉黑」`);
        if (relation?.view === 'deleted') throw new Error(`你把${contact}删除了，先在手机面板里点「重新添加」`);
        if (mode === 'phone') {
            if (!onSend(last, live.index, text, { now: true })) throw new Error('这次没有发出消息，草稿已保留');
            return;
        }
        const mine = buildMyLines(text, parseLines(live.body));
        if (!mine.length) throw new Error('还没写要说的话');
        const before = blockImages(live).length;
        cancelDelayedReplies();
        const swipe = last.swipe_id;
        const textNow = appendLines(last.mes, live.index, markUndelivered(mine, relation));
        commit(last, textNow);
        refreshPanel(last, live.index);
        if (!await saveChanges(last) || !current() || !stillLive(last, swipe) || stripImageUrls(last.mes) !== stripImageUrls(textNow)) return;
        // "我"写的 [图片：画面描述]、没见过的表情包：发出去就开始画
        drawMine(last, live.index, before);
        scheduleStory(last, current);
    } else {
        const fresh = freshBlock();
        if (mode === 'story') cancelDelayedReplies();
        const { message, saved } = await postUserFloor(withLead(fresh.text));
        if (!current() || !saved) return;
        for (const note of fresh.notes) notify('info', note);
        // 正文里可能自己就带着手机块，刚发的这段总是最后一个
        const block = findPhoneBlocks(message?.mes ?? '').at(-1);
        if (!block || block.contact !== contact || ctx.chat.at(-1) !== message) throw new Error('消息发出去了，但没能变成手机对话（可能被别的正则或扩展改过）');
        drawMine(message, block.index);
        if (mode === 'phone') {
            // 发不到对方手机上的（被拉黑、被删除），对方不会回
            if (reachable) requestReply(message, block.index);
            return;
        }
        scheduleStory(message, current);
    }
}

/** /phone 命令：QR 按钮和手打都走这里。缺"发给谁"或"说什么"就弹窗问。 */
async function phoneCommand(args, value) {
    const ctx = getContext();
    const settings = getSettings();
    const arg = (v) => (typeof v === 'string' ? v.trim() : '');
    try {
        const box = document.querySelector('#send_textarea');
        let text = arg(value);
        // 没写内容时，输入框里已经打好的字（斜杠开头的是命令，不算）怎么用：
        // 「发消息」：输入框里写的是剧情正文，先发出去，手机接在后面，要发的话在弹窗里写。
        // 指了发给谁、或者指了发哪种卡片的（「发给TA」「语音」「红包」……）：这些按钮就是把打好的字发出去用的，
        // 短短一句当成要发的内容，像旁白对白的才当正文。
        const snapshot = captureDraft(box);
        const boxText = box instanceof HTMLTextAreaElement && !box.value.trimStart().startsWith('/') ? box.value.trim() : '';
        const fromBox = !text && !!boxText;
        const direct = !!arg(args?.to) || !!arg(args?.type);
        let narration = '';
        if (fromBox && (!direct || looksLikeNarration(boxText))) narration = boxText;
        else if (fromBox) text = boxText;
        let to = arg(args?.to);
        let app = appName(arg(args?.app));
        let members = splitMembers(arg(args?.members));
        let reply = replyMode(arg(args?.reply));
        let file = null;
        let photoNote = '';
        if (arg(args?.reply) && !reply) throw new Error('reply 只能写 phone、story 或 none');
        const kind = arg(args?.type) ? messageKind(arg(args.type)) : 'text';
        if (!kind) throw new Error('type 只能写 文字、图片、表情包、语音、定位、红包、转账、音乐、链接');
        // 图片、表情包：那句话是画面描述 / 表情包的样子，生图接口来画（图片要开着生图才能直接发；选手机里的图得在弹窗里选）
        const picture = kind === 'image' || kind === 'sticker';
        const look = picture ? text.replace(/[[\]【】\r\n]+/g, ' ').trim() : '';
        // 发卡片：把那句话拆进卡片的格子里；能直接拼成卡片就不用再问
        const fields = kind === 'text' || picture ? null : cardFields(kind, text);
        const ready = kind === 'text' ? text
            : kind === 'sticker' ? (look ? formatImage(look, '', true) : '')
                : kind === 'image' ? (look && settings.imageEnabled ? formatImage(look) : '')
                    : (fields.ready ? composeCard(kind, fields.first, fields.second) : '');
        const choices = contactChoices();
        // 弹窗里先替 user 选上最近聊过的那个人，要换再点
        const preset = to || !choices.length ? to : choices[0].contact;
        // 群名可能和角色同名。无成员参数的「发给 TA」优先走本人私聊。
        const directPerson = to && !members.length && choices.find(c =>
            !c.members.length && c.contact === to && (!app || !c.app || c.app === app));
        const known = directPerson || choices.find(c => c.contact === preset && (!app || c.app === app))
            || choices.find(c => c.aliases?.has(preset) && (!app || c.app === app));
        if (!app) app = known?.app ?? '';
        if (!members.length) members = known?.members ?? [];
        if (!allows(app || settings.composeApp, kind)) {
            if (arg(args?.app) || (to && ready)) throw new Error('这个平台不支持该消息类型，请换个平台或改发文字');
            // 上次用短信，本次点了「红包」等快捷回复：仍让用户在弹窗选平台。
            app = '微信';
            members = splitMembers(arg(args?.members));
        }
        if (!to || !ready) {
            const picked = await askCompose({
                contacts: choices, to: preset, app: app || settings.composeApp || '微信', members, kind,
                text: kind === 'text' ? text : picture ? look : (kind === 'voice' ? fields.first : ''),
                first: fields?.first ?? '', second: fields?.second ?? '',
                reply: reply || settings.composeReply,
                narration, fromBox,
                manage: {
                    hasHidden: () => hiddenContacts().length > 0,
                    hidden: hiddenContacts,
                    check: snapshot.check,
                    all: () => contactChoices({ all: true }),
                    merge: async (alias, target) => {
                        await mergeContact(alias, target);
                        return contactChoices({ all: true });
                    },
                    hide: (name, hidden) => {
                        setContactHidden(name, hidden);
                        return contactChoices({ all: true });
                    },
                    guess: guessOwner,
                },
            });
            if (!picked) return '';
            ({ to, app, members, text, file, photoNote, reply, narration } = picked);
        } else {
            text = ready;
        }
        snapshot.check();
        const draft = fromBox ? snapshot : null;
        await startThread({ to, app, members, text, file, photoNote, reply, time: arg(args?.time), narration, draft });
        draft?.clear();
    } catch (err) {
        notify('error', String(err?.message ?? err));
        console.error(LOG, '主动发消息失败', err);
    }
    return '';
}

function registerCommand() {
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE } = getContext();
    if (!SlashCommandParser?.addCommandObject || !SlashCommand?.fromProps || !SlashCommandNamedArgument?.fromProps) {
        console.warn(LOG, '这个版本的酒馆注册不了 /phone 命令');
        return;
    }
    const named = (name, description, extra = {}) => SlashCommandNamedArgument.fromProps({ name, description, typeList: [ARGUMENT_TYPE.STRING], ...extra });
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'phone',
        callback: phoneCommand,
        namedArgumentList: [
            named('to', '发给谁：人名或群名。不写就弹窗让你选'),
            named('app', '用哪个 app，默认微信'),
            named('members', '群聊的成员名单，用顿号隔开（不含你自己）。聊过的群不用写'),
            named('reply', '发出去以后：phone 对方直接在手机里回；story 交给主 AI 接着写剧情；none 先不发，放进输入框，你接着写正文再自己发', { enumList: ['phone', 'story', 'none'] }),
            named('time', '剧情里的时间 HH:MM。不写就接着最近的手机时间'),
            named('type', '发什么：文字（默认）、图片、表情包、语音、定位、红包、转账、音乐、链接。图片、表情包后面写画面描述 / 表情包的样子，由生图接口画；卡片的两栏用 ｜ 隔开，比如 88｜晚安', { enumList: ['文字', '图片', '表情包', '语音', '定位', '红包', '转账', '音乐', '链接'] }),
        ],
        unnamedArgumentList: [SlashCommandArgument.fromProps({ description: '要说的话。不写就用输入框里已经打好的字', typeList: [ARGUMENT_TYPE.STRING] })],
        helpString: '<div>互动手机：拿起手机主动给人发消息，发出去就是一段手机对话。</div><div>例：<code>/phone</code>（弹窗选人写内容）；<code>/phone to=斯长留 到家了吗</code>；<code>/phone to="{{char}}" reply=story</code>（内容取输入框里的字，发完交给主 AI）；<code>/phone type=红包</code>（弹窗填金额）；<code>/phone to=斯长留 type=语音 我到楼下了</code>。</div>',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'moment',
        aliases: ['pyq'],
        callback: momentCommand,
        namedArgumentList: [
            named('reply', '发出去以后：phone 好友们直接来点赞评论；story 交给主 AI 接着写剧情；none 先不发，放进输入框，你接着写正文再自己发', { enumList: ['phone', 'story', 'none'] }),
            named('time', '剧情里的时间 HH:MM。不写就接着最近的手机时间'),
            named('location', '所在位置，显示在动态下面'),
            named('app', '用哪个 app，默认朋友圈'),
        ],
        unnamedArgumentList: [SlashCommandArgument.fromProps({ description: '动态的文字。写了就直接发；不写就弹窗，可以配图', typeList: [ARGUMENT_TYPE.STRING] })],
        helpString: '<div>互动手机：发一条朋友圈，好友们会来点赞、评论。</div><div>例：<code>/moment</code>（弹窗：写文字、配照片或让 AI 画一张、写位置）；<code>/moment 今天也是早起的一天</code>（直接发）；<code>/moment reply=story 搬家了</code>（发完交给主 AI 接着写）。</div>',
    }));
}

function onRecall(message, index, lineIndex, expected) {
    const ctx = getContext();
    const st = blockState(message, index);
    const block = findPhoneBlocks(message.mes)[index];
    if (!stillLive(message, message.swipe_id) || panelKey(block, message.swipe_id, ctx.name1) !== st.key) return;
    if (st.pending || document.body.dataset.generating || [...st.images.values()].some(task => task.pending)) {
        notify('info', '正在回复或生成图片，等完成后再撤回');
        return;
    }
    const waiting = !!st.waiting && lineIndex >= st.waiting.start;
    const text = recallMine(message.mes, index, lineIndex, ctx.name1, expected, waiting);
    if (!text) return;
    const lines = parseLines(block.body);
    if (lines[lineIndex]?.image) {
        const slot = lines.slice(0, lineIndex).filter(l => l.image).length;
        st.images = new Map([...st.images].filter(([i]) => i !== slot).map(([i, v]) => [i > slot ? i - 1 : i, v]));
    }
    commit(message, text);
    if (waiting && !parseLines(findPhoneBlocks(text)[index].body).slice(st.waiting.start).some(l => l.type === 'msg' && !l.recalled)) {
        cancelWait(st);
        st.error = '';
    }
    refreshPanel(message, index);
    saveChanges(message);
}

function onStop(message, blockIndex) {
    blockState(message, blockIndex).pending?.abort();
}

function abortAll() {
    storyEpoch++;
    for (const c of controllers) c.abort();
    controllers.clear();
    for (const st of [...waiters]) cancelWait(st);
}

function rerender(mesId) {
    const id = Number(mesId);
    if (Number.isInteger(id)) renderFloor(id);
    syncLiveFloor();
}

// ───────── 通讯录：网名和备注 ─────────

const BOOK_PROMPT_KEY = 'interactive_phone_contacts';

/** 把网名和备注告诉主 AI：一小段话挂在系统提示词后面。通讯录是空的、或者关掉了，就什么都不挂。 */
function syncBookPrompt() {
    const ctx = getContext();
    if (typeof ctx.setExtensionPrompt !== 'function') return;
    const settings = getSettings();
    const { book, userName, myNick } = phoneBook();
    const text = settings.enabled && settings.contactsInject !== false ? bookPrompt(book, { userName, myNick, auto: settings.nickAuto !== false }) : '';
    ctx.setExtensionPrompt(BOOK_PROMPT_KEY, text, ctx.extensionPromptTypes?.IN_PROMPT ?? 0, 0);
}

const activeUndo = new Map();
const learnedUndo = new WeakMap();
const pair = (alias, name) => JSON.stringify([alias, name]);
function rejectedPairs() {
    const raw = getContext().chatMetadata?.stphone_rejected;
    return new Set(Array.isArray(raw) ? raw : []);
}

function offerUndo(scope, name, aliases, before, after) {
    const undo = aliasUndo(name, aliases, before, after);
    const { chat, chatId } = getContext();
    const forget = () => {
        for (const alias of aliases) if (activeUndo.get(alias) === undo) activeUndo.delete(alias);
    };
    for (const alias of aliases) activeUndo.set(alias, undo);
    undo.show = message => {
        if (!globalThis.toastr?.info || getContext().chat !== chat || getContext().chatId !== chatId) return forget();
        globalThis.toastr.info(message + ' · 点此撤销', '互动手机', {
            timeOut: 12000, closeButton: true, escapeHtml: true, onHidden: forget,
            onclick: async () => {
                forget();
                const ctx = getContext();
                const now = lookScope();
                if (chat !== ctx.chat || chatId !== ctx.chatId || now.kind !== scope.kind || now.id !== scope.id) {
                    return notify('warning', '已经切换聊天，未改动通讯录');
                }
                const restored = undo.restore(scopeContacts(scope), chat);
                if (!restored) return notify('warning', '名字、分支或原消息已有改动，请在通讯录里核对');
                const blocked = rejectedPairs();
                for (const alias of aliases) blocked.add(pair(alias, name));
                if (ctx.chatMetadata) {
                    ctx.chatMetadata.stphone_rejected = [...blocked].slice(-100);
                    (ctx.saveMetadataDebounced ?? ctx.saveMetadata)?.();
                }
                saveScopeContacts(scope, restored.contacts);
                for (const [msg, text] of restored.updates) {
                    commit(msg, text);
                    saveChanges(msg);
                }
                contactsChanged();
                if (getSettings().enabled) repaintContacts(restored.updates);
                await flushLooks();
            },
        });
    };
    return undo;
}

/**
 * 剧情里这个人给自己起了 / 改了网名：记进这张卡（群聊是这个群）的通讯录，提示一句。
 * @returns {Promise<boolean>} 真的变了没有
 */
async function setStoryNick(name, nick) {
    const scope = lookScope();
    if (scope.kind === 'none' || !name || !nick) return false;
    // 标签里写的可能是网名、备注：认回本名，别把网名当成一个新的人再给"TA"起网名
    const { book } = phoneBook();
    const real = realName(book, name);
    if (nick === real || rejectedPairs().has(pair(nick, real))) return false;
    const known = findContact(book, real);
    if (known && cleanName(known.nick) === nick) return false;
    const list = scopeContacts(scope);
    const before = list.map(e => ({ ...e }));
    const entry = list.find((item) => splitNames(item.name).includes(real));
    if (entry) setNick(entry, nick);
    else list.push(setNick({ ...accountFields(known), name: real, nick: known?.nick ?? '', remark: known?.remark ?? '', was: cleanWas(known?.was) }, nick));
    const undo = offerUndo(scope, real, [nick], before, list);
    saveScopeContacts(scope, list);
    await flushLooks();
    contactsChanged();
    undo.show(cleanName(known?.nick) ? `${real} 把网名改成了「${nick}」` : `${real} 给自己起了网名「${nick}」`);
    return true;
}

/** 主 AI 新写的一楼里，单聊标签上带着 nick 的：那是这个人自己起 / 改的网名，记下来。 */
async function absorbNicks(mesId) {
    const settings = getSettings();
    if (!settings.enabled || settings.nickAuto === false) return;
    const ctx = getContext();
    const message = ctx.chat[mesId];
    if (!message || message.is_user || message.is_system || !String(message.mes ?? '').includes('nick')) return;
    const swipe = message.swipe_id;
    for (const block of findPhoneBlocks(message.mes)) {
        if (isFeedBlock(block)) continue;
        if (!block.screen && !block.members.length && participants(block, parseLines(block.body), ctx.name1).group) continue;
        const named = storyNick(block, ctx.name1);
        if (getContext().chat[mesId] !== message || message.swipe_id !== swipe) return;
        if (named) await setStoryNick(named.name, named.nick);
    }
}

/** 让这个人按人设自己起一个网名。 */
async function pickNick(name, app = '') {
    return tidyNick(await generate(await buildNickMessages(name, app), { maxTokens: 300 }));
}

/** 群名变化跟着当前楼、当前 swipe 存。保留草稿和已有的连发倒计时。 */
async function editGroupName(message, index) {
    const ctx = getContext();
    const st = blockState(message, index);
    const swipe = message.swipe_id;
    if (!stillLive(message, swipe) || st.pending) return;
    const group = groupAt(ctx, index);
    if (!group) return;
    const snapshot = captureDraft(null);
    const key = st.key;
    try {
        const name = await askGroupName(group);
        if (!name || name === group.name) return;
        snapshot.check();
        const now = groupAt(getContext(), index);
        if (!stillLive(message, swipe) || blockState(message, index) !== st || key !== st.key
            || now?.key !== group.key || now.name !== group.name || now.conflict(name)) {
            return notify('warning', '群聊已变化，请重新打开群名');
        }
        if (st.pending || document.body.dataset.generating) return notify('info', '正在回复，等回复结束后再改群名');
        commit(message, appendLines(message.mes, index, [renameNote(ME, name)]));
        refreshPanel(message, index);
        await saveChanges(message);
    } catch (err) {
        notify('warning', String(err?.message ?? err));
    }
}

// 只重画受影响的面板。换头像不用重写旧楼、更新通讯录提示词或导出角色卡。
async function onAvatar(name, face) {
    try {
        if (!await changeAvatar(name, face)) return;
        if (getSettings().enabled) repaintContacts(new Set());
        notify('success', '头像已更新');
    } catch (err) {
        notify('warning', String(err?.message ?? err));
    }
}

/** user 点了单聊的标题：改备注、起网名，存进这张卡（群聊存进这个群）的通讯录。 */
async function onContact(message, blockIndex) {
    const ctx = getContext();
    const block = findPhoneBlocks(message.mes)[blockIndex];
    if (!block?.contact || block.screen || isFeedBlock(block) || !isUserOwner(block.owner, ctx.name1)) return;
    if (participants(block, parseLines(block.body), ctx.name1).group) return editGroupName(message, blockIndex);
    if (lookScope().kind === 'none') return;
    const chatId = ctx.chatId;
    const found = findContact(phoneBook().book, block.contact);
    // 标签里写的可能是网名、备注：认回本名
    const real = found && !splitNames(found.name).includes(block.contact) ? splitNames(found.name)[0] : block.contact;
    const picked = await askContact({ name: real, app: block.app, nick: found?.nick ?? '', remark: found?.remark ?? '', onPickNick: () => pickNick(real, block.app) });
    if (!picked || getContext().chatId !== chatId) return;
    const scope = lookScope();
    const list = scopeContacts(scope);
    const nick = cleanName(picked.nick);
    const remark = cleanName(picked.remark);
    const entry = list.find((item) => splitNames(item.name).includes(real));
    if (entry) Object.assign(setNick(entry, nick), { remark });
    else if (nick || remark) list.push({ ...accountFields(found), name: real, nick, remark });
    else return;
    saveScopeContacts(scope, list);
    await flushLooks();
    contactsChanged();
}

/** 这一楼的单聊标签里把网名、备注写成了 contact 的，换回本名。返回改了没有。 */
function canonFloor(message, book) {
    if (!message || typeof message.mes !== 'string' || !mayHaveBlocks(message.mes)) return false;
    const next = canonContacts(message.mes, (name) => realName(book, name), getContext().name1);
    if (next === message.mes) return false;
    if (activeUndo.size) {
        const records = new Set(floorSummary(message, getContext().name1).cast.map(b => activeUndo.get(b.contact)));
        for (const undo of records) undo?.record(message, next);
    }
    commit(message, next);
    return true;
}

/** 整段聊天过一遍（打开聊天、通讯录改了的时候）：有改动就存一次。 */
function canonChat(changed) {
    if (!getSettings().enabled) return false;
    const { book } = phoneBook();
    if (!book.some((entry) => cleanName(entry.nick) || cleanName(entry.remark) || entry.was.length)) return false;
    let touched = null;
    const ctx = getContext();
    const resolved = new Map();
    for (const message of ctx.chat) {
        const { cast } = floorSummary(message, ctx.name1);
        const needsChange = cast.some(({ contact, declared }) => {
            if (declared) return false;
            if (!resolved.has(contact)) resolved.set(contact, realName(book, contact));
            return resolved.get(contact) !== contact;
        });
        if (needsChange && canonFloor(message, book)) {
            touched = message;
            changed?.add(message);
        }
    }
    if (touched) saveChanges(touched);
    return !!touched;
}

/**
 * 这段聊天的手机里，每个单聊名字的情况：在哪些 app 里聊过、user 的手机上对方发言前面写过哪些名字；还有哪些名字是群。
 * 按最后出现的先后排（Map 的顺序）。
 */
function phoneCast() {
    const ctx = getContext();
    const people = new Map();
    const groups = new Set();
    for (const message of ctx.chat) {
        if (!message || message.is_system) continue;
        for (const { contact, declared, app, speakers } of floorSummary(message, ctx.name1).cast) {
            if (declared) {
                groups.add(contact);
                continue;
            }
            const seen = people.get(contact) ?? { apps: new Set(), speakers: new Set() };
            people.delete(contact);
            people.set(contact, seen);
            seen.apps.add(app);
            for (const sender of speakers) seen.speakers.add(sender);
        }
    }
    return { people, groups };
}

/**
 * 主 AI 在剧情里给角色换了网名、没写 nick、直接把新网名写进了 contact：通讯录里没有这个名字，认不出是谁。
 * 有线索的（见 aliasOwner）自动记到那个人身上，之后 canonFloor / canonChat 把标签换回本名。
 * @param {object} [o]
 * @param {string[]|null} [o.only] 只看这几个名字（新收到的一楼里的）；不给就是整段聊天
 * @param {boolean} [o.fresh] 是刚写出来的一楼：像新网名的，就当 TA 现在把网名改成了它
 * @returns {{alias: string, name: string, nick: boolean}[]} 这次认出来的
 */
function learnAliases({ only = null, fresh = false } = {}) {
    const settings = getSettings();
    const scope = lookScope();
    if (!settings.enabled || scope.kind === 'none') return [];
    const ctx = getContext();
    const cards = ctx.groupId
        ? (ctx.groups?.find((g) => g.id === ctx.groupId)?.members ?? []).map((avatar) => ctx.characters?.find((c) => c.avatar === avatar)?.name)
        : [ctx.characters?.[ctx.characterId]?.name];
    // 本名不可能被认作别名。常见的空通讯录单人卡，收到一楼不必回翻整段聊天。
    if (only && only.every(name => name === ME || name === ctx.name1 || cards.includes(name))) return [];
    const { people, groups } = phoneCast();
    const known = [...cards.filter(Boolean), ...groups, ctx.name1].filter(Boolean);
    const learned = [];
    const blocked = rejectedPairs();
    const currentBook = phoneBook().book;
    let list = null;
    for (const [alias, seen] of people) {
        if (only && !only.includes(alias)) continue;
        const book = list ?? currentBook;
        const found = aliasOwner(book, alias, { speakers: [...seen.speakers], known });
        if (!found || found.name === ctx.name1 || blocked.has(pair(alias, found.name))) continue;
        // 只凭"样子像"认的：得是在 TA 聊过的 app 里（短信里的一串号码不算）
        const apps = people.get(found.name)?.apps;
        if (found.nick && !seen.speakers.has(found.name) && apps && ![...seen.apps].some((app) => apps.has(app))) continue;
        const asNick = found.nick && fresh && settings.nickAuto !== false;
        list = addAlias(list ?? scopeContacts(scope), found.name, alias);
        if (asNick) {
            const entry = list.find((item) => splitNames(item.name).includes(found.name));
            if (entry) setNick(entry, alias);
        }
        learned.push({ alias, name: found.name, nick: asNick });
    }
    if (!list) return [];
    const original = scopeContacts(scope);
    const records = [];
    for (const name of new Set(learned.map(item => item.name))) {
        const aliases = learned.filter(item => item.name === name).map(item => item.alias);
        records.push(offerUndo(scope, name, aliases, original, list));
    }
    learnedUndo.set(learned, records);
    saveScopeContacts(scope, list);
    flushLooks();
    return learned;
}

/** 主 AI 刚写出来的一楼：里面通讯录不认识的单聊名字，看得出是谁的就记下来。出错不能挡住这一楼。 */
function learnFloor(message) {
    try {
        if (!getSettings().enabled || !mayHaveBlocks(message?.mes)) return [];
        const { book } = phoneBook();
        const only = floorSummary(message, getContext().name1).cast
            .filter((block) => !block.declared && !findContact(book, block.contact))
            .map((block) => block.contact);
        return only.length ? learnAliases({ only, fresh: true }) : [];
    } catch (err) {
        console.error(LOG, '认新名字失败', err);
        return [];
    }
}

/** 认出来了，跟 user 说一声。 */
function tellLearned(learned) {
    for (const undo of learnedUndo.get(learned) ?? []) {
        const labels = undo.aliases.join('」「');
        const nick = learned.find(item => item.name === undo.name && item.nick);
        undo.show(nick ? `${undo.name} 的新网名「${labels}」` : `「${labels}」认成了 ${undo.name}`);
    }
}

/** 打开聊天时：先把通讯录里串起来的"假人"并回本人，再把旧楼标签里的网名换回本名。 */
function tidyContacts() {
    if (!getSettings().enabled) return;
    const scope = lookScope();
    if (scope.kind === 'none') return;
    const { list, changed } = mendBook(scopeContacts(scope));
    if (changed) {
        saveScopeContacts(scope, list);
        flushLooks();
        refreshContactsList();
    }
    // 旧楼里通讯录不认识、但看得出是谁的名字：记成那个人的别名
    const learned = learnAliases();
    if (learned.length) {
        refreshContactsList();
        tellLearned(learned);
    }
    canonChat();
}

function bindEvents() {
    const { eventSource, event_types, eventTypes } = getContext();
    const ev = event_types ?? eventTypes;

    eventSource.on(ev.CHAT_CHANGED, () => {
        abortAll();
        activeUndo.clear();
        try {
            tidyContacts();
        } catch (err) {
            console.error(LOG, '整理通讯录失败', err);
        }
        renderAll();
        syncBookPrompt();
    });
    // 换了人设（user 的名字变了）也算：每次主 AI 开写前对一遍
    if (ev.GENERATION_STARTED) eventSource.on(ev.GENERATION_STARTED, (type, options, dryRun) => {
        syncBookPrompt();
        if (dryRun || type === 'quiet' || type === 'impersonate') return;
        storyEpoch++;
        cancelDelayedReplies();
    });
    if (ev.PERSONA_CHANGED) eventSource.on(ev.PERSONA_CHANGED, () => {
        if (getSettings().enabled) repaintContacts(new Set());
    });
    onContactsChange(() => {
        syncBookPrompt();
        refreshContactsList();
        // 新填的网名、备注在旧楼的标签里被当成人名写过：换回本名
        const changed = new Set();
        canonChat(changed);
        // 只更新名字变化的面板，保留输入框和其他扩展的内容。
        if (getSettings().enabled) repaintContacts(changed);
    });
    eventSource.on(ev.MORE_MESSAGES_LOADED, () => renderAll());
    eventSource.on(ev.CHARACTER_MESSAGE_RENDERED, rerender);
    eventSource.on(ev.USER_MESSAGE_RENDERED, (mesId) => {
        rerender(mesId);
        // user 自己发出去的一楼里"我"写的图片、表情包：开始画
        drawSent(Number(mesId));
    });
    eventSource.on(ev.MESSAGE_UPDATED, mesId => {
        const message = getContext().chat[Number(mesId)];
        if (message) reconcileFloor(message, cancelWait);
        rerender(mesId);
    });
    eventSource.on(ev.MESSAGE_SWIPED, (mesId) => {
        storyEpoch++;
        const message = getContext().chat[Number(mesId)];
        if (message) resetFloorState(message, cancelWait);
        const learned = message && !message.is_user ? learnFloor(message) : [];
        if (message && getSettings().enabled && canonFloor(message, phoneBook().book)) saveChanges(message);
        rerender(mesId);
        if (learned.length) {
            tellLearned(learned);
            contactsChanged();
        }
    });
    eventSource.on(ev.MESSAGE_DELETED, () => {
        storyEpoch++;
        for (const st of [...waiters]) if (st.waiting.message !== getContext().chat.at(-1)) cancelWait(st);
        syncLiveFloor();
    });
    // 主 AI 新写完一楼（含重 roll、滑出新的 swipe、继续）：里面的图片自动生成。开场白不算
    eventSource.on(ev.MESSAGE_RECEIVED, (mesId, type) => {
        if (type === 'first_message') return;
        const original = getContext().chat[Number(mesId)];
        const swipe = original?.swipe_id;
        // 主 AI 把网名、备注写进了 contact：趁还没画出来换回本名（酒馆随后会存这一楼）
        let learned = [];
        if (original && !original.is_user && getSettings().enabled) {
            // 通讯录不认识的新名字，看得出是谁的（TA 换了网名）：先记下来，下面一起换回本名
            learned = learnFloor(original);
            canonFloor(original, phoneBook().book);
        }
        setTimeout(() => {
            if (learned.length) {
                tellLearned(learned);
                // 通讯录变了：别的楼里写着这个名字的也换回本名，告诉主 AI 的通讯录说明跟着更新
                contactsChanged();
            }
            if (!original || !stillLive(original, swipe)) return;
            autoImages(Number(mesId));
            absorbNicks(Number(mesId)).catch((err) => console.error(LOG, '记网名失败', err));
        }, 0);
    });
    // 中途停止的流式消息不一定会再触发渲染事件，这里补一次
    eventSource.on(ev.GENERATION_STOPPED, () => {
        storyEpoch++;
        const last = getContext().chat.length - 1;
        if (!document.querySelector(`#chat .mes[mesid="${last}"] .stphone`)) rerender(last);
    });

    // 取消编辑时酒馆直接重画正文、不发事件
    document.addEventListener('click', (e) => {
        const mes = e.target instanceof Element && e.target.closest('.mes_edit_cancel')?.closest('.mes');
        if (!mes) return;
        const mesId = Number(mes.getAttribute('mesid'));
        setTimeout(() => rerender(mesId), 0);
    }, true);
}

async function init() {
    getSettings();
    applySkin();
    // 酒馆的实时人设文件名能区分多个同名人设。旧版拿不到时按唯一人设名查找。
    const personas = await import('../../../personas.js').catch(() => null);
    setHandlers({
        persona: () => personas?.user_avatar,
        onSend: (message, blockIndex, input) => onSend(message, blockIndex, input),
        onTyping,
        onRecall,
        onReroll,
        onReplyNow: replyNow,
        onRelation,
        onContact,
        onAvatar,
        onRetry: (message, blockIndex) => {
            const st = blockState(message, blockIndex);
            if (st.retryRoll) return onReroll(message, blockIndex);
            cancelWait(st);
            if (!isFeedBlock(findPhoneBlocks(message.mes)[blockIndex])) return requestReply(message, blockIndex);
            return requestFeedReply(message, blockIndex, blockState(message, blockIndex).feedPost);
        },
        onStop,
        onImage: requestImage,
        onZoom: zoomImage,
        onCard,
        onSendPhoto,
        onLike,
        onComment,
    });
    mountSettings({
        version: VERSION,
        onAvatar,
        onChange: (key) => {
            if (key === 'skin' || key === 'panelHeight') applySkin();
            // 面板高度整体变了，或者开关了「远处的面板先不画」：空位的高度要重新量
            if (key === 'panelHeight' || key === 'lazyPanels') syncFar();
            // 开关生图后，描述卡片上"点这里生成"的提示要跟着变
            if ((key === 'imageEnabled' || key === 'voiceShowText') && getSettings().enabled) repaintPanels();
            if (key === 'enabled' || key === 'contactsInject' || key === 'nickAuto') syncBookPrompt();
            if (key === 'enabled') {
                if (getSettings().enabled) renderAll();
                else {
                    abortAll();
                    restoreAll();
                }
            }
        },
        onTest: () => generate([{ role: 'user', content: '这是一次连接测试，请只回复两个字：收到' }]),
        onFetchModels: fetchCustomModels,
        onImportQuickReplies: importQuickReplies,
        onPickNick: (name) => pickNick(name),
        onExtractLook: async (name) => {
            const raw = await generate(await buildLookMessages(name), { maxTokens: 400 });
            const look = String(raw ?? '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/\s+/g, ' ').trim();
            return /^无[。.]?$/.test(look) ? '' : look;
        },
        getAtelierInfo: () => {
            const atelier = getAtelier();
            return { available: !!atelier, version: String(atelier?.version ?? ''), ...atelierReferenceSets(), presets: atelierPresets() };
        },
        onTestImage: async () => {
            // 有配长相的话拿第一个人试自拍，顺便能看出长相带没带上
            const who = activeLooks((text) => getContext().substituteParams(text)).find((entry) => entry.name?.trim() && (entry.look?.trim() || entry.ref));
            const name = who ? who.name.split(/[\/、,，|]/)[0].trim() : '';
            const desc = name ? `${name}的自拍，坐在窗边，侧头看向镜头` : '一只兔子蹲在窗台上，窗外是傍晚的街道';
            const { url, prompt, references, via } = await generateImage(desc, { sender: name });
            const padded = references.length ? `\n\n垫图：${references.map((r) => `${r.name} ${r.count} 张`).join('，')}` : '';
            const route = via ? `\n\n画笺预设：${via}` : '';
            await zoomImage(url, '测试图片', `实际发给生图接口的提示词：\n${prompt}${padded}${route}`);
        },
    });
    bindEvents();
    registerCommand();
    renderAll();
    syncBookPrompt();

    try {
        const core = await import('../../../../script.js');
        if (typeof core.addCopyToCodeBlocks === 'function') setCodeHighlighter(core.addCopyToCodeBlocks);
    } catch (err) {
        console.debug(LOG, '拿不到酒馆的代码高亮函数，带手机的楼层里代码块不高亮', err);
    }
    console.log(LOG, '已加载', VERSION);
}

globalThis.jQuery(() => {
    init().catch((err) => console.error(LOG, '初始化失败', err));
});
