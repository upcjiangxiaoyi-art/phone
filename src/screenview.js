// 把「小手机·十二件套」的屏幕数据画成 DOM。只管长相；图片和头像的节点由 render.js 给。

function h(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

function box(className, ...children) {
    const node = h('div', className);
    node.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
    return node;
}

const SVG = (body, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICONS = {
    repost: SVG('<path d="M17 3l4 4-4 4"/><path d="M3 11V9a2 2 0 0 1 2-2h16"/><path d="M7 21l-4-4 4-4"/><path d="M21 13v2a2 2 0 0 1-2 2H3"/>'),
    comment: SVG('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.6A8 8 0 1 1 21 12z"/>'),
    thumb: SVG('<path d="M7 10v11H4V10h3z"/><path d="M7 10l4-7a2 2 0 0 1 3 2l-1 4h6a2 2 0 0 1 2 2.3l-1.4 7A2 2 0 0 1 17.6 21H7"/>'),
    heart: SVG('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'),
    star: SVG('<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>'),
    heartFill: SVG('<path d="M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 6-8 11-8 11z"/>'),
    bubbleFill: SVG('<path d="M12 3c5 0 9 3.4 9 7.6S17 18.2 12 18.2c-.9 0-1.8-.1-2.6-.3L5 20.5l1-3.7C4.2 15.4 3 13.1 3 10.6 3 6.4 7 3 12 3z"/>'),
    starFill: SVG('<path d="M12 2.8l2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.3l-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z"/>'),
    shareFill: SVG('<path d="M14 4l8 7.5-8 7.5v-4.5c-5 0-8.5 1.6-11 5 1-5 4-9.8 11-10.8z"/>'),
    person: SVG('<circle cx="12" cy="9.2" r="4.4"/><path d="M3.2 22c.6-5.2 4.3-8 8.8-8s8.2 2.8 8.8 8z"/>'),
};

function icon(name, label, className = '') {
    const node = h('span', className);
    node.innerHTML = ICONS[name];
    if (label !== undefined) node.append(h('span', '', label));
    return node;
}

const PALETTE = ['#7d8fd9', '#e98aa8', '#8a74c9', '#5fb3a6', '#e0a35a', '#6c9bd2', '#c47ab8', '#7fae6a', '#d97b6c', '#5d6fa8'];

function colorOf(name) {
    let n = 0;
    for (const ch of String(name)) n = (n * 31 + ch.codePointAt(0)) >>> 0;
    return PALETTE[n % PALETTE.length];
}

/** 首字加底色的小方块：应用图标、账单图标这种不是人的东西用。 */
function chip(className, name, color) {
    const node = h('div', className, [...String(name).replace(/^[@\s]+/, '')][0] ?? '?');
    node.style.background = color || colorOf(name || '?');
    return node;
}

const AT = '@[^\\s：:，,。！!？?@]{1,20}';
const TOPIC_PAIR_RE = new RegExp(`#[^#\\n]{1,40}#|${AT}`, 'g');
const TOPIC_OPEN_RE = new RegExp(`#[^#\\s，,。]{1,20}#?|${AT}`, 'g');

/**
 * 正文：#话题# 和 @某人 标成链接色，换行照原样留着。
 * @param {'pair' | 'open'} topics 微博是 #话题#，小红书和抖音是 #话题
 */
function rich(className, text, topics = 'pair') {
    const node = h('div', className);
    const src = String(text ?? '');
    let last = 0;
    for (const m of src.matchAll(topics === 'open' ? TOPIC_OPEN_RE : TOPIC_PAIR_RE)) {
        if (m.index > last) node.append(src.slice(last, m.index));
        node.append(h('span', 'sx-tp', topics === 'open' ? m[0].replace(/(.)#$/, '$1') : m[0]));
        last = m.index + m[0].length;
    }
    if (last < src.length) node.append(src.slice(last));
    return node;
}

function grid(pics, photo, className = 'sx-pics') {
    if (!pics.length) return null;
    const mod = pics.length === 1 ? ' sx-pics--one' : (pics.length === 2 || pics.length === 4 ? ' sx-pics--two' : '');
    return box(`${className}${mod}`, ...pics.map(photo));
}

function tag(className, text) {
    return h('b', className, text);
}

const LOCK_APPS = { 微信: '#07c160', 微博: '#ff8200', 短信: '#34c759', 信息: '#34c759', 电话: '#34c759', 小红书: '#ff2442', 日历: '#ff3b30', 邮件: '#0a84ff', 备忘录: '#ffcc00', 新闻: '#e63946', 银行: '#1d4ed8', 外卖: '#ffb000', 支付宝: '#1677ff', 抖音: '#161823', QQ: '#12b7f5' };
const HOT_TAGS = { 爆: '#b30000', 沸: '#f86400', 热: '#ff9406', 新: '#ff3852', 荐: '#4e8df0', 暖: '#ffab0a' };
const FILE_COLORS = { PDF: '#e5484d', DOC: '#2b6cb0', DOCX: '#2b6cb0', XLS: '#2f855a', XLSX: '#2f855a', PPT: '#dd6b20', PPTX: '#dd6b20', JPG: '#805ad5', PNG: '#805ad5', ZIP: '#718096', MP3: '#d53f8c', WAV: '#d53f8c' };
const DISH = ['linear-gradient(135deg,#f6a35a,#e5532d)', 'linear-gradient(135deg,#9bd17b,#4c9a2a)', 'linear-gradient(135deg,#9ad0f5,#3f8fd2)', 'linear-gradient(135deg,#f5c96b,#e09a1a)'];

const VIEWS = {
    weibo(d, { photo, avatar }) {
        const app = box('sx-app', h('i'), '微博');
        const face = box('sx-face', avatar(d.id), d.vip ? h('span', 'sx-v', 'V') : null);
        const head = box('sx-hd', face, box('', h('div', `sx-nm${d.vip ? ' sx-vip' : ''}`, d.id), h('div', 'sx-tm', d.time)));
        const act = box('sx-act', icon('repost', d.data[0] || '转发'), icon('comment', d.data[1] || '评论'), icon('thumb', d.data[2] || '赞'));
        const out = [app, head, d.text ? rich('sx-tx', d.text) : null, grid(d.pics, photo), act];
        if (d.comments.length) {
            out.push(box('sx-cmts', h('div', 'sx-ch', '热门评论'), ...d.comments.map((c) => box('sx-c', avatar(c.name), box('sx-cb', h('div', 'sx-cn', c.name), rich('sx-cc', c.text))))));
        }
        return out;
    },

    hot(d) {
        const title = h('div', 'sx-tt');
        title.append('热搜', h('b', '', '榜'));
        const head = box('sx-hd', title, box('sx-rt', h('i'), '实时'));
        const rows = d.rows.map((r) => {
            const rank = r.no >= 1 && r.no <= 3 ? ` sx-n${r.no}` : ' sx-nx';
            const row = box('sx-row', h('div', `sx-no${rank}`, String(r.no)), h('div', 'sx-kw', r.topic));
            if (r.tag) {
                const mark = h('span', 'sx-tag', r.tag);
                mark.style.background = HOT_TAGS[r.tag] || '#ff9406';
                row.append(mark);
            }
            return row;
        });
        return [head, ...rows];
    },

    moments(d, { photo, avatar }) {
        const main = box('sx-main', h('div', 'sx-nm', d.id), d.text ? rich('sx-tx', d.text) : null, grid(d.pics, photo));
        main.append(box('sx-ft', h('span', 'sx-tm', d.time), h('span', 'sx-dots', '··')));
        if (d.likes.length || d.comments.length) {
            const social = h('div', 'sx-box');
            if (d.likes.length) social.append(h('div', 'sx-lk', `♡ ${d.likes.join('，')}`));
            if (d.comments.length) {
                social.append(box('sx-cm', ...d.comments.map((c) => {
                    const row = h('div');
                    row.append(avatar(c.name), h('b', '', c.name));
                    if (c.to) row.append(' 回复 ', h('b', '', c.to));
                    row.append(`：${c.text}`);
                    return row;
                })));
            }
            main.append(social);
        }
        return [h('div', 'sx-bar', '朋友圈'), box('sx-post', avatar(d.id), main)];
    },

    // 照着 iPhone 的「信息」：头像和名字在顶上，对话里不挂头像；号码发来的是灰色小人
    sms(d, { avatar }) {
        const face = d.isNumber || !d.from ? icon('person', undefined, 'sx-num') : avatar(d.from);
        const who = h('div', 'sx-who', d.from || '未知号码');
        who.append(h('i', '', '›'));
        const bar = box('sx-bar', h('span', 'sx-back'), face, who);
        const body = box('sx-body', h('div', 'sx-kind', '短信/彩信'));
        for (const it of d.items) {
            if (it.type === 'time') body.append(h('div', 'sx-tm', it.text));
            else body.append(box(`sx-row sx-${it.type}`, rich('sx-bb', it.text)));
        }
        return [bar, body];
    },

    xhs(d, { photo, avatar }) {
        const out = [box('sx-hd', box('sx-au', avatar(d.id || '?'), h('span', 'sx-nm', d.id)), h('span', 'sx-fo', '关注'))];
        if (d.pics.length) {
            const strip = box('sx-strip', ...d.pics.map(photo));
            const cover = box('sx-cover', strip);
            if (d.pics.length > 1) {
                const count = h('span', 'sx-count', `1/${d.pics.length}`);
                strip.addEventListener('scroll', () => {
                    const at = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth)) + 1;
                    const text = `${Math.min(d.pics.length, Math.max(1, at))}/${d.pics.length}`;
                    // 滑的时候每一帧都会进来；页码没变就不写，写一次浏览器就要重新排一次版
                    if (count.textContent !== text) count.textContent = text;
                }, { passive: true });
                cover.append(count);
            }
            out.push(cover);
        }
        if (d.title) out.push(h('div', 'sx-tt', d.title));
        if (d.text) out.push(rich('sx-tx', d.text, 'open'));
        if (d.time) out.push(h('div', 'sx-tm', d.time));
        out.push(box('sx-act', icon('heart', d.data[0] || '赞'), icon('star', d.data[1] || '收藏'), icon('comment', d.data[2] || '评论')));
        if (d.comments.length) {
            out.push(box('sx-cmts', h('div', 'sx-ch', `共 ${d.comments.length} 条评论`), ...d.comments.map((c) => {
                const name = h('div', 'sx-cn', c.name);
                if (c.author) name.append(tag('', '作者'));
                return box('sx-c', avatar(c.name), box('sx-cb', name, rich('sx-cc', c.text)));
            })));
        }
        return out;
    },

    forum(d, { photo, avatar }) {
        const meta = (name, time, floor, isOp) => {
            const who = h('div', 'sx-nm', name);
            if (isOp) who.append(tag('sx-lz', '楼主'));
            return box('sx-meta', avatar(name), box('', who, time ? h('div', 'sx-tm', time) : null), h('span', 'sx-fl', floor));
        };
        const stats = [d.data[0] ? `浏览 ${d.data[0]}` : '', d.data[1] ? `回复 ${d.data[1]}` : ''].filter(Boolean).join('　');
        const op = box('sx-op', d.title ? h('div', 'sx-tt', d.title) : null, meta(d.op || '匿名用户', d.opTime, '1楼', !!d.op), d.text ? rich('sx-tx', d.text) : null, ...d.pics.map(photo));
        const out = [box('sx-bd', h('b', '', d.board || '论坛'), h('span', '', stats)), op];
        for (const fl of d.floors) {
            const text = rich('sx-tx', fl.text);
            if (fl.quote) text.prepend(h('span', 'sx-q', fl.quote));
            out.push(box('sx-r', meta(fl.name, '', `${fl.no}楼`, fl.isOp), text));
        }
        if (d.floors.length) out.push(h('div', 'sx-end', '只看楼主 · 倒序 · 跳页'));
        return out;
    },

    lock(d) {
        const out = [h('div', 'sx-lk', '🔒'), h('div', 'sx-dt', d.date), h('div', 'sx-clk', d.time)];
        for (const n of d.notes) {
            const top = box('sx-top', h('span', '', n.app), h('span', '', n.when));
            out.push(box('sx-n', chip('sx-ic', n.app || '?', LOCK_APPS[n.app]), box('sx-mn', top, n.title ? h('div', 'sx-ti', n.title) : null, rich('sx-co', n.body))));
        }
        if (d.more) out.push(h('div', 'sx-more', d.more));
        return out;
    },

    douyin(d, { photo, avatar }) {
        const side = box('sx-side', box('sx-face', avatar(d.id || '?')), icon('heartFill', d.data[0] || '赞', 'sx-i sx-like'), icon('bubbleFill', d.data[1] || '评论', 'sx-i'), icon('starFill', d.data[2] || '收藏', 'sx-i'), icon('shareFill', d.data[3] || '分享', 'sx-i'));
        const cap = box('sx-cap', h('div', 'sx-nm', `@${d.id}`), d.text ? rich('sx-tx', d.text, 'open') : null, d.music ? h('div', 'sx-mu', `♪ ${d.music}`) : null);
        const vid = box('sx-vid', d.pics.length ? photo(d.pics[0]) : h('div', 'sx-play'), side, cap);
        const out = [vid];
        if (d.comments.length) {
            out.push(box('sx-cm', h('div', 'sx-ch', d.data[1] ? `${d.data[1]} 条评论` : `${d.comments.length} 条评论`), ...d.comments.map((c) => {
                const name = h('div', 'sx-cn', c.name);
                if (c.author) name.append(tag('', '作者'));
                return box('sx-c', avatar(c.name || '?'), box('sx-cb', name, rich('sx-cc', c.text)), icon('heart', c.likes, 'sx-cl'));
            })));
        }
        return out;
    },

    mail(d, { avatar }) {
        const out = [
            box('sx-tb', h('b', '', '收件箱'), h('span', '', d.time)),
            h('div', 'sx-sj', d.subject || '（无主题）'),
            box('sx-hd', avatar(d.from || '?'), box('', h('div', 'sx-fr', d.from), d.to ? h('div', 'sx-to', `发送给 ${d.to}`) : null)),
        ];
        if (d.text) out.push(box('sx-bd', ...d.text.split(/\n+/).map((p) => rich('sx-p', p))));
        if (d.files.length) {
            out.push(box('sx-files', ...d.files.map((f) => {
                const badge = h('i', '', f.ext.slice(0, 4));
                badge.style.background = FILE_COLORS[f.ext] || '#718096';
                return box('sx-f', badge, h('span', '', f.name));
            })));
        }
        out.push(box('sx-act', h('div', '', '回复'), h('div', '', '全部回复'), h('div', '', '转发')));
        return out;
    },

    takeout(d) {
        const top = box('sx-top', h('div', 'sx-st', d.status || '订单已提交'), d.sub ? h('div', 'sx-sub', d.sub) : null);
        if (d.rider) top.append(box('sx-rider', h('i', '', '🛵'), h('span', '', d.rider), h('b', '', '联系骑手')));
        const shop = h('div', 'sx-shop', d.shop);
        shop.append(h('span', '', '›'));
        const card = box('sx-card', shop);
        d.items.forEach((it, i) => {
            const pic = h('div', 'sx-ph');
            pic.style.background = DISH[i % DISH.length];
            card.append(box('sx-it', pic, box('sx-name', it.name, it.qty ? h('div', 'sx-q', `x${it.qty}`) : null), h('div', 'sx-p', it.price)));
        });
        if (d.note) {
            const note = rich('sx-note', d.note);
            note.prepend(h('b', '', '备注'));
            card.append(note);
        }
        if (d.total) card.append(box('sx-tot', '实付', h('b', '', d.total)));
        if (d.addr) card.append(h('div', 'sx-addr', `送至：${d.addr}`));
        return [top, card];
    },

    douban(d, { avatar }) {
        const out = [box('sx-gp', h('i', '', '组'), h('b', '', d.group || '小组'), h('span', '', '已加入'))];
        if (d.title) out.push(h('div', 'sx-tt', d.title));
        out.push(box('sx-meta', avatar(d.op || '?'), box('', h('div', 'sx-nm', d.op || '匿名用户'), h('div', 'sx-tm', d.opTime))));
        if (d.text) out.push(rich('sx-tx', d.text));
        if (d.replies.length) {
            out.push(h('div', 'sx-rh', `回应 ${d.replies.length}`));
            for (const r of d.replies) {
                const name = h('div', 'sx-rn', r.name);
                if (r.isOp) name.append(tag('', '楼主'));
                out.push(box('sx-r', avatar(r.name), box('sx-rb', name, r.quote ? rich('sx-qt', r.quote) : null, rich('sx-rc', r.text), box('sx-rf', h('span', '', '赞'), h('span', '', '回应')))));
            }
        }
        return out;
    },

    alipay(d, { avatar }) {
        const bar = (title, side = '') => box('sx-bar', h('span', 'sx-back'), h('b', '', title), h('span', '', side));
        const table = (rows) => {
            const filled = rows.filter(([, v]) => v);
            if (!filled.length) return null;
            return box('sx-rows', ...filled.map(([k, v]) => {
                const value = h('span', '', v);
                if (k === '收款方' || k === '付款方') {
                    const face = avatar(v, true);
                    if (face) value.prepend(face);
                }
                return box('sx-row', h('span', '', k), value);
            }));
        };
        if (d.mode === 'bill') {
            const month = h('b', '', d.month || '本月');
            month.append(h('i', '', '▾'));
            const sum = d.spent ? `支出 ¥${d.spent}　收入 ¥${d.earned}` : `共 ${d.bills.length} 笔`;
            const out = [bar('账单', d.time), box('sx-bh', month, h('span', '', sum))];
            for (const b of d.bills) {
                out.push(box('sx-b', avatar(b.name, true) || chip('sx-bi', b.name || '?'), box('sx-bn', h('div', '', b.name), h('small', '', b.time)), h('div', `sx-ba${b.positive ? ' sx-pos' : ''}`, b.amount)));
            }
            return out;
        }
        // 购物清单：一笔付款里买了哪几样
        if (d.mode === 'list') {
            const shop = d.shop || '购物清单';
            const head = box('sx-od', chip('sx-oi', shop, '#1677ff'), h('div', 'sx-on', shop), d.total ? h('div', 'sx-am', `-${d.total}`) : null, h('div', 'sx-os', d.type));
            const goods = box('sx-goods', box('sx-gh', h('b', '', '商品清单'), h('span', '', `共 ${d.count} 件`)), ...d.items.map((it) => box('sx-g',
                chip('sx-gi', it.name || '?'),
                h('div', 'sx-gn', it.name),
                box('sx-gp', it.price ? h('div', '', `¥${it.price}`) : null, h('small', '', `×${it.qty}`)),
            )));
            if (d.total) goods.append(box('sx-gt', h('span', '', '合计'), h('b', '', `¥${d.total}`)));
            return [bar('账单详情'), head, goods, table([['付款方式', d.method], ['收款方', d.to], ['付款方', d.from], ['创建时间', d.time], ['备注', d.note]])];
        }
        return [
            bar('支付宝', d.time),
            box('sx-ok', h('i', d.income ? 'sx-in' : '', '✓'), h('div', 'sx-ty', d.type), h('div', 'sx-am', `¥${d.amount}`)),
            table([['收款方', d.to], ['付款方', d.from], ['转账备注', d.note], ['付款方式', d.method], ['时间', d.time]]),
            h('div', 'sx-btn', '完成'),
        ];
    },
};

/**
 * @param {string} kind 屏幕种类
 * @param {object} data parseScreen 的结果
 * @param {{photo: (pic: {desc: string, url: string}) => Node, avatar: (name: string, imageOnly?: boolean) => Node | null}} parts
 * @returns {Node[]}
 */
export function renderScreen(kind, data, parts) {
    const view = VIEWS[kind];
    if (!view || !data) return [h('div', 'stphone-note', '这块屏幕读不出来')];
    return view(data, parts).filter(Boolean);
}
