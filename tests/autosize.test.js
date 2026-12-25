import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autosize } from '../src/render.js';

// 输入框的高度只有「在末尾接着打字」走省事的路：不动高度，只看内容有没有顶出框。
// 别的改法都可能让行数变少，得把高度放开重量。
// 这里用一个假输入框记下每次往 style.height 写了什么：写过 'auto' 就是放开重量了。

const LINE = 20; // 一行字多高
const PAD = 10; // 上下内边距合计
const MIN = 32; // min-height：只有一行时的高度（border-box，上下各 1px 边框）

function fakeInput(t) {
    let height = 'auto';
    const input = {
        value: '',
        selectionStart: 0,
        selectionEnd: 0,
        lines: 1,
        writes: [],
        get offsetHeight() {
            return Math.min(96, Math.max(MIN, height === 'auto' ? this.lines * LINE + PAD + 2 : parseFloat(height)));
        },
        get clientHeight() {
            return this.offsetHeight - 2;
        },
        get scrollHeight() {
            return Math.max(this.clientHeight, this.lines * LINE + PAD);
        },
        style: {
            get height() {
                return height;
            },
            set height(value) {
                height = value;
                input.writes.push(value);
            },
        },
        /** 内容换成 text（排出来 lines 行），光标在 caret（不给就是末尾），按 inputType 量一次。返回这一次往 style.height 写了什么。 */
        edit(text, lines, inputType, caret = text.length) {
            Object.assign(input, { value: text, lines, selectionStart: caret, selectionEnd: caret, writes: [] });
            autosize(input, inputType);
            return input.writes;
        },
    };
    globalThis.getComputedStyle = () => ({ minHeight: `${MIN}px` });
    t.after(() => {
        delete globalThis.getComputedStyle;
    });
    return input;
}

test('在末尾接着打字不把高度放开，顶出框了才长高，最高 96px', (t) => {
    const input = fakeInput(t);
    assert.deepEqual(input.edit('一', 1, 'insertText'), ['auto', '30px'], '头一次没有记录，照旧放开重量');
    assert.deepEqual(input.edit('一二', 1, 'insertText'), []);
    assert.deepEqual(input.edit('一二三', 2, 'insertText'), ['50px']);
    assert.deepEqual(input.edit('一二三四', 2, 'insertCompositionText'), []);
    assert.deepEqual(input.edit('一二三四\n', 3, 'insertLineBreak'), ['70px']);
    assert.deepEqual(input.edit('一二三四\n五', 9, 'insertText'), ['96px']);
    assert.equal(input.offsetHeight, 96);
});

test('往中间插字、删字、粘贴都可能变矮，放开重量', (t) => {
    const input = fakeInput(t);
    input.edit('averyverylongword', 3, 'insertText');
    assert.equal(input.offsetHeight, 70);
    // 折了行的长单词中间插一个空格，行数反而少了
    assert.deepEqual(input.edit('avery verylongword', 2, 'insertText', 6), ['auto', '50px']);
    assert.deepEqual(input.edit('avery verylongwor', 2, 'deleteContentBackward'), ['auto', '50px']);
    assert.deepEqual(input.edit('avery verylongwor!', 2, 'insertFromPaste'), ['auto', '50px']);
    assert.deepEqual(input.edit('', 1, ''), ['auto', '30px'], '发出去以后代码清空');
    assert.equal(input.offsetHeight, MIN);
});

test('已经只有一行高的时候没有可缩的，删字也不放开', (t) => {
    const input = fakeInput(t);
    input.edit('一二三', 1, 'insertText');
    assert.deepEqual(input.edit('一二', 1, 'deleteContentBackward'), []);
    assert.deepEqual(input.edit('一二\n三', 2, 'insertFromPaste'), ['50px'], '一行高时粘贴进两行，照样长高');
});
