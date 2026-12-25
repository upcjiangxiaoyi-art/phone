import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPhoneBlocks, isFeedBlock, isLocalImageUrl, knownContacts, mayHaveBlocks, recentPhoneTime, replaceBlocks, setImageUrl, stripImageUrls, stripWrappers } from '../src/parser.js';
import { SCREEN_TAGS, hasScreenFields, parseFields, parseScreen, screenImages, screenKindOfApp, setPicUrl } from '../src/screens.js';

const WEIBO = `<weibo>
[ID|云京晚报|V]
[Time|10-14 23:02]
[Text|#云京初雪# 今晚十一点，
城西下了[doge]今年第一场雪。]
[Pic|路灯下飘雪的街道]
[Pic|一只手接住雪花]
[Data|1.2万｜3471｜8.9万]
[Cmt|今天也在加班|我在公司窗口看着它下]
[Cmt|杠精本精｜这也叫雪？]
</weibo>`;

test('屏幕字段：一行一个，值里可以换行和方括号，全角半角竖线都认，字段名不分大小写', () => {
    const body = findPhoneBlocks(WEIBO)[0].body;
    const fields = parseFields('weibo', body);
    assert.deepEqual(fields.map((f) => f.key), ['ID', 'Time', 'Text', 'Pic', 'Pic', 'Data', 'Cmt', 'Cmt']);
    assert.equal(fields[2].value, '#云京初雪# 今晚十一点，\n城西下了[doge]今年第一场雪。');
    assert.equal(body.slice(fields[3].start, fields[3].end), '[Pic|路灯下飘雪的街道]');
    assert.deepEqual(parseFields('weibo', '【id｜甲】\n[TEXT|乙').map((f) => [f.key, f.value]), [['ID', '甲'], ['Text', '乙']]);
    assert.deepEqual(parseFields('weibo', '随便写的话'), []);
    assert.deepEqual(parseFields('没有这种屏幕', '[ID|甲]'), []);
});

test('微博：认证、配图、三个数、评论', () => {
    const d = parseScreen('weibo', findPhoneBlocks(WEIBO)[0].body);
    assert.equal(d.id, '云京晚报');
    assert.equal(d.vip, true);
    assert.deepEqual(d.pics, [{ desc: '路灯下飘雪的街道', url: '' }, { desc: '一只手接住雪花', url: '' }]);
    assert.deepEqual(d.data, ['1.2万', '3471', '8.9万']);
    assert.deepEqual(d.comments, [{ name: '今天也在加班', text: '我在公司窗口看着它下' }, { name: '杠精本精', text: '这也叫雪？' }]);
    assert.equal(parseScreen('weibo', '[ID|路人]').vip, false);
    assert.equal(parseScreen('weibo', '什么都没有'), null);
});

test('热搜榜：名次、话题去掉井号、标记可以不写', () => {
    const d = parseScreen('hot', '[1|#云京初雪#|爆]\n[2|#周五为什么还不来#]\n[10|没有井号的话题｜新]');
    assert.deepEqual(d.rows, [{ no: 1, topic: '云京初雪', tag: '爆' }, { no: 2, topic: '周五为什么还不来', tag: '' }, { no: 10, topic: '没有井号的话题', tag: '新' }]);
});

test('旧格式朋友圈和短信', () => {
    const m = parseScreen('moments', '[ID|斯长留]\n[Time|昨天 23:15]\n[Text|收工。]\n[Like|林小满，陈导、阿澈]\n[Cmt|林小满|辛苦啦]\n[Cmt|斯长留 回复 林小满|嗯。]');
    assert.deepEqual(m.likes, ['林小满', '陈导', '阿澈']);
    assert.deepEqual(m.comments, [{ name: '林小满', to: '', text: '辛苦啦' }, { name: '斯长留', to: '林小满', text: '嗯。' }]);
    const s = parseScreen('sms', '[From|+86 138 0013 8000]\n[Time|今天 02:14]\n[In|我知道你昨晚去了哪里。]\n[Out|你是谁？]');
    assert.equal(s.isNumber, true);
    assert.equal(s.delivered, true);
    assert.deepEqual(s.items.map((i) => i.type), ['time', 'in', 'out']);
    assert.equal(parseScreen('sms', '[From|妈妈]\n[Out|到了]\n[In|好]').delivered, false);
});

