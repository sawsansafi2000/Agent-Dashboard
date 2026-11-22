'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { restoreBackup } = require('./restore-portal-backup.cjs');

async function checkBackup(directory, intervalMs, now = Date.now(), backupKey = process.env.PORTAL_BACKUP_KEY || '') {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 60_000) {
        throw new Error('PORTAL_BACKUP_INTERVAL_MS muss mindestens 60000 Millisekunden betragen.');
    }
    const maxAge = intervalMs + Math.max(10 * 60_000, Math.ceil(intervalMs * 0.1));
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const candidates = [];
    for (const entry of entries) {
        if (!entry.isFile() || !/^portal-\d{8}T\d{6}Z-[a-f0-9-]+\.sqlite\.enc$/i.test(entry.name)) continue;
        const info = await fs.stat(path.join(directory, entry.name));
        if (info.size > 37 && info.mtimeMs <= now && now - info.mtimeMs <= maxAge) {
            candidates.push({ path: path.join(directory, entry.name), mtimeMs: info.mtimeMs });
        }
    }
    candidates.sort((left, right) => right.mtimeMs - left.mtimeMs);
    if (!candidates.length) throw new Error('Kein aktuelles verschlüsseltes Portal-Backup gefunden.');
    if (!backupKey) return;
    if (!/^[a-f0-9]{64}$/i.test(backupKey)) throw new Error('PORTAL_BACKUP_KEY ist für die Backup-Prüfung ungültig.');
    const restorePath = path.join(os.tmpdir(), `portal-backup-health-${process.pid}-${Date.now()}.sqlite`);
    try {
        await restoreBackup(candidates[0].path, restorePath, backupKey, { mode: '0600' });
    } finally {
        await fs.rm(restorePath, { force: true });
    }
}

if (require.main === module) {
    checkBackup(
        process.env.PORTAL_BACKUP_DIRECTORY || '/backups',
        Number(process.env.PORTAL_BACKUP_INTERVAL_MS || 24 * 60 * 60 * 1000),
    ).catch(error => {
        console.error('[Portal Backup Health]', error.message);
        process.exitCode = 1;
    });
}

module.exports = { checkBackup };
