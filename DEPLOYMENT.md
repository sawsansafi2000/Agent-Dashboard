# Deployment des NV-Agenten-Systems

## Empfohlene Zielarchitektur

Für einen eigenen Linux-Cloud-Server ist `Docker Compose + Caddy` der bevorzugte Weg. Caddy übernimmt HTTPS-Zertifikate, Docker startet den Dienst nach Serverneustarts neu, und benannte Volumes bewahren Datei- und SQLite-Zustände.

Wichtig: Der unterstützte Produktivpfad ist `compose.yaml` mit Caddy, Portal-Egress-Proxy, verschlüsseltem Backup und optional aktivierter Offsite-Synchronisierung. `CADDY_PASSWORD_HASH` muss in `.env` als Docker-Compose-Wert mit verdoppelten Dollarzeichen hinterlegt werden (`$2a$...` → `$$2a$$...`); andernfalls interpretiert Compose die Dollarzeichen als Variablennamen und Caddy akzeptiert keine Anmeldung. Im Container kommt danach wieder der reguläre bcrypt-Hash an. Auf Servern mit maximal 2 GB RAM wird für den Caddy/Coraza-Build kurzzeitig eine externe 2-GB-Swap-Datei verwendet; sie wird nach dem Build wieder entfernt. Der reguläre Betrieb benötigt keine Swap-Datei. `render.yaml`, `fly.toml` und PM2 sind nur Legacy-/Unterprojektpfade. Das System darf nur mit **einer App-Instanz** laufen. Der Kontrollzustand ist dateibasiert; die Mission-Queue wird in SQLite gespeichert. Horizontales Multi-Host-Clustering oder Peer-to-Peer-Konsens sind nicht implementiert.

Das Docker-Image startet das Root-Dashboard samt internem Runner standardmäßig im lokalen, deterministischen Ausführungsmodus und speichert SQLite unter `/app/data/dashboard.sqlite`. Dieser Modus benötigt keinen Modellschlüssel und ruft weder OpenAI noch Ollama auf; er führt nur die unten dokumentierten, begrenzten Datenoperationen aus. Modellbasierte autonome Ideen-Generierung bleibt separat und standardmäßig deaktiviert. Bestehende Kontrollzustände im Volume werden nicht durch Umgebungsvariablen überschrieben.

## 1. Vorbereitung

Du benötigst:

- einen privaten Git-Remote mit diesem Projekt,
- einen Linux-Server mit mindestens 1 CPU, 1 GB RAM und persistentem Speicher,
- die Domain `naturvitale.tech` mit DNS-Einträgen auf die öffentliche IP des Servers,
- einen DNS-A/AAAA-Eintrag auf die öffentliche IP des Servers,
- die vorhandenen Secret-Werte aus der lokalen `.env`.

Die echte `.env` darf niemals committed oder in ein Container-Image kopiert werden. Sie ist durch `.gitignore` und `.dockerignore` ausgeschlossen.

Vor dem Upload lokal ausführen:

```bash
npm ci
npm run verify:technical
```

Der technische Abnahmelauf findet alle aktiven Tests unter `test/` und `portal/` automatisch. `Stripe Connect` sowie automatische Social-Veröffentlichung sind in `compose.yaml` und `.env.example` standardmäßig deaktiviert und dürfen nur durch explizite Produktionskonfiguration aktiviert werden. Ein vollständiger Deployment-Smoke-Test gegen die reale Instanz folgt mit:

```bash
npm run verify:deployment -- https://naturvitale.tech
```

### Separate Produkt-SKUs

Agent-Firewall, Evidence Layer und die optionale Trust Suite benötigen jeweils eigene Stripe-Produkt- und Price-IDs in `STRIPE_PRODUCT_CATALOG`. Die Felder `productDomain=agent_firewall|evidence_layer|trust_suite` aktivieren die abweichungsfesten Entitlements, Scopes und Usage-Meter. Fehlende oder domänenübergreifend geteilte IDs lassen den Portalstart mit einem Konfigurationsfehler abbrechen. Nie die Price-ID eines Einzelprodukts für das andere verwenden.

Vor Erstellung einer Checkout-Sitzung liest das Portal den konfigurierten Stripe-Preis schreibfrei und vergleicht Produkt-ID, Währung, Betrag, Aktivstatus und Intervall mit dem Serverkatalog. Erwartete Stripe-Produkt-/Price-IDs werden zusätzlich in den Checkout-Metadaten validiert. Die Katalogänderung führt selbst keine Stripe-Produkterstellung, echte Zahlung, Refund, DNS- oder Routing-Änderung aus. Vor einer Live-Aktivierung müssen die eigenen Test- und Live-IDs, Steuer-/Rechtsangaben und die Leistungsbeschreibung separat bestätigt werden. Detailverträge stehen unter [portal/docs/agent-firewall.md](./portal/docs/agent-firewall.md), [portal/docs/evidence-layer.md](./portal/docs/evidence-layer.md) und [portal/docs/trust-suite.md](./portal/docs/trust-suite.md).

Falls dieses Verzeichnis noch kein Git-Repository ist:

```powershell
git init
git add .
git commit -m "Prepare cloud deployment"
git branch -M main
git remote add origin <PRIVATE-GIT-URL>
git push -u origin main
```

Vor `git add` kontrollieren, dass `.env` nicht erscheint:

```powershell
git status --short
git check-ignore .env
```

## 2. Variante A: Eigener Server mit Docker Compose

### Server vorbereiten

Die folgenden Befehle gelten für Ubuntu 24.04:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

Danach einmal ab- und wieder anmelden und prüfen:

```bash
docker version
docker compose version
```

Firewall öffnen:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

### Projekt installieren

```bash
sudo mkdir -p /opt/agent-dashboard
sudo chown "$USER":"$USER" /opt/agent-dashboard
git clone <PRIVATE-GIT-URL> /opt/agent-dashboard
cd /opt/agent-dashboard
cp .env.example .env
chmod 600 .env
nano .env
```

Mindestens diese Werte eintragen:

```dotenv
OPENAI_API_KEY=<secret>
STRIPE_SECRET_KEY=<secret>
STRIPE_PUBLISHABLE_KEY=<secret>
STRIPE_WEBHOOK_SECRET=<secret>
STRIPE_PRODUCT_CATALOG='[{"id":"premium","name":"Premium-Zugang","description":"Leistungsumfang und Bedingungen festlegen","unitAmountCents":9900}]'
BREVO_API_KEY=<secret>
SENDER_EMAIL=kontakt@example.com
PORTAL_BACKUP_KEY=<64-hex-zeichen-aus-kryptografischem-zufall>
PORTAL_ERROR_TOKEN=<mindestens-32-zufällige-zeichen>
DASHBOARD_USERNAME=admin
DASHBOARD_PASSWORD=<eigenes-langes-passwort>
CADDY_PASSWORD_HASH=<mit-caddy-hash-password-generiert>
DASHBOARD_PROXY_TOKEN=<64-hex-zeichen-aus-kryptografischem-zufall>
ADMIN_DEV_USERNAME=<separater-admin-benutzer>
ADMIN_DEV_PASSWORD=<separates-langes-passwort>
ADMIN_DEV_WRITE_ENABLED=false
PORTAL_CODE_AGENT_FREE_MONTHLY_LIMIT=20
PORTAL_CODE_AGENT_PREMIUM_MONTHLY_LIMIT=200
DOMAIN=naturvitale.tech
PRODUCTION_APP_URL=https://naturvitale.tech
DASHBOARD_URL=https://naturvitale.tech
PUBLIC_BASE_URL=https://naturvitale.tech
NODE_ENV=production
PORT=3000
```

