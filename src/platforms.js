// 仅聊天使用；短信通知、支付宝账单等只读屏幕仍由 screens.js 处理。
export const platforms = [
    { id: 'wechat', name: '微信', icon: 'fa-comments' },
    { id: 'qq', name: 'QQ', icon: 'fa-user-group' },
    { id: 'sms', name: '短信', icon: 'fa-envelope', omit: ['image', 'sticker', 'voice', 'location', 'transfer', 'redpacket', 'music'] },
    { id: 'alipay', name: '支付宝', icon: 'fa-wallet', omit: ['music'] },
    { id: 'imessage', name: 'iMessage', icon: 'fa-comment', omit: ['transfer', 'redpacket'] },
    { id: 'custom', name: '其他', icon: 'fa-plus' },
];
const byName = new Map(platforms.slice(0, -1).flatMap(p => [[p.id, p], [p.name.toLowerCase(), p]]));
export const platform = name => byName.get(String(name ?? '').trim().toLowerCase()) ?? platforms.at(-1);
export function appName(name) {
    const p = platform(name);
    return p.id === 'custom' ? String(name ?? '').trim() : p.name;
}
export function allows(app, kind) {
    return !platform(app).omit?.includes(kind);
}
export function menuItems(app, items) {
    const p = platform(app);
    const list = p.omit ? items.filter(item => !p.omit.includes(item.kind)) : items;
    return p.id === 'alipay' ? list.slice().sort((a, b) => Number(b.kind === 'transfer') - Number(a.kind === 'transfer')) : list;
}
