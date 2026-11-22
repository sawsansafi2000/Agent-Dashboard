'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { listWorkspace, readWorkspaceFile, writeWorkspaceFile, deleteWorkspaceFile, createWorkspaceDirectory, searchWorkspace } = require('../src/adminDevWorkspace.cjs');

let previousRoot;
test.before(async () => {
    previousRoot = process.env.ADMIN_DEV_WORKSPACE_ROOT;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nv-admin-dev-'));
    process.env.ADMIN_DEV_WORKSPACE_ROOT = root;
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(path.join(root, 'src', 'example.ts'), 'export const ready = true;\n');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=do-not-read');
});

test.after(async () => {
    const root = process.env.ADMIN_DEV_WORKSPACE_ROOT;
    if (previousRoot === undefined) delete process.env.ADMIN_DEV_WORKSPACE_ROOT;
    else process.env.ADMIN_DEV_WORKSPACE_ROOT = previousRoot;
    await fs.rm(root, { recursive: true, force: true });
});

test('admin workspace lists and edits only approved project files', async () => {
    const entries = await listWorkspace('');
    assert.deepEqual(entries.map(item => item.name), ['src']);
    const initial = await readWorkspaceFile('src/example.ts');
    assert.equal(initial.content, 'export const ready = true;\n');
    await writeWorkspaceFile('src/example.ts', 'export const ready = false;\n', initial.revision);
    assert.equal((await readWorkspaceFile('src/example.ts')).content, 'export const ready = false;\n');
    await assert.rejects(writeWorkspaceFile('src/example.ts', 'stale', initial.revision), /seit dem Öffnen geändert/);
    assert.equal((await searchWorkspace('ready')).matches[0].path, 'src/example.ts');
    await assert.rejects(readWorkspaceFile('../src/example.ts'), /gesperrt/);
    await assert.rejects(readWorkspaceFile('.env'), /gesperrt/);
    await assert.rejects(writeWorkspaceFile('src/payload.bin', 'binary'), /gesperrt/);
    await createWorkspaceDirectory('src/new-area');
    assert.equal((await listWorkspace('src')).at(0).name, 'new-area');
    await writeWorkspaceFile('src/new-file.ts', 'export const created = true;\n');
    await deleteWorkspaceFile('src/new-file.ts');
    await assert.rejects(readWorkspaceFile('src/new-file.ts'), /nicht gefunden/);
});
