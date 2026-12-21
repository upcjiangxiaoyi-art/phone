// 手动换头像时才解码相册图片。确认前不上传，也不改动原图或角色卡。
import { avatarDetails, avatarKey, validAvatarPath } from './avatars.js';
import { splitNames } from './compose.js';
import { saveAvatarPhoto } from './images.js';
import { lookScope, phoneBook } from './looks.js';
import { getContext, getSettings, saveSettings } from './settings.js';

const SIZE = 256;
const editing = new Set();

export function cropSquare(width, height, position) {
    const size = Math.min(width, height);
    const at = Math.max(0, Math.min(100, position)) / 100;
    return { x: Math.round((width - size) * at), y: Math.round((height - size) * at), size };
}

async function askAvatar(ctx, name, face) {
    const root = document.createElement('div');
    root.className = 'stphone-avatar-editor';
    root.innerHTML = `
        <h3></h3>
        <div class="stphone-avatar-preview"><span></span><img alt="" hidden><canvas hidden></canvas></div>
        <label class="stphone-avatar-crop" hidden><span></span><input type="range" min="0" max="100" value="50"></label>
        <div class="stphone-avatar-tools">
            <label class="menu_button">选择图片<input type="file" accept="image/*" hidden></label>
            <button type="button" class="menu_button">恢复默认</button>
        </div>
        <small>保存后，这张卡或这个酒馆群聊里的各平台共用。只把裁好的小图存到你的酒馆。</small>
        <div class="stphone-compose-error" role="alert"></div>`;
    root.querySelector('h3').textContent = name + '的头像';
    const preview = root.querySelector('.stphone-avatar-preview');
    const img = preview.querySelector('img');
    const canvas = preview.querySelector('canvas');
    const initial = preview.querySelector('span');
    const crop = root.querySelector('.stphone-avatar-crop');
    const slider = crop.querySelector('input');
    const file = root.querySelector('input[type=file]');
    const reset = root.querySelector('button');
    const error = root.querySelector('[role=alert]');
    let bitmap, revision = 0, loading = false, clearing = false;
    canvas.width = canvas.height = SIZE;
    initial.textContent = Array.from(name)[0] || '?';
    img.onerror = () => { img.hidden = true; };
    function show(url) {
        img.hidden = !url;
        if (url) img.src = url;
        else img.removeAttribute('src');
        crop.hidden = canvas.hidden = true;
    }
    function draw() {
        const { x, y, size } = cropSquare(bitmap.width, bitmap.height, Number(slider.value));
        const g = canvas.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, SIZE, SIZE);
        g.drawImage(bitmap, x, y, size, size, 0, 0, SIZE, SIZE);
    }
    show(face.url);
    reset.hidden = face.url === face.fallback;
    reset.addEventListener('click', () => {
        revision++;
        loading = false;
        bitmap?.close();
        bitmap = null;
        clearing = true;
        error.textContent = '';
        show(face.fallback);
        reset.hidden = true;
    });
    slider.addEventListener('input', () => { if (bitmap) draw(); });
    file.addEventListener('change', async () => {
        const selected = file.files?.[0];
        if (!selected) return;
        file.value = '';
        const token = ++revision;
        loading = true;
        clearing = false;
        error.textContent = '正在读取图片…';
        bitmap?.close();
        bitmap = null;
        show(face.url);
        reset.hidden = face.url === face.fallback;
        try {
            const next = await createImageBitmap(selected);
            if (token !== revision) { next.close(); return; }
            bitmap = next;
            slider.value = '50';
            draw();
            canvas.hidden = false;
            img.hidden = true;
            crop.hidden = next.width === next.height;
            crop.querySelector('span').textContent = next.width > next.height ? '左右调整' : '上下调整';
            error.textContent = '';
        } catch {
            if (token !== revision) return;
            bitmap?.close();
            bitmap = null;
            error.textContent = '图片打不开，请换一张 JPG、PNG 或 WebP。';
        } finally {
            if (token === revision) loading = false;
        }
    });
    try {
        const result = await ctx.callGenericPopup(root, ctx.POPUP_TYPE.CONFIRM, '', {
            okButton: '保存', cancelButton: '取消',
            onClosing(popup) {
                if (popup.result !== ctx.POPUP_RESULT.AFFIRMATIVE) return true;
                if (loading) return false;
                if (!clearing && !bitmap) {
                    if (!error.textContent) error.textContent = '请先选择图片。';
                    return false;
                }
                return true;
            },
        });
        if (result !== ctx.POPUP_RESULT.AFFIRMATIVE || loading) return null;
        if (clearing) return '';
        if (!bitmap) return null;
        const data = canvas.toDataURL('image/jpeg', 0.88).split(',')[1];
        if (!data) throw new Error('头像处理失败');
        return data;
    } finally {
        revision++;
        bitmap?.close();
    }
}

export async function changeAvatar(name, face) {
    const ctx = getContext();
    const scope = lookScope();
    if (!face) {
        name = splitNames(name)[0];
        if (!name) throw new Error('请先填联系人本名或固定账号名');
        face = avatarDetails(ctx, { ...phoneBook(), scope, customAvatars: getSettings().customAvatars })(name);
    }
    const key = face.key;
    if (!key) throw new Error('请使用能唯一确认的联系人名字，自己的头像跟随酒馆人设');
    if (key !== avatarKey(scope, face.account)) throw new Error('角色或群聊已切换，请重新打开头像');
    if (editing.has(key)) return false;
    const before = getSettings().customAvatars[key];
    const check = () => {
        const now = lookScope();
        if (now.kind !== scope.kind || now.id !== scope.id || getSettings().customAvatars[key] !== before) {
            throw new Error('当前角色、群聊或头像已变化，请重新打开头像');
        }
    };
    editing.add(key);
    try {
        const data = await askAvatar(ctx, name, face);
        if (data === null) return false;
        check();
        const url = data ? await saveAvatarPhoto(data) : '';
        if (data && !validAvatarPath(url)) throw new Error('酒馆没有返回有效的头像地址，原头像已保留');
        check();
        const store = getSettings().customAvatars;
        if (url) store[key] = url;
        else delete store[key];
        try {
            saveSettings();
        } catch (error) {
            if (before === undefined) delete store[key];
            else store[key] = before;
            throw error;
        }
        return true;
    } finally {
        editing.delete(key);
    }
}
