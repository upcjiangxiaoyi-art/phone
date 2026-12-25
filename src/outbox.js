// user 主动发消息用到的界面：发消息的小弹窗，和一键装快捷回复。

import { allows, appName, menuItems, platform, platforms } from './platforms.js';
import { readThread, threadRefs } from './threads.js';
import { composeCard, formatImage, groupName } from './parser.js';
import { recentStickers } from './stickers.js';
import { getContext, getSettings, saveSettings } from './settings.js';

export const QR_SET_NAME = '互动手机';

// 快捷回复可能先打开弹窗，也可能异步上传图片。只消费原输入框里的那一份草稿。
export function captureDraft(box) {
    const ctx = getContext();
    const last = ctx.chat.at(-1);
    const swipe = last?.swipe_id;
    const value = box?.value;
    const { chatId, chat, name1, characterId, groupId } = ctx;
    const sameChat = now => now.chat === chat && now.chatId === chatId && now.name1 === name1 && now.characterId === characterId && now.groupId === groupId;
    const current = () => {
        const now = getContext();
        return sameChat(now) && now.chat.at(-1) === last && last?.swipe_id === swipe;
    };
    return {
        check() {
            if (!current()) throw new Error('聊天或分支已切换，未发送');
        },
        matches(input) {
            return input === box && input.value === value;
        },
        clear() {
            if (!sameChat(getContext()) || !box || !this.matches(box)) return;
            box.value = '';
            box.dispatchEvent(new Event('input', { bubbles: true }));
        },
    };
}

export function putInBox(block, draft) {
    const box = document.querySelector('#send_textarea');
    if (!(box instanceof HTMLTextAreaElement)) throw new Error('找不到酒馆的输入框');
    const before = draft?.matches(box) ? '' : box.value.trimEnd();
    box.value = (before ? before + '\n' : '') + block + '\n';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    box.scrollTop = box.scrollHeight;
}

/** 发出去以后谁来回。 */
export const REPLY_MODES = [
    ['phone', '对方直接在手机里回我'],
    ['story', '交给主 AI 接着写剧情'],
    ['none', '先放进输入框，我接着写正文'],
];

export function replyMode(value) {
    const v = String(value ?? '').trim().toLowerCase();
    return REPLY_MODES.some(([key]) => key === v) ? v : '';
}

/**
 * 记住弹窗里这次选的，下次不用再选。
 * 和上次一样就不存：存一次是把酒馆的整份设置发给服务器，而多数时候选的都和上次一样。
 * @param {Record<string, string>} choices 设置项 -> 这次选的值
 */
export function rememberChoices(choices) {
    const settings = getSettings();
    let changed = false;
    for (const [key, value] of Object.entries(choices)) {
        if (settings[key] === value) continue;
        settings[key] = value;
        changed = true;
    }
    if (changed) saveSettings();
}

/** 能主动发的东西。文字和语音写在一个大框里，其余的填两个格子。 */
export const SEND_KINDS = [
    { kind: 'text', label: '文字', icon: '💬', hint: '想说的话。一行一条消息' },
    { kind: 'image', label: '图片', icon: '📷', hint: '可不写。想说的话，一行一条消息' },
    { kind: 'sticker', label: '表情包', icon: '😀' },
    { kind: 'voice', label: '语音', icon: '🎤', hint: '语音里说的话（对方听到的内容）' },
    { kind: 'location', label: '定位', icon: '📍', first: '地点', second: '详细地址（可不写）' },
    { kind: 'redpacket', label: '红包', icon: '🧧', first: '金额', second: '祝福语（可不写）', money: true },
    { kind: 'transfer', label: '转账', icon: '¥', first: '金额', second: '备注（可不写）', money: true },
    { kind: 'music', label: '音乐', icon: '♪', first: '歌名', second: '歌手（可不写）' },
    { kind: 'link', label: '链接', icon: '🔗', first: '标题', second: '一句话说明（可不写）' },
];

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function field(label, input) {
    const wrap = el('label', 'stphone-compose-field');
    wrap.append(el('span', '', label), input);
    return wrap;
}

/**
 * 「手机前面的正文」那一格：先发这段旁白、对白，手机消息接在后面，同一楼。
 * 输入框里本来就打着字时多一个对调按钮：猜错了哪段是正文、哪段是要发的话，点一下换过来。
 * @param {string} value 一开始填什么
 * @param {HTMLTextAreaElement | null} other 对调的另一格（要发的话）
 */