Für `naturvitale.tech` müssen die DNS-Einträge `A` (und nur bei korrekt eingerichteter IPv6-Adresse auch `AAAA`) auf den Server zeigen. Optional kann `www.naturvitale.tech` per `A`-Record auf dieselbe Server-IP zeigen; Caddy bedient dann beide Hostnamen und stellt HTTPS-Zertifikate automatisch aus. Eingehende Verbindungen auf TCP 80 und 443 müssen erlaubt sein. Danach im Projektverzeichnis ausführen:

```bash
docker compose config
docker compose up -d --build
docker compose ps
curl -fsS -u "$DASHBOARD_USERNAME:$DASHBOARD_PASSWORD" https://naturvitale.tech/health
```

### Öffentliches Portal, E-Mail und Stripe Billing

Das Portal erzeugt Ideen-, Social- und Workflow-Entwürfe mit deterministischen Vorlagen in `portal/local-generation.cjs`, ohne Modellanbieter oder Modellschlüssel. Die Vorlagen sind keine KI-Analyse und müssen ergänzt und überprüft werden; der Premium-Workflow bleibt zugangsgeschützt. Dieser Stand wurde am 9. November 2026 für den Portal-Dienst auf Hetzner bereitgestellt; ein angemeldeter Produktions-End-to-End-Test steht noch aus. Die aktuelle Lösung isoliert den Container nicht vom Netzwerk und schützt nicht automatisch vor zukünftigen direkten Modellaufrufen. Brevo, Stripe und optionale Marktdaten können unabhängig davon Kosten verursachen.

Der Portal-Container verwendet aktuell das separat gebaute Image `nv-agenten:portal-local-1709eb5`; die übrigen Dienste verwenden weiterhin ihre bisherigen Images. Das aktive Compose-Verzeichnis bleibt das Release aus `/opt/agent-dashboard/ACTIVE_RELEASE`, während die Buildquelle unter `/opt/agent-dashboard-releases/release-1709eb5-local-portal` liegt. Vor dem Austausch wurden ein geprüftes verschlüsseltes Portal-Backup erstellt und der alte Compose-Stand als `compose.yaml.before-local-portal-1709eb5` sowie das alte Portal-Image als `nv-agenten:portal-before-local-1709eb5` gesichert. Änderungen am aktiven Compose erfordern weiterhin eine bewusste Prüfung aller Dienste und Bind-Mounts.

Registrierung und Passwort-Reset erfordern `BREVO_API_KEY`, `SENDER_EMAIL` (optional `SENDER_NAME`) sowie eine gültige `PUBLIC_BASE_URL`. Eine Testzustellung und der Klick auf Verifizierungs-/Reset-Links sind vor der Live-Schaltung zu prüfen. Tokens werden nur gehasht gespeichert und laufen ab. Ohne E-Mail-Konfiguration wird kein unbestätigter Account nutzbar.

Für Portal-Käufe wird der serverseitige `STRIPE_PRODUCT_CATALOG` verwendet. Produkt-IDs, Preise und Beschreibungen werden ausschließlich serverseitig bestimmt. Für Einmalkäufe kann beispielsweise Folgendes verwendet werden:

```dotenv
STRIPE_PRODUCT_CATALOG='[{"id":"premium","name":"Premium-Zugang","description":"Leistungsumfang und Bedingungen festlegen","unitAmountCents":9900}]'
```

Wiederkehrende Preise können mit `"recurringInterval":"month"` oder `"recurringInterval":"year"` angegeben werden. Das Portal legt dann eine Stripe Subscription an und zeigt Rechnungen sowie den Stripe Billing Portal-Link im Nutzerkonto an. Der interne Root-Dashboard-Checkout bleibt auf Einmalkäufe beschränkt.

