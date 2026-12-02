'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

const denied = /(^|\/)(?:\.git|node_modules|dist|data|backups|\.env(?:\.|$)|guardrails\.env)(?:\/|$)/;

function validateUnifiedDiff(patch) {
    if (typeof patch !== 'string' || Buffer.byteLength(patch, 'utf8') > 512 * 1024) throw new Error('Patch ist leer oder größer als 512 KiB.');
    const files = [];
    for (const line of patch.split(/\r?\n/)) {
        const match = line.match(/^diff --git a\/(.+) b\/(.+)$/);
        if (!match) continue;
        const from = match[1], to = match[2];
        if (from !== to || denied.test(to) || path.isAbsolute(to) || to.split('/').includes('..')) throw new Error(`Patch-Pfad ist nicht zulässig: ${to}`);
        files.push(to);
    }
    if (!files.length) throw new Error('Patch enthält keine Dateidiffs.');
    if (new Set(files).size !== files.length) throw new Error('Patch enthält doppelte Dateidiffs.');
    return files;
}

function gitApply(worktree, patch, checkOnly = false) {
    return new Promise((resolve, reject) => {
        const child = spawn('git', ['apply', ...(checkOnly ? ['--check'] : []), '--whitespace=error-all', '-'], { cwd: worktree, stdio: ['pipe', 'pipe', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.stdin.end(patch);
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error(stderr || `git apply endete mit ${code}`)));
    });
}

async function applyPatch(worktree, patch) {
    const files = validateUnifiedDiff(patch);
    await gitApply(worktree, patch, true);
    await gitApply(worktree, patch, false);
    for (const file of files) await fs.access(path.join(worktree, file));
    return files;
}

module.exports = { validateUnifiedDiff, applyPatch };
