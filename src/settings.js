// 设置的默认值、读写，以及扩展面板里的配置页。

export const SETTINGS_KEY = 'interactive_phone';

export const DEFAULT_PRESET = `你在一段互动小说里负责扮演手机聊天中的"对方"。{{user}} 正在用手机上的【{{app}}】和【{{contact}}】聊天，线程里发送者为"我"的消息都是 {{user}} 发的。

要求：
1. 只以【{{contact}}】的身份回消息（群聊可以由群里其他成员发言）。绝对不要替"我"或 {{user}} 写任何消息。
2. 严格贴合角色卡、世界书和最近剧情里的人设、关系、语气和此刻的处境。对方此刻不方便看手机时，可以回得很短、很晚，或只回一两个字。
3. 像真人发消息：口语、简短，一次回 1～3 条，长话拆成几条短的。不要旁白、动作描写、心理描写，不要给内容加引号。
4. 输出格式：每条消息单独一行，写成 [HH:MM] 名字：内容 。时间接着线程最后一条往后顺延；线程里没有时间就不写时间。
5. 除了消息行，不要输出任何别的文字、标签或解释。`;

export const defaults = Object.freeze({
    enabled: true,
    apiMode: 'main', // main | profile | custom
    profileId: '',
    customUrl: '',
    customKey: '',
    customModel: '',
    stream: true,
    maxTokens: 800,
    temperature: 0.9,
    recentFloors: 6,
    includeCard: true,
    includeWorldInfo: true,
    preset: DEFAULT_PRESET,
    skin: 'light',
});

export function getContext() {
    return globalThis.SillyTavern.getContext();
}

export function getSettings() {
    const store = getContext().extensionSettings;
    if (!store[SETTINGS_KEY] || typeof store[SETTINGS_KEY] !== 'object') store[SETTINGS_KEY] = {};
    const s = store[SETTINGS_KEY];
    for (const [k, v] of Object.entries(defaults)) {
        if (s[k] === undefined) s[k] = v;
    }
    return s;
}

export function saveSettings() {
    getContext().saveSettingsDebounced();
}

export function applySkin() {
    document.documentElement.dataset.stphoneSkin = getSettings().skin || 'light';
}

const HTML = `
<div class="stphone-settings">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>互动手机</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <label class="checkbox_label"><input type="checkbox" data-k="enabled"><span>启用（把正文里的 &lt;phone&gt; 画成手机面板）</span></label>

      <h4>回复用的 API</h4>
      <label>来源
        <select class="text_pole" data-k="apiMode">
          <option value="main">跟随酒馆当前连接</option>
          <option value="profile">连接预设（Connection Profile）</option>
          <option value="custom">自定义 OpenAI 兼容接口</option>
        </select>
      </label>
      <div data-mode="main"><small>直接用酒馆现在连着的 API 发一次独立请求，不带主预设。</small></div>
      <div data-mode="profile">
        <label>连接预设
          <select class="text_pole" id="stphone_profile"></select>
        </label>
        <small>在酒馆「API 连接 → 连接预设」里建好，这里选一个专门回短信。密钥走酒馆后端，不经过浏览器。</small>
      </div>
      <div data-mode="custom">
        <label>接口地址<input class="text_pole" type="text" data-k="customUrl" placeholder="https://example.com/v1"></label>
        <label>密钥<input class="text_pole" type="password" data-k="customKey" autocomplete="off"></label>
        <label>模型
          <div class="flex-container">
            <input class="text_pole flex1" type="text" data-k="customModel" list="stphone_models" placeholder="模型名">
            <div class="menu_button" id="stphone_fetch_models" title="从接口拉取模型列表"><i class="fa-solid fa-rotate"></i></div>
          </div>
          <datalist id="stphone_models"></datalist>
        </label>
        <label>温度<input class="text_pole" type="number" min="0" max="2" step="0.05" data-k="temperature"></label>
        <small>浏览器直连，密钥会明文存在酒馆的 settings.json 里；接口不支持跨域时请改用连接预设。</small>
      </div>
      <div class="flex-container">
        <label class="checkbox_label flex1"><input type="checkbox" data-k="stream"><span>流式输出</span></label>
        <label class="flex1">最大回复 token<input class="text_pole" type="number" min="50" max="8000" step="50" data-k="maxTokens"></label>
      </div>
      <div class="flex-container">
        <div class="menu_button menu_button_icon" id="stphone_test"><i class="fa-solid fa-plug"></i><span>测试连接</span></div>
      </div>

      <h4>提示词</h4>
      <label>带上最近几楼正文<input class="text_pole" type="number" min="0" max="50" step="1" data-k="recentFloors"></label>
      <label class="checkbox_label"><input type="checkbox" data-k="includeCard"><span>带上角色卡和 user 设定</span></label>
      <label class="checkbox_label"><input type="checkbox" data-k="includeWorldInfo"><span>带上世界书（按最近正文触发）</span></label>
      <label>插件预设（可用 {{app}} {{contact}} 和酒馆宏）
        <textarea class="text_pole textarea_compact" rows="8" data-k="preset"></textarea>
      </label>
      <div class="flex-container">
        <div class="menu_button menu_button_icon" id="stphone_reset_preset"><i class="fa-solid fa-rotate-left"></i><span>恢复默认预设</span></div>
      </div>

      <h4>外观</h4>
      <label>皮肤
        <select class="text_pole" data-k="skin">
          <option value="light">灰白（默认）</option>
          <option value="dark">深色</option>
        </select>
      </label>
      <small>想自己调色，在酒馆「自定义 CSS」里覆盖 .stphone 上的 --stphone-* 变量即可。</small>
    </div>
  </div>
</div>`;

