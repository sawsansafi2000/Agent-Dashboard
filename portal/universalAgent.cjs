'use strict';

const MAX_PROMPT_LENGTH = 4000;
const PLATFORMS = ['tiktok', 'youtube', 'instagram', 'facebook', 'x'];

function cleanPrompt(value) {
    const prompt = String(value || '').replace(/\s+/g, ' ').trim();
    if (prompt.length < 8 || prompt.length > MAX_PROMPT_LENGTH) {
        throw new Error(`Der Auftrag muss zwischen 8 und ${MAX_PROMPT_LENGTH} Zeichen lang sein.`);
    }
    return prompt;
}

function detectPlatform(prompt) {
    const lower = prompt.toLowerCase();
    if (/\byoutube\b/.test(lower)) return 'youtube';
    if (/\btiktok\b/.test(lower)) return 'tiktok';
    if (/\binstagram\b/.test(lower)) return 'instagram';
    if (/\bfacebook\b|\bmeta\b/.test(lower)) return 'facebook';
    if (/\btwitter\b|\bx\.com\b|\bx kont|\bauf x\b/.test(lower)) return 'x';
    return null;
}

function extractChildSeriesName(prompt) {
    const match = prompt.match(/\bKinderserie\s+(?:mit dem Namen\s+|namens\s+|„([^“]+)“|"([^"]+)"|([\p{L}\p{N}][\p{L}\p{N}\- ]{2,34}))/iu);
    return (match?.[1] || match?.[2] || match?.[3] || '')
        .replace(/\s+(mit|für|über|und|entwickle).*$/iu, '')
        .trim()
        .slice(0, 48);
}

function planUniversalTask(value) {
    const prompt = cleanPrompt(value);
    const lower = prompt.toLowerCase();
    const childSeriesName = extractChildSeriesName(prompt);
    const conciseTitle = childSeriesName ? `${childSeriesName} · sichere Produktion` : prompt.slice(0, 120);
    const actions = [];
    if (/kinderserie|kinderbuch|kinder.*video|serie|video|clip|social.?media/.test(lower)) {
        actions.push({
            id: 'create-series', type: 'series', status: 'ready', requiresApproval: false,
            label: 'Originalvideos lokal erstellen',
            description: 'Plant bis zu drei Folgen und rendert sichere 60-Sekunden-MP4s kostenlos auf dem Server.',
            topic: childSeriesName ? `${childSeriesName}: Kinderserie – ${prompt}`.slice(0, 160) : prompt.slice(0, 160), count: 3,
        });
    }
    if (/app|webseite|website|system|software|code|projekt|automatis|drehbuch|konzept|entwick/.test(lower)) {
        actions.push({
            id: 'create-workspace', type: 'workspace', status: 'ready', requiresApproval: false,
            label: 'Sicheres Arbeitsprojekt anlegen',
            description: 'Erstellt einen privaten Workspace mit Auftrag, README und sicherem Editor.',
            name: childSeriesName ? `${childSeriesName} – Produktionsprojekt` : prompt.slice(0, 70), descriptionText: prompt,
        });
    }
    const platform = detectPlatform(prompt);
    if (platform || /browser|konto verbind|oauth|einricht|veröffent|plattform/.test(lower)) {
        actions.push({
            id: 'guide-browser', type: 'browser', status: 'ready', requiresApproval: true,
            label: platform ? `${platform}-Einrichtung im Nutzerbrowser begleiten` : 'Browser-Einrichtung begleiten',
            description: 'Öffnet nur offizielle Plattformseiten und meldet sichere Nutzerbestätigungen zurück. Login, MFA, CAPTCHA, Passwörter und Cookies bleiben beim Nutzer.',
            platform: platform || PLATFORMS[0],
            url: platform === 'youtube' ? 'https://studio.youtube.com/' : platform === 'instagram' ? 'https://www.instagram.com/' : platform === 'facebook' ? 'https://www.facebook.com/' : platform === 'x' ? 'https://x.com/' : 'https://www.tiktok.com/',
        });
    }
    if (!actions.length) {
        actions.push({
            id: 'create-workspace', type: 'workspace', status: 'ready', requiresApproval: false,
            label: 'Auftrag in einen privaten Arbeitsplan überführen',
            description: 'Legt einen sicheren Projektordner mit dem vollständigen Auftrag an. Danach können Dateien und nächste Schritte dort weiterentwickelt werden.',
            name: childSeriesName ? `${childSeriesName} – Produktionsprojekt` : prompt.slice(0, 70), descriptionText: prompt,
        });
    }
    return {
        prompt,
        title: conciseTitle.slice(0, 120),
        actions,
        safeguards: [
            'Kostenlose lokale Aktionen werden zuerst genutzt.',
            'Passwörter, MFA, CAPTCHA, Cookies und Formulardaten werden nicht gelesen.',
            'Zahlungen, Verträge, externe Veröffentlichungen und Auszahlungen benötigen eine ausdrückliche Nutzerfreigabe.',
            'Der Browser-Begleiter meldet nur freigegebene Fortschritte und die offizielle Plattform-Domain zurück.',
        ],
    };
}

module.exports = { planUniversalTask, detectPlatform, cleanPrompt, PLATFORMS };