function storyField(value, other) {
    const input = el('textarea', 'text_pole');
    input.rows = 3;
    input.placeholder = '可不写。写了就先发这段旁白、对白，手机接在后面';
    input.value = value;
    const wrap = field('手机前面的正文', input);
    wrap.classList.add('stphone-compose-story');
    let swap = null;
    if (other) {
        swap = el('button', 'menu_button stphone-compose-swap', '⇅ 和下面要发的话对调');
        swap.type = 'button';
        swap.title = '上面这段其实是要发出去的话（或者反过来），点一下换过来';
        swap.addEventListener('click', (e) => {
            e.preventDefault();
            [input.value, other.value] = [other.value, input.value];
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
    }
    return { input, wrap, swap };
}

// 打开才读索引，关闭即释放。列表和单个会话都分页，搜索只在提交时执行。
function historyDrawer(ctx, manage, pick, jump) {
    const drawer = el('details', 'stphone-history');
    const summary = el('summary', '', '聊天记录');
    const content = el('div', 'stphone-history-content');
    drawer.append(summary, content);
    const button = (label, run) => {
        const node = el('button', 'menu_button', label);
        node.type = 'button';
        node.addEventListener('click', () => {
            try { manage.check(); run(); }
            catch (err) { content.textContent = err.message; }
        });
        return node;
    };
    drawer.addEventListener('toggle', () => {
        content.replaceChildren();
        if (!drawer.open) return;
        try { manage.check(); } catch (e) { content.textContent = e.message; return; }
        const hidden = new Set(manage.hidden());
        const threads = new Map();
        for (const ref of threadRefs(ctx)) {
            if (hidden.has(ref.contact) || (ref.aliases && [...ref.aliases].some(alias => hidden.has(alias)))) continue;
            if (!threads.has(ref.key)) threads.set(ref.key, { ...ref, refs: [] });
            threads.get(ref.key).refs.push(ref);
        }
        const pins = () => Array.isArray(ctx.chatMetadata?.stphone_pins) ? ctx.chatMetadata.stphone_pins : [];
        const tools = el('div', 'stphone-history-tools');
        const search = el('input', 'text_pole');
        search.type = 'search';
        search.placeholder = '搜人名、应用或消息';
        const list = el('div', 'stphone-history-list');
        let opened = null;
        const show = () => {
            list.replaceChildren();
            const query = search.value.trim().toLowerCase();
            const matches = text => text.toLowerCase().includes(query);
            const pinned = new Set(pins());
            const items = [...threads.values()].sort((a, b) => Number(pinned.has(b.key)) - Number(pinned.has(a.key)));
            const label = c => c.app + ' · ' + c.contact + (c.group ? '（群）' : '');
            const open = c => { opened = c; show(); };
            if (opened) {
                const actions = el('div', 'stphone-history-tools');
                actions.append(button('返回', () => open(null)), el('strong', '', label(opened)), button('续聊', () => {
                    drawer.open = false;
                    pick(opened, true);
                }));
                list.append(actions);
                if (opened.members.length) list.append(el('small', '', opened.members.join('、')));
            }
            const byTitle = c => matches(label(c)) || [...(c.aliases ?? [])].some(matches);
            const byName = opened && byTitle(opened);
            function* results() {
                if (opened) {
                    for (const ref of opened.refs) {
                        const lines = readThread(ctx, ref);
                        for (let i = lines.length - 1; i >= 0; i--) {
                            if (byName || matches(lines[i])) yield { ref, text: lines[i] };
                        }
                    }
                    return;
                }
                for (const item of items) {
                    if (byTitle(item)) yield { item, text: readThread(ctx, item).at(-1) ?? '' };
                    else for (const ref of item.refs) {
                        const text = readThread(ctx, ref).findLast(matches);
                        if (text) { yield { item, text }; break; }
                    }
                }
            }
            const iterator = results();
            let next = iterator.next();
            if (next.done) list.append(el('small', '', query ? '没找到匹配的聊天' : '还没有可查看的对话'));
            const more = button('查看更多', () => page());
            const page = () => {
                more.remove();
                for (let n = 0; n < 20 && !next.done; n++, next = iterator.next()) {
                    const { item, text, ref } = next.value;
                    const row = el('div', 'stphone-history-item');
                    if (item) {
                        const entry = button(label(item), () => open(item));
                        entry.classList.add('stphone-thread');
                        entry.append(el('small', '', text.slice(0, 100)));
                        row.append(entry);
                        if (ctx.chatMetadata) row.append(button(pinned.has(item.key) ? '取消置顶' : '置顶', () => {
                            const keys = pins().filter(k => k !== item.key);
                            if (!pinned.has(item.key)) keys.unshift(item.key);
                            ctx.chatMetadata.stphone_pins = keys.slice(0, 50);
                            (ctx.saveMetadataDebounced ?? ctx.saveMetadata)?.();
                            show();
                        }));
                    } else {
                        const link = button('#' + ref.id, () => jump(ref));
                        link.title = '定位原楼';
                        row.append(el('span', '', text), link);
                    }
                    list.append(row);
                }
                if (!next.done) list.append(more);
            };
            page();
        };
        const submit = button('搜索', show);
        search.addEventListener('keydown', e => {
            if (e.key !== 'Enter' || e.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            submit.click();
        });
        search.addEventListener('search', () => { if (!search.value) submit.click(); });
        tools.append(search, submit);
        content.append(tools, list);
        show();
    });
    return drawer;
}

/** 和 field 一样的排版，但里面是一排按钮，不能包在 label 里（点标题会误触第一个按钮）。 */
function group(label, node) {
    const wrap = el('div', 'stphone-compose-field');
    wrap.append(el('span', '', label), node);
    return wrap;
}

/**
 * 弹出"发消息"的小窗。
 * @param {object} init
 * @param {{contact: string, app: string, members: string[]}[]} init.contacts 可以直接点的联系人
 * @param {string} [init.kind] 一开始选中发什么：text / image / sticker / voice / location / redpacket / transfer / music / link
 * @param {string} [init.text] 文字或语音的内容；发图片时是让 AI 画的画面描述，发表情包时是表情包的样子
 * @param {string} [init.first] 卡片第一格（地点、金额、歌名、标题）
 * @param {string} [init.second] 卡片第二格
 * @param {string} [init.narration] 手机前面的正文（旁白、对白），和手机消息发在同一楼
 * @param {boolean} [init.fromBox] 内容是从酒馆输入框里拿来的：给一个把正文和要发的话对调的按钮
 * @param {object} [init.manage] 整理联系人用的几个函数，都返回整理以后的全部联系人（去掉的带 hidden: true）：
 *   all() 全部联系人；merge(alias, target) 把 alias 并到 target 身上；hide(name, hidden) 从列表里去掉 / 放回来；
 *   guess(name) 猜这个名字是谁（没有头绪返回空串）
 * @returns {Promise<{to: string, app: string, members: string[], text: string, file: File|null, photoNote: string, reply: string, narration: string} | null>}
 *   text 是可以直接写进正文的内容（卡片、让 AI 画的图片、表情包已经拼成方括号）；
 *   file 是从手机里选的图片（还没上传），photoNote 是 user 写的"图片里是什么"；取消了是 null
 */
export async function askCompose({ contacts = [], to = '', app = '', members = [], kind = 'text', text = '', first = '', second = '', reply = 'phone', narration = '', fromBox = false, manage = null } = {}) {
    const ctx = getContext();
    const root = el('div', 'stphone-compose');
    root.append(el('h3', '', '📱 发消息'));

    const toInput = el('input', 'text_pole');
    toInput.type = 'text';
    toInput.placeholder = '名字，或者群名';
    toInput.value = to;
    const appInput = el('input', 'text_pole');
    appInput.type = 'text';
    appInput.value = appName(app || getSettings().composeApp || '微信');
    appInput.placeholder = '输入其他应用名';
    appInput.setAttribute('aria-label', '其他应用名');
    const membersInput = el('input', 'text_pole');
    membersInput.type = 'text';
    membersInput.placeholder = '群聊才填：群里有谁，用顿号隔开（不用写你自己）';
    membersInput.value = members.join('、');
    const textInput = el('textarea', 'text_pole');
    textInput.rows = 3;
    textInput.value = text;
    const firstInput = el('input', 'text_pole');
    firstInput.type = 'text';
    firstInput.value = first;
    const secondInput = el('input', 'text_pole');
    secondInput.type = 'text';
    secondInput.value = second;
    const textField = field('说什么', textInput);
    const story = storyField(narration, fromBox ? textInput : null);
    const firstField = field('', firstInput);
    const secondField = field('', secondInput);

    // 图片：选手机里的一张，或者写画面让生图接口画
    const vision = !!getSettings().visionEnabled;
    const canDraw = !!getSettings().imageEnabled;
    const picker = el('input');
    picker.type = 'file';
    picker.accept = 'image/*';
    picker.hidden = true;
    const pickPhoto = el('button', 'menu_button stphone-compose-pick', '选一张图片');
    pickPhoto.type = 'button';
    const dropPhoto = el('button', 'menu_button stphone-compose-pick', '不要这张了');
    dropPhoto.type = 'button';
    dropPhoto.hidden = true;
    const thumb = el('img', 'stphone-compose-thumb');
    thumb.alt = '';
    thumb.hidden = true;
    const photoRow = el('div', 'stphone-compose-photo');
    photoRow.append(thumb, pickPhoto, dropPhoto, picker);
    const photoField = group('手机里的图片', photoRow);
    const noteInput = el('input', 'text_pole');
    noteInput.type = 'text';
    noteInput.placeholder = vision ? '可不写：不写就让模型自己看图' : '没开识图：对方看不到图，只知道你写的这句话';
    const noteField = field('图片里是什么', noteInput);
    const drawInput = el('input', 'text_pole');
    drawInput.type = 'text';
    drawInput.placeholder = '写下画面，比如：窗台上晒太阳的橘猫';
    const drawField = field('或者写画面，让 AI 画一张', drawInput);
    let file = null;
    let preview = '';

    // 表情包：点一个最近用过的，或者写一个新的
    const recent = recentStickers(getSettings().stickerBook, 12);
    const stickerGrid = el('div', 'stphone-compose-stickers');
    const stickerPick = group('最近用过的', stickerGrid);
    const stickerInput = el('input', 'text_pole');
    stickerInput.type = 'text';
    stickerInput.placeholder = '比如：流泪猫猫头，配字“我不活了”';
    const stickerField = field(recent.length ? '或者写一个新的' : '表情包的样子', stickerInput);
    const stickerHint = el('div', 'stphone-compose-note', canDraw
        ? '画好的会记在表情包库里：同样的描述以后直接用，不再画。'
        : '没勾「对方可以发图片」，新写的表情包画不出来，只会显示成一张文字卡片。');
    let chosen = null;
    const choose = (item) => {
        chosen = item;
        for (const node of stickerGrid.children) node.classList.toggle('stphone-compose-sticker--on', node.dataset.sticker === item?.desc);
    };
    for (const item of recent) {
        const node = el('button', 'stphone-compose-sticker');
        node.type = 'button';
        node.dataset.sticker = item.desc;
        node.title = item.desc;
        const img = el('img');
        // 先说懒加载再给地址：Safari 一拿到地址就去取图，后说的不算
        img.loading = 'lazy';
        img.src = item.url;
        img.alt = item.desc;
        img.onerror = () => node.remove();
        node.append(img);
        node.addEventListener('click', () => {
            choose(chosen?.desc === item.desc ? null : item);
            if (chosen) stickerInput.value = '';
        });
        stickerGrid.append(node);
    }
    stickerInput.addEventListener('input', () => {
        if (stickerInput.value.trim()) choose(null);
    });
    // 一开始就点了「图片」「表情包」的：带来的那句话是画面描述 / 表情包的样子
    if (kind === 'sticker') {
        stickerInput.value = text;
        textInput.value = '';
    } else if (kind === 'image' && canDraw) {
        drawInput.value = text;
        textInput.value = '';
    }

    // 发什么：一排可以点的种类，下面的格子跟着换
    let current = SEND_KINDS.find((k) => k.kind === kind) ?? SEND_KINDS[0];
    const kinds = el('div', 'stphone-compose-kinds');
    const body = () => (current.first ? firstInput
        : current.kind === 'sticker' ? stickerInput
            : current.kind === 'image' && canDraw && !file ? drawInput : textInput);
    const showKind = () => {
        const image = current.kind === 'image';
        const sticker = current.kind === 'sticker';
        for (const chip of kinds.children) chip.classList.toggle('stphone-compose-kind--on', chip.dataset.kind === current.kind);
        textField.hidden = !!current.first || sticker;
        if (story.swap) story.swap.hidden = !!current.first || sticker;
        firstField.hidden = !current.first;
        secondField.hidden = !current.second;
        photoField.hidden = !image;
        noteField.hidden = !image || !file;
        // 选了手机里的图就不用再画了
        drawField.hidden = !image || !canDraw || !!file;
        stickerPick.hidden = !sticker || !stickerGrid.children.length;
        stickerField.hidden = !sticker;
        stickerHint.hidden = !sticker;
        textField.firstChild.textContent = current.kind === 'voice' ? '语音里说什么' : image ? '顺便说一句' : '说什么';
        textInput.placeholder = current.hint ?? '';
        firstField.firstChild.textContent = current.first ?? '';
        secondField.firstChild.textContent = (current.second ?? '').replace('（可不写）', '');
        secondInput.placeholder = current.second?.includes('可不写') ? '可不写' : '';
        firstInput.inputMode = current.money ? 'decimal' : 'text';
    };
    for (const item of SEND_KINDS) {
        const chip = el('button', 'menu_button stphone-compose-kind', `${item.icon} ${item.label}`);
        chip.type = 'button';
        chip.dataset.kind = item.kind;
        chip.addEventListener('click', () => {
            current = item;
            showKind();
            body().focus();
        });
        kinds.append(chip);
    }
    showKind();
    const showPhoto = () => {
        if (preview) URL.revokeObjectURL(preview);
        preview = file ? URL.createObjectURL(file) : '';
        thumb.hidden = !file;
        if (file) thumb.src = preview;
        else thumb.removeAttribute('src');
        pickPhoto.textContent = file ? '换一张' : '选一张图片';
        dropPhoto.hidden = !file;
        showKind();
    };
    pickPhoto.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
        file = picker.files?.[0] ?? null;
        showPhoto();
    });
    dropPhoto.addEventListener('click', () => {
        file = null;
        picker.value = '';
        showPhoto();
    });
    const replySelect = el('select', 'text_pole');
    for (const [value, label] of REPLY_MODES) {
        const option = el('option', '', label);
        option.value = value;
        replySelect.append(option);
    }
    replySelect.value = replyMode(reply) || 'phone';

    // app 和群成员跟着"发给谁"走：换了人就换成那个人的；user 自己改过的格子不碰
    const auto = { members: membersInput.value, roster: members };
    let pinned = false;
    const apps = el('div', 'stphone-platforms');
    const custom = field('其他应用名', appInput);
    let customName = platform(appInput.value).id === 'custom' ? appInput.value : '';
    const displayApp = (id = platform(appInput.value).id) => {
        root.dataset.platform = id;
        custom.hidden = id !== 'custom';
        for (const button of apps.children) button.setAttribute('aria-pressed', String(button.dataset.platform === id));
        for (const chip of kinds.children) chip.hidden = !allows(appInput.value, chip.dataset.kind);
        if (!allows(appInput.value, current.kind)) current = SEND_KINDS[0];
        const order = menuItems(appInput.value, SEND_KINDS);
        for (const chip of kinds.children) chip.style.order = order.findIndex(item => item.kind === chip.dataset.kind);
        showKind();
    };
    for (const p of platforms) {
        const button = el('button', 'stphone-platform');
        button.type = 'button';
        button.dataset.platform = p.id;
        const icon = el('i', 'fa-solid ' + p.icon);
        icon.setAttribute('aria-hidden', 'true');
        button.append(icon, el('span', '', p.name));
        button.onclick = () => {
            pinned = true;
            appInput.value = p.id === 'custom' ? customName : p.name;
            displayApp(p.id);
            follow();
            if (p.id === 'custom') appInput.focus();
        };
        apps.append(button);
    }
    displayApp();
    const follow = () => {
        const name = toInput.value.trim();
        const selected = appName(appInput.value);
        const named = c => c.contact === name || c.aliases?.has(name);
        const known = contacts.find(c => c.contact === name && c.app === selected)
            ?? contacts.find(c => named(c) && c.app === selected)
            ?? (!pinned ? contacts.find(named) : null);
        if (!pinned) {
            appInput.value = appName(known?.app || getSettings().composeApp || '微信');
            displayApp();
        }
        if (membersInput.value === auto.members) {
            auto.roster = known?.members ?? [];
            membersInput.value = auto.members = auto.roster.join('、');
        }
    };
    const pick = (c, history = false) => {
        toInput.value = c.contact;
        if (history || !pinned) {
            appInput.value = appName(c.app || getSettings().composeApp || '微信');
            pinned = false;
            displayApp();
        }
        auto.roster = (c.app === appInput.value ? c : contacts.find(x => x.contact === c.contact && x.app === appInput.value))?.members ?? [];
        membersInput.value = auto.members = auto.roster.join('、');
        body().focus();
    };
    const chips = el('div', 'stphone-compose-chips');
    // 整理：同一个人被写成了好几个名字（主 AI 把网名写进了标签）的并到本人身上；不想看到的从这里去掉
    let managing = false;
    let everyone = contacts;
    const manageBox = el('div', 'stphone-compose-manage');
    manageBox.hidden = true;
    const manageBtn = el('button', 'menu_button stphone-compose-chip stphone-compose-tidy', '整理');
    manageBtn.type = 'button';
    manageBtn.title = '同一个人出现了好几个名字、或者有不想看到的名字：点这里整理';
    const drawChips = () => {
        const shown = managing ? everyone : contacts.filter((c) => !c.hidden);
        chips.replaceChildren();
        for (const c of shown) {
            const chip = el('button', 'menu_button stphone-compose-chip', c.members?.length ? `${c.contact}（群）` : c.contact);
            chip.type = 'button';
            chip.dataset.name = c.contact;
            if (c.app && shown.some(other => other.contact === c.contact && other.app !== c.app)) chip.textContent += ' · ' + c.app;
            if (c.members?.length && shown.some(other => other !== c && other.contact === c.contact && other.app === c.app)) {
                chip.textContent += ' · ' + c.members.join('、');
            }
            chip.classList.toggle('stphone-compose-chip--hidden', !!c.hidden);
            chip.classList.toggle('stphone-compose-chip--edit', managing);
            chip.addEventListener('click', () => (managing ? tidy(c) : pick(c)));
            chips.append(chip);
        }
        if (manage && (managing || shown.length || manage.hasHidden?.())) {
            manageBtn.textContent = managing ? '整理好了' : '整理';
            manageBtn.classList.toggle('stphone-compose-kind--on', managing);
            chips.append(manageBtn);
        }
    };
    const refresh = (all) => {
        everyone = Array.isArray(all) ? all : everyone;
        contacts = everyone;
        manageBox.hidden = true;
        drawChips();
    };
    // 点了一个名字：并到谁身上，或者去掉 / 放回来
    const tidy = (c) => {
        const group = !!c.members?.length;
        const others = [...new Set(everyone.filter((o) => !o.members?.length && o.contact !== c.contact).map((o) => o.contact))];
        const title = el('div', 'stphone-compose-manage-title', `「${c.contact}」${group ? '（群）' : ''}`);
        const rows = [title];
        const fail = el('div', 'stphone-compose-error');
        const act = async (job, next = '') => {
            fail.textContent = '';
            try {
                const all = await job();
                const moved = toInput.value.trim() === c.contact;
                refresh(all);
                // 「发给谁」里填的正是这个名字：并掉了就换成本人，去掉了就清空
                if (moved) {
                    toInput.value = next;
                    follow();
                }
            } catch (err) {
                fail.textContent = String(err?.message ?? err);
            }
        };
        if (!group && !c.hidden) {
            const row = el('div', 'stphone-compose-manage-row');
            const select = el('select', 'text_pole');
            for (const name of others) {
                const option = el('option', '', name);
                option.value = name;
                select.append(option);
            }
            const typed = el('option', '', '别的名字…');
            typed.value = '';
            select.append(typed);
            const guess = manage.guess?.(c.contact) ?? '';
            select.value = others.includes(guess) ? guess : (others[0] ?? '');
            const other = el('input', 'text_pole');
            other.type = 'text';
            other.placeholder = 'TA 的本名';
            other.hidden = select.value !== '';
            select.addEventListener('change', () => {
                other.hidden = select.value !== '';
                if (!other.hidden) other.focus();
            });
            const merge = el('button', 'menu_button stphone-compose-pick', '合并');
            merge.type = 'button';
            merge.dataset.tidy = 'merge';
            merge.addEventListener('click', () => {
                const target = (select.value || other.value).trim();
                if (!target) {
                    fail.textContent = '写上 TA 的本名';
                    other.focus();
                    return;
                }
                act(() => manage.merge(c.contact, target), target);
            });
            row.append(el('span', '', '其实是'), select, other, merge);
            rows.push(row, el('div', 'stphone-compose-note', '合并以后，这个名字的聊天记录都算到 TA 身上，标签里的名字换成 TA 的本名；以后主 AI 再写这个名字也认得。'));
        }
        const last = el('div', 'stphone-compose-manage-row');
        const hide = el('button', 'menu_button stphone-compose-pick', c.hidden ? '放回列表' : '从这里去掉');
        hide.type = 'button';
        hide.dataset.tidy = c.hidden ? 'show' : 'hide';
        hide.title = c.hidden ? '' : '只是不在这排名字里显示，聊天记录不动';
        hide.addEventListener('click', () => act(() => manage.hide(c.hiddenAs || c.contact, !c.hidden)));
        const back = el('button', 'menu_button stphone-compose-pick', '算了');
        back.type = 'button';
        back.addEventListener('click', () => { manageBox.hidden = true; });
        last.append(hide, back);
        rows.push(last, fail);
        manageBox.replaceChildren(...rows);
        manageBox.hidden = false;
    };
    manageBtn.addEventListener('click', async () => {
        managing = !managing;
        manageBox.hidden = true;
        if (managing) {
            try {
                everyone = await manage.all();
            } catch { /* 拿不到就用手上这份 */ }
        }
        contacts = everyone;
        drawChips();
    });
    drawChips();
    // 手打名字也一样：认出是聊过的群就带上成员名单，换成别人就把上一个人的名单拿掉
    toInput.addEventListener('input', follow);
    appInput.addEventListener('input', () => {
        pinned = true;
        customName = appInput.value;
        displayApp('custom');
        follow();
    });

    let destination;
    let popup;
    const jump = ref => {
        const target = document.querySelector(`#chat .mes[mesid="${ref.id}"] .stphone[data-block="${ref.index}"]`);
        if (!target) {
            globalThis.toastr?.info?.(`第 ${ref.id} 楼还没加载。可以在这里看记录，或在酒馆上翻加载原楼。`, '互动手机');
            return;
        }
        if (!popup?.completeCancelled) {
            target.scrollIntoView({ block: 'center' });
            globalThis.toastr?.info?.('已定位，关闭弹窗即可查看', '互动手机');
            return;
        }
        destination = target;
        popup.completeCancelled();
    };
    const error = el('div', 'stphone-compose-error');
    root.append(
        story.wrap,
        ...(story.swap ? [story.swap] : []),
        field('发给谁', toInput),
        chips,
        manageBox,
        ...(manage?.hidden ? [historyDrawer(ctx, manage, pick, jump)] : []),
        group('用哪个 app', apps),
        custom,
        group('发什么', kinds),
        photoField,
        noteField,
        drawField,
        stickerPick,
        stickerField,
        stickerHint,
        textField,
        firstField,
        secondField,
        field('群成员', membersInput),
        field('发出去以后', replySelect),
        error,
    );

    // 改了内容，上一次的提示就不作数了
    root.addEventListener('input', () => { error.textContent = ''; });

    // 把填的东西变成能写进正文的一段；填得不对就说哪里不对（problem），没问题时 problem 是空的
    const oneLine = (value) => String(value ?? '').replace(/[[\]【】\r\n]+/g, ' ').trim();
    const content = () => {
        const need = (text, problem) => (text ? { text } : { text: '', problem });
        if (current.kind === 'text') return need(textInput.value.trim(), '还没写要说的话');
        if (current.kind === 'voice') return need(composeCard('voice', textInput.value.replace(/\s*\n\s*/g, ' ')), '还没写语音里说的话');
        if (current.kind === 'image') {
            const say = textInput.value.trim();
            if (file) {
                const photoNote = oneLine(noteInput.value);
                return { text: say, file, photoNote, problem: vision || photoNote ? '' : '没开识图：写一句图片里是什么' };
            }
            const scene = canDraw ? oneLine(drawInput.value) : '';
            return need(scene ? [formatImage(scene), say].filter(Boolean).join('\n') : '', canDraw ? '先选一张图片，或者写一句画面描述' : '先选一张图片');
        }
        if (current.kind === 'sticker') {
            if (chosen) return { text: formatImage(chosen.desc, chosen.url, true) };
            const look = oneLine(stickerInput.value);
            return need(look ? formatImage(look, '', true) : '', stickerGrid.children.length ? '点上面的一个，或者写一句表情包的样子' : '写一句表情包的样子');
        }
        return need(
            composeCard(current.kind, firstInput.value, current.second ? secondInput.value : ''),
            current.money ? '金额要填一个大于 0 的数字' : `${current.first}不能空着`,
        );
    };
    const read = () => {
        const made = content();
        return {
            to: toInput.value.trim(),
            app: appName(appInput.value),
            members: membersInput.value === auto.members ? auto.roster : membersInput.value.split(/[、,，;；\s]+/).map((s) => s.trim()).filter(Boolean),
            text: made.text,
            file: made.file ?? null,
            photoNote: made.photoNote ?? '',
            problem: appInput.value.trim() ? made.problem ?? '' : '请填上应用名或选择平台',
            reply: replySelect.value,
            narration: story.input.value.trim(),
        };
    };
    const answer = await ctx.callGenericPopup(root, ctx.POPUP_TYPE.CONFIRM, '', {
        okButton: '发送',
        cancelButton: '取消',
        onOpen: instance => { popup = instance; (toInput.value ? body() : toInput).focus(); },
        onClosing: (popup) => {
            if (popup.result !== ctx.POPUP_RESULT.AFFIRMATIVE) return true;
            const v = read();
            error.textContent = !v.to ? '还没写发给谁' : v.problem;
            if (error.textContent) (!v.to ? toInput : v.file ? noteInput : body()).focus();
            return !error.textContent;
        },
    });
    if (preview) URL.revokeObjectURL(preview);
    if (destination) {
        requestAnimationFrame(() => destination.scrollIntoView({ block: 'center' }));
        return null;
    }
    if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return null;
    const { problem: _ok, ...result } = read();
    rememberChoices({ composeReply: result.reply, ...(result.app ? { composeApp: result.app } : {}) });
    const shown = document.querySelector('.stphone-settings [data-k="composeReply"]');
    if (shown instanceof HTMLSelectElement) shown.value = result.reply;
    return result;
}

/** 发朋友圈以后谁来回应。 */
const MOMENT_MODES = [
    ['phone', '好友们直接来点赞、评论'],
    ['story', '交给主 AI 接着写剧情'],
    ['none', '先放进输入框，我接着写正文'],
];

/**
 * 弹出"发朋友圈"的小窗。
 * @param {object} init
 * @param {boolean} init.vision 开没开识图：没开的话配了照片要写一句照片里是什么
 * @param {boolean} init.canDraw 开没开生图：开了才有"让 AI 画一张"
 * @returns {Promise<{text: string, file: File|null, photoNote: string, imageDesc: string, location: string, reply: string, narration: string} | null>}
 */
export async function askMoment({ text = '', location = '', reply = 'phone', vision = true, canDraw = false, narration = '', fromBox = false } = {}) {
    const ctx = getContext();
    const root = el('div', 'stphone-compose');
    root.append(el('h3', '', '📷 发朋友圈'));

    const textInput = el('textarea', 'text_pole');
    textInput.rows = 4;
    textInput.placeholder = '这一刻的想法…';
    textInput.value = text;
    const story = storyField(narration, fromBox ? textInput : null);

    const picker = el('input');
    picker.type = 'file';
    picker.accept = 'image/*';
    picker.hidden = true;
    const pick = el('button', 'menu_button stphone-compose-pick', '选一张照片');
    pick.type = 'button';
    const drop = el('button', 'menu_button stphone-compose-pick', '不要照片了');
    drop.type = 'button';
    drop.hidden = true;
    const thumb = el('img', 'stphone-compose-thumb');
    thumb.alt = '';
    thumb.hidden = true;
    const photoRow = el('div', 'stphone-compose-photo');
    photoRow.append(thumb, pick, drop, picker);
    const noteInput = el('input', 'text_pole');
    noteInput.type = 'text';
    noteInput.placeholder = vision ? '可选，主 AI 只读说明，不单独调用识图' : '没开识图：好友看不到照片，只知道你写的这句话';
    const noteField = field('照片里是什么', noteInput);
    noteField.hidden = true;
    const drawInput = el('input', 'text_pole');
    drawInput.type = 'text';
    drawInput.placeholder = '写下画面，比如：窗台上晒太阳的橘猫（可不写）';
    const drawField = field('或者让 AI 画一张配图', drawInput);
    drawField.hidden = !canDraw;
    const placeInput = el('input', 'text_pole');
    placeInput.type = 'text';
    placeInput.placeholder = '可不写';
    placeInput.value = location;
    const replySelect = el('select', 'text_pole');
    for (const [value, label] of MOMENT_MODES) {
        const option = el('option', '', label);
        option.value = value;
        replySelect.append(option);
    }
    replySelect.value = replyMode(reply) || 'phone';

    let file = null;
    let preview = '';
    const showPhoto = () => {
        if (preview) URL.revokeObjectURL(preview);
        preview = file ? URL.createObjectURL(file) : '';
        thumb.hidden = !file;
        if (file) thumb.src = preview;
        else thumb.removeAttribute('src');
        pick.textContent = file ? '换一张' : '选一张照片';
        drop.hidden = !file;
        noteField.hidden = !file || (vision && replySelect.value === 'phone');
        // 配了照片就不用再画了
        drawField.hidden = !canDraw || !!file;
    };
    replySelect.addEventListener('change', () => {
        noteField.hidden = !file || (vision && replySelect.value === 'phone');
    });
    pick.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
        file = picker.files?.[0] ?? null;
        showPhoto();
    });
    drop.addEventListener('click', () => {
        file = null;
        picker.value = '';
        showPhoto();
    });

    const error = el('div', 'stphone-compose-error');
    root.append(
        story.wrap,
        ...(story.swap ? [story.swap] : []),
        field('说点什么', textInput),
        group('配图', photoRow),
        noteField,
        drawField,
        field('所在位置', placeInput),
        field('发出去以后', replySelect),
        error,
    );
    root.addEventListener('input', () => { error.textContent = ''; });

    const read = () => ({
        text: textInput.value.replace(/\s*\n\s*/g, ' ').trim(),
        file,
        photoNote: noteInput.value.trim(),
        imageDesc: file ? '' : drawInput.value.trim(),
        location: placeInput.value.trim(),
        reply: replySelect.value,
        narration: story.input.value.trim(),
    });
    const answer = await ctx.callGenericPopup(root, ctx.POPUP_TYPE.CONFIRM, '', {
        okButton: '发表',
        cancelButton: '取消',
        onOpen: () => textInput.focus(),
        onClosing: (popup) => {
            if (popup.result !== ctx.POPUP_RESULT.AFFIRMATIVE) return true;
            const v = read();
            if (!v.text && !v.file && !v.imageDesc) {
                error.textContent = '写点什么，或者配一张图';
                textInput.focus();
            } else if (v.file && !vision && !v.photoNote) {
                error.textContent = '写一句照片里是什么';
                noteInput.focus();
            }
            return !error.textContent;
        },
    });
    if (preview) URL.revokeObjectURL(preview);
    if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return null;
    const result = read();
    rememberChoices({ momentReply: result.reply });
    return result;
}

