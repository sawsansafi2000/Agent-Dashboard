'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');

const deniedSegments = new Set(['.git', 'node_modules', 'dist', 'data', 'backups']);
const deniedNames = new Set(['.env', '.env.local', '.env.production', 'guardrails.env']);
const allowedExtensions = new Set(['.cjs', '.mjs', '.js', '.ts', '.tsx', '.jsx', '.json', '.md', '.html', '.css', '.yml', '.yaml', '.toml', '.txt', '.ejs']);
const validationCommands = Object.freeze({
    build: { command: 'npm', args: ['run', 'build'], timeoutMs: 180_000 },
    test: { command: 'npm', args: ['test'], timeoutMs: 240_000 },
    typecheck: { command: 'npm', args: ['run', 'typecheck'], timeoutMs: 180_000 },
    'dashboard-build': { command: 'npm', args: ['--prefix', 'agent-dashboard', 'run', 'build'], timeoutMs: 180_000 },
});

function workspaceRoot() {
    return path.resolve(process.env.ADMIN_DEV_WORKSPACE_ROOT || path.join(__dirname, '..'));
}

function normalizeRelative(input) {
    if (typeof input !== 'string' || input.length > 500 || input.includes('\0') || input.includes('\\')) {
        throw requestError(400, 'Ungültiger Projektpfad.');
    }
    const normalized = input.replace(/^\/+/, '').replace(/\/+/g, '/');
    const segments = normalized.split('/').filter(Boolean);
    if (segments.some(segment => segment === '..' || segment === '.' || segment.startsWith('.env') || deniedSegments.has(segment))) {
        throw requestError(403, 'Dieser Projektpfad ist aus Sicherheitsgründen gesperrt.');
    }
    if (segments.length && deniedNames.has(segments.at(-1))) throw requestError(403, 'Geheimnisdateien sind gesperrt.');
    return segments.join('/');
}

function requestError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

