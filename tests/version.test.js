import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('互动手机设置显示的入口版本与扩展清单和包版本一致', async () => {
    const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    const entry = await read('index.js');
    const version = entry.match(/^const VERSION = ['"]([^'"]+)['"];/m)?.[1];
    assert.ok(version);
    for (const file of ['manifest.json', 'package.json']) {
        assert.equal(version, JSON.parse(await read(file)).version, file);
    }
});