/**
 * 把插件自带的快捷回复装进酒馆，并设成全局启用。
 * @returns {Promise<boolean>} 用户在覆盖确认里点了取消时返回 false
 */
export async function importQuickReplies() {
    const ctx = getContext();
    const api = globalThis.quickReplyApi;
    if (!api?.createSet || !api.createQuickReply) {
        throw new Error('没找到酒馆的「快捷回复」扩展。到扩展管理里把 Quick Reply 打开，再点一次');
    }
    const res = await fetch(new URL(`../quickreply/${QR_SET_NAME}.json`, import.meta.url), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`读不到插件自带的快捷回复文件（HTTP ${res.status}）`);
    const data = await res.json();

    const old = api.getSetByName(data.name);
    if (old) {
        const answer = await ctx.callGenericPopup(
            `已经有一组叫「${data.name}」的快捷回复了。用插件自带的版本覆盖它吗？你在里面加的按钮会丢。`,
            ctx.POPUP_TYPE.CONFIRM,
        );
        if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return false;
        // 不换掉这一组本身（酒馆里"全局启用"认的是它），只把里面的按钮清掉重装
        for (const qr of [...old.qrList]) qr.delete();
    } else {
        await api.createSet(data.name, { disableSend: false, placeBeforeInput: false, injectInput: false });
    }
    for (const qr of data.qrList) {
        api.createQuickReply(data.name, qr.label, { icon: qr.icon, showLabel: qr.showLabel, message: qr.message, title: qr.title });
    }
    // 设成全局启用。以前删过同名的一组时，酒馆的全局列表里可能还挂着那个已经不在的旧组，先摘掉
    const set = api.getSetByName(data.name);
    const globals = api.settings?.config;
    if (Array.isArray(globals?.setList) && typeof globals.removeSet === 'function' && typeof globals.hasSet === 'function') {
        for (const link of [...globals.setList]) {
            if (link.set?.name === data.name && link.set !== set) globals.removeSet(link.set);
        }
        if (!globals.hasSet(set)) api.addGlobalSet(data.name, true);
    } else if (!api.listGlobalSets().includes(data.name)) {
        api.addGlobalSet(data.name, true);
    }
    // 快捷回复总开关没开的话，按钮不会显示
    const enable = document.querySelector('#qr--isEnabled');
    if (enable instanceof HTMLInputElement && !enable.checked) enable.click();
    return true;
}

