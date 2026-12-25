// 「小手机·十二件套」的屏幕：微博、热搜榜、朋友圈、短信、小红书、论坛、锁屏通知、抖音、邮件、外卖、豆瓣小组、支付宝。
// 主 AI 用各自的标签贴出来（<weibo>…</weibo>），里面一行一个字段：[Key|值|值]。只能看，不能回。
// 纯函数，不依赖酒馆和 DOM，方便单测。

export const SCREEN_NAMES = {
    weibo: '微博',
    hot: '热搜榜',
    moments: '朋友圈',
    sms: '短信',
    xhs: '小红书',
    forum: '论坛',
    lock: '锁屏通知',
    douyin: '抖音',
    mail: '邮件',
    takeout: '外卖',
    douban: '豆瓣小组',
    alipay: '支付宝',
};

export const SCREEN_TAGS = Object.keys(SCREEN_NAMES);

// 每种屏幕认哪些字段。热搜榜的字段名是名次，单独处理
const KEYS = {
    weibo: ['ID', 'Time', 'Text', 'Pic', 'Data', 'Cmt'],
    hot: null,
    moments: ['ID', 'Time', 'Text', 'Pic', 'Like', 'Cmt'],
    sms: ['From', 'Time', 'In', 'Out', 'Sys'],
    xhs: ['Title', 'ID', 'Time', 'Pic', 'Text', 'Data', 'Cmt'],
    forum: ['Board', 'Title', 'OP', 'Text', 'Pic', 'Data', 'Floor'],
    lock: ['Time', 'Date', 'Note', 'More'],
    douyin: ['ID', 'Text', 'Pic', 'Music', 'Data', 'Cmt'],
    mail: ['Subject', 'From', 'To', 'Time', 'Text', 'File'],
    takeout: ['Shop', 'Status', 'Rider', 'Item', 'Note', 'Total', 'Addr'],
    douban: ['Group', 'Title', 'OP', 'Text', 'Reply'],
    alipay: ['Type', 'Amount', 'To', 'From', 'Note', 'Method', 'Time', 'Month', 'Bill', 'Shop', 'Item', 'Total'],
};

// <phone app="微博"> 里写了字段的，也按屏幕画
const APP_KINDS = [
    [/微博|weibo/i, 'weibo'],
    [/热搜/, 'hot'],
    [/朋友圈|moments/i, 'moments'],
    [/短信|信息|sms/i, 'sms'],
    [/小红书|xhs/i, 'xhs'],
    [/豆瓣|douban/i, 'douban'],
    [/论坛|贴吧|树洞|forum/i, 'forum'],
    [/锁屏|通知/, 'lock'],
    [/抖音|douyin/i, 'douyin'],
    [/邮件|邮箱|mail/i, 'mail'],
    [/外卖|美团|饿了么/, 'takeout'],
    [/支付宝|alipay/i, 'alipay'],
];

const SEP = /[|｜]/;
const openers = new Map();

function openerOf(kind) {
    let re = openers.get(kind);
    if (!re) {
        const keys = KEYS[kind] ? KEYS[kind].join('|') : '\\d{1,2}';
        re = new RegExp(`[\\[【][ \\t]*(${keys})[ \\t]*[|｜]`, 'gi');
        openers.set(kind, re);
    }
    re.lastIndex = 0;
    return re;
}

function canonKey(kind, raw) {
    if (!KEYS[kind]) return String(Number(raw));
    const lower = raw.toLowerCase();
    return KEYS[kind].find((k) => k.toLowerCase() === lower) ?? raw;
}

/** 应用名 -> 屏幕种类；不认识返回空串。 */
export function screenKindOfApp(app) {
    const name = String(app ?? '').trim();
    if (!name) return '';
    return APP_KINDS.find(([re]) => re.test(name))?.[1] ?? '';
}

