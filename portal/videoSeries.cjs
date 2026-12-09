'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_EPISODES = 5;

function cleanText(value, maxLength = 800) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function planSeries(topic, count = 3) {
    const subject = cleanText(topic, 160);
    if (subject.length < 3) throw new Error('Das Serienthema muss mindestens 3 Zeichen lang sein.');
    const episodeCount = Math.max(1, Math.min(MAX_EPISODES, Number.parseInt(count, 10) || 3));
    const childSeries = /\b(kinder|kinderserie|kindgerechte|kids|kindergarten|grundschule)\b/i.test(subject);
    const seriesName = cleanText(subject.split(':')[0], 48).replace(/\s+(für|über)\s+.*/i, '') || 'Sternenfreunde';
    const childAngles = [
        {
            title: 'Die verlorene Sternenkarte',
            scenes: [
                `${seriesName}: Am Morgen entdecken Milo, Luma und Rudi eine leere Sternenkarte.`,
                'Milo will sofort losrennen. Luma fragt: „Was brauchen wir zuerst?“ Rudi hört genau hin.',
                'Gemeinsam teilen sie die Karte in drei Aufgaben, sammeln Hinweise und helfen einander.',
                'Am Ziel merkt Milo: Gute Teams planen gemeinsam. Lernpunkt: Teamgeist und Problemlösen.',
            ],
        },
        {
            title: 'Der Mut über der Wolke',
            scenes: [
                `${seriesName}: Eine Brücke aus Wolken führt zum Mutstern. Milo ist unsicher.`,
                'Rudi sagt: „Mut heißt nicht, keine Angst zu haben. Mut heißt, einen sicheren kleinen Schritt zu machen.“',
                'Luma schlägt vor, die Brücke gemeinsam zu prüfen, Pausen zu machen und um Hilfe zu bitten.',
                'Der Mutstern leuchtet. Lernpunkt: Gefühle ernst nehmen und sichere Schritte wählen.',
            ],
        },
        {
            title: 'Das Geheimnis der Mondblume',
            scenes: [
                `${seriesName}: Die kleine Mondblume lässt ihre Blätter hängen. Was fehlt ihr wohl?`,
                'Die Freunde beobachten Licht, Boden und Wasser, statt sofort zu raten.',
                'Mit einem kleinen Experiment finden sie heraus: Weniger Wasser und mehr sonniges Licht helfen.',
                'Die Blume öffnet sich. Lernpunkt: Beobachten, vergleichen und die Natur respektieren.',
            ],
        },
        {
            title: 'Das Wir-hören-zu-Fest',
            scenes: [
                `${seriesName}: Luma, Milo und Rudi planen eine Überraschung, doch jeder versteht etwas anderes.`,
                'Sie sprechen nacheinander, wiederholen die Wünsche und einigen sich auf eine gemeinsame Idee.',
                'Die Überraschung wird einfach: Ein Lied, selbstgemachte Sterne und Platz für jede Stimme.',
                'Lernpunkt: Zuhören und freundlich nachfragen verhindert Missverständnisse.',
            ],
        },
        {
            title: 'Rudis großer kleiner Plan',
            scenes: [
                `${seriesName}: Rudi möchte den Weltraumgarten aufräumen, aber die Aufgabe wirkt riesig.`,
                'Milo teilt alles in kleine Bereiche. Luma macht daraus eine übersichtliche Reihenfolge.',
                'Nach jedem Bereich feiern die Freunde den Fortschritt und schenken Unbrauchbares nicht weiter.',
                'Lernpunkt: Große Aufgaben beginnen mit einem kleinen, verantwortungsvollen Schritt.',
            ],
        },
    ];
    const businessAngles = [
        { title: 'Der Einstieg', hook: `Warum ${subject} gerade jetzt wichtig ist.`, lesson: 'Starte mit dem Problem, das deine Zielgruppe sofort erkennt.', action: 'Notiere heute einen konkreten Schritt.' },
        { title: 'Der häufigste Fehler', hook: `Was bei ${subject} oft Zeit und Geld kostet.`, lesson: 'Trenne sichtbare Aktivität von messbarem Ergebnis und prüfe Annahmen klein.', action: 'Prüfe einen Ablauf auf unnötige Schritte.' },
        { title: 'Das sichere Vorgehen', hook: `So testest du ${subject} ohne großes Risiko.`, lesson: 'Definiere eine kleine Zielgruppe, ein klares Versprechen und ein messbares Erfolgskriterium.', action: 'Plane einen Test für die nächsten sieben Tage.' },
        { title: 'Praxisbeispiel', hook: `So wird aus ${subject} ein umsetzbarer Ablauf.`, lesson: 'Beschreibe Eingang, Bearbeitung, Prüfung und das gewünschte Ergebnis.', action: 'Dokumentiere deinen Ablauf in vier Schritten.' },
        { title: 'Nächster Schritt', hook: `So entwickelst du ${subject} weiter.`, lesson: 'Nutze echte Signale, verbessere einen Engpass und wiederhole nur den funktionierenden Teil.', action: 'Wähle heute eine Kennzahl für die nächste Folge.' },
    ];
    return Array.from({ length: episodeCount }, (_, index) => {
        if (childSeries) {
            const angle = childAngles[index];
            return {
                episode: index + 1,
                title: `${seriesName}: ${angle.title}`,
                hook: angle.scenes[0],
                durationSeconds: 60,
                scenes: angle.scenes,
                caption: `${angle.scenes.join(' ')}\n\nKindgerechte Originalgeschichte · keine Veröffentlichung ohne Freigabe.`,
                format: 'childrens-story',
            };
        }
        const angle = businessAngles[index];
        const scenes = [
            angle.hook,
            angle.lesson,
            angle.action,
            `${subject} · Folge ${index + 1} von ${episodeCount} · naturvitale.tech`,
        ];
        return {
            episode: index + 1,
            title: `${subject}: ${angle.title}`,
            hook: angle.hook,
            durationSeconds: 60,
            scenes,
            caption: `${scenes.join(' ')}\n\nMehr: https://naturvitale.tech/`,
            format: 'business',
        };
    });
}

