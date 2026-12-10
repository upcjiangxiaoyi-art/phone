// 设置的默认值、读写，以及扩展面板里的配置页。

export const SETTINGS_KEY = 'interactive_phone';

export const DEFAULT_PRESET = `你在一段互动小说里负责扮演手机聊天中的"对方"。{{user}} 正在用手机上的【{{app}}】和【{{contact}}】聊天，线程里发送者为"我"的消息都是 {{user}} 发的。

要求：
1. 只以【{{contact}}】的身份回消息（群聊可以由群里其他成员发言）。绝对不要替"我"或 {{user}} 写任何消息。
2. 严格贴合角色卡、世界书和最近剧情里的人设、关系、语气和此刻的处境。对方此刻不方便看手机时，可以回得很短、很晚，或只回一两个字。
3. 像真人发消息：口语、简短，一次回 1～3 条，长话拆成几条短的。不要旁白、动作描写、心理描写，不要给内容加引号。
4. 输出格式：每条消息单独一行，写成 [HH:MM] 名字：内容 。时间接着线程最后一条往后顺延；线程里没有时间就不写时间。
5. 除了消息行，不要输出任何别的文字、标签或解释。`;

export const DEFAULT_IMAGE_RULE = `6. 对方会发图片的时候（自拍、随手拍、截图、表情包等），那条消息单独一行写成 [HH:MM] 名字：[图片：画面描述] 。画面描述只写镜头里看得到的东西：人物外貌和衣着、动作、场景、光线，不写心理和剧情，后面不要加链接。不要每次都发图，只在这个人此刻真的会发图时才发，一次最多一张。`;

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
    imageEnabled: false,
    imageSource: 'tavern', // tavern | custom
    imageUrl: '',
    imageKey: '',
    imageModel: '',
    imageSize: '',
    imageTemplate: '{{prompt}}',
    imageRule: DEFAULT_IMAGE_RULE,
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

const WORLDBOOK_NAME = '互动手机';

/**
 * 把插件自带的世界书存进酒馆并设为全局启用，省得去仓库里下载文件。
 * @returns {Promise<boolean>} 用户在覆盖确认里点了取消时返回 false
 */
