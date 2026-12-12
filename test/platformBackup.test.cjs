'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { spawn } = require('node:child_process');
const test = require('node:test');
const { once } = require('node:events');
const { restorePlatformBackup } = require('../scripts/restore-platform-backup.cjs');

test('platform backup encrypts and verifies agent and Caddy state', { timeout: 30_000 }, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nv-platform-backup-'));
    try {
        const agentDir = path.join(root, 'agent');
        const caddyDir = path.join(root, 'caddy', 'certificates');
        const backups = path.join(root, 'backups');
        await fs.mkdir(agentDir, { recursive: true });
        await fs.mkdir(caddyDir, { recursive: true });
        await fs.mkdir(backups, { recursive: true });
        const databasePath = path.join(agentDir, 'dashboard.sqlite');
        const db = new sqlite3.Database(databasePath);
        await new Promise((resolve, reject) => db.run('CREATE TABLE audit(id INTEGER PRIMARY KEY, message TEXT)', error => error ? reject(error) : resolve()));
        await new Promise((resolve, reject) => db.run('INSERT INTO audit(message) VALUES (?)', ['backup verified'], error => error ? reject(error) : resolve()));
        await new Promise(resolve => db.close(resolve));
        await fs.writeFile(path.join(caddyDir, 'account.key'), 'encrypted-test-state', { mode: 0o600 });
        const env = {
            ...process.env,
            AGENT_DATABASE_PATH: databasePath,
            CADDY_DATA_DIRECTORY: path.join(root, 'caddy'),
            PLATFORM_BACKUP_DIRECTORY: backups,
            PORTAL_BACKUP_KEY: '0123456789abcdef'.repeat(4),
            PLATFORM_BACKUP_ONCE: 'true',
        };
        const child = spawn(process.execPath, [path.join(__dirname, '../scripts/backup-platform.cjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = ''; child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
        const [code] = await once(child, 'close');
        assert.equal(code, 0, output);
        const files = (await fs.readdir(backups)).filter(name => name.endsWith('.enc'));
        assert.equal(files.length, 1);
        assert.match(files[0], /^platform-/);
        const payload = await fs.readFile(path.join(backups, files[0]));
        assert.equal(payload.subarray(0, 8).toString(), 'NVPLAT01');
        const restoreDirectory = path.join(root, 'restored');
        await restorePlatformBackup(path.join(backups, files[0]), restoreDirectory, env.PORTAL_BACKUP_KEY);
        assert.equal(await fs.readFile(path.join(restoreDirectory, 'caddy', 'certificates', 'account.key'), 'utf8'), 'encrypted-test-state');
        const restoredDb = new sqlite3.Database(path.join(restoreDirectory, 'agent', 'dashboard.sqlite'), sqlite3.OPEN_READONLY);
        const restored = await new Promise((resolve, reject) => restoredDb.get('SELECT message FROM audit', (error, row) => error ? reject(error) : resolve(row)));
        await new Promise(resolve => restoredDb.close(resolve));
        assert.equal(restored.message, 'backup verified');
        const health = spawn(process.execPath, [path.join(__dirname, '../scripts/check-platform-backup.cjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        const [healthCode] = await once(health, 'close');
        assert.equal(healthCode, 0);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
