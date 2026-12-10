'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const meSpeak = require('./vendor/mespeak/src/index.js');
let pureImage = null;
let overlayFont = null;
try {
    pureImage = require('pureimage');
    overlayFont = pureImage.registerFont(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'), 'NV Sans');
    overlayFont.loadSync();
} catch (_) {}
let ffmpegPath = 'ffmpeg';
try { ffmpegPath = require('ffmpeg-static') || ffmpegPath; } catch (_) {}

meSpeak.loadConfig(require('./vendor/mespeak/src/mespeak_config.json'));
meSpeak.loadVoice(require('./vendor/mespeak/voices/de.json'));

const MAX_EPISODES = 5;
const SCENE_SECONDS = 7.5;
const CHILD_SCENES_PER_EPISODE = 8;

function cleanText(value, maxLength = 800) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function stableSeed(value) {
    let hash = 2166136261;
    for (const char of String(value)) {
        hash ^= char.charCodeAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function createSeriesBible(subject) {
    const seriesName = cleanText(subject.split(':')[0], 48).replace(/\s+(für|über)\s+.*/i, '') || 'Sternenfreunde';
    const seed = stableSeed(seriesName.toLowerCase());
    return {
        id: `series-${seed.toString(16)}`,
        title: seriesName,
        styleSeed: seed,
        visualStyle: 'sanfte 2.5D-Papierfilm-Ästhetik, klare Silhouetten, freundliche Rundformen, abendlicher Weltraumgarten',
        continuityRules: [
            'Milo, Luma und Rudi behalten in jeder Folge dieselben Farben, Kleidung, Proportionen und Persönlichkeiten.',
            'Keine Fotorealität, keine verstörenden Gesichter, keine schnelle Schnitfolge und keine ungesicherte Gefahr.',
            'Jede Folge erzählt eine abgeschlossene Geschichte mit Anfang, kleinem Konflikt, Zusammenarbeit und positiver Auflösung.',
        ],
        characters: [
            { id: 'milo', name: 'Milo', role: 'neugieriger Entdecker', age: 'Kind', bodyColor: '#36C6A4', accentColor: '#FFD166', clothing: 'türkisfarbene Jacke, gelber Schal, runder Sternenrucksack', hair: 'dunkelgrüne kurze Locken', face: 'rundes helles Gesicht, große braune Augen', personality: 'mutig, impulsiv, lernt innezuhalten', position: 0 },
            { id: 'luma', name: 'Luma', role: 'ruhige Planerin', age: 'Kind', bodyColor: '#8E7CFF', accentColor: '#D8F3FF', clothing: 'violetter Mantel, hellblaue Mütze mit Mondabzeichen', hair: 'dunkellila Zöpfe unter der Mütze', face: 'rundes warmes Gesicht, ruhiger Blick', personality: 'beobachtet, fragt nach, verbindet Ideen', position: 1 },
            { id: 'rudi', name: 'Rudi', role: 'hilfsbereiter Erfinder', age: 'Robbe', bodyColor: '#F58B45', accentColor: '#FFF0C2', clothing: 'oranger Pullover, cremefarbener Werkzeuggürtel', hair: 'keine Haare; runde Robbenohren und kleine Flosse', face: 'orangene Robbe, kleine Nase, freundliches Lächeln', personality: 'zugewandt, humorvoll, baut sichere Lösungen', position: 2 },
        ],
        palette: ['#071B2B', '#0D3A4A', '#173F5F', '#FFD166', '#A8E6CF', '#8E7CFF'],
    };
}

function scene(action, narration, visual, subtitle, speaker = null) {
    return { duration: SCENE_SECONDS, action, narration, visual, subtitle, speaker };
}

function childStoryEpisodes(seriesBible, count) {
    const stories = [
        {
            title: 'Die verlorene Sternenkarte',
            learning: 'Teamgeist und planvolles Problemlösen',
            scenes: [
                scene('establishing', 'Im Sternengarten entdecken Milo, Luma und Rudi eine leere Sternenkarte.', 'sternengarten', 'Die Sternenkarte ist plötzlich leer!'),
                scene('characters-enter', 'Milo will sofort losrennen. Luma hält ihn freundlich zurück.', 'sternenpfad', 'Milo: „Wir finden die Sterne ganz schnell!“ Luma: „Erst einen Plan.“', 'Milo und Luma'),
                scene('problem', 'Ohne Plan treffen sie dreimal dieselbe Wolke. Der Weg wird länger und länger.', 'wolkenweg', 'Dieselbe Wolke? Hier fehlt ein Hinweis.'),
                scene('idea', 'Rudi zeigt ihnen drei Symbole auf der Karte: hören, schauen und teilen.', 'kartenlabor', 'Rudi: „Jeder von uns sucht auf eine andere Art.“', 'Rudi'),
                scene('teamwork', 'Milo hört das Sternenklingen. Luma findet eine Spur. Rudi baut eine sichere Laterne.', 'sternensuche', 'Hören. Schauen. Zusammenbringen.'),
                scene('discovery', 'Gemeinsam setzen die Freunde die drei Hinweise in die Karte.', 'kartenlabor', 'Die erste Spur leuchtet auf!'),
                scene('resolution', 'Plötzlich erscheinen die Sterne wieder und zeigen einen klaren Weg nach Hause.', 'sternennacht', 'Die Karte strahlt – dank Teamgeist.'),
                scene('lesson', 'Milo fasst zusammen: Erst gemeinsam planen, dann handeln. Das spart Zeit und hilft allen.', 'sternengarten', 'Lernpunkt: Gute Teams planen gemeinsam.', 'Milo'),
            ],
        },
        {
            title: 'Der Mut über der Wolke',
            scenes: [
                scene('establishing', 'Eine leuchtende Wolkenbrücke führt zu einem verlorenen Mutstern.', 'wolkenbruecke', 'Der Mutstern wartet auf der anderen Seite.'),
                scene('characters-enter', 'Milo blickt hinunter und wird unsicher. Seine Knie fühlen sich wackelig an.', 'wolkenrand', 'Milo: „Sie ist sehr hoch.“', 'Milo'),
                scene('problem', 'Er versucht zu lächeln, doch die Brücke bewegt sich im Wind.', 'wolkenbruecke', 'Mut darf sich auch nach Angst anfühlen.'),
                scene('support', 'Rudi erklärt, dass Mut ein kleiner sicherer Schritt sein kann.', 'wolkenrand', 'Rudi: „Wir prüfen zuerst und halten Abstand.“', 'Rudi'),
                scene('plan', 'Luma testet mit einer Feder, wo die Brücke stabil ist.', 'wolkenbruecke', 'Luma: „Hier ist der sichere Weg.“', 'Luma'),
                scene('teamwork', 'Die Freunde gehen langsam nebeneinander und machen eine Pause nach jedem Absatz.', 'wolkenbruecke', 'Ein Schritt. Pause. Zusammen atmen.'),
                scene('resolution', 'Der Mutstern leuchtet, als Milo um Hilfe bittet und sicher ans Ziel kommt.', 'mutstern', 'Milo: „Mutig sein heißt nicht allein sein.“', 'Milo'),
                scene('lesson', 'Sie bringen den Stern zurück und merken: Gefühle zählen, gute Hilfe auch.', 'sternengarten', 'Lernpunkt: Gefühle ernst nehmen und sicher handeln.'),
            ],
            learning: 'Gefühle ernst nehmen und sichere Entscheidungen treffen',
        },
        {
            title: 'Das Geheimnis der Mondblume',
            scenes: [
                scene('establishing', 'Im Sternengarten lässt eine kleine Mondblume ihre Blätter hängen.', 'mondgarten', 'Warum blüht die Mondblume heute nicht?'),
                scene('observation', 'Luma rät nicht sofort. Sie schaut erst genau auf Licht, Boden und Wasser.', 'mondgarten', 'Luma: „Wir beobachten, bevor wir etwas verändern.“', 'Luma'),
                scene('problem', 'Milo möchte die Blume schnell mit Wasser übergießen.', 'mondgarten', 'Milo: „Vielleicht hilft ganz viel Wasser!“', 'Milo'),
                scene('experiment', 'Rudi schlägt einen Vergleich vor: zwei kleine Töpfe, gleich und nur eine Veränderung.', 'gartenlabor', 'Rudi: „Ein kleiner Test zeigt uns die Antwort.“', 'Rudi'),
                scene('waiting', 'Die Freunde warten und dokumentieren, wie sich die Blätter verändern.', 'gartenlabor', 'Beobachten braucht ein bisschen Zeit.'),
                scene('discovery', 'Der Topf mit weniger Wasser und mehr Licht wird sichtbar kräftiger.', 'gartenlabor', 'Zu viel Wasser war das Problem.'),
                scene('resolution', 'Sie stellen die Mondblume ans richtige Licht und gießen nur wenig.', 'mondgarten', 'Die Mondblume öffnet ihre silbernen Blüten.'),
                scene('lesson', 'Die Freunde lernen: Natur braucht Aufmerksamkeit, Geduld und keinen unnötigen Eingriff.', 'sternengarten', 'Lernpunkt: Beobachten, vergleichen, respektieren.'),
            ],
            learning: 'Naturbeobachtung, Experimente und Respekt',
        },
        {
            title: 'Das Wir-hören-zu-Fest',
            scenes: [
                scene('establishing', `${seriesBible.title} plant ein Fest für die schüchternen Kometen.`, 'sternengarten', 'Heute soll jedes Wesen Platz bekommen.'),
                scene('misunderstanding', 'Milo spricht von Musik, Luma von Ruhe und Rudi von einem großen Essen.', 'kartenlabor', 'Drei Ideen – aber noch kein gemeinsamer Plan.'),
                scene('problem', 'Alle reden gleichzeitig und niemand fühlt sich verstanden.', 'festplatz', 'Luma hält inne: „Lasst uns zuhören.“', 'Luma'),
                scene('listening', 'Jede Figur hat eine ruhige Sprechzeit und wiederholt einen Wunsch des anderen.', 'festplatz', '„Du möchtest, dass es nicht zu laut wird.“'),
                scene('plan', 'Gemeinsam entsteht eine kleine Musikinsel, ein Ruhebereich und ein einfacher Picknicktisch.', 'festplatz', 'Mehrere Bedürfnisse passen zusammen.'),
                scene('celebration', 'Die Kometen wählen selbst, wo sie sich am wohlsten fühlen.', 'festplatz', 'Jede Kometenstimme zählt.'),
                scene('resolution', 'Das Fest bleibt freundlich, weil die Freunde nachfragen statt zu raten.', 'festplatz', 'Alle finden ihren passenden Platz.'),
                scene('lesson', 'Zuhören macht aus vielen einzelnen Ideen eine gemeinsame gute Lösung.', 'sternengarten', 'Lernpunkt: Zuhören und freundlich nachfragen.'),
            ],
            learning: 'Zuhören, Bedürfnisse erkennen und integrieren',
        },
        {
            title: 'Rudis großer kleiner Plan',
            scenes: [
                scene('establishing', 'Rudi will den Weltraumgarten aufräumen. Vor ihm liegt jedoch ein riesiger Berg.', 'raumgarten', 'So viele Dinge auf einmal!'),
                scene('problem', 'Rudi versucht alles gleichzeitig und verliert die Übersicht.', 'raumgarten', 'Rudi: „Wo fange ich denn an?“', 'Rudi'),
                scene('support', 'Milo fragt, was heute wirklich wichtig ist. Luma zeichnet vier kleine Bereiche.', 'kartenlabor', 'Ein großer Berg wird vier kleine Aufgaben.'),
                scene('first-step', 'Die Freunde räumen zuerst nur den Sternensand und feiern den sichtbaren Fortschritt.', 'raumgarten', 'Kleiner Bereich eins ist geschafft.'),
                scene('sorting', 'Danach sortieren sie behalten, reparieren und verantwortungsvoll weitergeben.', 'raumgarten', 'Nicht alles muss weg. Jedes Ding hat einen Zweck.'),
                scene('setback', 'Ein Karton fällt um. Rudi lacht und beginnt ruhig noch einmal von vorn.', 'raumgarten', 'Ein Rückschritt darf kein großes Ende sein.'),
                scene('resolution', 'Nach und nach wird der Garten hell, ordentlich und wieder benutzbar.', 'sternengarten', 'Viele kleine Schritte schaffen ein großes Ergebnis.'),
                scene('lesson', 'Rudi merkt: Ein Plan beginnt klein und lässt Raum für Pausen.', 'sternengarten', 'Lernpunkt: Große Aufgaben in sichere Schritte teilen.'),
            ],
            learning: 'Aufgaben teilen, Rückschläge annehmen und Verantwortung',
        },
    ];
    return stories.slice(0, count).map((story, index) => ({
        episode: index + 1,
        title: `${seriesBible.title}: ${story.title}`,
        hook: story.scenes[0].narration,
        durationSeconds: 60,
        learning: story.learning,
        sceneCount: CHILD_SCENES_PER_EPISODE,
        scenes: story.scenes,
        caption: story.scenes.filter((item, sceneIndex) => sceneIndex === 0 || sceneIndex === story.scenes.length - 1).map(item => item.narration).join(' ') + '\n\nKindgerechte Originalgeschichte · keine Veröffentlichung ohne Freigabe.',
        format: 'childrens-story',
        seriesBible,
    }));
}

function planSeries(topic, count = 3) {
    const subject = cleanText(topic, 160);
    if (subject.length < 3) throw new Error('Das Serienthema muss mindestens 3 Zeichen lang sein.');
    const episodeCount = Math.max(1, Math.min(MAX_EPISODES, Number.parseInt(count, 10) || 3));
    const childSeries = /\b(kinder|kinderserie|kindgerechte|kids|kindergarten|grundschule)\b/i.test(subject);
    const businessAngles = [
        { title: 'Der Einstieg', hook: `Warum ${subject} gerade jetzt wichtig ist.`, lesson: 'Starte mit dem Problem, das deine Zielgruppe sofort erkennt.', action: 'Notiere heute einen konkreten Schritt.' },
        { title: 'Der häufigste Fehler', hook: `Was bei ${subject} oft Zeit und Geld kostet.`, lesson: 'Trenne sichtbare Aktivität von messbarem Ergebnis und prüfe Annahmen klein.', action: 'Prüfe einen Ablauf auf unnötige Schritte.' },
        { title: 'Das sichere Vorgehen', hook: `So testest du ${subject} ohne großes Risiko.`, lesson: 'Definiere eine kleine Zielgruppe, ein klares Versprechen und ein messbares Erfolgskriterium.', action: 'Plane einen Test für die nächsten sieben Tage.' },
        { title: 'Praxisbeispiel', hook: `So wird aus ${subject} ein umsetzbarer Ablauf.`, lesson: 'Beschreibe Eingang, Bearbeitung, Prüfung und das gewünschte Ergebnis.', action: 'Dokumentiere deinen Ablauf in vier Schritten.' },
        { title: 'Nächster Schritt', hook: `So entwickelst du ${subject} weiter.`, lesson: 'Nutze echte Signale, verbessere einen Engpass und wiederhole nur den funktionierenden Teil.', action: 'Wähle heute eine Kennzahl für die nächste Folge.' },
    ];
    if (childSeries) return childStoryEpisodes(createSeriesBible(subject), episodeCount);
    return Array.from({ length: episodeCount }, (_, index) => {
        const angle = businessAngles[index];
        const sceneTexts = [angle.hook, angle.lesson, angle.action, `${subject} · Folge ${index + 1} von ${episodeCount} · naturvitale.tech`];
        const scenes = sceneTexts.map((text, sceneIndex) => ({ ...scene(sceneIndex % 2 ? 'move' : 'establishing', text, 'business', text), duration: 15 }));
        return {
            episode: index + 1,
            title: `${subject}: ${angle.title}`,
            hook: angle.hook,
            durationSeconds: 60,
            sceneCount: scenes.length,
            scenes,
            caption: `${sceneTexts.join(' ')}\n\nMehr: https://naturvitale.tech/`,
            format: 'business',
            seriesBible: null,
        };
    });
}

function wrapText(value, width = 34, maxLines = 4) {
    const words = cleanText(value, 500).split(' ');
    const lines = [];
    let line = '';
    for (const word of words) {
        if (`${line} ${word}`.trim().length > width && line) {
            lines.push(line);
            line = word;
        } else line = `${line} ${word}`.trim();
    }
    if (line) lines.push(line);
    if (lines.length <= maxLines) return lines.join('\n');
    const visible = lines.slice(0, maxLines);
    visible[maxLines - 1] = `${visible[maxLines - 1].replace(/[.…!?]*$/, '')} …`;
    return visible.join('\n');
}

function runFfmpeg(args) {
    return new Promise((resolve, reject) => {
        const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let error = '';
        child.stderr.on('data', chunk => { error = (error + chunk.toString()).slice(-6000); });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error(`Video-Rendering fehlgeschlagen: ${error.slice(-1400)}`)));
    });
}

function visualPalette(visual, palette) {
    const backgrounds = {
        sternengarten: ['#071B2B', '#17465A', '#36A69C'],
        sternenpfad: ['#0A2135', '#23506A', '#6AC6B7'],
        wolkenweg: ['#193B67', '#496A9F', '#AFCBFF'],
        kartenlabor: ['#101E38', '#3E4A7C', '#8E7CFF'],
        sternensuche: ['#0C253A', '#275A78', '#FFD166'],
        sternennacht: ['#071326', '#132E58', '#5478C8'],
        wolkenbruecke: ['#315A89', '#7DA5D8', '#F4E8FF'],
        wolkenrand: ['#274B79', '#7598C2', '#DCEBFF'],
        mutstern: ['#2B225B', '#7A55A5', '#FFD166'],
        mondgarten: ['#101A32', '#243B65', '#B9D6FF'],
        gartenlabor: ['#15362C', '#2E6A58', '#A8E6CF'],
        festplatz: ['#25194A', '#694F9D', '#FFD166'],
        raumgarten: ['#153046', '#26706D', '#F58B45'],
        business: ['#07130D', '#153A28', '#9DF0B7'],
    };
    return backgrounds[visual] || [palette?.[0] || '#071B2B', palette?.[1] || '#0D3A4A', palette?.[2] || '#173F5F'];
}

function drawMultilineText(context, text, x, y, size, color, lineHeight, maxWidth) {
    context.fillStyle = color;
    context.font = `${size}pt "NV Sans"`;
    const words = cleanText(text, 1000).split(' ');
    const lines = [];
    let line = '';
    for (const word of words) {
        const candidate = `${line} ${word}`.trim();
        if (line && context.measureText(candidate).width > maxWidth) {
            lines.push(line);
            line = word;
        } else line = candidate;
    }
    if (line) lines.push(line);
    lines.forEach((value, index) => context.fillText(value, x, y + index * lineHeight));
    return lines.length;
}

async function encodePng(bitmap, filePath) {
    await new Promise((resolve, reject) => {
        const stream = require('node:fs').createWriteStream(filePath);
        stream.once('error', reject);
        stream.once('finish', resolve);
        pureImage.encodePNGToStream(bitmap, stream).catch(reject);
    });
}

async function createSceneOverlay(scene, episode, sceneIndex, directory) {
    if (!pureImage || !overlayFont) return null;
    const pathOut = path.join(directory, `overlay-${sceneIndex}.png`);
    const bitmap = pureImage.make(720, 1280);
    const context = bitmap.getContext('2d');
    const seriesTitle = episode.seriesBible?.title || 'NaturVitale';
    context.fillStyle = '#FFFFFF';
    context.font = '16pt "NV Sans"';
    context.fillText(seriesTitle, 42, 66);
    context.fillStyle = visualPalette(scene.visual, episode.seriesBible?.palette)[2];
    context.fillText(`FOLGE ${episode.episode} · ${sceneIndex + 1}/${episode.scenes.length}`, 42, 104);
    const titleLines = drawMultilineText(context, episode.title, 42, 164, 22, '#FFFFFF', 32, 636);
    context.fillStyle = '#08151E';
    context.fillRect(28, 996, 664, 180);
    drawMultilineText(context, scene.subtitle || scene.narration, 52, 1040 + Math.max(0, 2 - titleLines) * 2, 17, '#FFFFFF', 31, 616);
    await encodePng(bitmap, pathOut);
    return pathOut;
}

async function createCharacterSprites(characters, directory) {
    if (!pureImage || !overlayFont || !characters?.length) return [];
    const sprites = [];
    for (const character of characters) {
        const bitmap = pureImage.make(150, 300);
        const context = bitmap.getContext('2d');
        context.fillStyle = character.bodyColor;
        context.fillRect(18, 104, 114, 150);
        context.fillStyle = character.accentColor;
        context.fillRect(36, 18, 78, 78);
        context.fillStyle = '#15251F';
        context.fillRect(51, 50, 9, 9);
        context.fillRect(90, 50, 9, 9);
        context.fillRect(63, 78, 30, 6);
        context.fillStyle = character.accentColor;
        context.fillRect(52, 145, 46, 10);
        context.font = '13pt "NV Sans"';
        context.fillStyle = '#FFFFFF';
        context.fillText(character.name, 18, 286);
        const spritePath = path.join(directory, `${character.id}.png`);
        await encodePng(bitmap, spritePath);
        sprites.push({ character, path: spritePath });
    }
    return sprites;
}

function systemCharacterFilters(characters, sceneIndex, action) {
    if (!characters?.length) return [];
    const bases = [82, 294, 506];
    return characters.flatMap((character, index) => {
        const phase = index * 1.7 + sceneIndex * 0.65;
        const move = action === 'characters-enter' || action === 'teamwork' || action === 'first-step' ? 24 : 10;
        const x = `${bases[index] || bases[0]}+${move}*sin(t*1.25+${phase})`;
        const y = `790+${move / 2}*cos(t*1.7+${phase})`;
        const body = character.bodyColor.replace('#', '0x');
        const accent = character.accentColor.replace('#', '0x');
        return [
            `drawbox=x='${x}':y='${y}':w=128:h=172:color=${body}@1:t=fill`,
            `drawbox=x='${x}+18':y='${y}-105':w=92:h=92:color=${accent}@1:t=fill`,
            `drawbox=x='${x}+31':y='${y}-79':w=10:h=10:color=0x15251f@1:t=fill`,
            `drawbox=x='${x}+69':y='${y}-79':w=10:h=10:color=0x15251f@1:t=fill`,
            `drawbox=x='${x}+42':y='${y}+36':w=44:h=9:color=${accent}@1:t=fill`,
        ];
    });
}

function ffmpegText(value) {
    return cleanText(value, 500).replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, '’').replace(/%/g, '\\%');
}

