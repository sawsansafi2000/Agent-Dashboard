'use strict';

const crypto = require('node:crypto');
const { readWorkspaceFile } = require('./adminDevWorkspace.cjs');
const { runSandboxed } = require('./codingSandbox.cjs');
const gitWorkspace = require('./gitCodingWorkspace.cjs');
const { applyPatch, validateUnifiedDiff } = require('./patchEngine.cjs');

function requestError(statusCode, message) {
    const error = new Error(message); error.statusCode = statusCode; return error;
}

function normalizeTask(input) {
    const title = typeof input?.title === 'string' ? input.title.trim() : '';
    const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
    const mode = input?.mode === 'local' ? 'local' : 'deterministic';
    if (title.length < 3 || title.length > 160) throw requestError(400, 'Titel muss 3 bis 160 Zeichen lang sein.');
    if (prompt.length < 10 || prompt.length > 12_000) throw requestError(400, 'Aufgabe muss 10 bis 12000 Zeichen lang sein.');
    return { title, prompt, mode };
}

function inferFiles(prompt) {
    const matches = [...prompt.matchAll(/(?:^|\s)([A-Za-z0-9_.\-/]+\.(?:tsx|jsx|cjs|mjs|html|css|ejs|json|yaml|yml|ts|js|md))(?=\s|$|[),.;:!?])/g)].map(item => item[1]);
    const lower = String(prompt).toLowerCase();
    const contextualFiles = [
        [/kinderserie|video.*serie|serien.*video|render|ffmpeg|charakter/, ['portal/videoSeries.cjs', 'portal/videoSeries.test.cjs']],
        [/dashboard|nutz(er|eransicht)|landing|oberfläche|design|ui\b|frontend/, ['portal/index.html']],
        [/universal.*agent|copilot|browser.*begleit|browser-agent/, ['portal/universalAgent.cjs', 'portal/server.cjs', 'portal/index.html']],
        [/admin|owner|intern|programmi|coding-agent/, ['public/admin-dev.html', 'src/server.cjs', 'src/codingAgent.cjs']],
        [/stripe|zahlung|checkout|connect|auszahlung|30\/70/, ['portal/server.cjs', 'test/portal.integration.test.cjs']],
        [/social|facebook|instagram|youtube|tiktok|twitter|publiz/, ['portal/socialAutomation.cjs', 'portal/server.cjs']],
        [/deployment|produktiv|docker|caddy|server/, ['compose.yaml', 'Dockerfile', 'deploy/Caddyfile', '.github/workflows/ci.yml']],
    ];
    for (const [pattern, files] of contextualFiles) if (pattern.test(lower)) matches.push(...files);
    return [...new Set(matches)].slice(0, 20);
}

async function runLocalModel(prompt) {
    const baseUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
    const model = process.env.OLLAMA_CODER_MODEL || 'qwen2.5-coder:0.5b';
    const provider = process.env.LOCAL_CODER_PROVIDER || 'ollama';
    const isLlamaCpp = provider === 'llama-cpp';
    const response = await fetch(`${baseUrl}${isLlamaCpp ? '/completion' : '/api/generate'}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(isLlamaCpp
            ? { prompt, n_predict: 2048, temperature: 0, stream: false }
            : { model, prompt, stream: false, options: { temperature: 0 } }),
        signal: AbortSignal.timeout(120_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw requestError(503, body.error || body.message || `Lokales Modell nicht verfügbar (HTTP ${response.status}).`);
    const output = isLlamaCpp ? body.content : body.response;
    return { response: typeof output === 'string' ? output : '', model, costCents: 0 };
}

async function verifySourceRevisions(contexts) {
    for (const item of contexts) {
        const current = await readWorkspaceFile(item.path).catch(() => null);
        if (!current || current.revision !== item.revision) {
            throw requestError(409, `Datei ${item.path} wurde seit der Planung geändert; Lauf muss neu geplant werden.`);
        }
    }
}

async function executeCodingTask(input) {
    const task = normalizeTask(input);
    const files = inferFiles(task.prompt);
    const contexts = [];
    for (const file of files) {
        const read = await readWorkspaceFile(file).catch(() => null);
        if (read) contexts.push({ path: read.path, content: read.content.slice(0, 20_000), revision: read.revision });
    }
    const contextText = contexts.map(item => `FILE ${item.path}\n${item.content}`).join('\n\n');
    const plan = [
        `Kontext für ${task.title} erfassen.`,
        'Änderung ausschließlich als prüfbaren Patch formulieren.',
        'Änderungsset in isolierter Sandbox prüfen.',
        'Diff und Validierung vor Freigabe anzeigen.',
    ];
    let proposedPatch = '';
    let model = 'deterministic';
    let costCents = 0;
    if (task.mode === 'local') {
        const result = await runLocalModel([
            'Du bist ein vorsichtiger Coding-Agent. Antworte ausschließlich mit einem unified diff oder mit NO_CHANGES.',
            `Aufgabe: ${task.prompt}`,
            `Aktueller Kontext:\n${contextText || '(keine expliziten Dateien)'}`,
        ].join('\n\n'));
        proposedPatch = result.response;
        model = result.model;
        costCents = result.costCents;
    } else {
        proposedPatch = [
            '# Deterministischer Plan',
            `# Titel: ${task.title}`,
            `# Dateien: ${contexts.map(item => item.path).join(', ') || 'keine expliziten Dateipfade'}`,
            '',
            task.prompt,
        ].join('\n');
    }
    return {
        id: crypto.randomUUID(),
        title: task.title,
        prompt: task.prompt,
        mode: task.mode,
        model,
        costCents,
        externalModelCalls: task.mode === 'local' ? 1 : 0,
        plan,
        proposedPatch,
        sourceRevisions: contexts.map(item => ({ path: item.path, revision: item.revision })),
        status: 'awaiting_approval',
    };
}

