// 设置的默认值、读写，以及扩展面板里的配置页。

import { contactsChanged, flushLooks, lookScope, myNick, saveScopeContacts, saveScopeLooks, scopeContacts, scopeLooks, setMyNick } from './looks.js';
import { cleanWas, setNick } from './names.js';
import { WORLDBOOK_NAME, applySpeakRule } from './worldbook.js';

export const SETTINGS_KEY = 'interactive_phone';

export const DEFAULT_PRESET = `你在一段互动小说里负责扮演手机聊天中的"对方"。{{user}} 正在用手机上的【{{app}}】和【{{contact}}】聊天，线程里发送者为"我"的消息都是 {{user}} 发的。

要求：
1. 只以【{{contact}}】的身份回消息（群聊可以由群里其他成员发言）。绝对不要替"我"或 {{user}} 写任何消息。
2. 严格贴合角色卡、世界书和最近剧情里的人设、关系、语气和此刻的处境。对方此刻不方便看手机时，可以回得很短、很晚，或只回一两个字。
3. 像真人发消息：口语、简短，一次回 1～3 条，长话拆成几条短的。不要旁白、动作描写、心理描写，不要给内容加引号。
4. 输出格式：每条消息单独一行，写成 [HH:MM] 名字：内容 。时间接着线程最后一条往后顺延；线程里没有时间就不写时间。
5. 除了消息行，不要输出任何别的文字、标签或解释。`;

/** 0.2.x 的默认发图规则；设置里还是这一版的自动换成新版。 */
const OLD_IMAGE_RULES = [
    `6. 对方会发图片的时候（自拍、随手拍、截图、表情包等），那条消息单独一行写成 [HH:MM] 名字：[图片：画面描述] 。画面描述只写镜头里看得到的东西：人物外貌和衣着、动作、场景、光线，不写心理和剧情，后面不要加链接。不要每次都发图，只在这个人此刻真的会发图时才发，一次最多一张。`,
    `6. 对方会发图片的时候（自拍、随手拍、截图、表情包等），那条消息单独一行写成 [HH:MM] 名字：[图片：画面描述] 。画面描述只写镜头里看得到的东西：主体、动作、衣着、表情、场景、光线，不写心理和剧情，不写画风，后面不要加链接。画面里出现的人物直接写名字，自拍就写成“某某的自拍，……”。不要每次都发图，只在这个人此刻真的会发图时才发，一次最多一张。`,
    // 0.16.1 之前的默认规则：没要求写清男女
    `6. 对方可以发图片，题材不限：自拍、随手拍的风景、吃的、路上看到的东西、宠物、截图，这个人此刻想给对方看什么都行。那条消息单独一行写成 [HH:MM] 名字：[图片：画面描述] 。画面描述只写镜头里看得到的东西：主体、动作、衣着、表情、场景、光线，不写心理和剧情，不写画风，后面不要加链接。画面里出现的人物直接写名字，自拍就写成“某某的自拍，……”。一次回复里最多发一张图片，想说的其余内容用文字发；也不用每次都发，像真人聊天那样自然地穿插。`,
];

export const DEFAULT_IMAGE_RULE = `6. 对方可以发图片，题材不限：自拍、随手拍的风景、吃的、路上看到的东西、宠物、截图，这个人此刻想给对方看什么都行。那条消息单独一行写成 [HH:MM] 名字：[图片：画面描述] 。画面描述只写镜头里看得到的东西：主体、动作、衣着、表情、场景、光线，不写心理和剧情，不写画风，后面不要加链接。画面里出现的人物直接写名字，自拍就写成“某某的自拍，……”。画面里有人就写清每个人是男是女，写在名字后面，比如“斯长留（男）的自拍”“陆羽（女）靠在窗边”，没名字的写“一个短发男生”这样。一次回复里最多发一张图片，想说的其余内容用文字发；也不用每次都发，像真人聊天那样自然地穿插。`;

/** 表情包的画风：接在表情包描述后面（不用照片的画风）。 */
export const DEFAULT_STICKER_STYLE = '表情包贴纸：单个主体居中，Q版，线条简洁，表情和动作夸张，纯白背景。描述里写了配字才加字，没写就不要任何文字。';

/** 给回短信模型的表情包规则，跟在发图规则后面（开着「对方可以发表情包」时才有）。 */
export const STICKER_RULE = '还可以发表情包：那条消息单独一行写成 [HH:MM] 名字：[表情包：样子] ，样子用一句短话写清主体、表情动作，有配字就写上，比如 [表情包：流泪猫猫头，配字“我不活了”] 。表情包不算在“最多一张图片”里，一次回复最多两个，别刷屏。同样的描述就是同一张表情包：线程里出现过的表情包想再发，描述一个字都不要改。';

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
    threadMemory: true,
    includeCard: true,
    includeWorldInfo: true,
    preset: DEFAULT_PRESET,
    skin: 'light',
    imageEnabled: false,
    autoImage: true, // 主 AI 在正文里写的图片也自动生成（按顺序出，到 autoImageMax 张为止）；关掉就是点一下才生成
    autoImageMax: 3, // 主 AI 的一楼、对方的一次回复最多自动出几张，多出来的留成卡片
    imageSource: 'tavern', // tavern | custom | atelier（画笺）
    imageUrl: '',
    imageKey: '',
    imageModel: '',
    imageSize: '',
    imageQuality: '',
    imageStyle: '',
    stickerEnabled: true, // 对方可以发表情包（[表情包：样子]，生图接口画出来；同样的描述只画一次）
    stickerStyle: DEFAULT_STICKER_STYLE,
    stickerBook: null, // 表情包库：{ 样子的描述: 图片地址 }，最近用的在后面，最多 200 个
    imageLooks: [], // 所有卡通用的人物 [{ name: '斯长留/长留', look: '长相描述', ref: '' | 'character' | 画笺参考图组 id }]；每张卡自己的人物存在卡里，见 looks.js
    imageLooksByGroup: null, // 群聊自己的人物：{ 群 id: [同上] }
    customAvatars: null, // 当前用户私有的头像路径，按角色卡 / 酒馆群聊和固定账号隔开
    contactsByGroup: null, // 群聊自己的通讯录：{ 群 id: [{ name: 本名, nick: 网名, remark: 备注 }] }；每张卡的存在卡里
    userNicks: null, // user 自己的网名：{ 人设名: 网名 }
    contactsInject: true, // 把网名和备注告诉主 AI
    groupRename: true,
    nickAuto: true, // 角色可以在剧情里自己起网名、改网名（主 AI 写在标签的 nick 里，回短信的模型写 [网名：xxx]）
    atelierRatio: '', // '' = 画笺预设的默认尺寸 | square | portrait | landscape
    atelierQuality: '',
    atelierPreset: '', // '' = 跟随画笺当前用的预设 | 画笺里某个 API 预设的 id（手机单独用一个）
    imageRule: DEFAULT_IMAGE_RULE,
    cardsEnabled: true, // 回短信的模型可以发语音、定位、转账、红包、音乐、链接，也能收 / 退 user 发的
    relationEnabled: true, // 回短信的模型（对方）可以主动拉黑、删除 user；user 拉黑、删除对方不受这个开关管
    voiceShowText: false, // 语音直接显示文字，不用点「转文字」
    replyDelay: 5, // 在面板里发完消息，等几秒再让对方回；这几秒里接着发就攒在一起回。0 = 发一句回一句
    composeReply: 'phone', // 主动发消息以后：phone 回短信的模型在面板里回 / story 交给主 AI 接着写 / none 不发，放进输入框让 user 接着写
    composeApp: '微信', // 主动发消息时默认用的 app（记住上次用的）
    momentReply: 'phone', // 发朋友圈以后：phone 好友们直接来点赞评论 / story 交给主 AI 接着写 / none 放进输入框（记住上次选的）
    panelHeight: 'standard', // 面板里消息区最高多高：compact 矮 / standard 标准 / tall 高 / full 全部展开不滚动
    lazyPanels: true, // 离屏幕远的旧面板只留空位、滚近了再画，省电不卡
    speakForMe: false, // 抢话模式：主 AI 可以偶尔替 user 在手机里发消息（切的是世界书里的两条规则）
    visionEnabled: true, // user 发的图片交给回短信的模型看（要多模态模型）；关掉就靠 user 自己写的说明
});