Registriere `https://<deine-domain>/api/portal/stripe-webhook` im Stripe-Dashboard für:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.paid`
- `invoice.payment_failed`
- `charge.refunded`

Die signaturgeprüfte Portal-Webhook-Route speichert Events idempotent und aktualisiert Bestellung, Rechnung, Abo und Zugangsberechtigung transaktional. Zahlungsausfall, Kündigung oder Refund widerrufen den Zugang; ein später erfolgreich bezahltes Abo kann wieder aktiviert werden. Der Checkout-Erfolgsredirect allein erteilt keinen Zugriff.

### On-Demand-KI-Video mit Runpod

Die Qualitätsstufe `cinematic` rendert 1024×1792 FLUX-Szenen auf Runpod und finalisiert die Folge lokal als 1080×1920-H.264-Video. Der Worker skaliert auf null, darf höchstens ein Worker verwenden und stoppt nach fünf Sekunden Leerlauf. Für den offiziellen ComfyUI-Worker 5.11.0 wird ein Runpod-API-Key benötigt, der ausschließlich für den erstellten Endpoint freigegeben ist.

```dotenv
RUNPOD_API_KEY=<endpoint-scoped-runpod-key>
RUNPOD_VIDEO_ENDPOINT_ID=<endpoint-id>
RUNPOD_API_BASE_URL=https://api.runpod.ai/v2
RUNPOD_VIDEO_TIMEOUT_MS=720000
RUNPOD_VIDEO_JOB_TIMEOUT_MS=600000
RUNPOD_VIDEO_SEED=31337
VIDEO_TTS_ENABLED=true
VIDEO_TTS_PROVIDER=piper
VIDEO_TTS_ENDPOINT=http://piper-tts:5100/synthesize
```

Der Endpunkt muss auf dem Runpod-Hub-Worker `runpod-workers/worker-comfyui` 5.11.0 mit FLUX.1-dev-fp8 laufen. Im Endpoint-Editor bleiben `Max workers=1`, `Active workers=0`, `GPU count=1` und `Idle timeout=5` verbindlich. Für geringe Kosten können 16-GB- und 24-GB-GPUs ohne PRO-Klasse ausgewählt werden. Ein 1024×1792-Abnahmerender auf dem produktiven Endpoint wurde am 30. Dezember 2026 mit etwa 53 Sekunden GPU-Ausführung erfolgreich geprüft.

`RUNPOD_API_KEY` und `RUNPOD_VIDEO_ENDPOINT_ID` gehören ausschließlich in die root-lesbare Server-`.env`. Sie dürfen weder committed noch im Dashboard angezeigt werden. Der Client sendet asynchron einen Job, begrenzt Payload, Laufzeit und Polling, redigiert Fehlermeldungen und speichert nur das Bildmaterial temporär; die fertigen Medien bleiben im bestehenden Portal-Medienvolume.

Standardmäßig verwendet das System für `cinematic` den internen `piper-tts`-Dienst mit dem CC0-Modell `Thorsten-Voice/Piper-Thorsten-CC0`. Der Dienst läuft ausschließlich im internen Portal-Netzwerk, erfordert `INTERNAL_AGENT_API_TOKEN`, liefert WAV und verursacht keine Provider- oder Tokenkosten. Der Produktionsworkflow baut sein Image vor jedem Release und prüft dessen Healthcheck mit dem Portal-Start.

```dotenv
VIDEO_TTS_ENABLED=true
VIDEO_TTS_PROVIDER=piper
VIDEO_TTS_ENDPOINT=http://piper-tts:5100/synthesize
```

Ein externer OpenAI-TTS-Anbieter kann explizit mit `VIDEO_TTS_PROVIDER=openai`, `OPENAI_API_KEY`, `VIDEO_TTS_MODEL` und `VIDEO_TTS_VOICE` aktiviert werden. Für diesen Pfad müssen Anbietercredits vorhanden sein. Wenn TTS deaktiviert wird, bleibt `cinematic` mit einem klaren 503-Fehler blockiert statt unbemerkt auf die einfache lokale Sprache zu wechseln; `draft`, `standard` und `high` funktionieren weiterhin unverändert.

### Limits, Datenschutz und Fehlerübersicht

Die persistenten DB-Limits sind konfigurierbar: `PORTAL_API_RATE_LIMIT` (Standard 240 API-Anfragen pro IP und 15 Minuten), `PORTAL_LLM_RATE_LIMIT` (Standard 8 Generierungsanfragen je Nutzer und 15 Minuten; IP-Limit ist dreifach), Loginversuche werden zusätzlich je gehashter E-Mail begrenzt. Lokale Vorlagen reservieren und verbrauchen keine Modell-Tokens; bestehende Nutzungsdaten und Limits bleiben für historische API-Antworten erhalten. Schreibvorgänge werden innerhalb der einzelnen Portal-Instanz serialisiert; für mehrere Instanzen ist ein anderes abgestimmtes Datenbank-/Limiter-Konzept erforderlich.

Angemeldete Nutzer können `/api/account/export` für einen JSON-Export und `DELETE /api/account` zur endgültigen Kontolöschung verwenden. Vorhandene aktive Stripe-Abos werden zunächst gekündigt; wenn Stripe die Kündigung nicht bestätigt, wird die Kontolöschung abgebrochen. Aufbewahrungspflichten und Rechtsgrundlagen für Zahlungen, Rechnungen und Kontodaten müssen vor Produktivbetrieb rechtlich festgelegt werden.

Portalfehler sind im internen Dashboard unter „Portal-Fehler“ sichtbar. Dafür muss ein zufälliger, mindestens 32 Zeichen langer `PORTAL_ERROR_TOKEN` in `.env` gesetzt sein. Derselbe Wert wird dem Portal und Caddy übergeben; Caddy schützt den internen Pfad zusätzlich mit Basic Auth. Ereignisse werden standardmäßig nach 90 Tagen gelöscht (`PORTAL_ERROR_RETENTION_DAYS`); die Fehlerübersicht ersetzt kein externes Error-Tracking oder Alarmierung. Login-Nutzer können Passwort ändern und andere Sitzungen abmelden; gespeicherte Ideen und Workflows können nutzergebunden bearbeitet oder gelöscht werden.

### Verschlüsselte Portal-Backups

Compose startet `portal-backup` und `platform-backup` als Sidecars. `portal-backup` erzeugt sofort und anschließend standardmäßig täglich ein konsistentes, AES-256-GCM-verschlüsseltes Portal-SQLite-Backup. `platform-backup` sichert zusätzlich das Agenten-SQLite und den Caddy-Zustand als verschlüsseltes, authentifiziertes Tar-Archiv. Vor Veröffentlichung und Rotation auf 30 Dateien wird jedes neue Backup entschlüsselt und geprüft; bei einem Fehler bleibt das letzte vorhandene Backup erhalten. Die Healthchecks erwarten gültig benannte, nicht leere Dateien im konfigurierten Altersfenster. Datenvolumes werden nur lesend gemountet; verschlüsselte Portal- und Plattform-Dateien liegen gemeinsam im persistenten Volume `portal_backups` und benötigen ausreichend temporären Speicher zur Integritätsprüfung.

Generiere vor dem Start zwei voneinander unabhängige Werte und bewahre insbesondere den Backup-Schlüssel in einem Passwortmanager/Secret-Store außerhalb des Servers auf:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Setze den ersten Wert als `PORTAL_BACKUP_KEY` (64 Hex-Zeichen, zwingend) und den zweiten als `PORTAL_ERROR_TOKEN` in `.env`. Ohne Backup-Schlüssel startet Compose absichtlich nicht; es gibt keinen unverschlüsselten Fallback. Beobachte den Sidecar mit `docker compose logs --tail=100 portal-backup` und kontrolliere regelmäßig, dass neue `.sqlite.enc`-Dateien im Backup-Volume entstehen.

#### Offsite-Kopie nach Hetzner Object Storage

Das optionale Compose-Profil `offsite` verwendet das auf `rclone` 1.76.0 festgelegte Image und lädt ausschließlich bereits AES-256-GCM-verschlüsselte `portal-*.sqlite.enc`- sowie `platform-*.tgz.enc`-Dateien hoch. Portal-Sicherungen landen unter `portal/`, Agenten- und Caddy-Sicherungen unter `platform/`. Der Dienst mountet das lokale Backup-Volume nur lesend, verwendet private Objekte und `--immutable`; er löscht oder überschreibt keine Remote-Backups. Ohne aktiviertes Profil läuft kein Upload-Dienst.

1. Erstelle im Hetzner Object-Storage-Projekt einen privaten Bucket, vorzugsweise in einer anderen Region als der Cloud-Server. Erzeuge separate S3-Zugangsdaten nur für diesen Zweck und sichere sie unmittelbar in einem Passwortmanager; Hetzner zeigt den Secret Key nach der Erstellung nicht erneut an. Verwende den zum Bucket passenden Endpunkt, z. B. `https://nbg1.your-objectstorage.com` oder `https://fsn1.your-objectstorage.com`.
2. Setze in der nur für root lesbaren Serverdatei `/opt/agent-dashboard/.env` `PORTAL_OFFSITE_BUCKET`, `PORTAL_OFFSITE_ENDPOINT`, `PORTAL_OFFSITE_REGION`, `PORTAL_OFFSITE_ACCESS_KEY_ID` und `PORTAL_OFFSITE_SECRET_ACCESS_KEY`. Die S3-Zugangsdaten nicht committen, in Chatnachrichten senden oder in Shell-Ausgaben protokollieren. Für den gewählten Schlüssel-Notfallplan zusätzlich eine manuell zugängliche, zugriffsbeschränkte 1Password-Secure-Note mit dem bestehenden `PORTAL_BACKUP_KEY` als Recovery-Eintrag pflegen. Den aktiven Schlüssel nicht austauschen, solange nicht alle existierenden Backups mit einem neuen Schlüssel migriert und Wiederherstellungen erfolgreich geprüft wurden.
3. Prüfe die Compose-Konfiguration und aktiviere nur den Upload-Sidecar:

   ```bash
   docker compose --profile offsite config --quiet
   docker compose --profile offsite up -d portal-offsite-backup
   docker compose logs --tail=100 portal-offsite-backup
   ```

4. Verifiziere, dass ein verschlüsseltes Objekt im Bucket erscheint und sich mit dem separat verwahrten Backup-Schlüssel in einer isolierten Testinstanz wiederherstellen lässt. Richte eine begrenzte Remote-Aufbewahrung erst nach erfolgreichem Restore-Test über eine geprüfte Bucket-Lifecycle-Regel ein. Der Upload-Sidecar löscht Remote-Dateien absichtlich nicht; ohne Lifecycle-Regel wächst der Speicherbedarf.

Die Offsite-Kopie schützt vor dem Verlust des Cloud-Servers, aber nicht vor dem Verlust des Hetzner-Projekts oder vor kompromittierten S3-Zugangsdaten. Für eine unabhängige Fehlerdomäne und echte Restore-Unabhängigkeit zusätzlich einen zweiten Anbieter bzw. ein getrenntes Konto sowie regelmäßige Restore-Proben verwenden. Secret-Manager-Zugriff ist in dieser Konfiguration nicht automatisiert: 1Password dient als manuell gepflegter Notfall-Schlüsselbestand; der Schlüssel bleibt für die planmäßige Verschlüsselung zusätzlich in der geschützten Serverkonfiguration.