/**
 * 把屏幕块的正文拆成字段。一个字段从 "[Key|" 开始，到下一个字段之前最后一个 "]" 为止，
 * 所以值里可以换行、可以有方括号；[Pic|描述] 后面可以跟生成好的图片地址：[Pic|描述](/user/images/…)。
 * @returns {{key: string, value: string, url: string, start: number, end: number}[]}
 */
export function parseFields(kind, body) {
    if (!(kind in KEYS)) return [];
    const src = String(body ?? '');
    const starts = [...src.matchAll(openerOf(kind))];
    return starts.map((m, i) => {
        const from = m.index + m[0].length;
        const limit = i + 1 < starts.length ? starts[i + 1].index : src.length;
        const seg = src.slice(from, limit);
        const close = seg.match(/^([\s\S]*)[\]】](?:\(\s*([^()\s]*)\s*\))?/);
        let url = '';
        if (close?.[2]) {
            try {
                url = decodeURI(close[2]);
            } catch {
                url = close[2];
            }
        }
        return {
            key: canonKey(kind, m[1]),
            value: (close ? close[1] : seg).trim(),
            url,
            start: m.index,
            end: close ? from + close[0].length : from + seg.replace(/\s+$/, '').length,
        };
    });
}

/** 这段正文里有没有这种屏幕的字段（标签名很普通，比如 <mail>、<lock>，里面不是字段就不当屏幕）。 */
export function hasScreenFields(kind, body) {
    return parseFields(kind, body).length > 0;
}

function splitFirst(value) {
    const s = String(value ?? '');
    const at = s.search(SEP);
    return at < 0 ? [s.trim(), ''] : [s.slice(0, at).trim(), s.slice(at + 1).trim()];
}

/** 最多拆成 n 段，多出来的分隔符留在最后一段里。 */
function splitN(value, n) {
    const parts = String(value ?? '').split(SEP);
    const head = parts.slice(0, n - 1);
    const tail = parts.slice(n - 1).join('｜');
    return [...head, tail].slice(0, Math.max(1, Math.min(n, parts.length))).map((s) => s.trim());
}

function counts(value, n) {
    const parts = String(value ?? '').split(SEP).map((s) => s.trim());
    return Array.from({ length: n }, (_, i) => parts[i] ?? '');
}

function names(value) {
    return String(value ?? '').split(/[，,、]/).map((s) => s.trim()).filter(Boolean);
}

function money(value) {
    let a = String(value ?? '').trim();
    if (!a) return { sign: '', amount: '' };
    let sign = '';
    if (/^[+\-－＋]/.test(a)) {
        sign = /^[+＋]/.test(a) ? '+' : '-';
        a = a.slice(1).trim();
    }
    return { sign, amount: a.replace(/^[¥￥]\s*/, '') };
}

/** "1,280.50" -> 1280.5；不是数字（"1.2万"、空着）返回 null。 */
function amountOf(value) {
    const s = String(value ?? '').replace(/[,，\s]/g, '');
    return /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : null;
}

function yuan(value) {
    const s = String(value ?? '').trim();
    return !s || /^[¥￥]/.test(s) ? s.replace(/^￥/, '¥') : `¥${s}`;
}

