'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

function run(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = ''; let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk.toString(); });
        child.stderr.on('data', chunk => { stderr += chunk.toString(); });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve({ stdout, stderr }) : reject(Object.assign(new Error(stderr || `Befehl endete mit ${code}`), { code })));
    });
}

function safeBranch(runId) {
    return `agent/${runId.replace(/[^a-f0-9-]/gi, '').slice(0, 32)}`;
}

async function copyFallback(repository, worktree, parent) {
    const token = process.env.GITHUB_AUTOMATION_TOKEN;
    const githubRepository = process.env.GITHUB_REPOSITORY;
    if (token && githubRepository) {
        const askpass = path.join(parent, 'git-askpass.sh');
        await fs.writeFile(askpass, '#!/bin/sh\ncase "$1" in *Username*) printf "%s" x-access-token;; *) printf "%s" "$GITHUB_AUTOMATION_TOKEN";; esac\n', { mode: 0o700 });
        await run('git', ['clone', '--depth', '1', `https://github.com/${githubRepository}.git`, worktree], {
            cwd: parent,
            env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: '/tmp', GITHUB_AUTOMATION_TOKEN: token, GIT_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0' },
        });
        return;
    }
    await fs.cp(repository, worktree, {
        recursive: true,
        filter: source => !/(^|\/)(?:\.git|node_modules|dist|data|backups|\.env(?:\.|$)|guardrails\.env)(?:\/|$)/.test(source.replaceAll('\\', '/')),
    });
    await run('git', ['init', '-q'], { cwd: worktree });
    await run('git', ['config', 'user.name', 'Agent Dashboard'], { cwd: worktree });
    await run('git', ['config', 'user.email', 'agent@naturvitale.tech'], { cwd: worktree });
    await run('git', ['add', '-A'], { cwd: worktree });
    await run('git', ['commit', '-qm', 'sandbox baseline'], { cwd: worktree });
}

async function createWorktree(root, runId = randomUUID()) {
    const repository = path.resolve(root);
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'nv-coding-worktree-'));
    const worktree = path.join(parent, 'repo');
    const branch = safeBranch(runId);
    const inGit = await run('git', ['rev-parse', '--is-inside-work-tree'], { cwd: repository }).catch(() => null);
    let baseCommit;
    let isolatedFallback = false;
    if (inGit) {
        baseCommit = (await run('git', ['rev-parse', 'HEAD'], { cwd: repository })).stdout.trim();
        await run('git', ['worktree', 'add', '--detach', worktree, baseCommit], { cwd: repository });
        await run('git', ['switch', '-c', branch], { cwd: worktree });
    } else {
        isolatedFallback = true;
        await copyFallback(repository, worktree, parent);
        baseCommit = (await run('git', ['rev-parse', 'HEAD'], { cwd: worktree })).stdout.trim();
        await run('git', ['switch', '-c', branch], { cwd: worktree });
    }
    return { runId, repository, baseCommit, branch, worktree, parent, isolatedFallback };
}

async function status(workspace) {
    const [diff, nameStatus] = await Promise.all([
        run('git', ['diff', '--cached', '--binary'], { cwd: workspace.worktree }),
        run('git', ['status', '--short'], { cwd: workspace.worktree }),
    ]);
    return { diff: diff.stdout, status: nameStatus.stdout, changedFiles: nameStatus.stdout.split(/\r?\n/).filter(Boolean).map(line => line.slice(3)) };
}

async function commit(workspace, title) {
    await run('git', ['add', '-A'], { cwd: workspace.worktree });
    await run('git', ['commit', '-m', title, '-m', `Agent run ${workspace.runId}`], { cwd: workspace.worktree, env: { ...process.env, GIT_AUTHOR_NAME: 'Agent Dashboard', GIT_AUTHOR_EMAIL: 'agent@naturvitale.tech', GIT_COMMITTER_NAME: 'Agent Dashboard', GIT_COMMITTER_EMAIL: 'agent@naturvitale.tech' } });
    return (await run('git', ['rev-parse', 'HEAD'], { cwd: workspace.worktree })).stdout.trim();
}

