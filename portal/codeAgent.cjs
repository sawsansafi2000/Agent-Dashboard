'use strict';

const TASK_TYPES = new Set(['explain', 'review', 'scaffold', 'test-plan']);
const LANGUAGES = new Set(['javascript', 'typescript', 'python', 'html', 'css', 'sql', 'other']);
const MAX_SOURCE_LENGTH = 12_000;
const MAX_PROMPT_LENGTH = 2_000;

function requestError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function normalizeCodeTask(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw requestError(400, 'Ungültige Code-Aufgabe.');
    }
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const taskType = typeof input.taskType === 'string' ? input.taskType.trim() : '';
    const language = typeof input.language === 'string' ? input.language.trim().toLowerCase() : '';
    const instructions = typeof input.instructions === 'string' ? input.instructions.trim() : '';
    const source = typeof input.source === 'string' ? input.source : '';
    if (title.length < 3 || title.length > 120) throw requestError(400, 'Der Titel muss 3 bis 120 Zeichen lang sein.');
    if (!TASK_TYPES.has(taskType)) throw requestError(400, 'Ungültiger Aufgabentyp.');
    if (!LANGUAGES.has(language)) throw requestError(400, 'Ungültige Programmiersprache.');
    if (instructions.length < 10 || instructions.length > MAX_PROMPT_LENGTH) {
        throw requestError(400, `Die Aufgabe muss 10 bis ${MAX_PROMPT_LENGTH} Zeichen lang sein.`);
    }
    if (source.length > MAX_SOURCE_LENGTH) throw requestError(400, `Quellcode ist auf ${MAX_SOURCE_LENGTH} Zeichen begrenzt.`);
    if (/[\u0000]/.test(source) || /[\u0000]/.test(instructions)) throw requestError(400, 'NUL-Zeichen sind nicht zulässig.');
    return { title, taskType, language, instructions, source };
}

function scaffoldFor(language, title) {
    const safeTitle = title.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 80) || 'Komponente';
    if (language === 'typescript') return `// ${safeTitle}\nexport interface Input {\n  // Eingaben beschreiben.\n}\n\nexport interface Result {\n  // Ergebnis beschreiben.\n}\n\nexport function run(input: Input): Result {\n  if (!input) throw new Error('Eingabe fehlt.');\n  return {};\n}\n`;
    if (language === 'python') return `"""${safeTitle}"""\n\ndef run(input_data):\n    if input_data is None:\n        raise ValueError("Eingabe fehlt")\n    return {}\n`;
    if (language === 'html') return `<!-- ${safeTitle} -->\n<section>\n  <h1>${safeTitle}</h1>\n</section>\n`;
    if (language === 'sql') return `-- ${safeTitle}\nBEGIN;\n\n-- Tabellen- und Datenänderungen hier ergänzen.\n\nCOMMIT;\n`;
    if (language === 'css') return `/* ${safeTitle} */\n.component {\n  /* Layout und Zustände ergänzen. */\n}\n`;
    return `// ${safeTitle}\nexport function run(input) {\n  if (input == null) throw new Error('Eingabe fehlt.');\n  return {};\n}\n`;
}

