// 插件自带世界书里“能不能替 user 发消息”的两条规则，二选一。

export const WORLDBOOK_NAME = '互动手机';

const STRICT_RE = /禁止代写/;
const TAKEOVER_RE = /抢话模式/;

/**
 * 按“抢话模式”开没开，切换世界书里的两条规则：开着用“可以偶尔替我发”，关着用“禁止代写”。
 * 认条目靠标题里的字，所以 user 改过正文也照样认得出来。直接改传进来的对象。
 * @param {{entries?: Record<string, {comment?: string, disable?: boolean}>}} data 世界书内容
 * @param {boolean} on 抢话模式开着
 * @returns {boolean} 两条都找到了才算切换成功；缺一条就什么都不改
 */
export function applySpeakRule(data, on) {
    const entries = Object.values(data?.entries ?? {});
    const strict = entries.filter((e) => STRICT_RE.test(e?.comment ?? ''));
    const takeover = entries.filter((e) => TAKEOVER_RE.test(e?.comment ?? ''));
    if (!strict.length || !takeover.length) return false;
    strict.forEach((e) => { e.disable = !!on; });
    takeover.forEach((e) => { e.disable = !on; });
    return true;
}