Für eine Portal-Wiederherstellung müssen Portal und Backup-Sidecar gestoppt sein. Nutze das mit Compose gesetzte Backup-Volume und Portal-Datenvolume; der Restore-Befehl erstellt eine neue Zieldatei, prüft AES-GCM-Authentizität und `PRAGMA integrity_check`, und überschreibt keine vorhandene Datei. Plattform-Sicherungen werden isoliert mit `node scripts/restore-platform-backup.cjs <backup.enc> <neuer-zielordner>` entschlüsselt und automatisch auf Agenten-SQLite-Integrität sowie vorhandenen Caddy-Zustand geprüft. Das Zielverzeichnis muss neu sein; nichts wird in den Produktivstand zurückgeschrieben:

```bash
docker compose stop portal portal-backup
docker volume ls
docker compose run --rm --entrypoint node \
  -v <portal-backup-volume>:/app/backups:ro \
  -v <portal-data-volume>:/restore \
  portal-backup /app/scripts/restore-portal-backup.cjs \
  /app/backups/<backup-datei.sqlite.enc> /restore/portal.sqlite.restored
```

Nach erfolgreicher Prüfung die bestehende Datenbank zunächst sichern und die geprüfte Datei im gestoppten Zustand als `portal.sqlite` einsetzen:

```bash
docker compose run --rm --entrypoint sh \
  -v <portal-data-volume>:/restore \
  portal-backup -c 'cp -p /restore/portal.sqlite /restore/portal.sqlite.pre-restore && mv /restore/portal.sqlite.restored /restore/portal.sqlite'
docker compose up -d portal portal-backup
```

Anschließend Login, Rechnungen und Freischaltungen kontrollieren. Eine Restore-Probe mit echten Produktionsbackups ist vor Live-Schaltung und danach regelmäßig durchzuführen.

### Root-Dashboard-Checkout (`node src/server.cjs`)

The root Express dashboard uses a server-side product catalog. Configure its environment before starting the process; the browser can select catalog IDs but cannot set prices. Prices are one-time EUR amounts between 99 EUR and 30,000 EUR, expressed in cents. Use only offers whose scope, delivery, support and cancellation terms are ready to honor.

Example in PowerShell (replace the placeholders with your own values; never commit credentials):

```powershell
$env:STRIPE_SECRET_KEY = "<Stripe test or live secret key>"
$env:STRIPE_WEBHOOK_SECRET = "<Stripe webhook signing secret for this endpoint>"
$env:PUBLIC_BASE_URL = "https://shop.example.com"
$env:STRIPE_PRODUCT_CATALOG = '[{"id":"starter","name":"Digital Starter","description":"Describe the actual deliverable and terms","unitAmountCents":9900},{"id":"consulting","name":"Consulting Package","description":"Describe the actual service and scope","unitAmountCents":3000000}]'
node src/server.cjs
```

For local development, use a Stripe test secret key (`sk_test_…`), a webhook signing secret (`whsec_…`) and `PUBLIC_BASE_URL=http://localhost:3000`. Production checkout requires a live secret key (`sk_live_…`) and a public HTTPS URL. For `.env` files, start Node with `node --env-file=.env src/server.cjs` (Node 20.6 or newer), or export the variables in the process environment. Node does not override variables already present in its parent environment; set the intended `NODE_ENV` and `PUBLIC_BASE_URL` explicitly when launching the server. Restart the server after changing configuration. `GET /api/products` reports checkout readiness and safe configuration diagnostics without returning any key material.

In the Stripe Dashboard, register `https://<your-public-domain>/api/stripe-webhook` (or your reachable local test tunnel) for `checkout.session.completed` and `checkout.session.async_payment_succeeded`; set `STRIPE_WEBHOOK_SECRET` to that endpoint's signing secret. The endpoint verifies Stripe's signature against the raw request body, validates the paid amount and currency against the configured catalog, and records each event/session only once. The dashboard's confirmed-EUR revenue is calculated from those records. Test with Stripe test keys and test events first. This root-dashboard endpoint remains separate from the public portal fulfillment endpoint.

This root dashboard records paid orders with `fulfillment_status=pending`. It does not create customer accounts, issue or deliver license keys, grant authenticated product access, process refunds, or fulfill coaching/services. Those operations require an actual fulfillment/authentication workflow and must be completed and verified separately; a success redirect is not proof of payment.

### Öffentliches Nutzerportal (MVP)

Compose startet das öffentliche Portal als eigenen `portal`-Dienst aus demselben Image wie das Agent-Dashboard. `/`, `/login`, `/register`, `/dashboard` und die Portal-API unter `/api/*` werden ohne Caddy Basic Auth an diesen Dienst weitergeleitet. Das Portal unterstützt E-Mail-/Passwort-Registrierung, Anmeldung und private, gespeicherte Geschäftsideen-Entwürfe. Passwörter werden mit individuellem Salt und scrypt gehasht; Sitzungen verwenden zufällige, gehashte Tokens in HTTP-only-Cookies. Portal-Konten, Sitzungen und Entwürfe liegen separat im persistenten `portal_data`-Volume.

Angemeldete Nutzer können regelbasierte Ideen privat speichern. Ein serverseitiger Stripe-Kauf schaltet den Workflow-Entwurfsgenerator frei; die Freischaltung erfolgt ausschließlich nach signaturgeprüfter, idempotenter Webhook-Verarbeitung und wird im Portal-Datenbankvolume gespeichert. Generierte Workflows bleiben manuelle Entwürfe und starten keine externen Aktionen. E-Mail-Verifizierung, Passwort-Wiederherstellung und Refund-/Aboverwaltung sind implementiert; ihre produktive End-to-End-Abnahme bleibt erforderlich. Einnahmen werden nicht garantiert. Die Portal-Anmeldedaten sind unabhängig von den Caddy-Basic-Auth-Zugangsdaten. Das `portal_data`-Volume muss in die Datensicherungen aufgenommen werden.

### Agent-Dashboard und Runner im Compose-Betrieb

Das Compose-Image startet `src/server.cjs` und das Agent-Dashboard aus `public/`; es startet nicht die separate `agent-dashboard`-UI. Das Agent-Dashboard und seine API sind ausschließlich unter `/agenten-intern/` per Caddy Basic Auth erreichbar. Caddy entfernt das Präfix vor dem Proxy-Aufruf; das Dashboard leitet seine `/api/...`-Anfragen auf `/agenten-intern/api/...` um. `/api/stripe-webhook` wird zum Root-Dienst geleitet; `/api/portal/stripe-webhook` bleibt beim Portal. Beide Stripe-Endpunkte prüfen die Signatur gegen den unveränderten Request-Body. Der Server startet `src/runAgentLoop.ts` als überwachten Kindprozess. Die interne Task-API bindet nur an `127.0.0.1:3101` im Container; sie wird nicht nach außen veröffentlicht.

Beim Start erzeugt der Entrypoint ein zufälliges `INTERNAL_AGENT_API_TOKEN`, wenn keines in `.env` gesetzt ist. Der Wert wird nicht protokolliert und an den Kindprozess weitergegeben. `DATABASE_PATH` liegt im persistenten `agent_data`-Volume. Dashboard-Missionen und interne Tasks bleiben in SQLite; Übergaben verwenden Idempotenzschlüssel und exponentiellen Backoff. Task-Status und Audit-Ereignis werden in derselben SQLite-Transaktion gespeichert. Abgelaufene Worker-Leases können nach einem Neustart erneut beansprucht werden.

Im lokalen Modus akzeptiert das Dashboard nur diese ausführbaren Befehle:

```text
/local status
/local draft development -- Kontowiederherstellung verbessern
/local draft marketing -- Geschäftsideen validieren
/local list agent-input
/local read agent-input/datei.txt
/local write agent-output/bericht.txt -- Berichtstext
```

