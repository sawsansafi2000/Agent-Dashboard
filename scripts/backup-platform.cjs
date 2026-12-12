'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const sqlite3 = require('sqlite3');

const backupDirectory = process.env.PLATFORM_BACKUP_DIRECTORY || '/backups';
const agentDatabase = process.env.AGENT_DATABASE_PATH || '/agent-data/dashboard.sqlite';
const caddyDirectory = process.env.CADDY_DATA_DIRECTORY || '/caddy-data/caddy';
const keyHex = process.env.PORTAL_BACKUP_KEY || '';
const retentionCount = Number(process.env.PLATFORM_BACKUP_RETENTION || 30);
const intervalMs = Number(process.env.PLATFORM_BACKUP_INTERVAL_MS || 24 * 60 * 60 * 1000);
const once = process.env.PLATFORM_BACKUP_ONCE === 'true';

if (!/^[a-f0-9]{64}$/i.test(keyHex)) throw new Error('PORTAL_BACKUP_KEY muss 64 Hexzeichen enthalten.');
if (!Number.isSafeInteger(retentionCount) || retentionCount < 1 || retentionCount > 365) throw new Error('PLATFORM_BACKUP_RETENTION muss zwischen 1 und 365 liegen.');
if (!Number.isSafeInteger(intervalMs) || intervalMs < 60_000) throw new Error('PLATFORM_BACKUP_INTERVAL_MS muss mindestens 60000 Millisekunden betragen.');

function run(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        execFile(command, args, options, (error, stdout, stderr) => error ? reject(new Error(stderr || error.message)) : resolve(stdout));
    });
}

function sqliteBackup(destination) {
    return new Promise((resolve, reject) => {
        const source = new sqlite3.Database(agentDatabase, sqlite3.OPEN_READONLY, openError => {
            if (openError) return reject(openError);
            const backup = source.backup(destination);
            backup.step(-1, stepError => backup.finish(finishError => source.close(closeError => {
                if (stepError) reject(stepError);
                else if (finishError) reject(finishError);
                else if (closeError) reject(closeError);
                else resolve();
            })));
        });
    });
}

async function encryptFile(source, destination) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
    const plaintext = await fs.readFile(source);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    await fs.writeFile(destination, Buffer.concat([Buffer.from('NVPLAT01'), iv, cipher.getAuthTag(), ciphertext]), { flag: 'wx', mode: 0o600 });
}

async function verifyEncrypted(source) {
    const encrypted = await fs.readFile(source);
    if (encrypted.subarray(0, 8).toString() !== 'NVPLAT01' || encrypted.length <= 36) throw new Error('Plattform-Backup-Header ist ungültig.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), encrypted.subarray(8, 20));
    decipher.setAuthTag(encrypted.subarray(20, 36));
    const plaintext = Buffer.concat([decipher.update(encrypted.subarray(36)), decipher.final()]);
    const verify = path.join(os.tmpdir(), `platform-verify-${crypto.randomUUID()}.tgz`);
    try {
        await fs.writeFile(verify, plaintext, { flag: 'wx', mode: 0o600 });
        const listing = await run('tar', ['-tzf', verify]);
        if (!listing.includes('agent/dashboard.sqlite') || !listing.includes('caddy/')) throw new Error('Plattform-Backup enthält nicht alle erwarteten Bestandteile.');
    } finally {
        await fs.rm(verify, { force: true });
    }
}

async function rotate() {
    const entries = await fs.readdir(backupDirectory, { withFileTypes: true });
    const backups = [];
    for (const entry of entries) {
        if (!entry.isFile() || !/^platform-.*\.tgz\.enc$/i.test(entry.name)) continue;
        backups.push({ fullPath: path.join(backupDirectory, entry.name), mtime: (await fs.stat(path.join(backupDirectory, entry.name))).mtimeMs });
    }
    backups.sort((a, b) => b.mtime - a.mtime);
    for (const old of backups.slice(retentionCount)) await fs.unlink(old.fullPath);
}

async function createBackup() {
    await fs.mkdir(backupDirectory, { recursive: true, mode: 0o700 });
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'platform-backup-'));
    const stagedAgent = path.join(work, 'agent', 'dashboard.sqlite');
    const archive = path.join(work, 'platform.tgz');
    const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const final = path.join(backupDirectory, `platform-${timestamp}-${crypto.randomUUID()}.tgz.enc`);
    const temp = `${final}.tmp`;
    try {
        await fs.mkdir(path.dirname(stagedAgent), { recursive: true, mode: 0o700 });
        await sqliteBackup(stagedAgent);
        await fs.cp(caddyDirectory, path.join(work, 'caddy'), { recursive: true });
        await run('tar', ['-czf', archive, '-C', work, 'agent', 'caddy']);
        await encryptFile(archive, temp);
        await verifyEncrypted(temp);
        await fs.rename(temp, final);
        await fs.chmod(final, 0o644);
        await rotate();
        console.log(`[Platform Backup] encrypted platform backup created: ${path.basename(final)}`);
    } finally {
        await fs.rm(work, { recursive: true, force: true });
        await fs.rm(temp, { force: true });
    }
}

async function main() {
    do {
        let delay = intervalMs;
        try { await createBackup(); } catch (error) {
            console.error('[Platform Backup] backup failed:', error.message);
            if (once) process.exitCode = 1;
            else delay = Math.min(intervalMs, 5 * 60 * 1000);
        }
        if (!once) await new Promise(resolve => setTimeout(resolve, delay));
    } while (!once);
}

if (require.main === module) main().catch(error => { console.error('[Platform Backup] process failed:', error.message); process.exitCode = 1; });

module.exports = { createBackup, verifyEncrypted, sqliteBackup, encryptFile };