const READERS = {
    weibo(fields) {
        const d = { id: '', vip: false, time: '', text: '', pics: [], data: ['', '', ''], comments: [] };
        for (const f of fields) {
            if (f.key === 'ID') {
                const [id, mark] = splitFirst(f.value);
                d.id = id;
                d.vip = /^v$/i.test(mark);
            } else if (f.key === 'Time') d.time = f.value;
            else if (f.key === 'Text') d.text = d.text ? `${d.text}\n${f.value}` : f.value;
            else if (f.key === 'Pic') d.pics.push({ desc: f.value, url: f.url });
            else if (f.key === 'Data') d.data = counts(f.value, 3);
            else if (f.key === 'Cmt') {
                const [name, text] = splitFirst(f.value);
                d.comments.push({ name, text });
            }
        }
        return d;
    },
    hot(fields) {
        return {
            rows: fields.map((f) => {
                const [topic, tag] = splitFirst(f.value);
                return { no: Number(f.key), topic: topic.replace(/^#|#$/g, ''), tag };
            }),
        };
    },
    moments(fields) {
        const d = { id: '', time: '', text: '', pics: [], likes: [], comments: [] };
        for (const f of fields) {
            if (f.key === 'ID') d.id = splitFirst(f.value)[0];
            else if (f.key === 'Time') d.time = f.value;
            else if (f.key === 'Text') d.text = d.text ? `${d.text}\n${f.value}` : f.value;
            else if (f.key === 'Pic') d.pics.push({ desc: f.value, url: f.url });
            else if (f.key === 'Like') d.likes.push(...names(f.value));
            else if (f.key === 'Cmt') {
                const [who, text] = splitFirst(f.value);
                const m = who.match(/^(.+?)\s*回复\s*(.+)$/);
                d.comments.push(m ? { name: m[1].trim(), to: m[2].trim(), text } : { name: who, to: '', text });
            }
        }
        return d;
    },
    sms(fields) {
        const d = { from: '', isNumber: false, items: [], delivered: false };
        for (const f of fields) {
            if (f.key === 'From') d.from = f.value;
            else if (f.key === 'Time' || f.key === 'Sys') d.items.push({ type: 'time', text: f.value });
            else if (f.key === 'In') d.items.push({ type: 'in', text: f.value });
            else if (f.key === 'Out') d.items.push({ type: 'out', text: f.value });
        }
        d.isNumber = /^[\d\s+\-()]+$/.test(d.from);
        d.delivered = d.items.findLast((it) => it.type !== 'time')?.type === 'out';
        return d;
    },
    xhs(fields) {
        const d = { title: '', id: '', time: '', pics: [], text: '', data: ['', '', ''], comments: [] };
        for (const f of fields) {
            if (f.key === 'Title') d.title = f.value;
            else if (f.key === 'ID') d.id = splitFirst(f.value)[0];
            else if (f.key === 'Time') d.time = f.value;
            else if (f.key === 'Pic') d.pics.push({ desc: f.value, url: f.url });
            else if (f.key === 'Text') d.text = d.text ? `${d.text}\n${f.value}` : f.value;
            else if (f.key === 'Data') d.data = counts(f.value, 3);
            else if (f.key === 'Cmt') {
                const [name, text] = splitFirst(f.value);
                d.comments.push({ name, text });
            }
        }
        for (const c of d.comments) c.author = !!d.id && c.name === d.id;
        return d;
    },
    forum(fields) {
        const d = { board: '', title: '', op: '', opTime: '', text: '', pics: [], data: ['', ''], floors: [] };
        for (const f of fields) {
            if (f.key === 'Board') d.board = f.value;
            else if (f.key === 'Title') d.title = f.value;
            else if (f.key === 'OP') [d.op, d.opTime] = splitFirst(f.value);
            else if (f.key === 'Text') d.text = d.text ? `${d.text}\n${f.value}` : f.value;
            else if (f.key === 'Pic') d.pics.push({ desc: f.value, url: f.url });
            else if (f.key === 'Data') d.data = counts(f.value, 2);
            else if (f.key === 'Floor') {
                const [name, raw] = splitFirst(f.value);
                const m = raw.match(/^\s*(回复\s*\d+\s*楼)\s*[:：]?\s*([\s\S]*)$/);
                d.floors.push({ no: d.floors.length + 2, name: name || '匿名用户', quote: m ? m[1].replace(/\s+/g, '') : '', text: m ? m[2] : raw });
            }
        }
        for (const fl of d.floors) fl.isOp = !!d.op && fl.name === d.op;
        return d;
    },
    lock(fields) {
        const d = { time: '', date: '', notes: [], more: '' };
        for (const f of fields) {
            if (f.key === 'Time') d.time = f.value;
            else if (f.key === 'Date') d.date = f.value;
            else if (f.key === 'More') d.more = f.value;
            else if (f.key === 'Note') {
                const p = f.value.split(SEP).map((s) => s.trim());
                if (p.length <= 2) d.notes.push({ app: p[0] ?? '', title: '', body: p[1] ?? '', when: '' });
                else if (p.length === 3) d.notes.push({ app: p[0], title: p[1], body: p[2], when: '' });
                else d.notes.push({ app: p[0], title: p[1], body: p.slice(2, -1).join('｜'), when: p.at(-1) });
            }
        }
        return d;
    },
    douyin(fields) {
        const d = { id: '', text: '', pics: [], music: '', data: ['', '', '', ''], comments: [] };
        for (const f of fields) {
            if (f.key === 'ID') d.id = splitFirst(f.value)[0];
            else if (f.key === 'Text') d.text = d.text ? `${d.text}\n${f.value}` : f.value;
            else if (f.key === 'Pic') d.pics.push({ desc: f.value, url: f.url });
            else if (f.key === 'Music') d.music = f.value;
            else if (f.key === 'Data') d.data = counts(f.value, 4);
            else if (f.key === 'Cmt') {
                const [name = '', text = '', likes = ''] = splitN(f.value, 3);
                d.comments.push({ name, text, likes });
            }
        }
        for (const c of d.comments) c.author = !!d.id && c.name === d.id;
        return d;
    },
    mail(fields) {
        const d = { subject: '', from: '', to: '', time: '', text: '', files: [] };
        for (const f of fields) {
            if (f.key === 'Subject') d.subject = f.value;
            else if (f.key === 'From') d.from = f.value;
            else if (f.key === 'To') d.to = f.value;
            else if (f.key === 'Time') d.time = f.value;
            else if (f.key === 'Text') d.text = d.text ? `${d.text}\n${f.value}` : f.value;
            else if (f.key === 'File') d.files.push({ name: f.value, ext: (f.value.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'file').toUpperCase() });
        }
        return d;
    },
    takeout(fields) {
        const d = { shop: '', status: '', sub: '', rider: '', items: [], note: '', total: '', addr: '' };
        for (const f of fields) {
            if (f.key === 'Shop') d.shop = f.value;
            else if (f.key === 'Status') {
                const parts = f.value.split(/[，,]/);
                d.status = parts[0].trim();
                d.sub = parts.slice(1).join('，').trim();
            } else if (f.key === 'Rider') d.rider = f.value;
            else if (f.key === 'Item') {
                const [name = '', qty = '', price = ''] = splitN(f.value, 3);
                d.items.push({ name, qty: qty.replace(/^[x×]\s*/i, ''), price: yuan(price) });
            } else if (f.key === 'Note') d.note = f.value;
            else if (f.key === 'Total') d.total = yuan(f.value);
            else if (f.key === 'Addr') d.addr = f.value;
        }
        return d;
    },
    douban(fields) {
        const d = { group: '', title: '', op: '', opTime: '', text: '', replies: [] };
        for (const f of fields) {
            if (f.key === 'Group') d.group = f.value;
            else if (f.key === 'Title') d.title = f.value;
            else if (f.key === 'OP') [d.op, d.opTime] = splitFirst(f.value);
            else if (f.key === 'Text') d.text = d.text ? `${d.text}\n${f.value}` : f.value;
            else if (f.key === 'Reply') {
                const [name = '', text = '', quote = ''] = splitN(f.value, 3);
                d.replies.push({ name: name || '匿名用户', text, quote });
            }
        }
        for (const r of d.replies) r.isOp = !!d.op && r.name === d.op;
        return d;
    },
    alipay(fields) {
        const d = { mode: 'single', type: '', income: false, amount: '', to: '', from: '', note: '', method: '', time: '', month: '', bills: [], spent: '', earned: '', shop: '', items: [], count: 0, total: '' };
        for (const f of fields) {
            if (f.key === 'Bill') {
                const [name = '', amount = '', time = ''] = splitN(f.value, 3);
                const m = money(amount);
                d.bills.push({ name, amount: `${m.sign}${m.amount}`, positive: m.sign === '+', time });
            } else if (f.key === 'Item') {
                // [Item|商品|数量|单价]；只写两格的是 商品|单价
                const parts = splitN(f.value, 3);
                const [name = '', qty = '1', price = ''] = parts.length === 2 ? [parts[0], '1', parts[1]] : parts;
                d.items.push({ name, qty: qty.replace(/^[x×*]\s*/i, '') || '1', price: money(price).amount });
            } else if (f.key === 'Amount' || f.key === 'Total') d[f.key.toLowerCase()] = money(f.value).amount;
            else d[f.key.toLowerCase()] = f.value;
        }
        if (d.bills.length) {
            d.mode = 'bill';
            // 这几笔一共花了多少、进了多少；有一笔金额不是数字就不算
            const sums = { spent: 0, earned: 0 };
            const ok = d.bills.every((b) => {
                const n = amountOf(b.amount.replace(/^[+-]/, ''));
                if (n !== null) sums[b.positive ? 'earned' : 'spent'] += n;
                return n !== null;
            });
            if (ok) {
                d.spent = sums.spent.toFixed(2);
                d.earned = sums.earned.toFixed(2);
            }
        } else if (d.items.length) {
            // 购物清单：一共几件；没写合计就按 单价 × 数量 加出来
            d.mode = 'list';
            const rows = d.items.map((it) => [amountOf(it.qty), amountOf(it.price)]);
            d.count = rows.reduce((n, [qty]) => n + (qty ?? 1), 0);
            if (!d.total && rows.every(([qty, price]) => qty !== null && price !== null)) {
                d.total = rows.reduce((n, [qty, price]) => n + qty * price, 0).toFixed(2);
            }
            d.type ||= '交易成功';
        } else {
            d.type ||= '转账成功';
            d.income = /收款|到账|收到/.test(d.type);
        }
        return d;
    },
};

/**
 * 把屏幕块读成画界面要用的数据。
 * @returns {object | null} 不认识这种屏幕、或者里面一个字段都没有时返回 null
 */
export function parseScreen(kind, body) {
    const fields = parseFields(kind, body);
    if (!fields.length || !READERS[kind]) return null;
    return READERS[kind](fields);
}

const PIC_OWNER = { weibo: 'ID', moments: 'ID', xhs: 'ID', douyin: 'ID', forum: 'OP' };

/**
 * 屏幕里所有的配图，还有是谁发的（生图时带上这个人的长相）。
 * @returns {{desc: string, url: string, sender: string}[]}
 */
export function screenImages(kind, body) {
    const fields = parseFields(kind, body);
    const owner = fields.find((f) => f.key === PIC_OWNER[kind]);
    const sender = owner ? splitFirst(owner.value)[0] : '';
    const pics = fields.filter((f) => f.key === 'Pic' && f.value).map((f) => ({ desc: f.value, url: f.url, sender }));
    // 抖音只有一个视频画面
    return kind === 'douyin' ? pics.slice(0, 1) : pics;
}

/**
 * 图片生成好之后，把地址接到那条 [Pic|描述] 后面，返回新的块正文；找不到返回 null。
 * @param {(url: string) => boolean} isDone 这个地址是不是已经生成好的本地图（是就不动它）
 */
export function setPicUrl(kind, body, desc, url, isDone = () => false) {
    const src = String(body ?? '');
    const hit = parseFields(kind, src).find((f) => f.key === 'Pic' && f.value === desc && !isDone(f.url));
    if (!hit) return null;
    const clean = String(desc).replace(/[\r\n]+/g, ' ').trim();
    const link = `(${encodeURI(url).replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
    return `${src.slice(0, hit.start)}[Pic|${clean}]${link}${src.slice(hit.end)}`;
}

/** 给模型看的文本里不带图片地址。 */
export function stripPicUrls(text) {
    return String(text ?? '').replace(/([[【][ \t]*Pic[ \t]*[|｜][^\]】\n]*[\]】])\([^()\s]*\)/gi, '$1');
}
