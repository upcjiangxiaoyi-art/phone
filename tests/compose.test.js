import test from 'node:test';
import assert from 'node:assert/strict';
import { composeImagePrompt, lookNames, matchLooks, mergeLooks, planReferences, referenceHint, splitNames } from '../src/compose.js';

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

const SETS = {
    sets: [
        { id: 'set-si', name: '斯长留', count: 2, useReferences: true },
        { id: 'set-lin', name: '林', count: 3, useReferences: true },
        { id: 'set-off', name: '关着的', count: 1, useReferences: false },
    ],
    character: 'set-si',
};

test('垫图：只选了垫图没写长相的人也算在画面里，提示词里不出空的长相行', () => {
    const looks = [{ name: '斯长留', look: '', ref: 'character' }];
    assert.deepEqual(matchLooks('车里的自拍', looks, '斯长留'), [{ name: '斯长留', look: '', ref: 'character' }]);
    assert.equal(composeImagePrompt('车里的自拍', { sender: '斯长留', looks }), '车里的自拍');
    assert.deepEqual(lookNames(looks), []);
    assert.deepEqual(lookNames(looks, true), ['斯长留']);
});

test('垫图：按人物顺序排，总共最多 4 张，同一组不重复，没有的组跳过', () => {
    const hits = [
        { name: '林', ref: 'set-lin' },
        { name: '斯长留', ref: 'character' },
        { name: '另一个名字', ref: 'set-si' },
        { name: '没选', ref: '' },
        { name: '组没了', ref: 'gone' },
    ];
    assert.deepEqual(planReferences(hits, SETS), [
        { name: '林', set: 'set-lin', count: 3 },
        { name: '斯长留', set: 'character', count: 1 },
    ]);
    assert.deepEqual(planReferences(hits, { sets: [], character: '' }), []);
    assert.deepEqual(planReferences(hits, undefined), []);
});

test('垫图：跟随角色卡照「自动带上」开关走，点名的组不看开关', () => {
    const off = { ...SETS, character: 'set-off' };
    assert.deepEqual(planReferences([{ name: 'A', ref: 'character' }], off), []);
    assert.deepEqual(planReferences([{ name: 'A', ref: 'set-off' }], off), [{ name: 'A', set: 'set-off', count: 1 }]);
});

test('垫图说明：一个人说是谁的长相，多个人说清第几张是谁；放在长相后面、画风前面', () => {
    assert.equal(referenceHint([]), '');
    assert.equal(referenceHint([{ name: '斯长留', count: 2 }]), '参考图是斯长留的长相，只参考人物的脸和发型，画面内容和画风以文字为准。');
    assert.equal(
        referenceHint([{ name: '林', count: 3 }, { name: '斯长留', count: 1 }]),
        '参考图：第 1、2、3 张是林，第 4 张是斯长留。只参考人物的脸和发型，画面内容和画风以文字为准。',
    );
    assert.equal(
        composeImagePrompt('车里的自拍', { sender: '斯长留', looks: LOOKS, style: '胶片感', references: [{ name: '斯长留', count: 2 }] }),
        '车里的自拍\n斯长留的长相：三十岁男性，黑色短发，单眼皮，左眉有一道浅疤\n参考图是斯长留的长相，只参考人物的脸和发型，画面内容和画风以文字为准。\n胶片感',
    );
});

test('人物名单合并：这张卡的排前面，通用名单里重名的那条不要', () => {
    const card = [{ name: '斯长留/长留', look: '卡里的长相' }, { name: '陈呈', look: '飞行员' }];
    const common = [{ name: '长留', look: '通用的旧长相' }, { name: '陆羽', look: '我自己' }, { name: '', look: '没名字' }];
    assert.deepEqual(mergeLooks(card, common).map((e) => e.look), ['卡里的长相', '飞行员', '我自己']);
    assert.deepEqual(mergeLooks([], common).map((e) => e.look), ['通用的旧长相', '我自己']);
    // 大小写不分；同一份名单里重名的都留着，和以前一样
    assert.deepEqual(mergeLooks([{ name: 'Sera', look: 'a' }, { name: 'sera', look: 'b' }], [{ name: 'SERA/小莎', look: 'c' }]).map((e) => e.look), ['a', 'b']);
    assert.deepEqual(mergeLooks(null, undefined, common.slice(1, 2)).map((e) => e.name), ['陆羽']);
    // 合并出来的照样拿去匹配
    assert.deepEqual(matchLooks('长留靠在窗边', mergeLooks(card, common)).map((e) => e.look), ['卡里的长相']);
});
