// 对方发图片时用的生图请求。两种来源：酒馆自带的「图像生成」扩展 / 自定义 OpenAI 兼容生图接口。
// 不管哪种，最后图片都存在酒馆本地（/user/images/...），正文里只记本地地址。

import { composeImagePrompt } from './compose.js';
import { getContext, getSettings } from './settings.js';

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

async function saveToTavern(base64) {
    const ctx = getContext();
    const folder = ctx.characters?.[ctx.characterId]?.name || 'phone';
    const res = await fetch('/api/images/upload', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        body: JSON.stringify({
            image: base64,
            format: sniffFormat(base64),
            ch_name: folder,
            filename: `phone_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.path) throw new Error(json.error || '图片存进酒馆失败');
    return String(json.path).replace(/\\/g, '/').replace(/^(?!\/)/, '/');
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

/**
 * 画面描述 -> 真正发给生图接口的提示词（带上画风和画面里人物的长相）。
 * @param {string} desc 模型写的画面描述
 * @param {string} [sender] 发这张图的人
 */
export function buildImagePrompt(desc, sender = '') {
    const settings = getSettings();
    const ctx = getContext();
    const fill = (text) => ctx.substituteParams(String(text ?? ''));
    return composeImagePrompt(desc, {
        sender,
        style: fill(settings.imageStyle),
        looks: settings.imageLooks.map((entry) => ({ name: fill(entry.name), look: fill(entry.look) })),
    });
}

/**
 * @param {string} desc 模型写的画面描述
 * @param {{sender?: string, signal?: AbortSignal}} [opts]
 * @returns {Promise<{url: string, prompt: string}>} 存在酒馆本地的图片地址，和实际用的提示词
 */
export async function generateImage(desc, { sender = '', signal } = {}) {
    const settings = getSettings();
    const prompt = buildImagePrompt(desc, sender);
    console.debug('[互动手机] 生图提示词：', prompt);
    const url = settings.imageSource === 'custom' ? await viaCustom(settings, prompt, signal) : await viaTavern(prompt);
    return { url, prompt };
}
