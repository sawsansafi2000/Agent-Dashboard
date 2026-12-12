const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const db = new sqlite3.Database(process.env.DATABASE_PATH || path.join(__dirname, '../database.sqlite'));

function logAudit(action, details) {
    db.run(`INSERT INTO audit_log (action, details) VALUES (?, ?)`, [action, details], (err) => {
        if (err) console.error('[AUDIT ERROR]', err.message);
    });
}

function generateMarketingDraft(options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }

    const settings = options || {};
    const platform = typeof settings.platform === 'string' ? settings.platform : 'LinkedIn';
    const industry = typeof settings.industry === 'string' && settings.industry.trim()
        ? settings.industry.trim()
        : 'branchenübergreifend';
    const offer = typeof settings.offer === 'string' && settings.offer.trim()
        ? settings.offer.trim()
        : 'digitale Produkte, Services und Coaching';
    const audience = typeof settings.audience === 'string' && settings.audience.trim()
        ? settings.audience.trim()
        : 'Selbstständige und kleine Teams';
    const checkoutUrl = typeof settings.checkoutUrl === 'string' && /^https:\/\//.test(settings.checkoutUrl)
        ? settings.checkoutUrl.trim()
        : '';
    const variants = [
        { id: 'problem', opener: `Zu viele Ideen, aber kein klarer nächster Schritt? ${offer}`, body: 'Schärfe zuerst Zielkunde, Problem und Annahmen.', cta: 'Kostenfrei ansehen, wie du in 14 Tagen Evidenz aufbaust.' },
        { id: 'outcome', opener: `Baue aus einer Idee in 14 Tagen einen prüfbaren Pilot. ${offer}`, body: 'Arbeite mit konkreten Aufgaben, Ergebnissen und messbaren nächsten Schritten.', cta: 'Prüfe den 14-Tage-Plan vor einer Kaufentscheidung.' },
        { id: 'proof', opener: `Was sichert Nachfrage besser ab: Behauptung oder Kaufabsicht? ${offer}`, body: 'NaturVitale trennt Annahmen, Interviews, Reservierungen und externe Zahlungsnachweise.', cta: 'Sieh den Ablauf und entscheide danach, ob Starter passt.' },
        { id: 'lowfriction', opener: `Weniger Tabellen, mehr belastbare Validierung. ${offer}`, body: 'Idee, Pilotangebot und Social-Entwürfe bleiben in einem privaten Arbeitsbereich.', cta: 'Eröffne zunächst dein kostenloses Konto.' },
    ];
    const seed = [...`${platform}:${industry}:${offer}:${audience}:${new Date().toISOString().slice(0, 10)}`]
        .reduce((hash, character) => ((hash * 31) + character.charCodeAt(0)) >>> 0, 2166136261);
    const selected = variants[seed % variants.length];
    let landingUrl = '';
    if (checkoutUrl) {
        try {
            const url = new URL(checkoutUrl);
            if (url.hostname === 'naturvitale.tech' && url.pathname === '/go/starter') {
                url.searchParams.set('variant', selected.id);
                landingUrl = url.toString();
            }
        } catch {}
    }
    const opener = selected.opener;
    const callToAction = landingUrl
        ? `${selected.cta}\n${landingUrl}\n\nJederzeit kündbar. Keine Umsatzgarantie.`
        : 'Prüfe zuerst die konkrete Leistung und starte nur, wenn sie zu deinem Bedarf passt. Keine Umsatzgarantie.';
    const copy = platform === 'Instagram' || platform === 'TikTok'
        ? `${opener}\n\nFür ${audience} in den Bereichen ${industry}.\n\n${callToAction}\n\n#Selbstständig #Business #Automatisierung`
        : platform === 'X'
            ? `${opener} Für ${audience} in ${industry}. ${callToAction}`
            : `${opener}\n\nFür ${audience}, die in ${industry} arbeiten: ${selected.body}\n\n${callToAction}`;

    db.run(`INSERT INTO pending_marketing_queue (platform, content, status) VALUES (?, ?, ?)`,
        [platform, copy, 'draft'],
        function(err) {
            if (err) {
                console.error('[KERNEL ERROR]', err.message);
                if (callback) callback(err, null);
                return;
            }
            console.log(`[KERNEL] Neuer Marketing-Entwurf in Warteschlange hinterlegt (ID: ${this.lastID})`);
            logAudit('MARKETING_DRAFT_CREATED', `Draft ID ${this.lastID} für ${platform} erstellt.`);
            if (callback) callback(null, this.lastID);
        }
    );
}

module.exports = { logAudit, generateMarketingDraft };
