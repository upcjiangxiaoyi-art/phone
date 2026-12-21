// 对方发图片时用的生图请求。三种来源：酒馆自带的「图像生成」扩展 / 自定义 OpenAI 兼容生图接口 / 画笺。
// 不管哪种，最后图片都存在酒馆本地（/user/images/...），正文里只记本地地址。

import { composeImagePrompt, matchLooks, planReferences, splitNames } from './compose.js';
import { activeLooks, phoneBook } from './looks.js';
import { DEFAULT_STICKER_STYLE, getContext, getSettings } from './settings.js';

function endpoint(url, path) {
    const base = String(url ?? '').trim().replace(/\/+$/, '').replace(/\/images\/generations$/i, '');
    if (!base) throw new Error('还没填生图接口地址');
    return `${base}${path}`;
}

function sniffFormat(base64) {
    if (base64.startsWith('/9j/')) return 'jpg';
    if (base64.startsWith('UklGR')) return 'webp';
    if (base64.startsWith('R0lGOD')) return 'gif';
    return 'png';
}

function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function saveToTavern(base64, prefix = 'phone', album = '') {
    const ctx = getContext();
    const folder = album || ctx.characters?.[ctx.characterId]?.name || 'phone';
    const res = await fetch('/api/images/upload', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        body: JSON.stringify({
            image: base64,
            format: sniffFormat(base64),
            ch_name: folder,
            filename: `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.path) throw new Error(json.error || '图片存进酒馆失败');
    return String(json.path).replace(/\\/g, '/').replace(/^(?!\/)/, '/');
}

// 头像只上传已裁好的小图，单独存放，不送去识图。
export function saveAvatarPhoto(base64) {
    return saveToTavern(base64, 'phone_avatar', 'phone_avatars');
}

const PHOTO_MAX_EDGE = 1280;

/** 把 user 选的图片缩到长边不超过 1280、转成 JPEG：省流量，发给模型看也够清楚。 */
async function shrinkPhoto(file) {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) throw new Error('这张图片打不开，换一张试试（支持 JPG、PNG、WebP、GIF）');
    const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext('2d');
    // 透明底的图转 JPEG 会变黑，先垫一层白
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1] ?? '';
}

/**
 * user 在手机里发的图片：缩小后存进酒馆（/user/images/角色名/phone_me_*.jpg）。
 * @param {File|Blob} file
 * @returns {Promise<string>} 本地地址
 */
export async function saveUserPhoto(file) {
    if (!file || !/^image\//.test(file.type || '')) throw new Error('选的不是图片');
    const base64 = await shrinkPhoto(file);
    if (!base64) throw new Error('图片处理失败');
    return await saveToTavern(base64, 'phone_me');
}

/** 把存在酒馆本地的图片读成 data URL，给能看图的模型用。 */
export async function photoDataUrl(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`图片读不出来了（HTTP ${res.status}）`);
    const blob = await res.blob();
    return `data:${blob.type || 'image/jpeg'};base64,${await blobToBase64(blob)}`;
}

async function callImagesApi(settings, prompt, extra, signal) {
    const headers = { 'Content-Type': 'application/json' };
    if (settings.imageKey) headers.Authorization = `Bearer ${settings.imageKey}`;
    const body = { model: settings.imageModel, prompt, n: 1, ...extra };
    if (settings.imageSize) body.size = settings.imageSize;
    if (settings.imageQuality) body.quality = settings.imageQuality;
    const res = await fetch(endpoint(settings.imageUrl, '/images/generations'), {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify(body),
    });
    if (!res.ok) {
        let detail = '';
        try {
            const text = await res.text();
            try {
                const json = JSON.parse(text);
                detail = json?.error?.message ?? json?.message ?? text;
            } catch {
                detail = text;
            }
        } catch { /* 读不到正文就算了 */ }
        const err = new Error(`HTTP ${res.status}${detail ? `：${String(detail).slice(0, 300)}` : ''}`);
        err.status = res.status;
        throw err;
    }
    return await res.json();
}

async function viaCustom(settings, prompt, signal) {
    if (!settings.imageModel) throw new Error('还没填生图模型名');
    let json;
    try {
        json = await callImagesApi(settings, prompt, { response_format: 'b64_json' }, signal);
    } catch (err) {
        // 有的模型（比如 gpt-image 系列）不认 response_format，去掉再来
        if (err.status !== 400) throw err;
        json = await callImagesApi(settings, prompt, {}, signal);
    }
    const item = json?.data?.[0];
    let base64 = item?.b64_json ?? '';
    if (!base64 && item?.url) {
        if (item.url.startsWith('data:')) {
            base64 = item.url.split(',')[1] ?? '';
        } else {
            try {
                const img = await fetch(item.url, { signal });
                if (!img.ok) throw new Error(`HTTP ${img.status}`);
                base64 = await blobToBase64(await img.blob());
            } catch (err) {
                throw new Error(`接口只给了图片链接，浏览器下载不下来（多半是跨域）：${err.message}`);
            }
        }
    }
    if (!base64) throw new Error('接口没有返回图片');
    signal?.throwIfAborted?.();
    return await saveToTavern(base64);
}

async function viaTavern(prompt) {
    const commands = getContext().SlashCommandParser?.commands ?? {};
    const command = commands.imagine ?? commands.sd;
    if (!command) throw new Error('酒馆的「图像生成」扩展没开');
    const url = await command.callback({ quiet: 'true' }, prompt);
    if (!url) throw new Error('「图像生成」扩展没出图，先在酒馆里确认它自己能正常生成');
    return String(url).replace(/^(?!\/)/, '/');
}

/** 画笺给别的扩展出图的入口（画笺 2.18.0 起）。没装、没开、版本太旧都返回 null。 */
export function getAtelier() {
    const atelier = globalThis.stImageAtelier;
    return atelier && Number(atelier.apiVersion) >= 1 && typeof atelier.generate === 'function' ? atelier : null;
}

/** 画笺里的参考图组清单 { sets: [{ id, name, count, useReferences }], character }；拿不到就是空的。 */
export function atelierReferenceSets() {
    try {
        const overview = getAtelier()?.referenceSets?.();
        return { sets: Array.isArray(overview?.sets) ? overview.sets : [], character: String(overview?.character ?? '') };
    } catch (err) {
        console.warn('[互动手机] 读取画笺的参考图组失败', err);
        return { sets: [], character: '' };
    }
}

/**
 * 画笺里的 API 预设清单（画笺 2.19.0 起）。supported=false 表示画笺太旧，还不能点名预设。
 * @returns {{supported: boolean, presets: {id: string, name: string, model: string, size: string, quality: string}[], active: string, provider: string}}
 */
export function atelierPresets() {
    const none = { supported: false, presets: [], active: '', provider: '' };
    try {
        const atelier = getAtelier();
        if (typeof atelier?.presets !== 'function') return none;
        const overview = atelier.presets();
        return {
            supported: true,
            presets: Array.isArray(overview?.presets) ? overview.presets : [],
            active: String(overview?.active ?? ''),
            provider: String(overview?.provider ?? ''),
        };
    } catch (err) {
        console.warn('[互动手机] 读取画笺的 API 预设失败', err);
        return none;
    }
}

function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

async function viaAtelier(settings, prompt, references, signal) {
    const atelier = getAtelier();
    if (!atelier) throw new Error('没找到画笺：没装、没启用，或者版本太旧（要 2.18.0 以上）');
    // 手机单独选的 API 预设：不在了就明说，不悄悄用画笺当前那个（那个可能又大又贵）
    const preset = settings.atelierPreset || '';
    if (preset) {
        const known = atelierPresets();
        if (!known.supported) throw new Error('这个版本的画笺还不能给手机单独选预设：把画笺更新到 2.19.0 以上，或者在互动手机设置里把「画笺的 API 预设」改回跟随');
        if (!known.presets.some((p) => p.id === preset)) throw new Error('给手机选的那个画笺 API 预设已经不在了，到互动手机设置里重新选一个');
    }
    const result = await atelier.generate({
        prompt,
        ratio: settings.atelierRatio || undefined,
        quality: settings.atelierQuality?.trim() || undefined,
        referenceSets: references.map((r) => r.set),
        ...(atelier.supportsReferenceLimits ? { referenceLimits: references.map((r) => r.count) } : {}),
        preset: preset || undefined,
        signal,
    });
    signal?.throwIfAborted?.();
    const image = result?.images?.[0];
    if (!(image?.bytes instanceof Uint8Array) || !image.bytes.length) throw new Error('画笺没有返回图片');
    const url = await saveToTavern(bytesToBase64(image.bytes));
    return { url, via: [result.presetName, result.model, result.size].filter(Boolean).join(' · ') };
}

/** 这次用画笺出图走的是不是能垫图的那条路（GPT）。点名了预设就一定是；没点名看画笺现在的引擎。 */
function atelierTakesReferences(settings) {
    return !!settings.atelierPreset || atelierPresets().provider !== 'novelai';
}

/**
 * 画面描述 -> 真正发给生图接口的提示词（带上画风、画面里人物的长相；用画笺出图时还有要垫的参考图）。
 * @param {string} desc 模型写的画面描述
 * @param {string} [sender] 发这张图的人
 * @returns {{prompt: string, references: {name: string, set: string, count: number}[]}}
 */
export function buildImagePrompt(desc, sender = '', { sticker = false } = {}) {
    const settings = getSettings();
    const ctx = getContext();
    const fill = (text) => ctx.substituteParams(String(text ?? ''));
    const looks = activeLooks(fill);
    // 仅映射图片中的账号称呼。裸姓名仍指本人，借用照片时不把两个角色混在一起。
    if (!sticker && looks.length) {
        const accounts = phoneBook().book.filter(e => e.person && e.name);
        for (const entry of accounts) {
            const id = splitNames(entry.name)[0];
            const face = entry.face || entry.person;
            if (sender === id) sender = face;
            if (id && id !== face && desc.includes(id)) desc = desc.replaceAll(id, () => face);
        }
    }
    // 垫图只有画笺那条路能带
    const references = settings.imageSource === 'atelier' && getAtelier() && atelierTakesReferences(settings)
        ? planReferences(matchLooks(desc, looks, sender), atelierReferenceSets(), !!getAtelier().supportsReferenceLimits)
        : [];
    // 表情包用表情包自己的画风，不跟着照片的画风走
    const style = sticker ? settings.stickerStyle?.trim() || DEFAULT_STICKER_STYLE : settings.imageStyle;
    return { prompt: composeImagePrompt(desc, { sender, style: fill(style), looks, references }), references };
}

/**
 * @param {string} desc 模型写的画面描述
 * @param {{sender?: string, signal?: AbortSignal}} [opts]
 * @returns {Promise<{url: string, prompt: string, references: {name: string, count: number}[], via: string}>}
 *   存在酒馆本地的图片地址、实际用的提示词、带了谁的几张参考图、用画笺出图时走的预设（预设名 · 模型 · 尺寸）
 */
export async function generateImage(desc, { sender = '', sticker = false, signal } = {}) {
    const settings = getSettings();
    // 表情包不是谁的自拍：不按"发图的人"带长相，描述里点了名字的才带
    const { prompt, references } = buildImagePrompt(desc, sticker ? '' : sender, { sticker });
    console.debug('[互动手机] 生图提示词：', prompt, references.length ? references : '');
    let url;
    let via = '';
    if (settings.imageSource === 'atelier') ({ url, via } = await viaAtelier(settings, prompt, references, signal));
    else if (settings.imageSource === 'custom') url = await viaCustom(settings, prompt, signal);
    else url = await viaTavern(prompt);
    return { url, prompt, references, via };
}
