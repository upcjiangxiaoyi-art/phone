// 回短信用的独立请求。三种来源：酒馆当前连接 / 连接预设 / 自定义 OpenAI 兼容接口。

import { getContext, getSettings } from './settings.js';

function describeError(err) {
    const cause = err?.cause;
    const inner = cause?.message ?? (typeof cause === 'string' ? cause : '');
    return inner && inner !== err.message ? `${err.message}：${inner}` : String(err?.message ?? err);
}

function customEndpoint(url, path) {
    let base = String(url ?? '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('还没填自定义接口地址');
    base = base.replace(/\/chat\/completions$/i, '');
    return `${base}${path}`;
}

function customHeaders(key) {
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
}

async function failFromResponse(res) {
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
    throw new Error(`HTTP ${res.status}${detail ? `：${String(detail).slice(0, 300)}` : ''}`);
}

/** 解析 OpenAI 风格的 SSE，每收到一段就把累计全文交给 onText。 */
async function readSse(res, onText) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    const feed = (line) => {
        const s = line.trim();
        if (!s.startsWith('data:')) return;
        const payload = s.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let json;
        try {
            json = JSON.parse(payload);
        } catch {
            return;
        }
        if (json.error) throw new Error(json.error.message ?? JSON.stringify(json.error));
        const delta = json.choices?.[0]?.delta?.content ?? '';
        if (delta) {
            full += delta;
            onText?.(full);
        }
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        lines.forEach(feed);
    }
    feed(buffer);
    return full;
}

async function viaCustom(settings, messages, { signal, onText, maxTokens }) {
    if (!settings.customModel) throw new Error('还没填模型名');
    const stream = !!settings.stream;
    const res = await fetch(customEndpoint(settings.customUrl, '/chat/completions'), {
        method: 'POST',
        headers: customHeaders(settings.customKey),
        signal,
        body: JSON.stringify({
            model: settings.customModel,
            messages,
            max_tokens: maxTokens,
            temperature: Number(settings.temperature),
            stream,
        }),
    });
    if (!res.ok) await failFromResponse(res);
    if (stream && res.body && /event-stream/i.test(res.headers.get('content-type') ?? '')) {
        return await readSse(res, onText);
    }
    const json = await res.json();
    if (json.error) throw new Error(json.error.message ?? JSON.stringify(json.error));
    return json.choices?.[0]?.message?.content ?? '';
}

async function viaProfile(settings, messages, { signal, onText, maxTokens }) {
    if (!settings.profileId) throw new Error('还没选连接预设');
    const service = getContext().ConnectionManagerRequestService;
    if (!service) throw new Error('这个版本的酒馆不支持连接预设请求，请升级或换一种来源');
    if (hasImages(messages)) {
        const ctx = getContext();
        const profile = ctx.extensionSettings?.connectionManager?.profiles?.find((p) => p.id === settings.profileId);
        const kind = ctx.CONNECT_API_MAP?.[profile?.api]?.selected;
        if (kind && kind !== 'openai') throw new Error(NO_IMAGES);
    }
    const result = await service.sendRequest(settings.profileId, messages, maxTokens, {
        stream: !!settings.stream,
        signal,
        extractData: true,
        includePreset: true,
        includeInstruct: true,
    });
    if (typeof result === 'function') {
        let full = '';
        for await (const chunk of result()) {
            full = chunk?.text ?? full;
            onText?.(full);
        }
        return full;
    }
    return result?.content ?? '';
}

const NO_IMAGES = '这个连接是文本补全，图片交不到模型手里。换成聊天补全的连接，或在设置里关掉“识图”';

const hasImages = (messages) => messages.some((m) => Array.isArray(m.content));

async function viaMain(messages, { signal, maxTokens }) {
    const ctx = getContext();
    if (hasImages(messages) && ctx.mainApi !== 'openai') throw new Error(NO_IMAGES);
    // generateRaw 只认字符串正文，带图的数组会被它压成一段文字。
    // 所以先只给文字，等酒馆发出“提示词就绪”时再把图片接回原来那条消息上。
    const images = new Map();
    const prompt = messages.map((m) => {
        if (!Array.isArray(m.content)) return { ...m };
        const plain = { ...m, content: m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') };
        images.set(plain, m.content.filter((p) => p.type !== 'text'));
        return plain;
    });
    const attach = (data) => {
        if (data?.dryRun || !Array.isArray(data?.chat)) return;
        for (const message of data.chat) {
            const extra = images.get(message);
            if (extra && typeof message.content === 'string') {
                message.content = [{ type: 'text', text: message.content }, ...extra];
            }
        }
    };
    const event = ctx.eventTypes?.CHAT_COMPLETION_PROMPT_READY;
    if (images.size) {
        if (!event) throw new Error('这个版本的酒馆没法在“跟随当前连接”时带图，换一种回复来源或关掉“识图”');
        ctx.eventSource.on(event, attach);
    }
    try {
        const request = ctx.generateRaw({ prompt, responseLength: maxTokens });
        if (!signal) return await request;
        // generateRaw 不接 AbortSignal，取消时只能不再等它
        return await Promise.race([
            request,
            new Promise((_, reject) => {
                const abort = () => reject(new DOMException('Aborted', 'AbortError'));
                if (signal.aborted) abort();
                else signal.addEventListener('abort', abort, { once: true });
            }),
        ]);
    } finally {
        if (images.size) ctx.eventSource.removeListener(event, attach);
    }
}

/**
 * @param {{role: string, content: string | object[]}[]} messages content 是数组时按 OpenAI 的多模态写法带图
 * @param {object} [opts]
 * @param {AbortSignal} [opts.signal]
 * @param {(fullText: string) => void} [opts.onText] 流式时的回调，参数是累计全文
 * @param {number} [opts.maxTokens]
 * @returns {Promise<string>}
 */
export async function generate(messages, opts = {}) {
    const settings = getSettings();
    const options = { ...opts, maxTokens: opts.maxTokens ?? (Number(settings.maxTokens) || 800) };
    try {
        let text;
        if (settings.apiMode === 'custom') text = await viaCustom(settings, messages, options);
        else if (settings.apiMode === 'profile') text = await viaProfile(settings, messages, options);
        else text = await viaMain(messages, options);
        return String(text ?? '');
    } catch (err) {
        if (err?.name === 'AbortError' || options.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }
        throw new Error(describeError(err));
    }
}

export async function fetchCustomModels() {
    const settings = getSettings();
    const res = await fetch(customEndpoint(settings.customUrl, '/models'), { headers: customHeaders(settings.customKey) });
    if (!res.ok) await failFromResponse(res);
    const json = await res.json();
    const list = Array.isArray(json) ? json : (json.data ?? json.models ?? []);
    return list.map((m) => (typeof m === 'string' ? m : (m.id ?? m.name))).filter(Boolean).sort();
}
