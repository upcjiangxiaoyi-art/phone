import test from 'node:test';
import assert from 'node:assert/strict';
import { composeImagePrompt, lookNames, matchLooks, splitNames } from '../src/compose.js';

const LOOKS = [
    { name: '斯长留/长留', look: '三十岁男性，黑色短发，单眼皮，左眉有一道浅疤' },
    { name: '林', look: '短卷发，圆框眼镜' },
    { name: '没填长相的人', look: '  ' },
];

test('只有画风：接在描述后面', () => {
    assert.equal(
        composeImagePrompt('一只萌兔子', { style: '2.5D 极致唯美画风，非写实' }),
        '一只萌兔子\n2.5D 极致唯美画风，非写实',
    );
    assert.equal(composeImagePrompt('一只萌兔子'), '一只萌兔子');
});

test('自拍：自动带上发图人的长相', () => {
    assert.equal(
        composeImagePrompt('车里的自拍，路灯从侧面打过来', { sender: '斯长留', looks: LOOKS, style: '胶片感' }),
        '车里的自拍，路灯从侧面打过来\n斯长留的长相：三十岁男性，黑色短发，单眼皮，左眉有一道浅疤\n胶片感',
    );
});

test('不是自拍、也没提到名字：不带长相', () => {
    assert.equal(composeImagePrompt('雨夜的挡风玻璃', { sender: '斯长留', looks: LOOKS }), '雨夜的挡风玻璃');
    assert.equal(composeImagePrompt('自己做的晚饭，两菜一汤', { sender: '斯长留', looks: LOOKS }), '自己做的晚饭，两菜一汤');
});

test('描述里提到谁就带谁，别名也认，可以带多个人', () => {
    const hits = matchLooks('长留和林在便利店门口的合照', LOOKS, '阿九');
    assert.deepEqual(hits.map((h) => h.name), ['斯长留', '林']);
    assert.deepEqual(matchLooks('Selfie in the car', [{ name: 'Seraphina', look: 'pink hair' }], 'seraphina').length, 1);
});

test('没填长相或没填名字的条目不参与', () => {
    assert.deepEqual(matchLooks('没填长相的人的自拍', LOOKS, '没填长相的人'), []);
    assert.deepEqual(matchLooks('自拍', [{ name: '', look: 'x' }], ''), []);
    assert.deepEqual(matchLooks('自拍', undefined, 'A'), []);
});

test('名字拆分和已配置名单', () => {
    assert.deepEqual(splitNames('斯长留/长留、老斯, 斯哥'), ['斯长留', '长留', '老斯', '斯哥']);
    assert.deepEqual(lookNames(LOOKS), ['斯长留', '林']);
});