test('小红书和抖音：作者自己的评论带标记；抖音评论的点赞数可以不写', () => {
    const x = parseScreen('xhs', '[Title|标题]\n[ID|阿澈]\n[Pic|封面]\n[Text|正文 #话题]\n[Data|2.1万｜8840｜312]\n[Cmt|小鱼干|求问]\n[Cmt|阿澈|秋裤]');
    assert.deepEqual(x.comments.map((c) => c.author), [false, true]);
    const d = parseScreen('douyin', '[ID|阿澈]\n[Pic|橘猫]\n[Pic|第二个画面]\n[Data|12.3万｜4021｜8890｜1.2万]\n[Cmt|猫奴|它在想什么|3201]\n[Cmt|阿澈|在想晚饭]');
    assert.deepEqual(d.data, ['12.3万', '4021', '8890', '1.2万']);
    assert.deepEqual(d.comments, [{ name: '猫奴', text: '它在想什么', likes: '3201', author: false }, { name: '阿澈', text: '在想晚饭', likes: '', author: true }]);
    assert.deepEqual(screenImages('douyin', '[ID|阿澈]\n[Pic|橘猫]\n[Pic|第二个画面]'), [{ desc: '橘猫', url: '', sender: '阿澈' }]);
});

test('论坛：楼层自动编号，回复几楼单独标出来，楼主带标记', () => {
    const d = parseScreen('forum', '[Board|树洞]\n[Title|标题]\n[OP|土豆|10-25 01:40]\n[Text|主楼]\n[Data|1.8万｜236]\n[Floor|匿名用户|我也听到了]\n[Floor|公主|回复 2楼：是水管]\n[Floor|土豆|水管会敲三下吗]\n[Floor||没写名字]');
    assert.equal(d.op, '土豆');
    assert.equal(d.opTime, '10-25 01:40');
    assert.deepEqual(d.data, ['1.8万', '236']);
    assert.deepEqual(d.floors, [
        { no: 2, name: '匿名用户', quote: '', text: '我也听到了', isOp: false },
        { no: 3, name: '公主', quote: '回复2楼', text: '是水管', isOp: false },
        { no: 4, name: '土豆', quote: '', text: '水管会敲三下吗', isOp: true },
        { no: 5, name: '匿名用户', quote: '', text: '没写名字', isOp: false },
    ]);
});

test('锁屏通知：四段、三段、两段都认，内容里有竖线不丢', () => {
    const d = parseScreen('lock', '[Time|02:14]\n[Date|10月25日 星期三]\n[Note|微信|斯长留|你睡了吗|刚刚]\n[Note|银行|云京银行|支出 5,200.00 元]\n[Note|陌生应用|你有一条新消息]\n[Note|微信|群聊|甲|乙|丙|昨天]\n[More|还有 12 条通知]');
    assert.equal(d.time, '02:14');
    assert.deepEqual(d.notes, [
        { app: '微信', title: '斯长留', body: '你睡了吗', when: '刚刚' },
        { app: '银行', title: '云京银行', body: '支出 5,200.00 元', when: '' },
        { app: '陌生应用', title: '', body: '你有一条新消息', when: '' },
        { app: '微信', title: '群聊', body: '甲｜乙｜丙', when: '昨天' },
    ]);
    assert.equal(d.more, '还有 12 条通知');
});

test('邮件、外卖、豆瓣小组', () => {
    const m = parseScreen('mail', '[Subject|组会通知]\n[From|李老师]\n[To|课题组全体]\n[Text|各位同学：\n\n改到周四。]\n[File|安排.pdf]\n[File|没有扩展名]');
    assert.equal(m.text, '各位同学：\n\n改到周四。');
    assert.deepEqual(m.files, [{ name: '安排.pdf', ext: 'PDF' }, { name: '没有扩展名', ext: 'FILE' }]);
    const t = parseScreen('takeout', '[Shop|老陈记]\n[Status|骑手正在送货，预计 23:40 送达]\n[Item|粥|1|18]\n[Item|虾饺|x2|¥24.00]\n[Total|42.00]');
    assert.equal(t.status, '骑手正在送货');
    assert.equal(t.sub, '预计 23:40 送达');
    assert.deepEqual(t.items, [{ name: '粥', qty: '1', price: '¥18' }, { name: '虾饺', qty: '2', price: '¥24.00' }]);
    assert.equal(t.total, '¥42.00');
    const d = parseScreen('douban', '[Group|小组]\n[OP|momo|00:12]\n[Reply|已注销|城墙西门]\n[Reply|momo|去过了|城墙西门]');
    assert.deepEqual(d.replies, [{ name: '已注销', text: '城墙西门', quote: '', isOp: false }, { name: 'momo', text: '去过了', quote: '城墙西门', isOp: true }]);
});