function analyzeSource(source, language) {
    const diagnostics = [];
    const lines = String(source || '').split(/\r?\n/);
    const secretPatterns = [
        ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i, 'Privater Schlüssel im Quelltext.'],
        ['aws-key', /AKIA[0-9A-Z]{16}/, 'Möglicher AWS-Zugriffsschlüssel im Quelltext.'],
        ['stripe-live-key', /sk_live_[A-Za-z0-9]+/, 'Stripe-Live-Schlüssel im Quelltext.'],
        ['generic-secret', /(?:api[_-]?key|secret|token)\s*[:=]\s*['"][^'"]{8,}['"]/i, 'Mögliches Secret als Klartext.'],
    ];
    for (const [lineIndex, line] of lines.entries()) {
        for (const [id, pattern, message] of secretPatterns) if (pattern.test(line)) diagnostics.push({ severity: 'error', id, line: lineIndex + 1, message });
        if (/\b(TODO|FIXME|HACK)\b/.test(line)) diagnostics.push({ severity: 'warning', id: 'unfinished-work', line: lineIndex + 1, message: 'Unfertiger Hinweis im Quelltext.' });
        if (/\bconsole\.log\s*\(/.test(line) && language === 'javascript') diagnostics.push({ severity: 'warning', id: 'console-log', line: lineIndex + 1, message: 'Konsolenausgabe vor Freigabe prüfen.' });
        if (/\b(debugger|pdb\.set_trace\(\))/.test(line)) diagnostics.push({ severity: 'warning', id: 'debugger-left', line: lineIndex + 1, message: 'Debugger-Anweisung vor Freigabe entfernen.' });
        if (/\bexec\s*\(|child_process|\beval\s*\(/.test(line)) diagnostics.push({ severity: 'warning', id: 'dangerous-execution', line: lineIndex + 1, message: 'Dynamische Ausführung/Befehlskette benötigt Sicherheitsreview.' });
    }
    const summary = {
        lines: lines.length,
        errors: diagnostics.filter(item => item.severity === 'error').length,
        warnings: diagnostics.filter(item => item.severity === 'warning').length,
    };
    return { diagnostics: diagnostics.slice(0, 100), summary };
}

function executeCodeTask(input) {
    const task = normalizeCodeTask(input);
    const checks = [
        'Eingaben und Grenzfälle vor der Implementierung prüfen.',
        'Fehlerzustände sichtbar und nachvollziehbar behandeln.',
        'Automatisierte Tests für Erfolg, Ablehnung und Wiederholung ergänzen.',
        'Secrets niemals in Quelltext, Ausgabe oder Tests aufnehmen.',
    ];
    const sourceLines = task.source ? task.source.split(/\r?\n/).length : 0;
    const analysis = analyzeSource(task.source, task.language);
    let summary;
    let result;
    if (task.taskType === 'scaffold') {
        summary = `Sicherer Startpunkt für „${task.title}“ erstellt.`;
        result = scaffoldFor(task.language, task.title);
    } else if (task.taskType === 'review') {
        summary = sourceLines
            ? `${sourceLines} Zeilen geprüft; dies ist eine lokale, regelbasierte Erstprüfung.`
            : 'Kein Quellcode vorhanden; nur die Anforderungen konnten strukturiert werden.';
        result = [
            `## Review: ${task.title}`,
            '',
            `Sprache: ${task.language}`,
            `Anforderung: ${task.instructions}`,
            `Befund: ${analysis.summary.errors} Fehler, ${analysis.summary.warnings} Warnungen.`,
            '',
            ...analysis.diagnostics.map(item => `- Zeile ${item.line} [${item.severity}] ${item.message}`),
            '',
            'Prüfpunkte:',
            ...checks.map((item, index) => `${index + 1}. ${item}`),
            '',
            'Hinweis: Der lokale Agent führt keinen beliebigen Code aus und ersetzt weder statische Analyse noch einen Build.',
        ].join('\n');
    } else if (task.taskType === 'test-plan') {
        summary = `Testplan für „${task.title}“ erstellt.`;
        result = [
            `## Testplan: ${task.title}`,
            '',
            '1. Positiver Hauptpfad mit gültigen Eingaben.',
            '2. Leere, zu lange, falsche und bösartige Eingaben.',
            '3. Berechtigung und Tenant-Isolation bei mehreren Konten.',
            '4. Wiederholung, Abbruch und Timeout.',
            '5. Persistenz, Rollback und Neustart.',
            '6. Keine Secrets in Ausgabe, Log oder Fehlertext.',
        ].join('\n');
    } else {
        summary = `Anforderung „${task.title}“ strukturiert erklärt.`;
        result = [
            `## Umsetzung: ${task.title}`,
            '',
            `Ziel: ${task.instructions}`,
            '',
            'Vorgehen:',
            '1. Eingaben und gewünschtes Ergebnis als kleine Schnittstelle festlegen.',
            '2. Kernlogik ohne Nebeneffekte umsetzen.',
            '3. Persistenz, Netzwerk und Berechtigungen getrennt kapseln.',
            '4. Tests zuerst für die Sicherheitsgrenzen ergänzen.',
            '5. Build und Tests ausführen, anschließend nur den geprüften Patch übernehmen.',
        ].join('\n');
    }
    return { ...task, status: 'completed', summary, result, analysis, externalModelCalls: 0, costCents: 0 };
}

module.exports = { executeCodeTask, normalizeCodeTask, analyzeSource, MAX_SOURCE_LENGTH, MAX_PROMPT_LENGTH };
