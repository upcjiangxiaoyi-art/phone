import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// 「离得远的旧面板先不画」靠 .stphone--far { content-visibility: auto } 这一条规则。
// html2canvas 这类截图工具会把页面连同 <link> 进来的样式表一起复制到屏幕外的 iframe 里再画，
// 规则写在 style.css 里就跟着过去了，旧面板在截图里是一大截空白；
// 所以它由 render.js 挂在 document.adoptedStyleSheets 上：不在 DOM 里，复制不走。

/** 装一个够 syncFar 跑起来的假页面，里面有一个只读面板。supports 是这个“浏览器”认得的 CSS 属性。 */
function fakePage(t, supports) {
    const classes = new Set();
    const panel = {
        dataset: {},
        style: {},
        isConnected: true,
        clientHeight: 450,
        classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
    };
    const chat = { id: 'chat' };
    const observers = [];
    const fakes = {
        SillyTavern: { getContext: () => ({ extensionSettings: {} }) },
        document: {
            adoptedStyleSheets: [],
            getElementById: (id) => (id === 'chat' ? chat : null),
            querySelectorAll: () => [panel],
        },
        IntersectionObserver: class {
            constructor(callback, options) {
                this.options = options;
                this.watched = [];
                /** 假装浏览器来回报：这个面板现在在不在聊天区上下两屏以内 */
                this.report = (target, isIntersecting) => callback([{ target, isIntersecting }]);
                observers.push(this);
            }

            observe(target) {
                this.watched.push(target);
            }

            unobserve(target) {
                this.watched = this.watched.filter((one) => one !== target);
            }

            disconnect() {
                this.watched = [];
            }
        },
        CSSStyleSheet: class {
            replaceSync(text) {
                this.text = text;
            }
        },
        CSS: { supports: (property) => supports.includes(property) },
    };
    const before = Object.keys(fakes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    for (const [key, value] of Object.entries(fakes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => {
        for (const [key, descriptor] of before) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    });
    return { panel, chat, observers, sheets: fakes.document.adoptedStyleSheets, page: fakes.document };
}

test('跳过远处面板的规则挂在 adoptedStyleSheets 上，面板交给以聊天区为根的观察器', async (t) => {
    const { panel, chat, observers, page } = fakePage(t, ['content-visibility', 'contain-intrinsic-height']);
    // 「这个浏览器能不能用」只试一次、记在模块里，每个用例各加载一份
    const { syncFar } = await import('../src/render.js?far=able');
    syncFar();
    assert.deepEqual(page.adoptedStyleSheets.map((sheet) => sheet.text), ['.stphone--far { content-visibility: auto; }']);
    assert.equal(observers.length, 1);
    assert.equal(observers[0].options.root, chat);
    assert.deepEqual(observers[0].watched, [panel]);
    syncFar();
    assert.equal(page.adoptedStyleSheets.length, 1, '再同步一遍不该重复挂');
    assert.deepEqual(observers[0].watched, [panel]);
});

test('认 content-visibility 却记不住空位高度的浏览器，整套不用', async (t) => {
    const { observers, page } = fakePage(t, ['content-visibility']);
    const { syncFar } = await import('../src/render.js?far=no-intrinsic-height');
    syncFar();
    assert.equal(observers.length, 0);
    assert.equal(page.adoptedStyleSheets.length, 0);
});

test('刚画出来就离得远的面板马上换成空位；翻动中翻过去的，等停下来再换', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { panel, observers } = fakePage(t, ['content-visibility', 'contain-intrinsic-height']);
    const { syncFar } = await import('../src/render.js?far=settle');
    syncFar();
    const [watch] = observers;
    const far = () => panel.classList.contains('stphone--far');

    watch.report(panel, false);
    assert.ok(far(), '第一次回报就离得远：马上换');
    assert.equal(panel.style.containIntrinsicHeight, 'auto 450px');

    watch.report(panel, true);
    assert.ok(!far(), '翻近了：照常画');

    watch.report(panel, false);
    t.mock.timers.tick(399);
    assert.ok(!far(), '翻过去了，还在翻：先不换');
    watch.report(panel, true);
    t.mock.timers.tick(1000);
    assert.ok(!far(), '没等停下又翻回来了：不换');

    watch.report(panel, false);
    t.mock.timers.tick(400);
    assert.ok(far(), '停下来了：换');

    // 关掉这一项 / 关掉插件时，还在等的那些不能再被换成空位
    watch.report(panel, true);
    watch.report(panel, false);
    syncFar();
    t.mock.timers.tick(1000);
    assert.ok(!far());
});

test('style.css 里没有 .stphone--far 的规则，记面板高度的那一条还在', async () => {
    const css = (await readFile(new URL('../style.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(css, /\.stphone--far\b/);
    assert.match(css, /\.stphone\s*\{[^}]*\bcontain-intrinsic-height:\s*auto\s/);
});
