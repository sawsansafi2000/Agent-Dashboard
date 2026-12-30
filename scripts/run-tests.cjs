'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

function discoverTests(directory, suffix) {
    const found = [];
    const visit = relativeDirectory => {
        for (const entry of fs.readdirSync(path.join(root, relativeDirectory), { withFileTypes: true })) {
            const relativePath = path.posix.join(relativeDirectory, entry.name);
            if (entry.isDirectory()) visit(relativePath);
            else if (entry.isFile() && entry.name.endsWith(suffix)) found.push(relativePath);
        }
    };
    visit(directory);
    return found.sort();
}

function run(command, args) {
    const result = spawnSync(command, args, {
        cwd: root,
        env: process.env,
        stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
}

const typeScriptTests = discoverTests('test', '.test.ts');
const commonJsTests = [
    ...discoverTests('test', '.test.cjs'),
    ...discoverTests('portal', '.test.cjs'),
];
const isolatedLoadTest = 'test/portal-local-load.integration.test.cjs';
const regularCommonJsTests = commonJsTests.filter(file => file !== isolatedLoadTest);

console.log(`Discovered ${typeScriptTests.length + commonJsTests.length} active test files.`);
run(process.execPath, [require.resolve('tsx/cli'), '--test', ...typeScriptTests]);
run(process.execPath, ['--test', ...regularCommonJsTests]);
run(process.execPath, ['--test', isolatedLoadTest]);
run('python3', ['-m', 'unittest', 'firewall.test_firewall']);