async function resolveWorkspacePath(relativePath, requireExisting = true) {
    const relative = normalizeRelative(relativePath || '');
    const root = workspaceRoot();
    const realRoot = await fs.realpath(root).catch(() => null);
    if (!realRoot) throw requestError(503, 'Arbeitsbereich ist nicht verfügbar.');
    const candidate = path.join(realRoot, relative);
    if (!candidate.startsWith(`${realRoot}${path.sep}`) && candidate !== realRoot) throw requestError(403, 'Pfad liegt außerhalb des Arbeitsbereichs.');
    if (requireExisting) {
        const real = await fs.realpath(candidate).catch(() => null);
        if (!real || (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`))) throw requestError(404, 'Datei oder Ordner wurde nicht gefunden.');
        const stat = await fs.lstat(candidate);
        if (stat.isSymbolicLink()) throw requestError(403, 'Symbolische Verknüpfungen sind gesperrt.');
        return { absolute: real, relative };
    }
    const parent = await fs.realpath(path.dirname(candidate)).catch(() => null);
    if (!parent || (parent !== realRoot && !parent.startsWith(`${realRoot}${path.sep}`))) throw requestError(403, 'Übergeordneter Ordner ist nicht vorhanden.');
    return { absolute: candidate, relative };
}

async function listWorkspace(relativePath = '') {
    const resolved = await resolveWorkspacePath(relativePath);
    const stat = await fs.stat(resolved.absolute);
    if (!stat.isDirectory()) throw requestError(400, 'Der Pfad ist kein Ordner.');
    const entries = await fs.readdir(resolved.absolute, { withFileTypes: true });
    return entries
        .filter(entry => !deniedSegments.has(entry.name) && !entry.isSymbolicLink() && !entry.name.startsWith('.env') && !deniedNames.has(entry.name))
        .map(entry => ({
            name: entry.name,
            path: path.posix.join(resolved.relative, entry.name),
            type: entry.isDirectory() ? 'directory' : 'file',
        }))
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1));
}

function contentRevision(content) {
    return crypto.createHash('sha256').update(content).digest('hex');
}

async function readWorkspaceFile(relativePath) {
    const resolved = await resolveWorkspacePath(relativePath);
    const stat = await fs.stat(resolved.absolute);
    if (!stat.isFile()) throw requestError(400, 'Der Pfad ist keine Datei.');
    if (stat.size > 512 * 1024) throw requestError(413, 'Die Datei ist größer als 512 KiB.');
    if (!allowedExtensions.has(path.extname(resolved.absolute).toLowerCase())) throw requestError(403, 'Dieser Dateityp ist gesperrt.');
    const content = await fs.readFile(resolved.absolute, 'utf8');
    if (content.includes('\0')) throw requestError(415, 'Binärdateien werden nicht unterstützt.');
    return { path: resolved.relative, content, revision: contentRevision(content) };
}

async function readWorkspaceFileBefore(relativePath) {
    const result = await readWorkspaceFile(relativePath).catch(error => {
        if (error.statusCode === 404) return { content: '' };
        throw error;
    });
    return result.content;
}

async function writeWorkspaceFile(relativePath, content, expectedRevision = undefined) {
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > 512 * 1024) {
        throw requestError(413, 'Der Dateiinhalt ist auf 512 KiB begrenzt.');
    }
    const resolved = await resolveWorkspacePath(relativePath, false);
    if (!allowedExtensions.has(path.extname(resolved.absolute).toLowerCase())) throw requestError(403, 'Dieser Dateityp ist gesperrt.');
    const existing = await fs.readFile(resolved.absolute, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
    });
    if (expectedRevision !== undefined && expectedRevision !== contentRevision(existing)) {
        throw requestError(409, 'Die Datei wurde seit dem Öffnen geändert. Lade sie neu, bevor du speicherst.');
    }
    const temp = `${resolved.absolute}.${crypto.randomUUID()}.tmp`;
    try {
        await fs.writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        await fs.rename(temp, resolved.absolute);
    } catch (error) {
        await fs.rm(temp, { force: true });
        throw error;
    }
    return { path: resolved.relative, bytes: Buffer.byteLength(content, 'utf8'), revision: contentRevision(content) };
}

async function deleteWorkspaceFile(relativePath) {
    const resolved = await resolveWorkspacePath(relativePath);
    const stat = await fs.stat(resolved.absolute);
    if (!stat.isFile()) throw requestError(400, 'Der Pfad ist keine Datei.');
    if (!allowedExtensions.has(path.extname(resolved.absolute).toLowerCase())) throw requestError(403, 'Dieser Dateityp ist gesperrt.');
    await fs.unlink(resolved.absolute);
    return { path: resolved.relative };
}

async function searchWorkspace(query, relativePath = '') {
    const term = typeof query === 'string' ? query.trim() : '';
    if (!term || term.length > 200) throw requestError(400, 'Suchbegriff muss 1 bis 200 Zeichen lang sein.');
    const resolved = await resolveWorkspacePath(relativePath);
    const matches = [];
    let visited = 0;
    async function walk(directory, relative) {
        if (matches.length >= 100 || visited >= 500) return;
        const entries = await fs.readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
            if (visited >= 500 || matches.length >= 100) break;
            if (entry.isSymbolicLink() || deniedSegments.has(entry.name) || entry.name.startsWith('.env') || deniedNames.has(entry.name)) continue;
            const child = path.join(directory, entry.name);
            const childRelative = path.posix.join(relative, entry.name);
            if (entry.isDirectory()) {
                await walk(child, childRelative);
                continue;
            }
            if (!allowedExtensions.has(path.extname(entry.name).toLowerCase())) continue;
            visited += 1;
            const stat = await fs.stat(child);
            if (stat.size > 256 * 1024) continue;
            const content = await fs.readFile(child, 'utf8');
            const lines = content.split(/\r?\n/);
            for (let index = 0; index < lines.length && matches.length < 100; index += 1) {
                if (lines[index].includes(term)) matches.push({ path: childRelative, line: index + 1, text: lines[index].slice(0, 500) });
            }
        }
    }
    await walk(resolved.absolute, resolved.relative);
    return { query: term, matches, truncated: matches.length >= 100 || visited >= 500 };
}

async function createWorkspaceDirectory(relativePath) {
    const relative = normalizeRelative(relativePath);
    const root = await fs.realpath(workspaceRoot());
    const candidate = path.join(root, relative);
    if (!candidate.startsWith(`${root}${path.sep}`)) throw requestError(403, 'Pfad liegt außerhalb des Arbeitsbereichs.');
    const parent = path.dirname(candidate);
    const realParent = await fs.realpath(parent).catch(() => null);
    if (!realParent || (realParent !== root && !realParent.startsWith(`${root}${path.sep}`))) {
        throw requestError(403, 'Übergeordneter Ordner ist nicht vorhanden.');
    }
    await fs.mkdir(candidate, { mode: 0o700 });
    return { path: relative, type: 'directory' };
}

function runValidation(key) {
    const spec = validationCommands[key];
    if (!spec) throw requestError(400, 'Unbekannte Validierung.');
    return new Promise((resolve, reject) => {
        const child = spawn(spec.command, spec.args, {
            cwd: workspaceRoot(),
            env: { ...process.env, CI: 'true', npm_config_update_notifier: 'false' },
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: false,
        });
        let output = '';
        let settled = false;
        const append = chunk => {
            if (output.length < 1_000_000) output += chunk.toString().slice(0, 1_000_000 - output.length);
        };
        child.stdout.on('data', append);
        child.stderr.on('data', append);
        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            if (!settled) {
                settled = true;
                reject(Object.assign(new Error('Validierung wurde nach Ablauf des Zeitlimits beendet.'), { statusCode: 504 }));
            }
        }, spec.timeoutMs);
        child.once('error', error => {
            clearTimeout(timer);
            if (!settled) { settled = true; reject(error); }
        });
        child.once('close', (code, signal) => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            resolve({ command: key, exitCode: code, signal, output });
        });
    });
}

module.exports = {
    listWorkspace,
    readWorkspaceFile,
    readWorkspaceFileBefore,
    writeWorkspaceFile,
    deleteWorkspaceFile,
    createWorkspaceDirectory,
    searchWorkspace,
    runValidation,
    validationCommands,
};