Die beiden `draft`-Befehle liefern nach Auftragseingabe feste, regelbasierte Vorlagen für Entwicklungsplanung beziehungsweise Marketing. Sie rufen keinen Modellanbieter auf, erzeugen keinen Code, starten keine Tests und veröffentlichen oder verkaufen nichts. Die Ergebnisse werden wie andere Tasks in der Queue gespeichert; sie sind keine automatische, fortlaufende Agentenentwicklung.

Eingaben für `/local read` müssen unter `data/agent-input`, `data/agent-output` oder `data/reports` liegen. Neue Dateien dürfen nur unter `data/agent-output` erstellt werden; Überschreiben, Pfadübertritte, versteckte Pfade, Symlinks, Shell-Befehle und Codeausführung werden blockiert. Dateioperationen sind größenbegrenzt. Diese Anwendungsgrenzen ersetzen keine Betriebssystem-Sandbox. Die Queue selbst ist eine native SQLite-Taskqueue und stellt keine KI-Textgenerierung bereit.

Lokale Eingabedateien können administrativ in das persistente Volume kopiert werden:

```bash
docker compose exec app sh -c 'mkdir -p /app/data/agent-input'
docker compose cp ./source.txt app:/app/data/agent-input/source.txt
```

Für neue Volumes setzt die Beispielkonfiguration `AGENT_EXECUTION_MODE=local` und `AGENT_LOCAL_AUTOSTART=true`. Ein bereits vorhandener pausierter Kontrollzustand bleibt bewusst pausiert; lokale Ausführung dann ausdrücklich freigeben:

```bash
docker compose exec app npm run control -- approve-local
```

Der Developer-Agent im Root-Dashboard reiht ausschließlich begrenzte lokale `/local`-Aufgaben in die persistente Task-Queue ein. Unterstützt werden `/local status`, `/local draft`, `/local list`, `/local read` und `/local write` (nur neue Dateien unter `data/agent-output/`). Der Endpunkt ist nur bei `AGENT_EXECUTION_MODE=local` verfügbar und wird im modellbasierten Modus mit HTTP 503 abgelehnt, statt Befehle versehentlich als Modellprompt zu verarbeiten. Es gibt keine beliebige Codeausführung, keine Git-Operation und keine freien Shell-Befehle.

Der normale Portal-Code-Agent liegt nach der Kontoanmeldung unter `/dashboard`. Er ist für registrierte Nutzer tenant-isoliert, bietet den kostenlosen Tarif ohne Modellkosten und speichert Aufgaben, Quellcode und Ergebnisse nur beim jeweiligen Konto. Externe Codeausführung und Schreibzugriff auf das Server-Repository sind bewusst ausgeschlossen.

Der Admin-Entwicklungsbereich liegt hinter Caddy unter `/agenten-intern/admin-dev`. Sein geschützter Endpunkt `GET /api/admin-dev/readiness` zeigt ausschließlich Konfigurationsstatus – niemals Secretwerte – und trennt automatisierbare Prüfungen von externen Abnahmen. Der Bereich benötigt zusätzlich `ADMIN_DEV_USERNAME`/`ADMIN_DEV_PASSWORD`. Er bietet Datei-Explorer, projektweite Suche, revisionssicheren Editor, auditiertes Speichern und ausschließlich freigegebene Validierungsbefehle (`build`, `typecheck`, `test`, `dashboard-build`) sowie Datei anlegen, Ordner anlegen, Löschen, Änderungsverlauf, Projekt-Suche und Wiederherstellen. Speichervorgänge verwenden eine SHA-256-Dateirevision und lehnen gleichzeitige Konflikte mit HTTP 409 ab. Gespeicherte Änderungen werden zusätzlich in der persistenten Dashboard-Datenbank protokolliert und nach Container-Neuerstellung erneut auf die Source-Dateien angewendet. `ADMIN_DEV_WRITE_ENABLED=true` darf nur in einer ausdrücklich freigegebenen, geschützten Entwicklungsinstanz gesetzt werden; Produktion bleibt standardmäßig lesend. Secret-, Datenbank-, Git-, `node_modules`-, `dist`- und Build-Artefaktpfade sind gesperrt. Der Admin-Coding-Modus nutzt einen Compose-eigenen, nicht öffentlich exponierten llama.cpp-Dienst über `OLLAMA_BASE_URL` (Kompatibilitätsname) und das lokale Modell `OLLAMA_CODER_MODEL`. Das Laufzeit-Image lädt `Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF` in der kleinen Q4_K_M-Quantisierung einmalig in das persistente `llama_models`-Volume; dadurch entstehen keine externen Modell-Providerkosten, aber lokaler CPU-, RAM- und Speicherbedarf. Gegenüber dem vollständigen Ollama-CUDA-Image spart dieser CPU-Pfad mehrere Gigabyte Imagegröße auf kleinen Servern. Vor produktivem Einsatz muss der kleine 0,5B-Modus fachlich anhand echter Aufgaben abgenommen werden: Er ist deutlich weniger leistungsfähig als ein Cloud-Coding-Agent. Patches werden ausschließlich als Vorschlag erzeugt und vor optionaler GitHub-Promotion in isolierten Worktrees gebaut und getestet. Validierungen verwenden eine temporäre Workspace-Kopie und eine minimale Umgebungsvariableliste. Externe Zahlungen, E-Mail-/Social-Provider, Serverzugänge und rechtliche Abnahmen können technisch vorbereitet, aber ohne freigegebene Zugangsdaten oder fachliche Prüfung nicht autonom vollendet werden. Zusätzlich erzwingt das Portal für 24/7-Autonomie persistente Standing-Approval-Policies pro Aktionstyp (inklusive Ablaufdatum, Emergency-Stop und Auditlog). Payment-Autonomie bleibt gesperrt, bis Scope + Caps persistiert und ein erfolgreicher, frischer Control-Check vorhanden ist.

### Kapazitätsstufen für Agenten und Video

Die Software unterscheidet bewusst zwischen vorhandenen, rein lokalen Funktionen und zusätzlicher Modellhardware:

- **Aktuelle CPU-Stufe:** regelbasierte Portal-Agenten, kleine lokale Coder, sichere Arbeitsbereiche, FFmpeg-basierte Szenenvideos, meSpeak-Sprache, Untertitel, Clips, Tests und Build-Verifikation. Diese Stufe erzeugt keine externen Modellkosten, ist bei komplexen Coding- oder Sprachaufgaben aber qualitativ begrenzt.
- **Coding-GPU-Stufe:** 32–64 GB RAM, 24 GB VRAM, 1–2 TB NVMe und ein quantisiertes 7B–14B-Coding-Modell. Dadurch werden längere Kontexte, tiefere Repositoryanalyse und verlässlichere Mehrdateien-Patches möglich; die Gesamtfreigabe bleibt an Worktrees, Tests und Review gekoppelt.
- **Video-GPU-Stufe:** eigener Worker mit NVIDIA-GPU, bevorzugt 24 GB VRAM oder mehr, persistentem Modellcache, FFmpeg, TTS/Lip-Sync-Modellen und begrenzter Jobqueue. Der Portal-Dienst aktiviert den Worker nur über `NV_GPU_WORKER_URL`, `NV_GPU_WORKER_TOKEN` und `NV_GPU_AVATAR_MODEL`; ohne alle drei Werte bleibt die sichere lokale Videopipeline aktiv.
- **24/7-Stufe:** getrennte CPU- und GPU-Worker, begrenzte parallele Jobs, Datenträger- und Backup-Alerts, Monitoring pro Modell/GPU, automatische Queue-Wiederaufnahme und ein manuell freigegebener Not-Aus.

