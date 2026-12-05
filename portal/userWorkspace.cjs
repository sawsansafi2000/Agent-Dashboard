'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const ALLOWED_EXTENSIONS = new Set(['.js','.mjs','.cjs','.ts','.tsx','.jsx','.json','.md','.html','.css','.yml','.yaml','.toml','.txt','.sql','.py']);
const BLOCKED_FILES = new Set(['.env','.env.local','.env.production','guardrails.env']);
const MAX_FILE_BYTES = 512 * 1024;

function requestError(statusCode, message) { const error = new Error(message); error.statusCode = statusCode; return error; }
function projectRoot(base, userId, projectId) { return path.join(base, String(userId), String(projectId)); }
function normalizePath(input) {
    if (typeof input !== 'string' || input.length > 500 || input.includes('\0') || input.includes('\\')) throw requestError(400, 'Ungültiger Dateipfad.');
    const parts = input.replace(/^\/+/, '').replace(/\/{2,}/g, '/').split('/').filter(Boolean);
    if (parts.some(part => part === '..' || part === '.' || part === '.git' || part === 'node_modules' || part.startsWith('.env'))) throw requestError(403, 'Dieser Dateipfad ist gesperrt.');
    const result = parts.join('/');
    if (BLOCKED_FILES.has(parts.at(-1))) throw requestError(403, 'Secret-Dateien sind gesperrt.');
    return result;
}
async function ensureRoot(root) { await fs.mkdir(root, { recursive: true, mode: 0o700 }); return fs.realpath(root); }
async function resolveFile(root, relative, existing = true) {
    const clean = normalizePath(relative);
    const realRoot = await ensureRoot(root);
    const candidate = path.join(realRoot, clean);
    if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) throw requestError(403, 'Datei liegt außerhalb des Projekts.');
    if (existing) {
        const real = await fs.realpath(candidate).catch(() => null);
        if (!real || !real.startsWith(`${realRoot}${path.sep}`)) throw requestError(404, 'Datei nicht gefunden.');
        const stat = await fs.lstat(candidate);
        if (stat.isSymbolicLink() || !stat.isFile()) throw requestError(403, 'Dieser Pfad ist keine reguläre Datei.');
        return { absolute: real, relative: clean };
    }
    await fs.mkdir(path.dirname(candidate), { recursive: true, mode: 0o700 });
    return { absolute: candidate, relative: clean };
}
function revision(content) { return crypto.createHash('sha256').update(content).digest('hex'); }
async function list(root) {
    const realRoot = await ensureRoot(root); const out = [];
    async function walk(directory, relative = '') {
        if (out.length >= 500) return;
        const entries = await fs.readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
            if (out.length >= 500 || entry.isSymbolicLink() || entry.name === '.git' || entry.name === 'node_modules') continue;
            const child = path.join(directory, entry.name); const childRelative = path.posix.join(relative, entry.name);
            if (entry.isDirectory()) { out.push({ path: childRelative, type: 'directory' }); await walk(child, childRelative); }
            else if (ALLOWED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) { const stat = await fs.stat(child); out.push({ path: childRelative, type: 'file', bytes: stat.size }); }
        }
    }
    await walk(realRoot); return out.sort((a,b) => a.path.localeCompare(b.path));
}
async function read(root, relative) {
    const resolved = await resolveFile(root, relative);
    if (!ALLOWED_EXTENSIONS.has(path.extname(resolved.absolute).toLowerCase())) throw requestError(403, 'Dateityp ist gesperrt.');
    const stat = await fs.stat(resolved.absolute); if (stat.size > MAX_FILE_BYTES) throw requestError(413, 'Datei ist größer als 512 KiB.');
    const content = await fs.readFile(resolved.absolute, 'utf8'); if (content.includes('\0')) throw requestError(415, 'Binärdateien werden nicht unterstützt.');
    return { path: resolved.relative, content, revision: revision(content) };
}
async function write(root, relative, content, expectedRevision) {
    if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_FILE_BYTES) throw requestError(413, 'Dateiinhalt ist auf 512 KiB begrenzt.');
    const resolved = await resolveFile(root, relative, false);
    if (!ALLOWED_EXTENSIONS.has(path.extname(resolved.absolute).toLowerCase())) throw requestError(403, 'Dateityp ist gesperrt.');
    const previous = await fs.readFile(resolved.absolute, 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error));
    if (expectedRevision !== undefined && expectedRevision !== revision(previous)) throw requestError(409, 'Datei wurde geändert. Bitte neu laden.');
    const temp = `${resolved.absolute}.${crypto.randomUUID()}.tmp`;
    try { await fs.writeFile(temp, content, { flag: 'wx', mode: 0o600 }); await fs.rename(temp, resolved.absolute); } catch (error) { await fs.rm(temp, { force: true }); throw error; }
    return { path: resolved.relative, revision: revision(content), bytes: Buffer.byteLength(content) };
}
async function remove(root, relative) { const resolved = await resolveFile(root, relative); await fs.unlink(resolved.absolute); return { path: resolved.relative }; }
async function search(root, query) {
    const term = String(query || '').trim(); if (!term || term.length > 200) throw requestError(400, 'Suchbegriff muss 1 bis 200 Zeichen lang sein.');
    const files = (await list(root)).filter(item => item.type === 'file' && item.bytes <= 256 * 1024); const results = [];
    for (const file of files) {
        const data = await read(root, file.path); const lines = data.content.split(/\r?\n/);
        lines.forEach((line, index) => { if (results.length < 100 && line.toLowerCase().includes(term.toLowerCase())) results.push({ path: file.path, line: index + 1, text: line.slice(0, 300) }); });
    }
    return results;
}
module.exports = { projectRoot, normalizePath, list, read, write, remove, search, requestError };
