'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');

const SAFE_ENV = Object.freeze({
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: '/tmp',
    TMPDIR: '/tmp',
    CI: 'true',
    NODE_ENV: 'test',
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
});

function collectWorkspace(source, destination) {
    return fs.cp(source, destination, {
        recursive: true,
        filter: relative => {
            const normalized = relative.replaceAll('\\', '/');
            return !/(^|\/)(\.git|node_modules|dist|data|backups|\.env(?:\.|$)|guardrails\.env)(\/|$)/.test(normalized);
        },
    });
}

async function runSandboxed(root, command, args, timeoutMs = 240_000) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'nv-code-sandbox-'));
    const workspace = path.join(temp, 'workspace');
    await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
    await collectWorkspace(root, workspace);
    if (process.env.CODING_SANDBOX_ENGINE === 'docker') {
        await fs.symlink('/app/node_modules', path.join(workspace, 'node_modules'));
        if (await fs.stat(path.join(workspace, 'agent-dashboard')).catch(() => null)) {
            await fs.symlink('/app/agent-dashboard/node_modules', path.join(workspace, 'agent-dashboard', 'node_modules'));
        }
    }
    const runId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    try {
        const result = await new Promise((resolve, reject) => {
            const useDocker = process.env.CODING_SANDBOX_ENGINE === 'docker';
            const containerName = `nv-code-${runId.slice(0, 12)}`;
            const commandLine = [command, ...args];
            const child = useDocker
                ? spawn('docker', [
                    'run', '--rm', '--name', containerName,
                    '--network', 'none', '--read-only', '--cap-drop', 'ALL',
                    '--security-opt', 'no-new-privileges:true', '--memory', '768m',
                    '--pids-limit', '128', '--cpus', '1',
                    '--tmpfs', '/tmp:rw,noexec,nosuid,size=512m',
                    '-e', `CODE_RUN_ID=${runId}`, '-e', 'CI=true', '-e', 'NODE_ENV=test',
                    '-v', `${workspace}:/workspace:rw`, '-w', '/workspace',
                    'nv-coding-sandbox:latest', ...commandLine,
                ], { env: SAFE_ENV, stdio: ['ignore', 'pipe', 'pipe'], detached: false })
                : spawn(command, args, {
                    cwd: workspace,
                    env: { ...SAFE_ENV, CODE_RUN_ID: runId },
                    stdio: ['ignore', 'pipe', 'pipe'],
                    detached: process.platform !== 'win32',
                });
            let output = '';
            const append = chunk => { if (output.length < 1_000_000) output += chunk.toString().slice(0, 1_000_000 - output.length); };
            child.stdout.on('data', append);
            child.stderr.on('data', append);
            const timer = setTimeout(() => {
                if (process.env.CODING_SANDBOX_ENGINE === 'docker') {
                    spawn('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
                } else {
                    try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
                }
                reject(Object.assign(new Error('Sandbox-Ausführung wurde nach Ablauf des Zeitlimits beendet.'), { statusCode: 504, runId }));
            }, timeoutMs);
            child.once('error', error => { clearTimeout(timer); reject(error); });
            child.once('close', (exitCode, signal) => {
                clearTimeout(timer);
                resolve({ runId, startedAt, finishedAt: new Date().toISOString(), exitCode, signal, output,
                    secretsInherited: false, networkPolicy: useDocker ? 'deny-by-default' : 'uncontrolled',
                    engine: useDocker ? 'docker' : 'process' });
            });
        });
        return result;
    } finally {
        await fs.rm(temp, { recursive: true, force: true });
    }
}

module.exports = { runSandboxed, SAFE_ENV };