/**
 * 点聊天标题出来的小弹窗：给这个人改备注、起网名。
 * @param {object} o
 * @param {string} o.name 本名
 * @param {string} o.app 在哪个 app 里
 * @param {string} o.nick 现在的网名
 * @param {string} o.remark 现在的备注
 * @param {() => Promise<string>} [o.onPickNick] 让 AI 按人设给 TA 起一个网名
 * @returns {Promise<{nick: string, remark: string} | null>} 取消返回 null
 */
export async function askContact({ name, app = '', nick = '', remark = '', onPickNick }) {
    const ctx = getContext();
    const root = el('div', 'stphone-compose stphone-contact-card');
    root.append(el('h3', '', name));
    root.append(el('small', '', `${app || '手机'}上显示的名字：有备注显示备注，没有就显示网名，都没有才显示本名。正文里照旧是本名，不用管。`));
    const remarkInput = el('input', 'text_pole');
    remarkInput.type = 'text';
    remarkInput.maxLength = 24;
    remarkInput.value = remark;
    remarkInput.placeholder = '你给 TA 起的，只有你看得到';
    remarkInput.dataset.contact = 'remark';
    const nickInput = el('input', 'text_pole');
    nickInput.type = 'text';
    nickInput.maxLength = 24;
    nickInput.value = nick;
    nickInput.placeholder = 'TA 自己起的名字';
    nickInput.dataset.contact = 'nick';
    const nickRow = el('div', 'stphone-contact-nick');
    nickRow.append(nickInput);
    const error = el('div', 'stphone-compose-error');
    if (onPickNick) {
        const wand = el('div', 'menu_button fa-solid fa-wand-magic-sparkles');
        wand.title = '让 TA 自己起一个（AI 按人设想）';
        wand.dataset.contact = 'wand';
        wand.addEventListener('click', async () => {
            if (wand.classList.contains('disabled')) return;
            wand.classList.add('disabled');
            error.textContent = '';
            const before = nickInput.placeholder;
            nickInput.placeholder = 'TA 正在想…';
            try {
                const picked = await onPickNick();
                if (picked) nickInput.value = picked;
                else error.textContent = '没想出来，再点一次或者自己写';
            } catch (err) {
                error.textContent = `起网名失败：${String(err?.message ?? err)}`;
            } finally {
                nickInput.placeholder = before;
                wand.classList.remove('disabled');
            }
        });
        nickRow.append(wand);
    }
    root.append(field('备注', remarkInput), field('网名', nickRow), error);
    const answer = await ctx.callGenericPopup(root, ctx.POPUP_TYPE.CONFIRM, '', {
        okButton: '保存',
        cancelButton: '取消',
        onOpen: () => remarkInput.focus(),
    });
    if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return null;
    return { nick: nickInput.value.trim(), remark: remarkInput.value.trim() };
}

