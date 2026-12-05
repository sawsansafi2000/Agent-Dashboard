'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const workspace = require('./userWorkspace.cjs');

test('user workspace blocks traversal and supports revision-safe files', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nv-workspace-'));
    try {
        const created = await workspace.write(root, 'src/index.js', 'export const ok = true;\n');
        assert.equal((await workspace.read(root, 'src/index.js')).content, 'export const ok = true;\n');
        await assert.rejects(workspace.write(root, 'src/index.js', 'bad', 'stale'), { statusCode: 409 });
        await workspace.write(root, 'src/index.js', 'export const ok = false;\n', created.revision);
        await assert.rejects(workspace.read(root, '../secret.txt'), { statusCode: 403 });
        assert.equal((await workspace.list(root)).some(file => file.path === 'src/index.js'), true);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
});
