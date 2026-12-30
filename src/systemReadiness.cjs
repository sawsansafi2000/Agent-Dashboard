'use strict';

function configured(name, validator = value => value.length > 0) {
    const value = String(process.env[name] || '');
    return validator(value);
}

function statusFor(items) {
    return {
        ready: items.every(item => item.configured),
        requirements: items,
    };
}

function systemReadiness(env = process.env) {
    const previous = process.env;
    process.env = env;
    try {
        const checks = [
            {
                id: 'stripe',
                title: 'Stripe Live-/Testzahlungen',
                automation: 'Konfiguration und lokale Webhook-Tests automatisiert; reale Zahlung manuell freigeben.',
                ...statusFor([
                    { key: 'STRIPE_SECRET_KEY', configured: configured('STRIPE_SECRET_KEY', value => /^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(value)) },
                    { key: 'STRIPE_WEBHOOK_SECRET', configured: configured('STRIPE_WEBHOOK_SECRET', value => /^whsec_[A-Za-z0-9]+$/.test(value)) },
                    { key: 'STRIPE_PRODUCT_CATALOG', configured: configured('STRIPE_PRODUCT_CATALOG', value => {
                        try { const catalog = JSON.parse(value); return Array.isArray(catalog) && catalog.length > 0; } catch { return false; }
                    }) },
                ]),
            },
            {
                id: 'email',
                title: 'E-Mail-Zustellung',
                automation: 'Konfiguration prüfbar; Zustellprobe benötigt freigegebenen Empfänger.',
                ...statusFor([
                    { key: 'BREVO_API_KEY', configured: configured('BREVO_API_KEY') },
                    { key: 'SENDER_EMAIL', configured: configured('SENDER_EMAIL', value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) },
                    { key: 'SENDER_NAME', configured: configured('SENDER_NAME') },
                ]),
            },
            {
                id: 'social',
                title: 'Social-Provider',
                automation: 'Veröffentlichung bleibt bis zur Provider-Freigabe und menschlichen Abnahme deaktiviert.',
                ...statusFor([
                    { key: 'META_APP_ID + META_APP_SECRET', configured: configured('META_APP_ID') && configured('META_APP_SECRET') },
                    { key: 'FACEBOOK_PAGE_ID + INSTAGRAM_ACCOUNT_ID', configured: configured('FACEBOOK_PAGE_ID') && configured('INSTAGRAM_ACCOUNT_ID') },
                    { key: 'TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET', configured: configured('TIKTOK_CLIENT_KEY') && configured('TIKTOK_CLIENT_SECRET') },
                ]),
            },
            {
                id: 'offsite',
                title: 'Offsite-Backups',
                automation: 'Rclone-Profil vorbereitet; Aktivierung und Wiederherstellung benötigen Bucket-Zugang.',
                ...statusFor([
                    { key: 'PORTAL_OFFSITE_BUCKET', configured: configured('PORTAL_OFFSITE_BUCKET') },
                    { key: 'PORTAL_OFFSITE_ACCESS_KEY_ID', configured: configured('PORTAL_OFFSITE_ACCESS_KEY_ID') },
                    { key: 'PORTAL_OFFSITE_SECRET_ACCESS_KEY', configured: configured('PORTAL_OFFSITE_SECRET_ACCESS_KEY') },
                    { key: 'PORTAL_BACKUP_KEY', configured: configured('PORTAL_BACKUP_KEY', value => /^[a-f0-9]{64}$/i.test(value)) },
                ]),
            },
            {
                id: 'server',
                title: 'Server, TLS und Zugriff',
                automation: 'Health-, Uptime-, CI- und Deployment-Prüfungen vorhanden; Deployment benötigt Serverfreigabe.',
                ...statusFor([
                    { key: 'DOMAIN', configured: configured('DOMAIN', value => /^[a-z0-9.-]+$/i.test(value) && value.includes('.')) },
                    { key: 'PUBLIC_BASE_URL', configured: configured('PUBLIC_BASE_URL', value => /^https:\/\//.test(value)) },
                    { key: 'DASHBOARD_USERNAME + DASHBOARD_PASSWORD', configured: configured('DASHBOARD_USERNAME') && configured('DASHBOARD_PASSWORD') },
                    { key: 'DASHBOARD_PROXY_TOKEN', configured: configured('DASHBOARD_PROXY_TOKEN', value => /^[a-f0-9]{64}$/i.test(value)) },
                ]),
            },
            {
                id: 'video-generation',
                title: 'KI-Video in 1080p',
                automation: 'Runpod ComfyUI/FLUX skaliert auf null; Stimme wird erst nach ausdrücklicher TTS-Freigabe aktiviert.',
                ...statusFor([
                    { key: 'RUNPOD_API_KEY', configured: configured('RUNPOD_API_KEY') },
                    { key: 'RUNPOD_VIDEO_ENDPOINT_ID', configured: configured('RUNPOD_VIDEO_ENDPOINT_ID', value => /^[A-Za-z0-9._:-]{1,128}$/.test(value)) },
                    { key: 'VIDEO_TTS_ENABLED + OPENAI_API_KEY', configured: String(process.env.VIDEO_TTS_ENABLED || 'false').toLowerCase() === 'true' && configured('OPENAI_API_KEY') },
                ]),
            },
            {
                id: 'admin-dev',
                title: 'Admin-Entwicklungsbereich',
                automation: 'Login, Editor, Pfadgrenzen, Audit und freigegebene Validierungen implementiert.',
                ...statusFor([
                    { key: 'ADMIN_DEV_USERNAME', configured: configured('ADMIN_DEV_USERNAME') },
                    { key: 'ADMIN_DEV_PASSWORD', configured: configured('ADMIN_DEV_PASSWORD', value => Buffer.byteLength(value, 'utf8') >= 12) },
                    { key: 'ALLOW_GIT_PUSH=false', configured: String(process.env.ALLOW_GIT_PUSH || 'false').toLowerCase() === 'false' },
                    { key: 'INFRASTRUCTURE_READY=true', configured: String(process.env.INFRASTRUCTURE_READY || 'true').toLowerCase() === 'true' },
                    { key: 'GITHUB_PROMOTION_ENABLED', configured: String(process.env.GITHUB_PROMOTION_ENABLED || 'false').toLowerCase() === 'true' && Boolean(process.env.GITHUB_AUTOMATION_TOKEN) },
                    { key: 'GITHUB_BRANCH_PROTECTION_VERIFIED', configured: String(process.env.GITHUB_BRANCH_PROTECTION_VERIFIED || 'false').toLowerCase() === 'true' },
                ]),
                writeEnabled: String(process.env.ADMIN_DEV_WRITE_ENABLED || 'false').toLowerCase() === 'true',
            },
        ];
        const automatedReady = checks.filter(item => item.ready).length;
        return {
            checks,
            summary: {
                automatedChecks: checks.length,
                configuredChecks: automatedReady,
                externalApprovalRequired: [
                    'Reale Stripe-Zahlungs- und Refund-Abnahme',
                    'Provider-OAuth und echte Social-Veröffentlichung',
                    'Vollständige Plattform-/Host-Recovery auf einem unabhängigen System',
                    'Unabhängige Verwahrung und Prüfung der Backup-Schlüsselkopie',
                    'Rechts-, Steuer- und fachliche Accessibility-Abnahme',
                    'Manuelle Assistive-Technology- und Usability-Abnahme',
                ],
            },
        };
    } finally {
        process.env = previous;
    }
}

module.exports = { systemReadiness };
