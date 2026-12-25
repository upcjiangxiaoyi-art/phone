// 朋友圈这类"动态流"的解析与写回。纯函数，不依赖酒馆和 DOM。
//
// 写在 <phone app="朋友圈" owner="user"> 里：
//   [21:30] 陆羽：新纹身，疼但值得。      ← 带时间的行是一条动态
//   [图片：手腕内侧的单色鸢尾花纹身特写]   ← 它下面的都算这条动态的：配图、位置
//   [定位：旧城]
//   赞：斯长留、陈呈
//   斯长留：好看                          ← 不带时间的 名字：内容 是评论
//   陈呈 回复 斯长留：你就会说好看

import { ME, findImages, findPhoneBlocks, formatImage, parseCard, parseImage, parseLine, parseSeen, sanitizeText, stripWrappers } from './parser.js';

const LIKES_RE = /^[[【]?\s*(?:点赞的人|点赞|赞|♡|♥|❤️?|👍)\s*[:：]\s*(.*?)\s*[\]】]?$/;
// 模型爱在评论前面加的记号
const COMMENT_MARK_RE = /^(?:评论|留言|└|↳|>|[-—·•])\s*/;
const REPLY_RE = /^(.{1,20}?)\s*回复\s*@?\s*(.{1,20})$/;

function splitNames(text) {
    const seen = new Set();
    return String(text ?? '')
        .split(/[、,，;；]/)
        .map((name) => name.trim().replace(/^@/, ''))
        .filter((name) => name && !seen.has(name) && seen.add(name));
}

/** "评论 陈呈 回复 斯长留" -> { sender: '陈呈', to: '斯长留', marked: true } */
function splitCommenter(raw) {
    let sender = String(raw ?? '').trim();
    const marked = COMMENT_MARK_RE.test(sender);
    if (marked) sender = sender.replace(COMMENT_MARK_RE, '').trim();
    const m = sender.match(REPLY_RE);
    return m ? { sender: m[1].trim(), to: m[2].trim(), marked } : { sender, to: '', marked };
}

/** 把一段话里的图片记号拿出来，剩下的是文字。 */
function pullImages(text) {
    const images = findImages(text);
    if (!images.length) return { text: String(text ?? '').trim(), images: [] };
    let rest = '';
    let last = 0;
    for (const t of images) {
        rest += text.slice(last, t.start);
        last = t.end;
    }
    rest += text.slice(last);
    return { text: rest.replace(/\s{2,}/g, ' ').trim(), images: images.map(({ desc, url }) => ({ desc, url })) };
}

/**
 * @returns {{posts: {
 *   index: number, time: string, sender: string, text: string,
 *   images: {desc: string, url: string}[], imageRows: number[], location: string,
 *   likes: string[], comments: {sender: string, to: string, text: string, row: number}[],
 *   row: number, headEnd: number, likeRows: number[], end: number
 * }[]}}
 *   row / headEnd / end 是在 body.split('\n') 里的行号：动态那一行、正文和配图的最后一行、整条动态的最后一行
 *   imageRows 和 images 一一对应：每张配图写在第几行
 */