export function getContext() {
    return globalThis.SillyTavern.getContext();
}

export function getSettings() {
    const store = getContext().extensionSettings;
    if (!store[SETTINGS_KEY] || typeof store[SETTINGS_KEY] !== 'object') store[SETTINGS_KEY] = {};
    const s = store[SETTINGS_KEY];
    for (const [k, v] of Object.entries(defaults)) {
        if (s[k] === undefined) s[k] = Array.isArray(v) ? [] : v;
    }
    // 0.2.x 的「生图提示词模板」并进画风：模板里除了 {{prompt}} 以外的固定词就是画风
    if (typeof s.imageTemplate === 'string') {
        const fixed = s.imageTemplate.replaceAll('{{prompt}}', ' ').replace(/^[\s,，、;；]+|[\s,，、;；]+$/g, '');
        if (fixed && !s.imageStyle) s.imageStyle = fixed;
        delete s.imageTemplate;
    }
    if (OLD_IMAGE_RULES.includes(s.imageRule)) s.imageRule = DEFAULT_IMAGE_RULE;
    if (!Array.isArray(s.imageLooks)) s.imageLooks = [];
    if (!s.imageLooksByGroup || typeof s.imageLooksByGroup !== 'object' || Array.isArray(s.imageLooksByGroup)) s.imageLooksByGroup = {};
    if (!s.customAvatars || typeof s.customAvatars !== 'object' || Array.isArray(s.customAvatars)) s.customAvatars = {};
    if (!s.contactsByGroup || typeof s.contactsByGroup !== 'object' || Array.isArray(s.contactsByGroup)) s.contactsByGroup = {};
    if (!s.userNicks || typeof s.userNicks !== 'object' || Array.isArray(s.userNicks)) s.userNicks = {};
    return s;
}

export function saveSettings() {
    getContext().saveSettingsDebounced();
}

export function applySkin() {
    document.documentElement.dataset.stphoneSkin = getSettings().skin || 'light';
    document.documentElement.dataset.stphoneHeight = getSettings().panelHeight || 'standard';
}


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
    // 重新导入不能把“抢话模式”冲回默认
    applySpeakRule(data, !!getSettings().speakForMe);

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

/**
 * 把“抢话模式”开关落到已经导入的世界书上：两条规则二选一。
 * @returns {Promise<'done'|'missing'|'old'>} missing：还没导入世界书；old：世界书是旧版，没有抢话那一条
 */
async function syncSpeakRule() {
    const ctx = getContext();
    if (typeof ctx.loadWorldInfo !== 'function' || typeof ctx.saveWorldInfo !== 'function') return 'missing';
    if (!ctx.getWorldInfoNames?.().includes(WORLDBOOK_NAME)) return 'missing';
    const data = await ctx.loadWorldInfo(WORLDBOOK_NAME);
    if (!data || !applySpeakRule(data, !!getSettings().speakForMe)) return 'old';
    await ctx.saveWorldInfo(WORLDBOOK_NAME, data, true);
    // 世界书编辑器正开着这一本的话，让它跟着刷新
    ctx.reloadWorldInfoEditor?.(WORLDBOOK_NAME, false);
    return 'done';
}