function wavDuration(buffer) {
    const sampleRate = buffer.readUInt32LE(24);
    const byteRate = buffer.readUInt32LE(28);
    return sampleRate && byteRate ? (buffer.length - 44) / byteRate : 0;
}

async function writeNarration(text, directory, index, speaker = '') {
    const pitch = /milo/i.test(speaker) ? 64 : /luma/i.test(speaker) ? 72 : /rudi/i.test(speaker) ? 42 : 52;
    const data = Buffer.from(meSpeak.speak(cleanText(text, 500), { rawdata: true, speed: 146, pitch, amplitude: 90 }));
    const wavPath = path.join(directory, `scene-${String(index).padStart(2, '0')}.wav`);
    await fs.writeFile(wavPath, data);
    return { path: wavPath, duration: wavDuration(data) };
}

async function renderScene(scene, episode, sceneIndex, directory, sprites) {
    const palette = visualPalette(scene.visual, episode.seriesBible?.palette);
    const overlayPath = await createSceneOverlay(scene, episode, sceneIndex, directory);
    const narration = await writeNarration(scene.narration, directory, sceneIndex, scene.speaker);
    const outputPath = path.join(directory, `scene-${String(sceneIndex).padStart(2, '0')}.mp4`);
    const duration = Number(scene.duration || SCENE_SECONDS);
    const audioTempo = Math.max(1, narration.duration ? narration.duration / Math.max(1, duration - 0.45) : 1);
    const movement = (sceneIndex % 2 ? 1 : -1) * (5 + sceneIndex % 3);
    const usePngLayers = Boolean(overlayPath && sprites.length);
    const args = ['-y', '-f', 'lavfi', '-i', `color=c=${palette[0].replace('#', '0x')}:s=720x1280:r=30:d=${duration}`, '-i', narration.path];
    if (usePngLayers) {
        args.push('-loop', '1', '-i', overlayPath);
        for (const sprite of sprites) args.push('-loop', '1', '-i', sprite.path);
    }
    const backgroundFilters = `drawbox=x=0:y=0:w=iw:h=ih:color=${palette[0]}@1:t=fill,drawbox=x=0:y=0:w=iw:h=560:color=${palette[1]}@0.35:t=fill,drawbox=x='-30+${movement}*sin(t*.7)':y=0:w=210:h=1280:color=${palette[2]}@0.11:t=fill,drawbox=x='530-${movement}*sin(t*.9)':y=0:w=180:h=1280:color=${palette[2]}@0.08:t=fill,fade=t=in:st=0:d=0.22,fade=t=out:st=${Math.max(0, duration - 0.25)}:d=0.25`;
    let filters;
    let last;
    if (usePngLayers) {
        filters = [`[0:v]${backgroundFilters}[bg]`, `[bg][2:v]overlay=0:0:shortest=1[tmp0]`];
        last = 'tmp0';
        sprites.forEach((sprite, index) => {
            const x = [76, 285, 494][index] || 76;
            const amplitude = scene.action === 'teamwork' || scene.action === 'characters-enter' ? 24 : 10;
            const phase = index * 1.7 + sceneIndex * 0.65;
            const next = `tmp${index + 1}`;
            filters.push(`[${last}][${index + 3}:v]overlay=x='${x}+${amplitude}*sin(t*1.25+${phase})':y='690+${amplitude / 2}*cos(t*1.7+${phase})':shortest=1[${next}]`);
            last = next;
        });
    } else {
        const subtitle = wrapText(scene.subtitle || scene.narration, 31, 4).replace(/\n/g, '\\n');
        const title = wrapText(episode.title, 28, 2).replace(/\n/g, '\\n');
        const visualFilters = [
            ...systemCharacterFilters(episode.seriesBible?.characters, sceneIndex, scene.action),
            `drawtext=font='DejaVu Sans':text='${ffmpegText(episode.seriesBible?.title || 'NaturVitale')}':fontcolor=white:fontsize=24:x=42:y=52`,
            `drawtext=font='DejaVu Sans':text='${ffmpegText(`FOLGE ${episode.episode} · ${sceneIndex + 1}/${episode.scenes.length}`)}':fontcolor=${palette[2]}:fontsize=22:x=42:y=96`,
            `drawtext=font='DejaVu Sans':text='${ffmpegText(title)}':fontcolor=white:fontsize=30:x=42:y=150:line_spacing=5:box=1:boxcolor=${palette[0]}@0.65:boxborderw=14`,
            `drawtext=font='DejaVu Sans':text='${ffmpegText(subtitle)}':fontcolor=white:fontsize=31:x=42:y=1015:line_spacing=10:box=1:boxcolor=${palette[0]}@0.82:boxborderw=20`,
        ];
        filters = [`[0:v]${backgroundFilters},${visualFilters.join(',')}[vout]`];
        last = 'vout';
    }
    args.push('-filter_complex', filters.join(';'), '-map', `[${last}]`, '-map', '1:a:0');
    args.push('-af', `atempo=${Math.min(2, audioTempo).toFixed(4)},apad,volume=0.82,afade=t=in:st=0:d=0.15,afade=t=out:st=${Math.max(0, duration - 0.35)}:d=0.3`, '-t', String(duration), '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', outputPath);
    await runFfmpeg(args);
    return outputPath;
}