export function parseFeed(body) {
    const rows = String(body ?? '').split('\n');
    const posts = [];
    let post = null;
    const social = () => post.likeRows.length > 0 || post.comments.length > 0;
    // 整段都没写时间的话，靠空行分动态：空行后面的 名字：内容 是新的一条
    const timed = rows.some((row) => parseLine(row)?.time);
    let gap = false;
    rows.forEach((raw, i) => {
        const row = raw.trim();
        const afterGap = gap;
        gap = !row;
        if (!row) return;

        const likes = row.match(LIKES_RE);
        if (likes) {
            if (!post) return;
            for (const name of splitNames(likes[1])) if (!post.likes.includes(name)) post.likes.push(name);
            post.likeRows.push(i);
            post.end = i;
            return;
        }
        const image = parseImage(row);
        if (image) {
            if (!post) return;
            post.images.push(image);
            post.imageRows.push(i);
            if (!social()) post.headEnd = i;
            post.end = i;
            return;
        }
        const card = parseCard(row);
        if (card?.kind === 'location') {
            if (!post) return;
            post.location = [card.title, card.note].filter(Boolean).join(' · ');
            if (!social()) post.headEnd = i;
            post.end = i;
            return;
        }

        const line = parseLine(row);
        if (!line) return;
        if (line.type === 'msg') {
            const who = splitCommenter(line.sender);
            // 不带时间的、写了"评论"或"回复"的，都是上一条动态的评论
            if (post && (!line.time || who.marked || who.to) && (timed || !afterGap || who.marked || who.to)) {
                if (!who.sender || !line.text) return;
                post.comments.push({ sender: who.sender, to: who.to, text: line.text, row: i });
                post.end = i;
                return;
            }
            const head = pullImages(line.text);
            post = {
                index: posts.length, time: line.time, sender: who.sender, text: head.text,
                images: head.images, imageRows: head.images.map(() => i), location: '', likes: [], comments: [],
                row: i, headEnd: i, likeRows: [], end: i,
            };
            posts.push(post);
            return;
        }
        // 没有冒号的行：动态正文写了好几行，或者评论折了行
        if (!post) return;
        if (!social()) {
            const more = pullImages(line.text);
            post.text = [post.text, more.text].filter(Boolean).join('\n');
            post.images.push(...more.images);
            post.imageRows.push(...more.images.map(() => i));
            post.headEnd = i;
        } else if (post.comments.length) {
            post.comments.at(-1).text += ` ${line.text}`;
        }
        post.end = i;
    });
    return { posts };
}

export function formatComment({ sender, to, text }) {
    return `${sender}${to ? ` 回复 ${to}` : ''}：${text}`;
}

/** 这个块里所有的配图，带上是谁发的（生图时要用这个人的长相）。 */
export function feedImages(body) {
    return parseFeed(body).posts.flatMap((post) => post.images.map((image) => ({ ...image, sender: post.sender, post: post.index })));
}

function edit(text, blockIndex, postIndex, change) {
    const src = String(text ?? '');
    const block = findPhoneBlocks(src)[blockIndex];
    if (!block) return null;
    const post = parseFeed(block.body).posts[postIndex];
    if (!post) return null;
    const rows = block.body.split('\n');
    if (change(rows, post) === false) return null;
    return src.slice(0, block.bodyStart) + rows.join('\n') + src.slice(block.bodyEnd);
}

/** 把第 postIndex 条动态的点赞名单换成 update(现在的名单)。找不到这条动态返回 null。 */
export function setLikes(text, blockIndex, postIndex, update) {
    return edit(text, blockIndex, postIndex, (rows, post) => {
        const names = splitNames(update([...post.likes]).join('、'));
        const line = names.length ? [`赞：${names.join('、')}`] : [];
        if (post.likeRows.length) {
            // 模型把赞分成几行写的，合成一行
            rows.splice(post.likeRows[0], 1, ...line);
            const shift = line.length - 1;
            for (const at of post.likeRows.slice(1).reverse()) rows.splice(at + shift, 1);
        } else if (line.length) {
            rows.splice(post.headEnd + 1, 0, ...line);
        }
    });
}

/** name 点过赞就取消，没点过就点上。 */
export function toggleLike(text, blockIndex, postIndex, name) {
    return setLikes(text, blockIndex, postIndex, (names) => (names.includes(name) ? names.filter((n) => n !== name) : [...names, name]));
}

export function addLikes(text, blockIndex, postIndex, names) {
    if (!names.length) return String(text ?? '');
    return setLikes(text, blockIndex, postIndex, (old) => [...old, ...names]);
}

/** 在第 postIndex 条动态的最后接上几条评论。 */
export function addComments(text, blockIndex, postIndex, comments) {
    if (!comments.length) return String(text ?? '');
    return edit(text, blockIndex, postIndex, (rows, post) => {
        rows.splice(post.end + 1, 0, ...comments.map(formatComment));
    });
}

