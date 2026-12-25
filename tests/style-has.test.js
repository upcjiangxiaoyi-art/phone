import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

/** 按括号外的分隔符切开：选择器列表按逗号切，一条选择器按空白切成一个个复合选择器（「>」「+」自己也算一段）。 */
function splitOutside(text, separator) {
    const parts = [];
    let depth = 0;
    let quote = '';
    let current = '';
    for (const ch of text) {
        if (quote) quote = ch === quote ? '' : quote;
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth--;
        if (!quote && depth === 0 && separator.test(ch)) {
            if (current.trim()) parts.push(current.trim());
            current = '';
        } else current += ch;
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
}

// Chromium 在哪一行上求过 :has()，就把那一行记成「样式跟兄弟 / 后代有关」，以后这个面板每增删一行、群聊里每改一次气泡文字，
// 被记过的行全部重算样式，面板聊得越长越慢。:has() 只有短信 / iMessage 皮肤用得上，
// 所以要在同一个复合选择器里、:has() 的前面，先用 :is(…[data-platform=…] .stphone-row…) 把别的平台的行筛掉。
test('聊天行上的 :has() 前面都先用 :is() 限定了平台', async () => {
    const css = (await readFile(new URL('../style.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = (css.match(/[^{}]+(?=\{)/g) ?? [])
        .filter((prelude) => !prelude.trim().startsWith('@'))
        .flatMap((prelude) => splitOutside(prelude, /,/))
        .filter((selector) => selector.includes('.stphone-row') && selector.includes(':has('));
    // 现在有 6 条：气泡尾巴 4 条、群聊头像 2 条。一条都没找到说明上面的切法坏了
    assert.ok(selectors.length >= 6, `只找到 ${selectors.length} 条`);
    for (const selector of selectors) {
        const compound = splitOutside(selector, /\s/).find((part) => part.includes(':has('));
        assert.match(compound, /^:is\(\.stphone\S*\[data-platform=.*?\]\)? \.stphone-row[\w-]*\).*:has\(/, selector);
    }
});