async function renderEpisode(episode, outputPath) {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), `nv-series-${episode.episode}-`));
    try {
        const scenes = Array.isArray(episode.scenes) && episode.scenes.length ? episode.scenes : [{ ...scene('establishing', episode.hook, 'business', episode.hook), duration: 60 }];
        const sprites = await createCharacterSprites(episode.seriesBible?.characters, directory);
        const scenePaths = [];
        for (let index = 0; index < scenes.length; index += 1) {
            scenePaths.push(await renderScene(scenes[index], episode, index, directory, sprites));
        }
        const concatPath = path.join(directory, 'concat.txt');
        await fs.writeFile(concatPath, scenePaths.map(scenePath => `file '${scenePath.replace(/'/g, "'\\''")}'`).join('\n'));
        await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', concatPath, '-c', 'copy', '-movflags', '+faststart', outputPath]);
        const stat = await fs.stat(outputPath);
        return {
            outputPath,
            bytes: stat.size,
            sceneCount: scenes.length,
            durationSeconds: scenes.reduce((sum, scene) => sum + Number(scene.duration || SCENE_SECONDS), 0),
            hasNarration: true,
            renderingMode: 'animated-scene-pipeline',
            characterRegistry: episode.seriesBible?.characters || [],
        };
    } finally {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

module.exports = { planSeries, renderEpisode, createSeriesBible, wrapText, drawMultilineText };