Software kann einen stärkeren Hardwarepfad vorbereiten, aber nicht mehr Rechenleistung oder Modellqualität erzeugen als verfügbar ist. Ein externer oder lokaler Worker darf erst nach erfolgreichem `/health`-Test, Authentifizierungsprüfung, Render-Smoke-Test und dokumentierter Kapazitätsgrenze für Produktion freigegeben werden.
Patent 6 ist in `docs/invention-disclosures/principle-6-transactional-task-replay.md` als interner, nicht eingereichter Entwurf für transaktionale Task-Persistenz und Wiederanlauf dokumentiert. Es beschreibt keine Inferenz- oder Codegenerierungs-Engine. Die Anwendungsgrenzen des lokalen Executors sind keine Betriebssystem-Sandbox.

Pause und Not-Aus bleiben wirksam. Für den lokalen Task-Runner sind weder `OPENAI_API_KEY` noch ein API-Budget erforderlich. Das bedeutet **keine Anbieter-Tokenkosten für diese lokalen Tasks**, nicht aber null Betriebskosten: Server, Speicher und Strom werden weiterhin benötigt. Das System arbeitet auf einem einzelnen Host; Docker-Neustarts und SQLite-Persistenz helfen bei Prozessausfällen, ersetzen aber kein Backup, keine Hochverfügbarkeit und keine Wiederherstellung nach Datenträgerausfall. Adapter-Training, Fine-Tuning und automatische Selbstkorrektur sind nicht implementiert.

Das öffentliche Portal auf `/` benötigt keine Anmeldung. Das Agent-Dashboard und seine API sind ausschließlich über `/agenten-intern/` mit HTTP Basic Auth und dem Coraza-WAF mit OWASP Core Rule Set geschützt. Caddy reicht Admin-API-Aufrufe nur über den zusätzlich geteilten `DASHBOARD_PROXY_TOKEN` an die App weiter; er muss als zufälliger 64-stelliger Hexwert nur Caddy und der App bekannt sein. Nur der Stripe-Webhook-Pfad ist von der Proxy-Authentifizierung ausgenommen und prüft stattdessen die Stripe-Signatur; der WAF bleibt aktiv. Deshalb müssen `DASHBOARD_USERNAME`, `CADDY_PASSWORD_HASH` und `DASHBOARD_PROXY_TOKEN` in `.env` gesetzt sein. Die Anwendung selbst ist nicht direkt auf dem Host veröffentlicht.

Das Caddy-Image wird lokal mit dem Coraza-Modul gebaut. Der erste Build benötigt daher Internetzugriff und zusätzlichen Speicherplatz für die Go- und Container-Build-Abhängigkeiten. OWASP CRS kann legitime API-Anfragen blockieren; prüfe bei Problemen die Caddy-Logs, bevor Regeln angepasst werden. Den WAF nicht dauerhaft deaktivieren, um einen einzelnen Fehlalarm zu umgehen.

Nach `docker compose up -d` prüfen:

```bash
docker compose ps
docker compose logs --tail=100 app
curl -fsS -u "$DASHBOARD_USERNAME:$DASHBOARD_PASSWORD" https://naturvitale.tech/health
docker compose exec app npm run control -- status
```

Der Health-Endpunkt wird erst gesund, wenn der Runner seine interne Task-API anbietet. Das Docker-Image kompiliert den TypeScript-Runner beim Build vorab, damit der Container nicht erst beim Start den gesamten Runner-Abhängigkeitsbaum mit `tsx` transformieren muss. Ein gesunder Runner kann trotzdem pausiert sein; den Ausführungszustand zusätzlich mit `control status` prüfen. Der Image-Build führt Mission-Bridge-, lokale Queue-, Recovery- und Guardrail-Tests aus.

Der DNS-Eintrag muss bereits auf den Server zeigen. Anschließend:

```bash
docker compose build --pull
docker compose up -d
docker compose ps
docker compose logs --tail=100 app
docker compose logs --tail=100 caddy
```

Prüfen:

```bash
export DASHBOARD_USERNAME=admin
read -s DASHBOARD_PASSWORD
export DASHBOARD_PASSWORD
curl -fsS -u "$DASHBOARD_USERNAME:$DASHBOARD_PASSWORD" https://naturvitale.tech/health
```

Die Health-Route prüft die interne Runner-API und ist durch Caddy-Authentifizierung geschützt.

### Zustand bedienen

Status anzeigen:

```bash
docker compose exec app npm run control -- status
```

Not-Aus aktivieren:

```bash
docker compose exec app npm run control -- stop
```

Not-Aus entfernen, ohne das System automatisch freizugeben:

```bash
docker compose exec app npm run control -- clear-stop
```

System pausieren:

```bash
docker compose exec app npm run control -- pause
```

Nur im ausdrücklich gewählten modellbasierten Modus (`AGENT_EXECUTION_MODE` ungleich `local`) und nach vollständiger fachlicher Freigabe mit festem Cent-Budget aktivieren. Beispiel für 5 EUR:

```bash
docker compose exec app npm run control -- approve 500
```

Diese Freigabe derzeit noch nicht ausführen, solange die produktive Orchestrierung nicht vollständig abgenommen wurde.

### Aktualisieren und zurückrollen

Vor jedem Update Daten sichern:

```bash
docker run --rm -v nv-agenten_agent_data:/data -v "$PWD":/backup alpine tar czf /backup/nv-agent-data-$(date +%F-%H%M).tar.gz -C /data .
```

Update:

```bash
git pull --ff-only
docker compose build --pull
docker compose up -d
npm run verify:deployment -- https://naturvitale.tech
```

Rollback auf einen bekannten Commit:

```bash
git log --oneline -10
git switch --detach <COMMIT-ID>
docker compose build
docker compose up -d
```

Daten wiederherstellen, während die App gestoppt ist:

```bash
docker compose stop app
docker run --rm -v nv-agenten_agent_data:/data -v "$PWD":/backup alpine sh -c "rm -rf /data/* && tar xzf /backup/<BACKUP-DATEI>.tar.gz -C /data"
docker compose start app
```

## 3. Variante B: Klassischer Node-Host mit PM2

Diese Variante eignet sich, wenn auf dem Zielhost kein Docker verwendet werden soll.

### Node und PM2 installieren