function ffmpegText(value) {
    return cleanText(value, 240)
        .replace(/\\/g, '\\\\')
        .replace(/:/g, '\\:')
        .replace(/'/g, "’")
        .replace(/%/g, '\\%')
        .replace(/,/g, '\\,');
}

async function renderEpisode(episode, outputPath) {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const title = ffmpegText(episode.title);
    const scenes = episode.scenes.map(ffmpegText);
    const filters = [
        `drawbox=x=0:y=0:w=iw:h=ih:color=#07130d@1:t=fill`,
        `drawbox=x=48:y=70:w=624:h=8:color=#9df0b7@1:t=fill`,
        `drawtext=font='DejaVu Sans':text='NATURVITALE · FOLGE ${episode.episode}':fontcolor=#a7efbd:fontsize=30:x=52:y=118`,
        `drawtext=font='DejaVu Sans':text='${title}':fontcolor=white:fontsize=38:x=52:y=190:box=1:boxcolor=#07130d@0.35:boxborderw=18:line_spacing=12`,
        ...scenes.map((scene, index) => `drawtext=font='DejaVu Sans':text='${scene}':fontcolor=white:fontsize=42:x=52:y=560:line_spacing=18:box=1:boxcolor=#10271a@0.84:boxborderw=24:enable='between(t,${index * 15},${(index + 1) * 15})'`),
        `drawtext=font='DejaVu Sans':text='60 SEKUNDEN · IDEA → TEST → SIGNAL':fontcolor=#a7efbd:fontsize=22:x=52:y=1180`,
    ].join(',');
    await new Promise((resolve, reject) => {
        const child = spawn('ffmpeg', [
            '-y', '-f', 'lavfi', '-i', 'color=c=0x07130d:s=720x1280:r=30:d=60',
            '-vf', filters, '-t', '60', '-an', '-c:v', 'libx264', '-preset', 'veryfast',
            '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath,
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
        let error = '';
        child.stderr.on('data', chunk => { error = (error + chunk.toString()).slice(-4000); });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error(`Video-Rendering fehlgeschlagen: ${error.slice(-1000)}`)));
    });
    const stat = await fs.stat(outputPath);
    return { outputPath, bytes: stat.size };
}

module.exports = { planSeries, renderEpisode };