async function importWorldbook() {
    const ctx = getContext();
    if (typeof ctx.saveWorldInfo !== 'function' || typeof ctx.updateWorldInfoList !== 'function') {
        throw new Error('这个版本的酒馆不支持一键导入，请手动导入 worldbook 文件夹里的 json');
    }
    const res = await fetch(new URL(`../worldbook/${WORLDBOOK_NAME}.json`, import.meta.url), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`读不到插件自带的世界书文件（HTTP ${res.status}）`);
    const data = await res.json();

    if (ctx.getWorldInfoNames?.().includes(WORLDBOOK_NAME)) {
        const answer = await ctx.callGenericPopup(
            `已经有一本叫「${WORLDBOOK_NAME}」的世界书了。用插件自带的版本覆盖它吗？你在里面改过的内容会丢。`,
            ctx.POPUP_TYPE.CONFIRM,
        );
        if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return false;
    }
    await ctx.saveWorldInfo(WORLDBOOK_NAME, data, true);
    await ctx.updateWorldInfoList();
    await ctx.executeSlashCommandsWithOptions(`/world state=on silent=true ${WORLDBOOK_NAME}`);
    return true;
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

      <div class="flex-container">
        <div class="menu_button menu_button_icon" id="stphone_import_wb"><i class="fa-solid fa-book"></i><span>一键导入并启用世界书</span></div>
      </div>
      <small>教主 AI 输出手机标签的规则，导入后设为全局启用。插件更新后再点一次就是更新到新版。</small>

      <h4>回复用的 API</h4>
      <label>来源
        <select class="text_pole" data-k="apiMode">
          <option value="main">跟随酒馆当前连接</option>
          <option value="profile">连接预设（Connection Profile）</option>
          <option value="custom">自定义 OpenAI 兼容接口</option>
        </select>
      </label>
      <div data-when="apiMode=main"><small>直接用酒馆现在连着的 API 发一次独立请求，不带主预设。</small></div>
      <div data-when="apiMode=profile">
        <label>连接预设
          <select class="text_pole" id="stphone_profile"></select>
        </label>
        <small>在酒馆「API 连接 → 连接预设」里建好，这里选一个专门回短信。密钥走酒馆后端，不经过浏览器。</small>
      </div>
      <div data-when="apiMode=custom">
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

      <h4>图片</h4>
      <label class="checkbox_label"><input type="checkbox" data-k="imageEnabled"><span>对方可以发图片（需要生图接口）</span></label>
      <div data-when="imageEnabled=true">
        <label>生图来源
          <select class="text_pole" data-k="imageSource">
            <option value="tavern">酒馆自带的「图像生成」扩展</option>
            <option value="custom">自定义 OpenAI 兼容生图接口</option>
          </select>
        </label>
        <div data-when="imageSource=tavern"><small>用酒馆「图像生成」扩展里配好的来源、模型和画风前缀出图。先在那边确认能正常生成。</small></div>
        <div data-when="imageSource=custom">
          <label>接口地址<input class="text_pole" type="text" data-k="imageUrl" placeholder="https://example.com/v1"></label>
          <label>密钥<input class="text_pole" type="password" data-k="imageKey" autocomplete="off"></label>
          <div class="flex-container">
            <label class="flex1">模型<input class="text_pole" type="text" data-k="imageModel" placeholder="模型名"></label>
            <label class="flex1">尺寸（可空）<input class="text_pole" type="text" data-k="imageSize" placeholder="1024x1024"></label>
          </div>
          <small>请求发到 地址/images/generations，浏览器直连，密钥明文存在酒馆的 settings.json 里。</small>
        </div>
        <label>生图提示词模板（{{prompt}} 是模型写的画面描述）
          <input class="text_pole" type="text" data-k="imageTemplate" placeholder="{{prompt}}">
        </label>
        <label>给回短信模型的发图规则（接在插件预设后面）
          <textarea class="text_pole textarea_compact" rows="4" data-k="imageRule"></textarea>
        </label>
        <div class="flex-container">
          <div class="menu_button menu_button_icon" id="stphone_test_image"><i class="fa-solid fa-image"></i><span>测试生图</span></div>
          <div class="menu_button menu_button_icon" id="stphone_reset_image_rule"><i class="fa-solid fa-rotate-left"></i><span>恢复默认发图规则</span></div>
        </div>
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
 * @param {() => Promise<void>} hooks.onTestImage 测试生图，成功后自己把图弹出来
 */
export function mountSettings({ onChange, onTest, onFetchModels, onTestImage }) {
    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host || host.querySelector('.stphone-settings')) return;
    host.insertAdjacentHTML('beforeend', HTML);
    const root = host.querySelector('.stphone-settings');
    const settings = getSettings();
    const toastr = globalThis.toastr;

    // data-when="设置项=值"：只在该设置项等于这个值时显示
    const syncMode = () => {
        for (const el of root.querySelectorAll('[data-when]')) {
            const [key, value] = el.dataset.when.split('=');
            el.style.display = String(settings[key]) === value ? '' : 'none';
        }
    };

    for (const el of root.querySelectorAll('[data-k]')) {
        writeInput(el, settings[el.dataset.k]);
        el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', () => {
            settings[el.dataset.k] = readInput(el);
            saveSettings();
            syncMode();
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

    const bookBtn = root.querySelector('#stphone_import_wb');
    bookBtn.addEventListener('click', async () => {
        if (bookBtn.classList.contains('disabled')) return;
        bookBtn.classList.add('disabled');
        try {
            if (await importWorldbook()) {
                toastr?.success(`世界书「${WORLDBOOK_NAME}」已导入并设为全局启用。不想全局用的话，到世界书面板里取消选中、改绑到角色卡。`, '互动手机', { timeOut: 8000 });
            }
        } catch (err) {
            toastr?.error(String(err?.message ?? err), '互动手机：导入世界书失败', { timeOut: 10000 });
        } finally {
            bookBtn.classList.remove('disabled');
        }
    });

    root.querySelector('#stphone_reset_preset').addEventListener('click', () => {
        settings.preset = DEFAULT_PRESET;
        writeInput(root.querySelector('[data-k="preset"]'), DEFAULT_PRESET);
        saveSettings();
    });

    root.querySelector('#stphone_reset_image_rule').addEventListener('click', () => {
        settings.imageRule = DEFAULT_IMAGE_RULE;
        writeInput(root.querySelector('[data-k="imageRule"]'), DEFAULT_IMAGE_RULE);
        saveSettings();
    });

    const imageBtn = root.querySelector('#stphone_test_image');
    imageBtn.addEventListener('click', async () => {
        if (imageBtn.classList.contains('disabled')) return;
        imageBtn.classList.add('disabled');
        toastr?.info('正在生成测试图片…', '互动手机');
        try {
            await onTestImage();
        } catch (err) {
            toastr?.error(String(err?.message ?? err), '互动手机：生图失败', { timeOut: 10000 });
        } finally {
            imageBtn.classList.remove('disabled');
        }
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
