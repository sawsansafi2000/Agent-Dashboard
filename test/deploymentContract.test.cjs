'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');

async function read(path) { return fs.readFile(path, 'utf8'); }

test('production Compose and Caddy routes match the documented topology', async () => {
    const [compose, caddy, dockerfile, example, entrypoint, portalServer] = await Promise.all([
        read('compose.yaml'), read('deploy/Caddyfile'), read('Dockerfile'), read('.env.example'), read('deploy/docker-entrypoint.sh'), read('portal/server.cjs'),
    ]);
    for (const service of ['portal:', 'portal-egress-proxy:', 'portal-backup:', 'platform-backup:', 'portal-offsite-backup:', 'llama-coder:', 'app:', 'caddy:']) {
        assert.match(compose, new RegExp(`^  ${service.replace(':', '\\:')}`, 'm'));
    }
    assert.match(compose, /LOCAL_CODER_PROVIDER: \$\{LOCAL_CODER_PROVIDER:-llama-cpp\}/);
    assert.match(compose, /OLLAMA_BASE_URL: \$\{OLLAMA_BASE_URL:-http:\/\/llama-coder:11434\}/);
    assert.match(compose, /llama-coder:\s*\n\s*condition: service_healthy/);
    assert.match(compose, /CODING_SANDBOX_ENGINE: \$\{CODING_SANDBOX_ENGINE:-docker\}/);
    assert.match(compose, /docker.sock:\/var\/run\/docker.sock/);
    assert.match(compose, /PORTAL_EGRESS_PROXY_URL: http:\/\/portal-egress-proxy:3128/);
    assert.match(compose, /AGENT_DATABASE_PATH: \/agent-data\/dashboard\.sqlite/);
    assert.doesNotMatch(compose, /- \.\/scripts:\/app\/scripts:ro/);
    assert.match(compose, /CADDY_DATA_DIRECTORY: \/caddy-data\/caddy/);
    assert.match(compose, /platform-backup:[\s\S]*?user: root[\s\S]*?cap_add: \["DAC_OVERRIDE", "DAC_READ_SEARCH"\]/);
    assert.match(compose, /\/backups\/portal-\*\.sqlite\.enc \/backups\/platform-\*\.tgz\.enc/);
    assert.match(compose, /\[ ! -r "\$\$backup" \]/);
    assert.match(compose, /rclone copyto \/tmp\/offsite-health "hetzner:\$\$\{PORTAL_OFFSITE_BUCKET\}\/health\/offsite-backup"/);
    assert.match(compose, /RCLONE_CONFIG_HETZNER_ENDPOINT: \$\{PORTAL_OFFSITE_ENDPOINT:-https:\/\/hel1\.your-objectstorage\.com\}/);
    assert.match(compose, /RCLONE_CONFIG_HETZNER_REGION: \$\{PORTAL_OFFSITE_REGION:-hel1\}/);
    assert.match(caddy, /handle \/agenten-intern\/admin-dev\*/);
    assert.match(caddy, /handle \/agenten-intern\/api\/admin-dev\*/);
    assert.match(caddy, /@legacy_dashboard path \/agenten-intern \/agenten-intern\/\*/);
    assert.match(caddy, /handle @legacy_dashboard \{\s*redir https:\/\/naturvitale\.tech\/owner 308/);
    assert.match(entrypoint, /caddy reload --config \/etc\/caddy\/Caddyfile/);
    const server = await read('src/server.cjs');
    assert.match(server, /async function reloadCaddyGateway/);
    assert.match(server, /process\.env\.NODE_ENV !== 'production'/);
    assert.match(caddy, /@stripe_webhook path \/api\/stripe-webhook/);
    assert.match(caddy, /handle \/api\/\*/);
    assert.match(dockerfile, /\/app\/portal \.\/portal/);
    for (const variable of ['INFRASTRUCTURE_READY', 'ADMIN_DEV_WRITE_ENABLED', 'PORTAL_OFFSITE_BUCKET', 'PORTAL_OFFSITE_REGION']) {
        assert.match(example, new RegExp(`^${variable}=`, 'm'));
    }
    assert.match(example, /^RUNPOD_API_KEY=$/m);
    assert.match(example, /^RUNPOD_VIDEO_ENDPOINT_ID=$/m);
    assert.match(compose, /api\.openai\.com/);
    assert.match(compose, /api\.runpod\.ai/);
    assert.match(compose, /piper-tts:/);
    assert.match(compose, /PIPER_TTS_TOKEN/);
    assert.match(compose, /NO_PROXY: 127\.0\.0\.1,localhost,piper-tts/);
    assert.match(compose, /PORTAL_STRIPE_CONNECT_ENABLED: \$\{PORTAL_STRIPE_CONNECT_ENABLED:-false\}/);
    assert.match(compose, /PORTAL_STRIPE_CONNECT_MODE: \$\{PORTAL_STRIPE_CONNECT_MODE:-disabled\}/);
    assert.match(compose, /SOCIAL_PUBLISHING_ENABLED: \$\{SOCIAL_PUBLISHING_ENABLED:-false\}/);
    assert.match(compose, /PORTAL_FIREWALL_MAX_ACTION_EUR: \$\{PORTAL_FIREWALL_MAX_ACTION_EUR:-100\}/);
    assert.match(compose, /PORTAL_FIREWALL_APPROVAL_THRESHOLD_EUR: \$\{PORTAL_FIREWALL_APPROVAL_THRESHOLD_EUR:-10\}/);
    assert.match(example, /^PORTAL_STRIPE_CONNECT_ENABLED=false$/m);
    assert.match(example, /^PORTAL_STRIPE_CONNECT_MODE=disabled$/m);
    assert.match(example, /^SOCIAL_PUBLISHING_ENABLED=false$/m);
    assert.match(portalServer, /\/products\/agent-firewall/);
    assert.match(portalServer, /\/products\/evidence-layer/);
    assert.match(portalServer, /\/api\/v1\/firewall\/decisions/);
    assert.match(portalServer, /\/api\/v1\/evidence\/records/);
});

test('mutating root APIs have an application CSRF gate', async () => {
    const server = await read('src/server.cjs');
    assert.match(server, /req\.path\.startsWith\('\/api\/'\)/);
    assert.match(server, /req\.path !== '\/api\/stripe-webhook'/);
    assert.match(server, /x-csrf-token/);
});

test('production CI rebuilds the runner bundle from the deployed source', async () => {
    const workflow = await read('.github/workflows/ci.yml');
    assert.match(workflow, /COPY --chown=node:node src \/app\/src\s+COPY --chown=node:node scripts \/app\/scripts\s+COPY --chown=node:node package\.json package-lock\.json \/app\/\s+RUN npm run build:agent\s+USER node/);
    assert.match(workflow, /--force-recreate piper-tts app portal portal-backup platform-backup/);
    assert.match(workflow, /PiperTTS\.Dockerfile/);
    assert.match(workflow, /data\[:4\]==b'RIFF'/);
    assert.match(workflow, /--profile offsite up -d --no-build --force-recreate portal-offsite-backup/);
    assert.match(workflow, /node \/app\/scripts\/check-platform-backup\.cjs/);
    assert.match(workflow, /naturvitale\.tech\/ready[\s\S]*?docker builder prune --all --force[\s\S]*?docker image prune --all --force/);
});
