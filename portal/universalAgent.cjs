'use strict';

const net = require('node:net');

const MAX_PROMPT_LENGTH = 4000;
const PLATFORMS = ['tiktok', 'youtube', 'instagram', 'facebook', 'x'];

function cleanPrompt(value) {
    const prompt = String(value || '').replace(/\s+/g, ' ').trim();
    if (prompt.length < 8 || prompt.length > MAX_PROMPT_LENGTH) {
        const error = new Error(`Der Auftrag muss zwischen 8 und ${MAX_PROMPT_LENGTH} Zeichen lang sein.`);
        error.statusCode = 400;
        throw error;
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

function parseUserTargetUrl(prompt) {
    const matches = String(prompt || '').match(/\bhttps?:\/\/[^\s<>"']+/giu) || [];
    if (matches.length > 1) {
        const error = new Error('Bitte gib nur eine Website-Adresse pro Auftrag an.');
        error.statusCode = 400;
        throw error;
    }
    if (!matches.length) return null;

    const raw = matches[0].replace(/[),.;!?]+$/u, '');
    let url;
    try {
        url = new URL(raw);
    } catch {
        const error = new Error('Die Website-Adresse ist ungültig.');
        error.statusCode = 400;
        throw error;
    }

    const hostname = url.hostname.toLowerCase().replace(/\.$/u, '');
    if (url.protocol !== 'https:' || url.username || url.password
        || !hostname.includes('.')
        || hostname === 'localhost'
        || hostname.endsWith('.localhost')
        || hostname.endsWith('.local')
        || hostname.endsWith('.internal')
        || hostname.endsWith('.test')
        || hostname.endsWith('.example')
        || hostname.endsWith('.invalid')
        || net.isIP(hostname)) {
        const error = new Error('Bitte nutze eine öffentliche HTTPS-Website ohne Zugangsdaten in der Adresse.');
        error.statusCode = 400;
        throw error;
    }

    url.search = '';
    url.hash = '';
    return { raw, url: url.toString(), hostname };
}

function platformFromUrl(hostname) {
    if (hostname === 'youtube.com' || hostname.endsWith('.youtube.com')) return 'youtube';
    if (hostname === 'tiktok.com' || hostname.endsWith('.tiktok.com')) return 'tiktok';
    if (hostname === 'instagram.com' || hostname.endsWith('.instagram.com')) return 'instagram';
    if (hostname === 'facebook.com' || hostname.endsWith('.facebook.com')) return 'facebook';
    if (hostname === 'x.com' || hostname.endsWith('.x.com') || hostname === 'twitter.com' || hostname.endsWith('.twitter.com')) return 'x';
    return null;
}

function detectIndustry(prompt) {
    const lower = prompt.toLowerCase();
    if (/handwerk|werkstatt|bau|gewerk/.test(lower)) return 'craft';
    if (/e-?commerce|online-?shop|shopify|onlineverkauf/.test(lower)) return 'ecommerce';
    if (/gastronomie|restaurant|café|cafe|imbiss/.test(lower)) return 'gastronomy';
    if (/software|app|saas|programmier|webseite|website/.test(lower)) return 'software';
    return 'services';
}

function extractChildSeriesName(prompt) {
    const match = prompt.match(/\bKinderserie\s+(?:mit dem Namen\s+|namens\s+|„([^“]+)“|"([^"]+)"|([\p{L}\p{N}][\p{L}\p{N}\- ]{2,34}))/iu);
    return (match?.[1] || match?.[2] || match?.[3] || '')
        .replace(/\s+(mit|für|über|und|entwickle).*$/iu, '')
        .trim()
        .slice(0, 48);
}

function planUniversalTask(value) {
    const originalPrompt = cleanPrompt(value);
    const target = parseUserTargetUrl(originalPrompt);
    const prompt = target ? originalPrompt.replace(target.raw, target.url).trim() : originalPrompt;
    const lower = prompt.toLowerCase();
    const childSeriesName = extractChildSeriesName(prompt);
    const conciseTitle = childSeriesName ? `${childSeriesName} · sichere Produktion` : prompt.slice(0, 120);
    const actions = [];
    const wantsNewIdea = /(geschäftsidee|business\s*idea|idee\s+(?:entwickeln|prüfen|starten)|geschäft\s+(?:starten|aufbauen)|selbstständig(?:keit)?\s+(?:starten|machen)|produktidee|angebot\s+(?:entwickeln|testen)|gründen|gründung)/iu.test(lower)
        && !/(vorhanden|bestehend|verbessern|optimieren)/iu.test(lower);
    if (wantsNewIdea) {
        const topic = prompt.replace(target?.url || '', '').replace(/\s+/g, ' ').trim().slice(0, 120);
        actions.push({
            id: 'create-idea',
            type: 'idea',
            status: 'ready',
            requiresApproval: false,
            label: 'Eine prüfbare Geschäftsidee vorbereiten',
            description: 'Ich erstelle einen ersten Entwurf. Die Startwerte sind Platzhalter, keine Marktprognose.',
            input: {
                topic: topic.length >= 3 ? topic : 'Geschäftsidee aus deinem Auftrag',
                audience: 'Menschen mit dem beschriebenen Bedarf',
                industry: detectIndustry(prompt),
                marketCountry: 'Deutschland',
                currency: 'EUR',
                unitPrice: 49,
                expectedMonthlySales: 10,
                variableCostPerSale: 5,
                monthlyFixedCosts: 100,
            },
        });
    }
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
    const urlPlatform = platformFromUrl(target?.hostname || '');
    const platform = target ? (urlPlatform || 'web') : detectPlatform(prompt);
    if (target || platform || /browser|konto verbind|oauth|einricht|veröffent|plattform/.test(lower)) {
        actions.push({
            id: target ? 'open-user-website' : 'guide-browser',
            type: 'browser',
            status: 'ready',
            requiresApproval: true,
            label: target ? 'Website im eigenen Browser öffnen' : `${platform || PLATFORMS[0]} im Browser öffnen`,
            description: 'Öffnet nur diese HTTPS-Adresse. Wenn du danach die Erweiterung öffnest und die Adresse bestätigst, zeigt sie höchstens 6.000 sichtbare Textzeichen nur lokal an. Passwörter, Cookies, Tokens, MFA und CAPTCHA bleiben geschützt; nichts wird abgeschickt.',
            platform: platform || 'web',
            url: target?.url
                || (platform === 'youtube' ? 'https://studio.youtube.com/' : platform === 'instagram' ? 'https://www.instagram.com/' : platform === 'facebook' ? 'https://www.facebook.com/' : platform === 'x' ? 'https://x.com/' : 'https://www.tiktok.com/'),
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

module.exports = { planUniversalTask, detectPlatform, cleanPrompt, parseUserTargetUrl, PLATFORMS };
