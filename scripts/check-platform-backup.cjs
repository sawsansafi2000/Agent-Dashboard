'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { verifyEncrypted } = require('./backup-platform.cjs');

async function checkPlatformBackup(directory, intervalMs, now = Date.now()) {
    const maxAge = intervalMs + Math.max(10 * 60_000, Math.ceil(intervalMs * 0.1));
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const candidates = [];
    for (const entry of entries) {
        if (!entry.isFile() || !/^platform-.*\.tgz\.enc$/i.test(entry.name)) continue;
        const info = await fs.stat(path.join(directory, entry.name));
        if (info.size > 36 && info.mtimeMs <= now && now - info.mtimeMs <= maxAge) candidates.push({ path: path.join(directory, entry.name), mtimeMs: info.mtimeMs });
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (!candidates.length) throw new Error('Kein aktuelles verschlüsseltes Plattform-Backup gefunden.');
    await verifyEncrypted(candidates[0].path);
}

if (require.main === module) checkPlatformBackup(process.env.PLATFORM_BACKUP_DIRECTORY || '/backups', Number(process.env.PLATFORM_BACKUP_INTERVAL_MS || 86_400_000))
    .catch(error => { console.error('[Platform Backup Health]', error.message); process.exitCode = 1; });

module.exports = { checkPlatformBackup };