async function executeAutonomously(root, run, maxRepairs = 1) {
    if (!run || run.status !== 'awaiting_approval') throw requestError(409, 'Lauf ist nicht freigabebereit.');
    const plannedContexts = [];
    for (const item of run.sourceRevisions || []) {
        const current = await readWorkspaceFile(item.path).catch(() => null);
        if (current) plannedContexts.push({ path: item.path, revision: current.revision });
    }
    for (const item of run.sourceRevisions || []) {
        const current = plannedContexts.find(candidate => candidate.path === item.path);
        if (!current || current.revision !== item.revision) throw requestError(409, `Datei ${item.path} ist seit der Planung veraltet.`);
    }
    const workspace = await createRunWorkspace(root, run.id);
    const validations = [];
    try {
        validateUnifiedDiff(run.proposedPatch);
        const files = await applyPatch(workspace.worktree, run.proposedPatch);
        let validation = await runSandboxed(workspace.worktree, 'npm', ['run', 'build'], 240_000);
        validations.push(validation);
        if (validation.exitCode !== 0 && maxRepairs > 0 && run.mode === 'local') {
            const repairPrompt = `Vorheriger Patch:\n${run.proposedPatch}\n\nBuildfehler:\n${validation.output.slice(-12_000)}\n\nLiefere nur den korrigierten vollständigen unified diff.`;
            const repair = await runLocalModel(repairPrompt);
            run.proposedPatch = repair.response;
            await gitWorkspace.run('git', ['reset', '--hard', workspace.baseCommit], { cwd: workspace.worktree });
            await applyPatch(workspace.worktree, run.proposedPatch);
            validation = await runSandboxed(workspace.worktree, 'npm', ['run', 'build'], 240_000);
            validations.push(validation);
        }
        if (validation.exitCode !== 0) return { ...run, files, worktreeBranch: workspace.branch, status: 'failed', validations };
        const checks = [
            ['tests', 'npm', ['test'], 300_000],
            ['nested-build', 'npm', ['--prefix', 'agent-dashboard', 'run', 'build'], 240_000],
        ];
        for (const [, command, args, timeout] of checks) {
            const result = await runSandboxed(workspace.worktree, command, args, timeout);
            validations.push(result);
            if (result.exitCode !== 0) return { ...run, files, worktreeBranch: workspace.branch, status: 'failed', validations };
        }
        await gitWorkspace.run('git', ['add', '-A'], { cwd: workspace.worktree });
        const diff = await gitWorkspace.status(workspace);
        const changedTests = files.filter(file => /(^|\/)test(s)?\//.test(file) || /\.test\.[^.]+$/.test(file));
        const committed = { ...run, files, changedTests, requiresManualReview: changedTests.length > 0,
            worktreeBranch: workspace.branch, baseCommit: workspace.baseCommit,
            isolatedFallback: workspace.isolatedFallback, status: 'ready_for_review', diff: diff.diff, validations };
        committed.commitId = await gitWorkspace.commit(workspace, `agent: ${run.title}`);
        committed.promotion = committed.requiresManualReview
            ? { enabled: false, reason: 'Änderungen an Tests erfordern vor Promotion eine manuelle Review.' }
            : await gitWorkspace.promoteToGitHub(workspace, committed, run.title);
        return committed;
    } finally {
        await gitWorkspace.remove(workspace);
    }
}

async function createRunWorkspace(root, runId) {
    return gitWorkspace.createWorktree(root, runId);
}

module.exports = { executeCodingTask, executeAutonomously, normalizeTask, inferFiles, runLocalModel, createRunWorkspace };