Auf Ubuntu 24.04:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs git
sudo npm install -g pm2
node --version
pm2 --version
```

Projekt installieren:

```bash
git clone <PRIVATE-GIT-URL> /opt/nv-agenten
cd /opt/nv-agenten
cp .env.example .env
chmod 600 .env
nano .env
npm ci
npm run test:mission-bridge
npm run test:local-agent
mkdir -p data/logs
pm2 start ecosystem.config.cjs --env production
pm2 save
pm2 startup systemd -u "$USER" --hp "$HOME"
```

`ecosystem.config.cjs` lädt `.env`, startet `src/server.cjs` samt Runner, erzeugt bei Bedarf ein internes Zufallstoken und setzt den standardmäßigen lokalen deterministischen Modus. `APP_BASIC_AUTH` bleibt aus, weil Caddy den Login übernimmt. `pm2 startup` gibt einen weiteren `sudo`-Befehl aus. Diesen exakt einmal ausführen und danach erneut `pm2 save` aufrufen.

Prüfen:

```bash
pm2 status
pm2 logs nv-agenten --lines 100
curl -i http://127.0.0.1:3000/health
```

### HTTPS mit Caddy

Caddy nach der offiziellen Anleitung installieren. Für den Caddy-Systemdienst separate, nur für root lesbare Zugangsdaten bereitstellen:

```bash
sudo install -m 600 /dev/null /etc/caddy/caddy.env
sudoedit /etc/caddy/caddy.env
```

In `/etc/caddy/caddy.env` eintragen:

```dotenv
DOMAIN=naturvitale.tech
DASHBOARD_USERNAME=admin
CADDY_PASSWORD_HASH=<bcrypt-hash-aus-caddy-hash-password>
DASHBOARD_PROXY_TOKEN=<64-hex-zeichen-aus-kryptografischem-zufall>
```

Den Hash lokal mit `caddy hash-password` erzeugen und nur den Hash, nicht das Klartextpasswort, in die Datei übernehmen. `DASHBOARD_PROXY_TOKEN` mit einem kryptografischen Zufallsgenerator erzeugen und identisch als Umgebungsvariable für die App setzen; der Wert darf nicht in Logs oder öffentliche Konfigurationen gelangen. Caddy den Environment-File-Pfad bekannt machen:

```bash
sudo systemctl edit caddy
```

Im geöffneten Drop-in:

```ini
[Service]
EnvironmentFile=/etc/caddy/caddy.env
```

Danach Caddyfile installieren und den Dienst neu laden:

```bash
sudo cp deploy/Caddyfile.pm2 /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl reload caddy
```

PM2-Update:

```bash
cd /opt/nv-agenten
git pull --ff-only
npm ci
pm2 reload ecosystem.config.cjs --update-env
npm run verify:deployment -- https://naturvitale.tech
```

Für Pause, Not-Aus und Freigabe dieselben `npm run control -- ...`-Befehle ohne `docker compose exec app` verwenden.

## 4. Variante C: Render

Die Datei `render.yaml` definiert einen Docker-Webservice mit genau einer Instanz, persistentem Datenträger und Health Check.

1. Projekt in ein privates GitHub- oder GitLab-Repository pushen.
2. In Render **New > Blueprint** wählen.
3. Repository verbinden und `render.yaml` auswählen.
4. Für die als `sync: false` markierten Variablen die echten Werte setzen. Render verwendet `APP_BASIC_AUTH=true`; die App schützt Dashboard und API mit `DASHBOARD_USERNAME` und `DASHBOARD_PASSWORD`. `/health` und der signaturgeprüfte Stripe-Webhook sind ausgenommen.
5. `PRODUCTION_APP_URL` auf die Render-URL oder eigene Domain setzen.
6. `DASHBOARD_URL` auf `<PRODUCTION_APP_URL>` setzen.
7. Deployment starten.
8. Unter **Settings > Custom Domains** die eigene Domain verbinden.
9. `DASHBOARD_USERNAME` und `DASHBOARD_PASSWORD` in der lokalen Shell setzen und mit `npm run verify:deployment -- https://<DOMAIN>` prüfen.

Ein persistenter Render-Datenträger benötigt einen kostenpflichtigen Dienst. Keine zweite Instanz aktivieren.

## 5. Variante D: Fly.io

1. In `fly.toml` den Platzhalter bei `app` durch einen weltweit eindeutigen Namen ersetzen.
2. Fly CLI installieren und anmelden: `fly auth login`.
3. Persistentes Volume in Frankfurt erstellen:

```bash
fly volumes create nv_agent_data --region fra --size 1
```

4. Secrets setzen:

```bash
fly secrets set OPENAI_API_KEY=<secret>
fly secrets set STRIPE_SECRET_KEY=<secret>
fly secrets set STRIPE_PUBLISHABLE_KEY=<secret>
fly secrets set STRIPE_WEBHOOK_SECRET=<secret>
fly secrets set DASHBOARD_USERNAME=admin
fly secrets set DASHBOARD_PASSWORD=<eigenes-langes-passwort>
fly secrets set PRODUCTION_APP_URL=https://<APP-NAME>.fly.dev
fly secrets set DASHBOARD_URL=https://<APP-NAME>.fly.dev
```

5. Deployment und Prüfung:

```bash
fly deploy
fly status
fly logs
fly checks list
```

Danach lokal:

```powershell
npm run verify:deployment -- https://<APP-NAME>.fly.dev
```

`auto_stop_machines` ist deaktiviert und `min_machines_running` steht auf `1`, damit der Dienst auch ohne Benutzeraufruf weiterläuft.

## 6. Lokale Daten übernehmen

Der Ordner `data/` enthält Ideen, Kontrollzustand, Queue und Event-Logs und wird bewusst nicht per Git übertragen.

Vor der Übernahme zuerst lokal pausieren:

```powershell
npm run control -- pause
Compress-Archive -Path data\* -DestinationPath nv-agent-data.zip -Force
```

Für Docker die Dateien nach dem ersten Start in das Volume kopieren:

```bash
docker compose stop app
unzip nv-agent-data.zip -d migrated-data
docker run --rm -v nv-agenten_agent_data:/data -v "$PWD/migrated-data":/source alpine sh -c "cp -a /source/. /data/"
docker compose start app
```

Anschließend Status und Health Check prüfen. Den Zustand nicht gleichzeitig lokal und in der Cloud betreiben, da sonst zwei unabhängige Wahrheiten entstehen.

## 7. Produktions-Checkliste

**Hinweis zum Konfigurationsstand:** Es gibt im Repository keine `compose/.env`; die geladene, ignorierte Datei ist `./.env`. Ein vorhandener Wert dort belegt nicht, dass `/opt/agent-dashboard/.env` auf dem Server identisch ist. Die folgenden Punkte sind daher auf dem aktiven Server zu bestätigen, nicht aus dem Git-Stand abzuleiten.

### Nur durch Menschen mit Zugang/Freigabe abschließbar (Launch-Gate)

#### E-Mail-Zustellung

- [ ] **Brevo/Sender:** In Brevo `BREVO_API_KEY` mit Minimalberechtigung erzeugen oder rotieren, die in `SENDER_EMAIL`/`EMAIL_FROM` verwendete Domain verifizieren und SPF, DKIM und DMARC beim DNS-Anbieter freigeben. Schlüssel und Sender nur in `/opt/agent-dashboard/.env` setzen; im Repository sind API-Key und Sender bereits konfiguriert, aber weder Domain-Authentifizierung noch Zustellung damit bewiesen.
- [ ] **Zustellprobe:** Mit einer freigegebenen realen Mailbox Registrierung/Verifizierung, Ablauf des Verifizierungslinks, erneuten Versand und Passwort-Reset prüfen. Für alle Prüfmails Inbox, Spam, Absenderanzeige, Klicklinks und Ablauf protokollieren. Codepfad: `portal/server.cjs`; Anbieter: Brevo; Empfängerkonto: vom Betreiber freigegeben.

#### Stripe, Live-Zahlung und Refund