test('支付宝：单笔和月账单，收款是橙色的那种', () => {
    const pay = parseScreen('alipay', '[Type|转账成功]\n[Amount|¥520.00]\n[To|斯长留]\n[Note|不用还]\n[Time|10-25 02:16]');
    assert.deepEqual([pay.mode, pay.income, pay.amount, pay.to, pay.note], ['single', false, '520.00', '斯长留', '不用还']);
    const got = parseScreen('alipay', '[Type|收款到账]\n[Amount|+88.00]\n[From|林小满]');
    assert.deepEqual([got.income, got.amount, got.from], [true, '88.00', '林小满']);
    const bill = parseScreen('alipay', '[Month|10月]\n[Bill|砂锅粥|-42.00|10-24 23:10]\n[Bill|转账|+2000.00|10-20]');
    assert.equal(bill.mode, 'bill');
    assert.deepEqual(bill.bills, [{ name: '砂锅粥', amount: '-42.00', positive: false, time: '10-24 23:10' }, { name: '转账', amount: '+2000.00', positive: true, time: '10-20' }]);
});

test('支付宝购物清单：一行一样东西，件数和合计自己会算；月账单带支出收入合计', () => {
    const list = parseScreen('alipay', '[Shop|云京琴行]\n[Item|小提琴松香|1|68.00]\n[Item|黑色皮筋｜x2｜¥9.90]\n[Item|纽扣电池|12]\n[Method|花呗]\n[Time|12-24 17:02]');
    assert.deepEqual([list.mode, list.shop, list.type, list.method, list.time], ['list', '云京琴行', '交易成功', '花呗', '12-24 17:02']);
    // 只写两格的是 商品|单价，数量按 1
    assert.deepEqual(list.items, [{ name: '小提琴松香', qty: '1', price: '68.00' }, { name: '黑色皮筋', qty: '2', price: '9.90' }, { name: '纽扣电池', qty: '1', price: '12' }]);
    assert.deepEqual([list.count, list.total], [4, '99.80']);
    // 写了合计就用写的（优惠、运费算不出来）；价格不是数字就不硬算
    assert.equal(parseScreen('alipay', '[Item|松香|1|68.00]\n[Total|¥60.00]').total, '60.00');
    assert.deepEqual([parseScreen('alipay', '[Item|盲盒|3|看运气]').total, parseScreen('alipay', '[Item|盲盒|3|看运气]').count], ['', 3]);
    assert.equal(parseScreen('alipay', '[Item|松香|1|68.00]\n[Type|等待收货]').type, '等待收货');
    // 月账单和单笔转账不受影响：有 Bill 的还是账单
    const bill = parseScreen('alipay', '[Month|12月]\n[Bill|琴行|-128.00|12-24]\n[Bill|满阳|+52.00|12-24]\n[Bill|铜锅|236|12-24]\n[Item|松香|1|68]');
    assert.deepEqual([bill.mode, bill.spent, bill.earned], ['bill', '364.00', '52.00']);
    assert.deepEqual([parseScreen('alipay', '[Bill|工资|+1.2万|12-10]').spent, parseScreen('alipay', '[Bill|工资|+1,200.50|12-10]').earned], ['', '1200.50']);
    assert.equal(parseScreen('alipay', '[Type|转账成功]\n[Amount|520]').mode, 'single');
});

test('配图：生成好的地址接在 [Pic|描述] 后面，只动还没图的那一张', () => {
    const body = '[ID|阿澈]\n[Pic|同一张]\n[Pic|同一张]\n[Cmt|路人|好看]';
    assert.deepEqual(screenImages('weibo', body).map((i) => i.sender), ['阿澈', '阿澈']);
    const one = setPicUrl('weibo', body, '同一张', '/user/images/a (1).png', isLocalImageUrl);
    assert.equal(one, '[ID|阿澈]\n[Pic|同一张](/user/images/a%20%281%29.png)\n[Pic|同一张]\n[Cmt|路人|好看]');
    assert.deepEqual(screenImages('weibo', one).map((i) => i.url), ['/user/images/a (1).png', '']);
    const two = setPicUrl('weibo', one, '同一张', '/user/images/b.png', isLocalImageUrl);
    assert.deepEqual(screenImages('weibo', two).map((i) => i.url), ['/user/images/a (1).png', '/user/images/b.png']);
    assert.equal(setPicUrl('weibo', two, '同一张', '/user/images/c.png', isLocalImageUrl), null);
    assert.equal(setPicUrl('weibo', body, '没有这张', '/user/images/c.png'), null);
    assert.equal(screenImages('forum', '[OP|土豆|01:40]\n[Pic|走廊]')[0].sender, '土豆');
    assert.deepEqual(screenImages('hot', '[1|#话题#|爆]'), []);
});