async function promoteToGitHub(workspace, run, title) {
    const token = process.env.GITHUB_AUTOMATION_TOKEN;
    const repository = process.env.GITHUB_REPOSITORY;
    const base = process.env.GITHUB_BASE_BRANCH || 'main';
    if (process.env.GITHUB_PROMOTION_ENABLED !== 'true') {
        return { enabled: false, reason: 'GitHub-Promotion ist nicht explizit freigegeben.' };
    }
    if (process.env.GITHUB_BRANCH_PROTECTION_VERIFIED !== 'true') {
        return { enabled: false, reason: 'Branch Protection wurde nicht als aktiv verifiziert.' };
    }
    if (!token || !repository || !repository.includes('/')) {
        return { enabled: false, reason: 'GitHub-Promotion ist nicht konfiguriert.' };
    }
    const askpass = path.join(workspace.parent, 'git-askpass.sh');
    await fs.writeFile(askpass, '#!/bin/sh\ncase "$1" in *Username*) printf "%s" x-access-token;; *) printf "%s" "$GITHUB_AUTOMATION_TOKEN";; esac\n', { mode: 0o700 });
    const remote = `https://github.com/${repository}.git`;
    await run('git', ['push', '--set-upstream', remote, `${workspace.branch}:${workspace.branch}`], {
        cwd: workspace.worktree,
        env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: '/tmp', GITHUB_AUTOMATION_TOKEN: token, GIT_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0' },
    });
    const response = await fetch(`https://api.github.com/repos/${repository}/pulls`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'user-agent': 'naturvitale-agent-dashboard',
            'x-github-api-version': '2022-11-28',
            'content-type': 'application/json',
        },
        body: JSON.stringify({
            title: `Agent: ${title}`,
            head: workspace.branch,
            base,
            body: `Automatisch isoliert erstellt durch Admin Dev.\n\nRun: ${run.id}\nCommit: ${run.commitId || ''}\nKosten: ${run.costCents || 0} Cent\n\nBitte Diff und Checks vor dem Merge prüfen.`,
        }),
        signal: AbortSignal.timeout(30_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
        const message = body.message || `GitHub PR failed with ${response.status}`;
        if (response.status !== 422 || !String(message).toLowerCase().includes('already exists')) {
            throw new Error(message);
        }
        return { enabled: true, branch: workspace.branch, prCreated: false, message };
    }
    return { enabled: true, branch: workspace.branch, prCreated: true, number: body.number, url: body.html_url };
}

async function remove(workspace) {
    if (!workspace.isolatedFallback) {
        await run('git', ['worktree', 'remove', '--force', workspace.worktree], { cwd: workspace.repository }).catch(() => {});
    }
    await fs.rm(workspace.parent, { recursive: true, force: true });
}

async function rollbackPromotion(run) {
    const token = process.env.GITHUB_AUTOMATION_TOKEN;
    const repository = process.env.GITHUB_REPOSITORY;
    if (!token || !repository || !run?.promotion?.enabled) return { enabled: false, reason: 'Keine aktive Promotion vorhanden.' };
    const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'naturvitale-agent-dashboard' };
    const failures = [];
    let closed = false;
    let branchDeleted = false;
    if (run.promotion.number) {
        const response = await fetch(`https://api.github.com/repos/${repository}/pulls/${run.promotion.number}`, {
            method: 'PATCH', headers, body: JSON.stringify({ state: 'closed' }), signal: AbortSignal.timeout(30_000),
        });
        if (response.ok) closed = true;
        else failures.push(`PR close HTTP ${response.status}`);
    }
    if (run.worktreeBranch) {
        const response = await fetch(`https://api.github.com/repos/${repository}/git/refs/heads/${encodeURIComponent(run.worktreeBranch)}`, {
            method: 'DELETE', headers, signal: AbortSignal.timeout(30_000),
        });
        if (response.ok || response.status === 422 || response.status === 404) branchDeleted = true;
        else failures.push(`Branch delete HTTP ${response.status}`);
    }
    if (failures.length) throw new Error(`Rollback unvollständig: ${failures.join('; ')}`);
    return { enabled: true, closed, branchDeleted };
}

module.exports = { createWorktree, status, commit, promoteToGitHub, rollbackPromotion, remove, run };