/** 群名是整个群看到的名字，确认后在原对话里留一条系统提示。 */
export async function askGroupName(group) {
    const ctx = getContext();
    const root = el('div', 'stphone-compose stphone-contact-card');
    const input = el('input', 'text_pole');
    input.type = 'text';
    input.dataset.contact = 'group';
    input.value = group.name;
    const error = el('div', 'stphone-compose-error');
    error.setAttribute('role', 'alert');
    const valid = () => {
        const name = groupName(input.value);
        error.textContent = !name ? '写一个 1～24 字的群名，请避开引号、括号分隔符和标签'
            : group.conflict(name) ? '已有相同成员的群用过这个名字，请换一个' : '';
        return !error.textContent;
    };
    input.addEventListener('input', () => { error.textContent = ''; });
    root.append(el('h3', '', '修改群名'), field('群聊名称', input),
        el('small', '', '群里所有人都能看到这次改名。最多 24 个字。'), error);
    const answer = await ctx.callGenericPopup(root, ctx.POPUP_TYPE.CONFIRM, '', {
        okButton: '确定', cancelButton: '取消',
        onOpen: () => { input.focus(); input.select(); },
        onClosing: popup => popup.result !== ctx.POPUP_RESULT.AFFIRMATIVE || valid(),
    });
    return answer === ctx.POPUP_RESULT.AFFIRMATIVE && valid() ? groupName(input.value) : '';
}