test('块识别：十二种标签都认；里面不是字段的同名标签不当屏幕', () => {
    assert.equal(SCREEN_TAGS.length, 12);
    const text = `前文\n\n${WEIBO}\n\n<mail>见字如面。</mail>\n<lock>门锁着</lock>\n<phone app="微信" owner="user" contact="甲">\n[22:00] 甲：在吗\n</phone>\n<HOT>\n[1|#话题#|爆]\n</HOT>`;
    const blocks = findPhoneBlocks(text);
    assert.deepEqual(blocks.map((b) => [b.index, b.screen, b.app, b.contact, b.owner]), [[0, 'weibo', '微博', '', ''], [1, '', '微信', '甲', 'user'], [2, 'hot', '热搜榜', '', '']]);
    assert.equal(isFeedBlock(blocks[0]), false);
    assert.equal(mayHaveBlocks('只有 <weibo> 开头'), true);
    assert.equal(mayHaveBlocks('普通正文'), false);
    assert.equal(mayHaveBlocks(null), false);
    assert.equal(replaceBlocks(text, (b) => `{${b.index}}`), '前文\n\n{0}\n\n<mail>见字如面。</mail>\n<lock>门锁着</lock>\n{1}\n{2}');
    assert.equal(hasScreenFields('mail', '见字如面。'), false);
});

test('<phone app="微博"> 里写字段的按屏幕算；写成动态流、或者带 contact 的不算', () => {
    const fields = findPhoneBlocks('<phone app="微博" owner="user">\n[ID|晚报]\n[Text|正文]\n</phone>')[0];
    assert.equal(fields.screen, 'weibo');
    assert.equal(isFeedBlock(fields), false);
    const feed = findPhoneBlocks('<phone app="微博" owner="user">\n[21:30] 晚报：正文\n</phone>')[0];
    assert.equal(feed.screen, '');
    assert.equal(isFeedBlock(feed), true);
    assert.equal(findPhoneBlocks('<phone app="微博" owner="user" contact="晚报">\n[ID|晚报]\n</phone>')[0].screen, '');
    assert.equal(findPhoneBlocks('<phone app="微信" owner="user" contact="甲">\n[21:30] 甲：[ID|不是字段]\n</phone>')[0].screen, '');
    assert.deepEqual(['小红书', '抖音', '豆瓣小组', '支付宝', '锁屏', '邮箱', '美团外卖', '贴吧', '热搜榜', '微信'].map(screenKindOfApp), ['xhs', 'douyin', 'douban', 'alipay', 'lock', 'mail', 'takeout', 'forum', 'hot', '']);
});

test('屏幕块不掺进聊天那一套：写图片地址、给模型看的文本、联系人、时间', () => {
    const text = `${WEIBO}\n<phone app="微信" owner="user" contact="甲">\n[22:00] 甲：[图片：一杯咖啡]\n</phone>`;
    const next = setImageUrl(text, 0, '一只手接住雪花', '/user/images/x.png');
    assert.ok(next.includes('[Pic|一只手接住雪花](/user/images/x.png)\n[Data|'));
    assert.ok(next.includes('[Pic|路灯下飘雪的街道]\n'));
    // 序号对不上时也能在别的块里找到
    assert.ok(setImageUrl(text, 1, '路灯下飘雪的街道', '/user/images/y.png').includes('[Pic|路灯下飘雪的街道](/user/images/y.png)'));
    assert.ok(setImageUrl(text, 0, '一杯咖啡', '/user/images/z.png').includes('[图片：一杯咖啡](/user/images/z.png)'));
    assert.equal(setImageUrl(text, 0, '没有这张', '/user/images/z.png'), null);
    assert.ok(!stripImageUrls(next).includes('/user/images/'));
    assert.ok(stripImageUrls(next).includes('[Pic|一只手接住雪花]\n'));
    assert.deepEqual(knownContacts([text], '小明').map((c) => c.contact), ['甲']);
    assert.equal(recentPhoneTime(['<phone app="微信" owner="user" contact="甲">\n[22:00] 甲：在吗\n</phone>', '<lock>\n[Time|02:14]\n[Note|微信|甲|睡了吗|刚刚]\n</lock>']), '22:00');
    assert.equal(stripWrappers('<weibo>\n[ID|甲]\n</weibo>\n<phone app="微信" contact="甲">\n甲：好\n</phone>').trim(), '甲：好');
});