const HTML = `
<div class="stphone-settings">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>互动手机 <span class="stphone-version" title="当前页面加载的互动手机版本"></span></b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <nav class="stphone-nav" aria-label="手机设置分类"></nav>
      <section data-section="基础">
      <label class="checkbox_label"><input type="checkbox" data-k="enabled"><span>启用（把正文里的 &lt;phone&gt; 和微博、热搜这些屏幕画成手机面板）</span></label>

      <div class="flex-container">
        <div class="menu_button menu_button_icon" id="stphone_import_wb"><i class="fa-solid fa-book"></i><span>一键导入并启用世界书</span></div>
      </div>
      <small>教主 AI 输出手机标签的规则：聊天、朋友圈，还有微博、热搜、短信、小红书、论坛、锁屏通知这些屏幕（原来「小手机·十二件套」那套，现在插件直接画，不用再挂正则）。导入后设为全局启用；用不上的屏幕在世界书里关掉那一条就行。从 0.18.0 更新到 0.19.0 无需重新导入。</small>
      <label class="checkbox_label"><input type="checkbox" data-k="speakForMe"><span>抢话模式：主 AI 可以偶尔替我在手机里发消息</span></label>
      <small>关着（默认）：手机里“我”的消息只有你亲手发的。开着：主 AI 可以替你回一两句顺手的话，但表白、答应、和好这类大事，还有发图、转账、红包都留给你，最后一条也总是对方的，等你接。切的是世界书里的两条规则。</small>

      <h4>主动发消息</h4>
      <div class="flex-container">
        <div class="menu_button menu_button_icon" id="stphone_import_qr"><i class="fa-solid fa-bolt"></i><span>一键导入快捷回复</span></div>
      </div>
      <small>在输入框上方加三个按钮：「发消息」选人写内容，图片、表情包、语音、定位、红包、转账、音乐、链接都在小窗里切；「发给TA」把输入框里的字直接发给当前角色；输入框里先写好旁白对白再点，会先发这段正文、手机接在后面；「朋友圈」发一条动态，好友们会来点赞评论。以前导入过那一长排的，再点一次、选覆盖就换成这三个。不用按钮也行，输入框里打 <code>/phone</code> 或 <code>/moment</code>。从 0.18.0 更新到 0.19.0 无需重新导入。</small>
      <label>发出去以后
        <select class="text_pole" data-k="composeReply">
          <option value="phone">对方直接在手机里回我（用回短信的 API）</option>
          <option value="story">交给主 AI 接着写剧情</option>
          <option value="none">先放进输入框，我接着写正文再自己发</option>
        </select>
      </label>

      </section>
      <section data-section="回复" hidden>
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

      <label>发完等几秒再让对方回<input class="text_pole" type="number" min="0" max="60" step="1" data-k="replyDelay"></label>
      <small>在手机面板里发消息后，对方不会马上回：这几秒里接着发，几条会攒在一起，对方一次看完再回，像真人连发那样。正在打下一条时会一直等你（停手半分钟才回）；不想等就点面板里的「发完了」。填 0 就是发一句回一句。</small>

      </section>
      <section data-section="提示词" hidden>
      <h4>提示词</h4>
      <label>带上最近几楼正文<input class="text_pole" type="number" min="0" max="50" step="1" data-k="recentFloors"></label>
      <label class="checkbox_label"><input type="checkbox" data-k="threadMemory"><span>跨楼续聊 · 记住上次对话</span></label>
      <small>用部分较早的正文篇幅带上同一应用、同一个人或同一组群成员上次聊的几句。最近楼数设为 0 或 1 时不回溯。超长对话优先带最近约 6000 字和本轮消息，原文全保留。关掉后按原方式发送。</small>
      <label class="checkbox_label"><input type="checkbox" data-k="includeCard"><span>带上角色卡和 user 设定</span></label>
      <label class="checkbox_label"><input type="checkbox" data-k="includeWorldInfo"><span>带上世界书（按最近正文触发）</span></label>
      <label class="checkbox_label"><input type="checkbox" data-k="cardsEnabled"><span>对方可以发语音、定位、转账、红包、音乐、链接，也会收下或退还你发的</span></label>
      <label class="checkbox_label"><input type="checkbox" data-k="relationEnabled"><span>对方被气狠了也可以把你拉黑、删除（关掉以后只有你能拉黑、删除对方）</span></label>
      <label class="checkbox_label"><input type="checkbox" data-k="voiceShowText"><span>语音直接显示文字（不勾就是点「转文字」才显示）</span></label>
      <label class="checkbox_label"><input type="checkbox" data-k="visionEnabled"><span>识图：每轮至多交给回短信的模型看最近 3 张照片，其余保留在手机里（模型要能看图；不能就关掉，发图时自己写一句说明）</span></label>
      <label>插件预设（可用 {{app}} {{contact}} 和酒馆宏）
        <textarea class="text_pole textarea_compact" rows="8" data-k="preset"></textarea>
      </label>
      <div class="flex-container">
        <div class="menu_button menu_button_icon" id="stphone_reset_preset"><i class="fa-solid fa-rotate-left"></i><span>恢复默认预设</span></div>
      </div>

      </section>
      <section data-section="通讯录" hidden>
      <h4>通讯录（头像、网名和备注）</h4>
      <small>点聊天或评论里的头像就能选图片，没角色卡也可以。自定义头像保存在你的酒馆里，同一张卡或酒馆群聊内的各平台共用，不随角色卡导出。</small>
      <small>微信、QQ 上每个人都有自己起的网名，你也可以给他们改备注。手机面板上显示的是：备注 &gt; 网名 &gt; 本名。正文里的手机标签照旧写本名，什么都不用改。在聊天里点手机面板的标题也能改。</small>
      <label><span id="stphone_my_nick_label">你的网名</span><input class="text_pole" type="text" id="stphone_my_nick" maxlength="24" placeholder="不填就显示本名"></label>
      <div class="stphone-looks-head"><b class="stphone-contacts-title">这张卡的联系人</b><small class="stphone-contacts-note"></small></div>
      <div class="stphone-contacts-list"></div>
      <div class="flex-container">
        <div class="menu_button menu_button_icon" id="stphone_add_contact"><i class="fa-solid fa-user-plus"></i><span>添加联系人</span></div>
      </div>
      <label class="checkbox_label"><input type="checkbox" data-k="nickAuto"><span>角色在剧情里自己起网名、改网名（关掉以后只有你点魔法棒或手动填）</span></label>
      <label class="checkbox_label"><input type="checkbox" data-k="groupRename"><span>允许角色在群聊回信时修改群名</span></label>
      <small>点最新一楼自己手机上的群标题就能改名。关闭上面的开关，你依然可以手动改名。</small>
      <label class="checkbox_label"><input type="checkbox" data-k="contactsInject"><span>把网名和备注告诉主 AI（正文里就能写出“屏幕上亮起的备注是……”这种细节；备注对方不知道）</span></label>

      </section>
      <section data-section="图片" hidden>
      <h4>图片</h4>
      <label class="checkbox_label"><input type="checkbox" data-k="imageEnabled"><span>对方可以发图片（需要生图接口）</span></label>
      <div data-when="imageEnabled=true">
        <label class="checkbox_label"><input type="checkbox" data-k="autoImage"><span>主 AI 正文里的图片也自动生成（不勾就是点一下才生成）</span></label>
        <label>最多自动出几张（主 AI 写的一楼、对方的一次回复，各算各的）<input class="text_pole" type="number" min="1" max="12" step="1" data-k="autoImageMax"></label>
        <small>照片和没见过的表情包按顺序出，到这个数为止，多出来的留成卡片，想看再点；库里有的表情包直接贴上，不占名额。生图便宜就调大（微博九宫格、连发表情包调到 9），按张算钱贵的就调小。</small>
        <label>生图来源
          <select class="text_pole" data-k="imageSource">
            <option value="tavern">酒馆自带的「图像生成」扩展</option>
            <option value="custom">自定义 OpenAI 兼容生图接口</option>
            <option value="atelier">画笺（用画笺里配好的接口，可以垫图）</option>
          </select>
        </label>
        <div data-when="imageSource=atelier">
          <small id="stphone_atelier_status"></small>
          <label>画笺的 API 预设（手机单独用哪个）
            <select class="text_pole" id="stphone_atelier_preset"></select>
          </label>
          <small id="stphone_atelier_preset_hint"></small>
          <div class="flex-container">
            <label class="flex1">比例
              <select class="text_pole" data-k="atelierRatio">
                <option value="">跟预设的默认尺寸</option>
                <option value="portrait">竖图</option>
                <option value="square">方图</option>
                <option value="landscape">横图</option>
              </select>
            </label>
            <label class="flex1">画质（可空）<input class="text_pole" type="text" data-k="atelierQuality" placeholder="跟预设"></label>
          </div>
        </div>
        <div data-when="imageSource=tavern"><small>用酒馆「图像生成」扩展里配好的来源、模型和画风前缀出图。先在那边确认能正常生成。</small></div>
        <div data-when="imageSource=custom">
          <label>接口地址<input class="text_pole" type="text" data-k="imageUrl" placeholder="https://example.com/v1"></label>
          <label>密钥<input class="text_pole" type="password" data-k="imageKey" autocomplete="off"></label>
          <div class="flex-container">
            <label class="flex1">模型<input class="text_pole" type="text" data-k="imageModel" placeholder="模型名"></label>
            <label class="flex1">尺寸（可空）<input class="text_pole" type="text" data-k="imageSize" placeholder="1024x1024"></label>
            <label class="flex1">画质（可空）<input class="text_pole" type="text" data-k="imageQuality" placeholder="high"></label>
          </div>
          <small>请求发到 地址/images/generations，浏览器直连，密钥明文存在酒馆的 settings.json 里。</small>
        </div>
        <label>画风（每张图都会接在画面描述后面）
          <textarea class="text_pole textarea_compact" rows="3" data-k="imageStyle" placeholder="比如：2.5D 极致唯美画风，非写实，柔和光影，细腻上色"></textarea>
        </label>
        <label class="checkbox_label"><input type="checkbox" data-k="stickerEnabled"><span>对方可以发表情包（写成 [表情包：样子]，由生图接口画出来）</span></label>
        <small>同样的描述只画一次，画好的记在表情包库里，以后谁再发直接用，不再花钱。你自己也能发：面板「＋」里的「表情包」，或者直接在输入框里打 [表情包：样子]。</small>
        <div data-when="stickerEnabled=true">
          <label>表情包的画风（接在表情包描述后面，不跟上面的画风）
            <textarea class="text_pole textarea_compact" rows="2" data-k="stickerStyle"></textarea>
          </label>
        </div>
        <div class="flex-container">
          <div class="menu_button menu_button_icon" id="stphone_clear_stickers"><i class="fa-solid fa-face-smile"></i><span>清空表情包库（<b id="stphone_sticker_count">0</b> 个）</span></div>
        </div>
        <div class="stphone-looks">
          <b>人物长相</b>
          <small>画面描述里提到这个人的名字，或者是这个人发的自拍，就自动把长相带给生图接口。名字可以写多个，用 / 隔开。长相只写固定的外貌（脸、发型、体型），衣着表情让模型每次自己写。懒得写可以点魔法棒，让 AI 从当前角色卡里整理。生图来源选了画笺时，每个人还能选一组画笺的参考图来垫，出来的脸更像。</small>
          <div class="stphone-looks-head"><b class="stphone-looks-card-title">这张卡的人物</b><small class="stphone-looks-card-note"></small></div>
          <div class="stphone-looks-list" data-scope="card"></div>
          <div class="flex-container">
            <div class="menu_button menu_button_icon" id="stphone_add_look"><i class="fa-solid fa-user-plus"></i><span>添加人物</span></div>
          </div>
          <div class="stphone-looks-head"><b>所有卡通用</b><small>每张卡、每个聊天都生效，适合放你自己。和这张卡里的人重名时，用这张卡的。</small></div>
          <div class="stphone-looks-list" data-scope="common"></div>
          <div class="flex-container">
            <div class="menu_button menu_button_icon" id="stphone_add_common_look"><i class="fa-solid fa-user-plus"></i><span>添加通用人物</span></div>
          </div>
        </div>
        <label>给回短信模型的发图规则（接在插件预设后面）
          <textarea class="text_pole textarea_compact" rows="4" data-k="imageRule"></textarea>
        </label>
        <div class="flex-container">
          <div class="menu_button menu_button_icon" id="stphone_test_image"><i class="fa-solid fa-image"></i><span>测试生图</span></div>
          <div class="menu_button menu_button_icon" id="stphone_reset_image_rule"><i class="fa-solid fa-rotate-left"></i><span>恢复默认发图规则</span></div>
        </div>
      </div>

      </section>
      <section data-section="外观" hidden>
      <h4>外观</h4>
      <label>皮肤
        <select class="text_pole" data-k="skin">
          <option value="light">灰白（默认）</option>
          <option value="dark">深色</option>
        </select>
      </label>
      <label>面板高度
        <select class="text_pole" data-k="panelHeight">
          <option value="compact">矮一点</option>
          <option value="standard">标准（默认）</option>
          <option value="tall">高一点</option>
          <option value="full">全部展开，不在面板里滚动</option>
        </select>
      </label>
      <small>消息多了面板里会滚动，这里选最高能到多高（不会超过屏幕）。旧楼和只读的面板会比这个矮一点。</small>
      <label class="checkbox_label"><input type="checkbox" data-k="lazyPanels"><span>离屏幕远的旧面板先不画，滚近了再画（省电、不卡；要是看到旧面板空白、往上翻时页面乱跳，或者截长图时旧面板截不对，就关掉它）</span></label>
      <small>想自己调色，在酒馆「自定义 CSS」里覆盖 .stphone 上的 --stphone-* 变量即可。</small>
      </section>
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

// 同一次点击可能先后触发 pointerdown 和 focus。选项没变就保留节点和原生选择器状态。
function syncOptions(select, options, value) {
    if (select.options.length !== options.length || options.some(([id, label], i) => {
        const option = select.options[i];
        return option.value !== String(id) || option.textContent !== label;
    })) {
        select.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
    }
    if (select.value !== String(value)) select.value = value;
}

// 手指按下可能只是准备滚动。滑动会取消指针事件，轻点才在抬手时更新；鼠标和键盘照常打开。
function onPickerOpen(select, refresh) {
    select.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') refresh(); });
    select.addEventListener('pointerup', e => { if (e.pointerType === 'touch') refresh(); });
    select.addEventListener('focus', refresh);
}

function referenceOptions(sets, current) {
    const options = [
        ['', '垫图：不垫'],
        ['character', '垫图：跟随当前角色卡（画笺里这张卡用的那组）'],
        ...sets.map(set => [set.id, `垫图：${set.name || '未命名'}（${set.count} 张）`]),
    ];
    if (current && !options.some(([id]) => id === current)) options.push([current, '垫图：这组已经不在画笺里了']);
    return options;
}

/**
 * @param {object} hooks
 * @param {string} hooks.version 当前加载的互动手机版本
 * @param {(key: string) => void} hooks.onChange 某项设置改了之后
 * @param {() => Promise<string>} hooks.onTest 测试连接，返回模型的回话
 * @param {() => Promise<string[]>} hooks.onFetchModels 拉自定义接口的模型列表
 * @param {() => Promise<void>} hooks.onTestImage 测试生图，成功后自己把图弹出来
 * @param {(name: string) => Promise<string>} hooks.onExtractLook 让模型从设定里整理出这个人的长相，没有就返回空串
 * @param {() => {available: boolean, version: string, sets: {id: string, name: string, count: number}[], character: string, presets: {supported: boolean, presets: {id: string, name: string, model: string, size: string, quality: string}[], active: string, provider: string}}} [hooks.getAtelierInfo] 画笺在不在、有哪些参考图组和 API 预设
 */
/** 通讯录在别处（聊天面板里）改了以后，设置页的名单怎么刷新 */
let onContactsShown = () => {};

/** 设置页里的通讯录名单重画一遍（没挂设置页时什么都不做）。 */
export function refreshContactsList() {
    onContactsShown();
}

export function mountSettings({ version, onChange, onAvatar, onTest, onFetchModels, onImportQuickReplies, onTestImage, onExtractLook, onPickNick = async () => '', getAtelierInfo = () => ({ available: false, version: '', sets: [], character: '', presets: { supported: false, presets: [], active: '', provider: '' } }) }) {
    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host || host.querySelector('.stphone-settings')) return;
    host.insertAdjacentHTML('beforeend', HTML);
    const root = host.querySelector('.stphone-settings');
    if (version) root.querySelector('.stphone-version').textContent = `v${version}`;
    const settings = getSettings();
    const toastr = globalThis.toastr;
    // 分类切换只动 hidden，保留表单节点、文件选择和未保存的输入。
    const nav = root.querySelector('.stphone-nav');
    const sections = [...root.querySelectorAll('section[data-section]')];
    for (const section of sections) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = section.dataset.section;
        button.setAttribute('aria-pressed', String(!section.hidden));
        button.addEventListener('click', () => {
            if (!section.hidden) return;
            sections.forEach((item, i) => {
                item.hidden = item !== section;
                nav.children[i].setAttribute('aria-pressed', String(!item.hidden));
            });
            if (section.dataset.section === '图片') catchUp();
        });
        nav.append(button);
    }

    // 手机单独用画笺的哪个 API 预设。选项是画笺里现有的预设，随时会变，每次都重新读
    const presetPick = root.querySelector('#stphone_atelier_preset');
    const presetHint = root.querySelector('#stphone_atelier_preset_hint');
    const status = root.querySelector('#stphone_atelier_status');
    const fillPresets = ({ available, version, presets: known }) => {
        const label = available
            ? `已连上画笺 ${version}。接口和密钥都用画笺里配好的；图存在酒馆的 /user/images/角色名/ 里，不进画笺的画廊。`
            : '没找到画笺：请安装并启用画笺 2.18.0 以上的版本，然后刷新页面。';
        if (status.textContent !== label) status.textContent = label;
        const current = settings.atelierPreset ?? '';
        const now = known.provider === 'novelai' ? 'NovelAI' : known.presets.find((p) => p.id === known.active)?.name;
        const options = [['', `跟随画笺当前用的${now ? `（现在是：${now}）` : '预设'}`]];
        for (const p of known.presets) {
            const detail = [p.model, p.size, p.quality && `画质 ${p.quality}`].filter(Boolean).join(' · ');
            options.push([p.id, `${p.name || '未命名预设'}${detail ? `（${detail}）` : ''}`]);
        }
        if (current && !options.some(([value]) => value === current)) {
            options.push([current, known.supported ? '这个预设已经不在画笺里了，重新选一个' : '之前选的预设（画笺更新到 2.19.0 以上才能用）']);
        }
        syncOptions(presetPick, options, current);
        const disabled = !known.supported && !current;
        if (presetPick.disabled !== disabled) presetPick.disabled = disabled;
        const hint = !available ? ''
            : !known.supported ? '把画笺更新到 2.19.0 以上，就能给手机单独选一个 API 预设。'
            : current ? '手机出图只走这个预设：地址、密钥、模型、尺寸、画质都用它的，垫图也走它。画笺卡片出图用哪个预设不受影响。'
            : '想让手机出图快一点：在画笺里新建一个 API 预设，把尺寸和画质调低，再回这里选它。画笺卡片出图用的预设不受影响。';
        if (presetHint.textContent !== hint) presetHint.textContent = hint;
    };
    const refreshPresets = () => fillPresets(getAtelierInfo());
    onPickerOpen(presetPick, refreshPresets);
    presetPick.addEventListener('change', () => {
        settings.atelierPreset = presetPick.value;
        saveSettings();
        refreshPresets();
        onChange?.('atelierPreset');
    });

    // 建立一次显隐依赖。输入文字和数字时不更新其它区域，也不读取画笺。
    const conditions = new Map();
    for (const el of root.querySelectorAll('[data-when]')) {
        const [key, value] = el.dataset.when.split('=');
        if (!conditions.has(key)) conditions.set(key, []);
        conditions.get(key).push({ el, value });
    }
    const syncMode = key => {
        for (const { el, value } of conditions.get(key) ?? []) {
            const display = String(settings[key]) === value ? '' : 'none';
            if (el.style.display !== display) el.style.display = display;
        }
    };
    for (const el of root.querySelectorAll('[data-k]')) {
        writeInput(el, settings[el.dataset.k]);
        el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', () => {
            settings[el.dataset.k] = readInput(el);
            saveSettings();
            const key = el.dataset.k;
            syncMode(key);
            if ((key === 'imageSource' || key === 'imageEnabled') && settings.imageEnabled) catchUp();
            onChange?.(key);
        });
    }
    for (const key of conditions.keys()) syncMode(key);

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

    const qrBtn = root.querySelector('#stphone_import_qr');
    qrBtn.addEventListener('click', async () => {
        if (qrBtn.classList.contains('disabled')) return;
        qrBtn.classList.add('disabled');
        try {
            if (await onImportQuickReplies?.()) {
                toastr?.success('快捷回复「互动手机」已导入并全局启用，输入框上方多了一排按钮：发消息、发给TA、语音、定位、红包、转账、歌曲、链接、朋友圈。', '互动手机', { timeOut: 8000 });
            }
        } catch (err) {
            toastr?.error(String(err?.message ?? err), '互动手机：导入快捷回复失败', { timeOut: 10000 });
        } finally {
            qrBtn.classList.remove('disabled');
        }
    });

    root.querySelector('[data-k="speakForMe"]').addEventListener('change', async () => {
        const on = !!settings.speakForMe;
        try {
            const result = await syncSpeakRule();
            if (result === 'done') {
                toastr?.success(on
                    ? '抢话模式已打开：主 AI 可以偶尔替你在手机里发消息，下一次生成起生效。'
                    : '抢话模式已关闭：手机里“我”的消息只有你亲手发的，下一次生成起生效。', '互动手机', { timeOut: 6000 });
            } else if (result === 'old') {
                toastr?.warning('你现在的世界书是旧版，里面没有抢话模式那一条。点一下「一键导入并启用世界书」更新它，这个开关就生效了。', '互动手机', { timeOut: 10000 });
            } else {
                toastr?.info('还没导入世界书。点一下「一键导入并启用世界书」，这个开关会跟着生效。', '互动手机', { timeOut: 8000 });
            }
        } catch (err) {
            toastr?.error(String(err?.message ?? err), '互动手机：切换抢话模式失败', { timeOut: 10000 });
        }
    });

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

    const cardList = root.querySelector('.stphone-looks-list[data-scope="card"]');
    const commonList = root.querySelector('.stphone-looks-list[data-scope="common"]');
    const cardTitle = root.querySelector('.stphone-looks-card-title');
    const cardNote = root.querySelector('.stphone-looks-card-note');
    const addCard = root.querySelector('#stphone_add_look');
    /** 一份人物名单画成一行行可以改的格子。commit：这份名单改了以后怎么存；move：这一行上那个「换个地方放」的按钮。 */
    const lookRows = (list, commit, move, refs) => list.map((entry) => {
            const row = document.createElement('div');
            row.className = 'stphone-look';
            const name = Object.assign(document.createElement('input'), { className: 'text_pole', type: 'text', placeholder: '名字，如 斯长留/长留', value: entry.name ?? '' });
            const look = Object.assign(document.createElement('textarea'), { className: 'text_pole textarea_compact', rows: 2, placeholder: '长相，如：三十岁男性，黑色短发，单眼皮，左眉有一道浅疤', value: entry.look ?? '' });
            const wand = Object.assign(document.createElement('div'), { className: 'menu_button fa-solid fa-wand-magic-sparkles', title: '让 AI 从当前角色卡的设定里整理出这个人的长相' });
            const del = Object.assign(document.createElement('div'), { className: 'menu_button fa-solid fa-trash', title: '删除这个人物' });
            wand.addEventListener('click', async () => {
                if (wand.classList.contains('disabled')) return;
                if (!name.value.trim()) {
                    toastr?.warning('先填上名字', '互动手机');
                    return;
                }
                wand.classList.add('disabled');
                toastr?.info('正在从设定里整理长相…', '互动手机');
                try {
                    const found = await onExtractLook(name.value);
                    if (!found) {
                        toastr?.warning('设定里没找到这个人的外貌描写，手动写一下吧', '互动手机');
                    } else if (list.includes(entry)) {
                        entry.look = found;
                        look.value = found;
                        commit();
                        flushLooks();
                        toastr?.success('整理好了，可以再自己改改', '互动手机');
                    }
                } catch (err) {
                    toastr?.error(String(err?.message ?? err), '互动手机：整理长相失败', { timeOut: 10000 });
                } finally {
                    wand.classList.remove('disabled');
                }
            });
            name.addEventListener('input', () => {
                entry.name = name.value;
                commit();
            });
            look.addEventListener('input', () => {
                entry.look = look.value;
                commit();
            });
            // 写完一格就落盘，不等那一小会儿
            name.addEventListener('change', flushLooks);
            look.addEventListener('change', flushLooks);
            del.addEventListener('click', () => {
                list.splice(list.indexOf(entry), 1);
                commit();
                flushLooks();
                renderLooks();
            });
            const head = document.createElement('div');
            head.className = 'flex-container';
            name.classList.add('flex1');
            head.append(name, wand);
            if (move) {
                const swap = Object.assign(document.createElement('div'), { className: `menu_button fa-solid ${move.icon} stphone-look-move`, title: move.title });
                swap.addEventListener('click', () => move.run(entry));
                head.append(swap);
            }
            head.append(del);
            row.append(head, look);
            // 垫图：画笺在的时候才出现；选的是画笺里的参考图组
            if (refs) {
                const pick = Object.assign(document.createElement('select'), { className: 'text_pole stphone-look-ref', title: '用画笺出图时给这个人垫哪组参考图' });
                // 每个人先只挂当前选项，避免人数 × 图组数的隐藏节点。打开前再补齐最新列表。
                const current = entry.ref ?? '';
                const label = refs.get(current) ?? '垫图：这组已经不在画笺里了';
                pick.add(new Option(label, current));
                const fill = () => {
                    const value = entry.ref ?? '';
                    syncOptions(pick, referenceOptions(getAtelierInfo().sets, value), value);
                };
                onPickerOpen(pick, fill);
                pick.addEventListener('change', () => {
                    entry.ref = pick.value;
                    commit();
                    flushLooks();
                });
                row.append(pick);
            }
            return row;
    });
    let hadAtelier;
    const renderLooks = (info = getAtelierInfo()) => {
        hadAtelier = info.available;
        const refs = info.available ? new Map(referenceOptions(info.sets, '')) : null;
        const scope = lookScope();
        const mine = scopeLooks(scope);
        const saveMine = () => saveScopeLooks(scope, mine);
        const common = settings.imageLooks;
        const here = scope.kind === 'group' ? '这个群' : '这张卡';
        cardTitle.textContent = scope.kind === 'none' ? '这张卡的人物' : `${here}的人物（${scope.label}）`;
        cardNote.textContent = scope.kind === 'card' ? '存在这张角色卡里，换卡自动换，导出、复制这张卡时也跟着走。'
            : scope.kind === 'group' ? '只在这个群聊里生效。群里每张卡自己存的人物也会一起生效。'
                : '先打开一段聊天，这里就是那张卡自己的人物。';
        addCard.classList.toggle('disabled', scope.kind === 'none');
        cardList.replaceChildren(...lookRows(mine, saveMine, {
            icon: 'fa-globe',
            title: '改成所有卡通用',
            run: (entry) => {
                mine.splice(mine.indexOf(entry), 1);
                common.push(entry);
                saveMine();
                saveSettings();
                flushLooks();
                renderLooks();
            },
        }, refs));
        commonList.replaceChildren(...lookRows(common, saveSettings, scope.kind === 'none' ? null : {
            icon: 'fa-address-card',
            title: `只给${here}用（移到「${here}的人物」里）`,
            run: (entry) => {
                common.splice(common.indexOf(entry), 1);
                mine.push(entry);
                saveMine();
                saveSettings();
                flushLooks();
                renderLooks();
            },
        }, refs));
        // 新加的那一行要能接着被改：名单是空的时候 scopeLooks 给的是个临时数组，存一次才算数
        addCard.onclick = () => {
            if (scope.kind === 'none') {
                toastr?.warning('先打开一段聊天，才知道是哪张卡；或者加到下面「所有卡通用」里', '互动手机');
                return;
            }
            // 第一个人物默认填当前角色卡的名字，省得手打
            const guess = mine.length || scope.kind !== 'card' ? '' : (getContext().name2 ?? '');
            mine.push({ name: guess, look: '', ref: '' });
            saveMine();
            flushLooks();
            renderLooks();
            cardList.lastElementChild?.querySelector(guess ? 'textarea' : 'input')?.focus();
        };
    };
    // 画笺可能比手机晚加载。一次刷新共用一份快照，状态没变时保留编辑中的行。
    const catchUp = () => {
        stickerCount();
        const info = getAtelierInfo();
        if (hadAtelier !== info.available) renderLooks(info);
        fillPresets(info);
    };
    catchUp();
    if (!hadAtelier) {
        for (const delay of [1500, 5000]) setTimeout(() => { if (!hadAtelier) catchUp(); }, delay);
    }
    root.querySelector('.inline-drawer-toggle')?.addEventListener('click', catchUp);
    root.querySelector('#stphone_add_common_look').addEventListener('click', () => {
        settings.imageLooks.push({ name: '', look: '', ref: '' });
        saveSettings();
        renderLooks();
        commonList.lastElementChild?.querySelector('input')?.focus();
    });
    // ── 通讯录：网名和备注 ──
    const contactList = root.querySelector('.stphone-contacts-list');
    const contactTitle = root.querySelector('.stphone-contacts-title');
    const contactNote = root.querySelector('.stphone-contacts-note');
    const addContact = root.querySelector('#stphone_add_contact');
    const myNickInput = root.querySelector('#stphone_my_nick');
    const myNickLabel = root.querySelector('#stphone_my_nick_label');
    // 写完一格：落盘，面板和给主 AI 的那段话跟着换。
    // 这里自己改的不用重画名单：写完一格去点下一格的那一下，重画会把刚点的格子换掉
    let editingHere = false;
    const contactsDone = () => {
        flushLooks();
        editingHere = true;
        try {
            contactsChanged();
        } finally {
            editingHere = false;
        }
    };
    myNickInput.addEventListener('input', () => setMyNick(myNickInput.value));
    myNickInput.addEventListener('change', contactsDone);
    const renderContacts = () => {
        const scope = lookScope();
        const list = scopeContacts(scope);
        const save = () => saveScopeContacts(scope, list);
        const here = scope.kind === 'group' ? '这个群' : '这张卡';
        const me = getContext().name1 ?? '';
        myNickLabel.textContent = me ? `你的网名（${me}）` : '你的网名';
        if (document.activeElement !== myNickInput) myNickInput.value = myNick();
        contactTitle.textContent = scope.kind === 'none' ? '这张卡的联系人' : `${here}的联系人（${scope.label}）`;
        contactNote.textContent = scope.kind === 'card' ? '存在这张角色卡里，换卡自动换。'
            : scope.kind === 'group' ? '只在这个群聊里生效。群里每张卡自己存的也会一起生效。'
                : '先打开一段聊天。';
        addContact.classList.toggle('disabled', scope.kind === 'none');
        contactList.replaceChildren(...list.map((entry) => {
            const row = document.createElement('div');
            row.className = 'stphone-contact-row';
            const input = (key, placeholder) => {
                const node = Object.assign(document.createElement('input'), { className: 'text_pole flex1', type: 'text', placeholder, value: entry[key] ?? '' });
                node.dataset.contact = key;
                if (key !== 'name') node.maxLength = key === 'tone' ? 80 : 24;
                node.addEventListener('input', () => {
                    entry[key] = node.value;
                    save();
                });
                if (key === 'nick') {
                    // 改掉的旧网名记下来：旧楼里写着它的还认得出是这个人
                    let before = entry.nick ?? '';
                    node.addEventListener('focus', () => { before = entry.nick ?? ''; });
                    node.addEventListener('change', () => {
                        const now = entry.nick ?? '';
                        entry.nick = before;
                        setNick(entry, now);
                        before = entry.nick;
                        save();
                    });
                }
                node.addEventListener('change', contactsDone);
                return node;
            };
            const name = input('name', '本名，如 斯长留/长留');
            const nick = input('nick', '网名（TA 自己起的）');
            const remark = input('remark', '备注（你给 TA 起的）');
            const wand = Object.assign(document.createElement('div'), { className: 'menu_button fa-solid fa-wand-magic-sparkles', title: '让 TA 自己起一个网名（AI 按人设想）' });
            const del = Object.assign(document.createElement('div'), { className: 'menu_button fa-solid fa-trash', title: '删除这个联系人的网名和备注' });
            wand.addEventListener('click', async () => {
                if (wand.classList.contains('disabled')) return;
                if (!name.value.trim()) {
                    toastr?.warning('先填上本名', '互动手机');
                    return;
                }
                wand.classList.add('disabled');
                toastr?.info('TA 正在想网名…', '互动手机');
                try {
                    const picked = await onPickNick(name.value);
                    if (!picked) toastr?.warning('没想出来，再点一次或者自己写', '互动手机');
                    else if (list.includes(entry)) {
                        setNick(entry, picked);
                        nick.value = entry.nick;
                        save();
                        contactsDone();
                    }
                } catch (err) {
                    toastr?.error(String(err?.message ?? err), '互动手机：起网名失败', { timeOut: 10000 });
                } finally {
                    wand.classList.remove('disabled');
                }
            });
            del.addEventListener('click', () => {
                list.splice(list.indexOf(entry), 1);
                save();
                contactsDone();
                renderContacts();
            });
            // 用过的网名、别名：主 AI 把这些名字写进标签的 contact 时，都认成这个人
            const was = Object.assign(document.createElement('input'), { className: 'text_pole flex1', type: 'text', placeholder: '别名 / 用过的网名，用顿号隔开（主 AI 把这些写成 contact 时认成 TA）', value: cleanWas(entry.was).join('、') });
            was.dataset.contact = 'was';
            was.addEventListener('change', () => {
                entry.was = cleanWas(was.value.split(/[、,，;；/]+/));
                was.value = entry.was.join('、');
                save();
                contactsDone();
            });
            const head = document.createElement('div');
            head.className = 'flex-container';
            const face = document.createElement('button');
            face.type = 'button';
            face.className = 'menu_button stphone-contact-avatar';
            face.textContent = '头像';
            face.title = '从相册选择或恢复默认头像';
            face.addEventListener('click', () => onAvatar(name.value.trim()));
            head.append(name, face, del);
            const line = document.createElement('div');
            line.className = 'flex-container';
            line.append(nick, wand, remark);
            const more = document.createElement('div');
            more.className = 'flex-container';
            more.append(was);
            const account = document.createElement('details');
            const title = document.createElement('summary');
            title.textContent = '多账号 · 选填';
            const tip = document.createElement('small');
            tip.textContent = '每个账号建一行。第一格填固定账号名（如蹦跳贵公子），以后改网名别改第一格。下方填所属人物（严晋），不填按普通联系人处理。只想换头像，直接在最后一格填角色卡名。';
            account.className = 'stphone-account';
            account.append(title);
            account.addEventListener('toggle', () => {
                if (!account.open || account.children.length > 1) return;
                account.append(tip, input('person', '所属人物，例如严晋'), input('tone', '用途和语气，例如私人号，叫对方姐姐'),
                    input('myHandle', '这个账号眼中的我，例如清柳'), input('face', '借用照片的人名，留空沿用所属人物'),
                    input('avatarName', '聊天和动态头像取自哪张角色卡（角色名，选填）'));
            });
            row.append(head, line, more, account);
            return row;
        }));
        addContact.onclick = () => {
            if (scope.kind === 'none') {
                toastr?.warning('先打开一段聊天，才知道是哪张卡', '互动手机');
                return;
            }
            const guess = list.length || scope.kind !== 'card' ? '' : (getContext().name2 ?? '');
            list.push({ name: guess, nick: '', remark: '' });
            save();
            flushLooks();
            renderContacts();
            contactList.lastElementChild?.querySelector(guess ? '[data-contact="nick"]' : '[data-contact="name"]')?.focus();
        };
    };
    renderContacts();
    // 在聊天面板里改了备注：这里的名单跟着换
    onContactsShown = () => {
        if (!editingHere) renderContacts();
    };

    // 换卡、换聊天：把上一张卡没写完的先写掉，名单换成这张卡的
    getContext().eventSource.on((getContext().eventTypes ?? getContext().event_types).CHAT_CHANGED, () => {
        flushLooks();
        renderLooks();
        renderContacts();
    });

    function stickerCount() {
        const count = root.querySelector('#stphone_sticker_count');
        const text = String(Object.keys(settings.stickerBook ?? {}).length);
        if (count.textContent !== text) count.textContent = text;
    }
    // 设置面板展开、鼠标移上去时数一下：聊天里新画的表情包随时在加
    root.querySelector('#stphone_clear_stickers').addEventListener('pointerenter', stickerCount);
    root.querySelector('#stphone_clear_stickers').addEventListener('click', async () => {
        const count = Object.keys(settings.stickerBook ?? {}).length;
        if (!count) {
            stickerCount();
            globalThis.toastr?.info?.('表情包库是空的', '互动手机');
            return;
        }
        const ctx = getContext();
        const ok = await ctx.callGenericPopup(`清空表情包库里的 ${count} 个表情包吗？已发的图片会保留。同一段聊天里，发过的表情包仍可从聊天记录里复用。`, ctx.POPUP_TYPE.CONFIRM);
        if (ok !== ctx.POPUP_RESULT.AFFIRMATIVE) return;
        settings.stickerBook = {};
        saveSettings();
        stickerCount();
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