/**
 * 等回复期间正文可能被改过：先按原序号找这条动态，对不上就按"谁发的 + 写了什么"找。
 * @returns {number} 序号；找不到是 -1
 */
export function locatePost(body, postIndex, ref) {
    const { posts } = parseFeed(body);
    const same = (p) => p && p.sender === ref.sender && p.text === ref.text;
    if (same(posts[postIndex])) return postIndex;
    return posts.findIndex(same);
}

/**
 * 把独立 API 的输出整理成新的赞和评论。
 * - 替"我"点的赞、写的评论直接丢掉
 * - 带不带时间、前面有没有"评论"两个字都认
 * - [识图：……] 是模型看了 user 配的图之后写的描述，按顺序收进 seen
 * @returns {{likes: string[], comments: {sender: string, to: string, text: string, open?: boolean}[], seen: string[], dropped: number}}
 */
export function parseFeedReply(raw, { meNames = [ME], partial = false, maxComments = 6, excluded = new Set() } = {}) {
    const me = new Set(meNames.filter(Boolean));
    const rows = stripWrappers(raw, partial).split(/\r?\n/);
    const tailOpen = partial && rows.length > 0 && !/\n[^\S\n]*$/.test(String(raw ?? ''));
    const likes = [];
    const comments = [];
    const seen = [];
    let dropped = 0;
    let hidden = 0;
    rows.forEach((raw_, i) => {
        const row = raw_.trim();
        if (!row) return;
        const last = tailOpen && i === rows.length - 1;
        const liked = row.match(LIKES_RE);
        if (liked) {
            // 还没写完的一行名单先不算，免得把半个名字记进去
            if (last) return;
            for (const name of splitNames(liked[1])) {
                if (me.has(name)) dropped++;
                else if (excluded.has(name)) hidden++;
                else if (!likes.includes(name)) likes.push(name);
            }
            return;
        }
        const look = parseSeen(row);
        if (look) {
            seen.push(look);
            return;
        }
        const line = parseLine(row);
        if (!line || line.type !== 'msg') return;
        const who = splitCommenter(line.sender);
        if (!who.sender || me.has(who.sender)) {
            dropped++;
            return;
        }
        if (excluded.has(who.sender) || excluded.has(who.to)) {
            hidden++;
            return;
        }
        // 评论里发不了图：模型硬写了图片就只留描述
        const image = parseImage(line.text);
        const text = sanitizeText(image ? `${image.sticker ? '[表情]' : '[图片]'} ${image.desc}` : line.text);
        if (!text) return;
        comments.push({ sender: who.sender, to: me.has(who.to) ? ME : who.to, text, ...(last ? { open: true } : {}) });
    });
    return { likes, comments: comments.slice(0, maxComments), seen, dropped, ...(hidden ? { hidden } : {}) };
}

/**
 * user 自己发一条动态：拼出一整个 <phone> 块。
 * @param {object} o
 * @param {string} [o.app]
 * @param {string} [o.time] HH:MM，没有就不写
 * @param {string} [o.text] 动态的文字
 * @param {{desc: string, url?: string}[]} [o.images] 配图
 * @param {string} [o.location] 所在位置
 */
export function buildFeedBlock({ app = '朋友圈', time = '', text = '', images = [], location = '' }) {
    const clean = (v) => String(v ?? '').replace(/["<>\r\n]/g, '').trim();
    const rows = [`${time ? `[${time}] ` : ''}${ME}：${sanitizeText(text)}`];
    for (const image of images) rows.push(formatImage(image.desc, image.url ?? ''));
    const place = String(location ?? '').replace(/[\]】｜|\r\n]+/g, ' ').trim();
    if (place) rows.push(`[定位：${place}]`);
    return `<phone app="${clean(app) || '朋友圈'}" owner="user">\n${rows.join('\n')}\n</phone>`;
}
