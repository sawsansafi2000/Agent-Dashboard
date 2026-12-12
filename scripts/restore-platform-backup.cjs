'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const sqlite3 = require('sqlite3');

function run(command, args) {
    return new Promise((resolve, reject) => execFile(command, args, (error, stdout, stderr) => error ? reject(new Error(stderr || error.message)) : resolve(stdout)));
}

async function checkSqlite(file) {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY);
    try {
        const row = await new Promise((resolve, reject) => db.get('PRAGMA integrity_check', (error, value) => error ? reject(error) : resolve(value)));
        if (!row || row.integrity_check !== 'ok') throw new Error('Agenten-SQLite-Integritätsprüfung fehlgeschlagen.');
    } finally {
        await new Promise(resolve => db.close(resolve));
    }
}

async function restorePlatformBackup(source, destination, keyHex) {
    if (!/^[a-f0-9]{64}$/i.test(keyHex || '')) throw new Error('PORTAL_BACKUP_KEY ist ungültig.');
    await fs.access(source);
    await fs.mkdir(destination, { recursive: false, mode: 0o700 });
    const encrypted = await fs.readFile(source);
    if (encrypted.subarray(0, 8).toString() !== 'NVPLAT01' || encrypted.length <= 36) throw new Error('Plattform-Backup-Header ist ungültig.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), encrypted.subarray(8, 20));
    decipher.setAuthTag(encrypted.subarray(20, 36));
    const archive = path.join(destination, 'platform.tgz');
    await fs.writeFile(archive, Buffer.concat([decipher.update(encrypted.subarray(36)), decipher.final()]), { flag: 'wx', mode: 0o600 });
    await run('tar', ['-xzf', archive, '-C', destination]);
    await fs.rm(archive, { force: true });
    await checkSqlite(path.join(destination, 'agent', 'dashboard.sqlite'));
    const caddy = await fs.stat(path.join(destination, 'caddy'));
    if (!caddy.isDirectory()) throw new Error('Caddy-Zustand fehlt im Plattform-Backup.');
}

if (require.main === module) {
    const [source, destination] = process.argv.slice(2);
    if (!source || !destination) throw new Error('Aufruf: node scripts/restore-platform-backup.cjs <backup.enc> <neuer-zielordner>');
    restorePlatformBackup(source, destination, process.env.PORTAL_BACKUP_KEY).then(() => console.log(`[Platform Restore] restored and verified: ${destination}`)).catch(error => { console.error('[Platform Restore]', error.message); process.exitCode = 1; });
}

module.exports = { restorePlatformBackup, checkSqlite };