- [ ] **Modus konsistent machen:** In Stripe Dashboard und `/opt/agent-dashboard/.env` bestätigen, dass Secret-, Publishable-, Portal-Webhook- und Root-Webhook-Werte zum selben Stripe-Account und Modus gehören. Im geprüften `./.env` ist der Secret Key vom Live-/Restricted-Typ, während der Publishable Key vom Test-Typ ist; für Live einen passenden `pk_live_…`-Wert setzen oder bewusst bestätigen, dass keine Browser-Komponente ihn benötigt.
- [ ] **Endpunkte registrieren:** Im Stripe-Dashboard für die Portal-Domain `https://<domain>/api/portal/stripe-webhook` mit Checkout-, Subscription-, Invoice-, Payment-Failure- und `charge.refunded`-Events sowie separat `https://<domain>/api/stripe-webhook` für den Root-Checkout einrichten. `STRIPE_PORTAL_WEBHOOK_SECRET` bzw. `STRIPE_WEBHOOK_SECRET` müssen die Secrets genau dieser Endpunkte sein.
- [ ] **Live-Abnahme:** Einen kleinen echten Kauf nur mit ausdrücklich freigegebenem Zahlungsmittel und Konto durchführen. Betrag, Währung, Rechnung, genau einmalige Freischaltung, Webhook-Wiederholung, Kündigung, Zahlungsausfall und echten Refund einschließlich Entzug der Portal-Berechtigung prüfen. Die Integrationssuite ersetzt diese Anbieterprüfung nicht.
- [ ] **Angebot und Connect freigeben:** Preis/Leistung des aktuellen Katalogs (`enterprise_os`: 99 EUR einmalig; `starter_monthly`: 4,99 EUR/Monat), Support, Kündigung, Widerruf, Refund und Rechnungslogik schriftlich genehmigen. Repository-Defaults halten `PORTAL_STRIPE_CONNECT_ENABLED=false` und `PORTAL_STRIPE_CONNECT_MODE=disabled`. Marketplace-/Auszahlungsfunktionen nicht öffnen, bevor KYC, Verkäufermodell, 30/70-Settlement, Steuern und `CONNECT_SETTLEMENT_ADMIN_APPROVAL` fachlich freigegeben sind.

#### Recht, Datenschutz, Steuer und Rechnungen

- [ ] **Rechtsprüfung:** Impressum, Datenschutz und Nutzungsbedingungen in `portal/server.cjs` (`/imprint`, `/privacy`, `/terms`) sowie Checkout-Hinweise in `portal/index.html` durch qualifizierte Rechtsberatung für die tatsächlich angebotenen Länder abnehmen. Dabei AV-Verträge/LIA bzw. SCC, Subprozessoren, Hosting, Brevo, Stripe und Social-Plattformen, Drittlandtransfers, Aufbewahrung, Löschung, Support-, Beschwerde-, B2B/B2C- und Widerrufsprozess dokumentieren.
- [ ] **Steuer/Fakturierung:** Steuerberater/Finanzamt müssen Status aus `COMPANY_VAT_NOTICE` (`.env`) sowie Umsatzsteuer, Kleinunternehmerregelung, Steuerlandschaft, Reverse-Charge, Rechnungsinhalt und Nummerierung, Archivierung und steuerliche Behandlung von Subscription, Refund und ggf. Connect-Settlement bestätigen. Eine Fachabnahme ist durch die vorhandenen Referenzprofile nicht ersetzt.

#### Accessibility und Usability

- [ ] **Formale Abnahme:** Namhaften Prüfer festlegen und Kernflows (Start, Registrierung, Verifizierung, Login, Kauf, Kündigung, Refund-Hilfe, Export/Löschung, Social-/OAuth-Verknüpfung, Support) mit Tastatur, Screenreader, 200-%-Zoom, Mobile/Tablet, hohem Kontrast und Fehlermeldungen prüfen; WCAG-Ziel/Abweichungen schriftlich dokumentieren. Ort: öffentliche `portal/index.html`-UI und Rechts-/Supportseiten in `portal/server.cjs`.
- [ ] **Nutzerabnahme:** Mindestens drei repräsentative, nicht am Projekt beteiligte Nutzer lassen Registrierung, Erstnutzen, Kauf/Abbruch, Konto-Selbsthilfe und Support ohne Entwickler-/SSH-Hilfe durchführen; Blocker und Freigabevermerk festhalten.

#### Disaster Recovery und Offsite-Backup

- [ ] **Bucket aktivieren:** Im Hetzner- oder separat freigegebenen S3-Providerkonto privaten Bucket, Endpoint/Region, dedizierte Credentials, Zugriffsrechte und Lifecycle bestätigen. Entsprechende `PORTAL_OFFSITE_*`-Werte nur in `/opt/agent-dashboard/.env` pflegen; im Repository sind Werte vorhanden, aber sie beweisen weder Server-Synchronisation noch Upload. Den `offsite`-Profil-Sidecar auf dem aktiven Server bewusst starten und Logs sowie ein Remote-Objekt prüfen.
- [ ] **Schlüssel und Restore:** `PORTAL_BACKUP_KEY` in einem vom Server unabhängigen Secret-Manager mit Vier-Augen-Zugriff hinterlegen. Ein Remote-Backup herunterladen, entschlüsseln, mit `PRAGMA integrity_check` prüfen und in einer isolierten Instanz starten. Danach Login, Rechnungen, Entitlements und Datenvollständigkeit abnehmen; RPO, RTO, Ansprechpartner und Eskalation schriftlich genehmigen.
- [ ] **Gesamtplattform testen:** Recovery von `portal_data`, `agent_data`, Caddy-/TLS-/DNS-Konfiguration und kompletter Hostverlust üben; für eine unabhängige Fehlerdomäne zweiten Anbieter oder getrenntes Cloud-Konto verwenden und regelmäßige Restore-Termine festlegen.

#### Provider-OAuth und Veröffentlichung

- [ ] **Provider-Konsole:** Für Meta/Facebook/Instagram, TikTok, Google/YouTube und X die Apps, Kontoinhaber, genehmigten Scopes, Datenschutz-/Home-URLs und exakte Callback-URLs `https://<domain>/api/social/oauth/<facebook|instagram|tiktok|youtube|x>/callback` im jeweiligen Entwickler-Dashboard bestätigen. Client-Credentials gehören in `/opt/agent-dashboard/.env`; `SOCIAL_PUBLISHING_ENABLED` bleibt `false`, bis die Freigabe vorliegt. LinkedIn wird im Portal derzeit nur als Entwurfsformat unterstützt und hat keinen OAuth-Anbieter.
- [ ] **Menschliche End-to-End-Freigabe:** Je Anbieter mit einem freigegebenen Testkonto verbinden, Zustimmung widerrufen, Tokenablauf/Refresh und Trenennung prüfen, dann genau einen ausdrücklich genehmigten Testbeitrag einschließlich Medienberechtigung veröffentlichen und löschen. Provider-App-Review, Plattform-Policies, DPA/Rechtsgrundlage und Veröffentlichungslimit vor realen Nutzerkonten schriftlich abnehmen.

Abschließend einen verantwortlichen Betreiber, Rechts-/Steuerfreigabe, Stripe-Accountinhaber, Datenschutzverantwortlichen und OAuth-Kontoinhaber als Genehmiger mit Datum in einem internen Release-Nachweis erfassen; Zugangsdaten niemals in diesen Nachweis aufnehmen.

## 8. Was beim ausgeschalteten Laptop gilt

Nach erfolgreichem Docker-, Render- oder Fly-Deployment läuft das System auf dem externen Host weiter, auch wenn der Laptop ausgeschaltet ist. PM2 erfüllt dies ebenfalls, wenn PM2 auf dem externen Server installiert und als `systemd`-Dienst eingerichtet wurde. Die lokale VS-Code-Sitzung selbst läuft nicht in der Cloud weiter; autonom weiterlaufen kann nur die im Repository implementierte Server- und Agenten-Runtime.
## Revenue/Growth feature flags and operational prerequisites

- `STRIPE_PRODUCT_CATALOG` should include explicitly versioned products; the 4,99-EUR monthly Starter plan is only shown as catalog-backed when such a recurring product exists.
- Optional scenario overrides:
  - `REVENUE_PLAN_TIERS_JSON`
  - `SUCCESS_FEE_MODEL_JSON`
- Autonomous owner-scope marketing requires an active owner policy with:
  - emergency stop disabled
  - consent + spam guard enabled
  - channel allowlist and budget/payment caps set
- Normal tenant autonomy mode remains independent and must not inherit owner privileges.
- Growth self-optimization uses controlled Proposal/Test/Approval/Apply APIs and should be integrated into existing release controls before production promotion.