function readInput(el) {
    if (el.type === 'checkbox') return el.checked;
    if (el.type === 'number') {
        const n = Number(el.value);
        return Number.isFinite(n) ? n : defaults[el.dataset.k];
    }
    return el.value;
}

function writeInput(el, value) {
    if (el.type === 'checkbox') el.checked = !!value;
    else el.value = value ?? '';
}

/**
 * @param {object} hooks
 * @param {(key: string) => void} hooks.onChange 某项设置改了之后
 * @param {() => Promise<string>} hooks.onTest 测试连接，返回模型的回话
 * @param {() => Promise<string[]>} hooks.onFetchModels 拉自定义接口的模型列表
 */
export function mountSettings({ onChange, onTest, onFetchModels }) {
    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host || host.querySelector('.stphone-settings')) return;
    host.insertAdjacentHTML('beforeend', HTML);
    const root = host.querySelector('.stphone-settings');
    const settings = getSettings();
    const toastr = globalThis.toastr;

    const syncMode = () => {
        for (const el of root.querySelectorAll('[data-mode]')) {
            el.style.display = el.dataset.mode === settings.apiMode ? '' : 'none';
        }
    };

    for (const el of root.querySelectorAll('[data-k]')) {
        writeInput(el, settings[el.dataset.k]);
        el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', () => {
            settings[el.dataset.k] = readInput(el);
            saveSettings();
            if (el.dataset.k === 'apiMode') syncMode();
            onChange?.(el.dataset.k);
        });
    }
    syncMode();

    try {
        getContext().ConnectionManagerRequestService.handleDropdown(
            '#stphone_profile',
            settings.profileId,
            (profile) => {
                settings.profileId = profile?.id ?? '';
                saveSettings();
            },
        );
    } catch (err) {
        const select = root.querySelector('#stphone_profile');
        select.innerHTML = '<option value="">连接预设不可用（Connection Manager 扩展没开）</option>';
        select.disabled = true;
        console.warn('[互动手机] 连接预设不可用', err);
    }

    root.querySelector('#stphone_reset_preset').addEventListener('click', () => {
        settings.preset = DEFAULT_PRESET;
        writeInput(root.querySelector('[data-k="preset"]'), DEFAULT_PRESET);
        saveSettings();
    });

    const testBtn = root.querySelector('#stphone_test');
    testBtn.addEventListener('click', async () => {
        if (testBtn.classList.contains('disabled')) return;
        testBtn.classList.add('disabled');
        try {
            const reply = await onTest();
            toastr?.success(reply.slice(0, 200) || '（空回复）', '互动手机：连接正常');
        } catch (err) {
            toastr?.error(String(err?.message ?? err), '互动手机：连接失败', { timeOut: 10000 });
        } finally {
            testBtn.classList.remove('disabled');
        }
    });

    root.querySelector('#stphone_fetch_models').addEventListener('click', async () => {
        try {
            const models = await onFetchModels();
            const list = root.querySelector('#stphone_models');
            list.replaceChildren(...models.map((id) => Object.assign(document.createElement('option'), { value: id })));
            toastr?.info(`拿到 ${models.length} 个模型，点模型输入框可选`, '互动手机');
        } catch (err) {
            toastr?.error(String(err?.message ?? err), '互动手机：拉取模型失败');
        }
    });
}
