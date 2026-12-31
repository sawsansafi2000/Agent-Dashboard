# Natur Vitale Agenten-Architektur

## Quellenlage

Ein ursprüngliches Inhaltsverzeichnis oder eine verbindliche Liste geplanter Agenten ist in diesem Workspace nicht vorhanden. Die Bestandsaufnahme fand nur generische README-Strukturen, einen produktiv laufenden Innovations-Loop sowie unverbundene Gerüste für Dashboard, Kill-Switch und interne App. Die folgende operative Pipeline rekonstruiert die für den angeforderten Geschäftsprozess notwendigen Rollen.

## Agentenpipeline

1. **Innovation Agent** (vorhanden, erweitert)
   - Erzeugt strukturierte Geschäftsideen unter Guardrails.
   - Implementierung: `src/agentLoop.ts`
2. **Feasibility Agent** (neu)
   - Bewertet technische, regulatorische und operative Machbarkeit.
   - Liefert Score, Entscheidung, Risiken und fehlende Voraussetzungen.
3. **Sales Agent** (neu)
   - Definiert Zielkunden, Kanäle, Preislogik und Validierungs-KPIs.
4. **Project Delivery Agent** (neu)
   - Überführt Ideen in Discovery, Validierung oder Wartestatus.
   - Verwaltet Fortschritt, nächsten Meilenstein und Verkaufsmetriken.

Die drei neuen Stufen sind in `src/businessAgents.ts` implementiert und werden für neue sowie bisher unbewertete Ideen durch `src/agentLoop.ts` ausgeführt.

## Datenfluss

`Idee -> Machbarkeit -> Vertrieb -> Projekt -> Dashboard`

Der gemeinsame JSON-Speicher `data/ideas.json` enthält die Analyse direkt an jeder Idee. Das Dashboard liest daraus Agentenstatus und Projektportfolio. Jeder Agent und jedes analysierte Projekt besitzt eine eigene Route unter `/dashboard/agents/:id` beziehungsweise `/dashboard/projects/:slug`.

## Produktionsvertrag

Der unterstützte Produktivpfad ist ausschließlich `compose.yaml` mit Caddy. Der öffentliche Portal-Container läuft in einem internen Netzwerk; Stripe- und Brevo-Verkehr passiert den separat gerouteten HTTPS-Egress-Proxy. Der Root-Dienst bleibt hinter `/agenten-intern/`, während `/api/*` zum Portal gehört. `render.yaml`, `fly.toml` und `ecosystem.config.cjs` sind als Alt-/Legacy-Pfade markiert und bilden diese Topologie nicht ab.

Der aktive Guardrail `INFRASTRUCTURE_READY` sperrt Runner-Ausführung zentral, solange er nicht `true` ist. `ALLOW_GIT_PUSH` bleibt `false`; Admin-Dev kann Dateien im geschützten Workspace ändern, führt aber weder Git-Push noch freie Shellbefehle aus.

## Produktgrenze: Agent-Firewall und Evidence Layer

Die Produkte #4 und #3 teilen keine öffentliche Berechtigungs- oder Abrechnungsidentität:

- `agent_firewall`: eigene Stripe-Produkt-/Price-ID, Entitlement und Scopes für Policy-Entscheidungen und Firewall-Verlauf; Meter `firewall.decisions`.
- `evidence_layer`: eigene Stripe-Produkt-/Price-ID, Entitlement und Scopes für Evidenz, Export und Dispute; Meter `evidence.records`, `evidence.exports`, `dispute.packages`.
- `trust_suite`: eigenständiger optionaler Bundle-SKU, der beide Entitlements ausdrücklich enthält.

`src/stripeCatalog.cjs` ist die kanonische Vertragsdefinition. Ein Legacy-Portal-Abo gewährt nur `portal:workflow`; es kann nicht über ein fremdes Entitlement Premium-API-Zugriff erhalten. `portal/server.cjs` prüft konkrete Produkt-Scopes pro Route und persistiert Nutzung getrennt nach fachlicher Produktdomäne und Monat. Evidence- und Firewall-Verträge besitzen unterschiedliche Meter und Webhook-Ereignisnamen. Die Produkt-APIs führen keine Zahlung, Veröffentlichung, DNS- oder Routing-Änderung aus.

## Vereinfachte öffentliche Oberflächen

Die öffentliche Anwendung zeigt nur fünf verständliche Bereiche: Start, Idee, Belege, Produkte und Konto. Komplexe Agenten-, Autonomie-, Integrations-, Video- und Sandbox-Funktionen bleiben als geschützte Backend-APIs erhalten, werden aber nicht mehr gemeinsam als Standard-Dashboard dargestellt. Sie benötigen eine separate fachliche Oberfläche und dürfen die Kernnavigation nicht wieder mit technischen Untermenüs überlagern.

Die Seiten verwenden kurze Sätze, sichtbare Fokuszustände, große Schaltflächen und mobile Einspalten-Layouts. Produktseiten erklären zunächst Nutzen und Grenze, danach Preis und technischen Quickstart. Rechtstexte bleiben vollständig, erhalten aber denselben einfachen Seitenrahmen und einen kurzen Einstieg.

## Realistische Betriebsgrenzen

- Umsatz und Bestellungen bleiben bei `0` und Quelle `not-connected`, bis ein reales Shop-, Payment- oder CRM-System angebunden ist.
- Scores sind regelbasierte Vorbewertungen und ersetzen keine Rechts-, Medizinprodukt-, Lebensmittel- oder Finanzprüfung.
- Vor Investitionen sind Kundeninterviews, Zahlungsbereitschaft, Unit Economics, Datenschutz und marktbezogene Compliance nachzuweisen.
- Das Kill-Switch-Gerüst ist nicht in den Produktionsloop integriert und enthält widersprüchliche, teilweise nicht kompilierbare Altimplementierungen. Es darf nicht als aktiver Not-Aus betrachtet werden.
- Die interne App ist ein separates, unvollständiges Gerüst und derzeit keine verlässliche Datenquelle für das Operations-Dashboard.

## Revenue- und Growth-Operating-Foundation

- Pricing wird als Konfiguration/Szenario geführt (Starter 4,99 EUR, Pro ca. 19–29 EUR, Business ca. 99 EUR, optional mit Jahresrabatten), nicht als Umsatzversprechen.
- Funnel-Analytics erfassen First-Party-Events (`landing_visit`, `registration`, `checkout_started`, `activation`, `first_verified_revenue`) lokal und auswertbar über `/api/funnel/*`.
- Referral-/Affiliate-Anteile werden nur auf **extern verifizierte, spezifisch attribuierte** Umsätze berechnet. Progressive, rollenbasierte Erfolgsanteile (typisch 20–30 %) sind konfigurierbar.
- Owner-Policy und Tenant-Policy sind getrennt:
  - Owner-Policy kann in einem freigegebenen Rahmen autonome Marketing-Ausführung erlauben (Kanäle, Budgets, Consent, Allowlist, Emergency Stop).
  - Tenant-Policy bleibt separat (manual/approval/autonomous) ohne privilegierten Owner-Bypass.
- Selbstoptimierung läuft nur über Proposal → Test → Approval → Apply (`/api/growth/optimization/proposals*`), nicht als unbeaufsichtigte Code-Selbstmodifikation.

## Autonomous Business OS: Bestand und Phase-1-Vertikalschnitt

Die neue Phase nutzt den bestehenden Node/SQLite-Stack und erweitert ihn; es wird weder Next.js noch PostgreSQL als Voraussetzung eingeführt.

- **Business DNA:** versionierte, tenant-isolierte Unternehmensprofile mit Geschäftsziel, Angebot, Kunden, Prozessen und Regeln in der internen SQLite-Datenbank.
- **Evidence Engine:** Missionen können erst als abgeschlossen gelten, wenn eine Ergebnisakte mit Typ, Zusammenfassung, Payload und Zeitstempel vorliegt und die Abschlussfreigabe erteilt ist.
- **Governed Autonomy:** Business-OS-Missionen nutzen eine eng begrenzte `/local`-Allowlist sowie getrennte Ausführungs- und Abschlussfreigaben; Budget-, Not-Aus- und bestehende Tenant-Policy bleiben für externe Aktionen verbindlich.
- **Demand Validation:** sichere lokale Entwurfsaufgaben erzeugen reproduzierbare Validierungsartefakte; externe Nachfrage- oder Kontaktaktionen bleiben gesperrt, bis sie freigegeben sind.
- **Outcome Analytics:** Missionen, Status, Nachweise und verifizierte Umsätze bleiben in prüfbaren Tabellen verknüpft; Monetarisierung setzt weiterhin externe Stripe-/CRM-Nachweise voraus.
- **Command Center / Orchestrator:** bestehende Missions- und Agentenoberfläche erhält den reproduzierbaren Ablauf Ziel → Plan → sichere Ausführung → Evidence → nächste Freigabe.
- **Agent Teams / Integration Hub:** vorhandene Ideen-, Venture-, Social-, Workflow- und Payment-Agenten werden als Werkzeuge wiederverwendet statt dupliziert.

Vertikaler Phase-1-Prototyp: ein Testunternehmen kann per API gebootstrapped, eine Business-DNA-Version angelegt, eine Demand-Validation-Mission geplant und nur nach separater Ausführungsfreigabe lokal verarbeitet werden. Danach erzwingt das System Evidence und eine weitere Abschlussfreigabe. Der Ablauf ist durch `test/businessOs.integration.test.cjs` reproduzierbar.

Nächste Roadmap-Punkte:
1. Business-DNA im Portal-Benutzerkonto produktiv zugänglich machen und Versionen vergleichen.
2. Branche-/Rollenmodelle für Missionen und Evidence-Schemata ergänzen.
3. Nachweise mit extern bestätigten Umsatz- und CRM-Ereignissen verknüpfen.
4. Genehmigte externe Tools über den vorhandenen Integration Hub statt freie Shell-/Browser-Aufrufe anbinden.
5. Erst nach gemessener Last und Produkt-Markt-Fit eine SQLite-Migration oder Workflow-Engine bewerten.

## Autonomous Business OS: Phase 3 (Portal)

Die aktuelle Portal-Phase erweitert den bestehenden Phase-2-Flow ohne Architekturbruch:

- **Branchenspezifische Mission-Templates & Rollen** für `ecommerce`, `real-estate`, `coaching`, `creator`, `trades`, `hospitality` (API + UI-Vorbelegung).
- **Demand-Validation-Experimente pro Tenant/User** mit Hypothese, Zielmetrik, Budget (Minor Units), Kanal, Outcome und expliziter Evidence-Verknüpfung.
- **Outcome-Analytics** aus verifizierten Missionen/Evidence/Outcomes: Completion-Rate, Evidence-Coverage, durchschnittliche Time-to-Completion und verifizierter, DNA-attribuierter Umsatz je Business-DNA-Version.
- **CRM-/Integrationspfad mit idempotenter Ingestion** für extern verifizierte Outcomes über tenant-gebundene Webhook-Keys; Ereignisse werden als Business-Webhook-Events protokolliert.
- **Sicherheitsgrenze bleibt aktiv:** keine unbeaufsichtigten sensiblen Aktionen durch Webhook-Ingestion (nur persistente Erfassung/Audit, kein Auto-Payout/Auto-Checkout/Auto-Post).

## Autonomous Business OS: Phase 4 (Controlled Integration Hub & Outcome Operations)

Phase 4 erweitert den Phase-3-Vertikalschnitt ohne Architekturwechsel und führt einen kontrollierten Integrationskern mit Migration **24** ein:

- **Per-User Integration Connections (tenant-isoliert):**
  - Provider: `generic_webhook`, `stripe`, `crm`, `outbound_email`
  - Konfigurationsstatus (`inactive|active|error|disabled`) pro Tenant/User/Provider
  - Secrets werden verschlüsselt gespeichert (AES-GCM) und in API-Antworten konsequent maskiert.
- **Replay-sichere Event-Ledger-Verarbeitung:**
  - Jede Ingestion schreibt ein Ledger-Event mit Dedupe-Key und Payload-Hash.
  - Duplikate werden erkannt und nicht erneut verarbeitet.
- **Outcome-Konvertierung aus verifizierten externen Ereignissen:**
  - Verifizierte Events erzeugen Evidence-Einträge, Experiment-Outcomes und Revenue-Attribution.
  - Nicht verifizierte Events bleiben auditierbar, aber ohne operative Konvertierung.
- **Integration Health Dashboard (API):**
  - Adapterbereitschaft, Event-Status (7 Tage), Konvertierungszähler und Revenue-Rollup.
- **Sensible Outbound-Actions mit Safe Defaults:**
  - Default: explizite Zustimmung + explizite Admin-Freigabe erforderlich.
  - Kein unbeaufsichtigtes Contract-/Payment-/Publishing-Verhalten.
  - Outbound-Actions werden protokolliert, aber nicht autonom ausgeführt.

## Autonomous Business OS: Phase 5 (Autonomous Operations & Closed Loop Optimization)

Phase 5 baut direkt auf Phase 4 auf und führt Migration **25** für planbare, sichere Autonomie ein:

- **Per-User Operating Plan (tenant-isoliert):**
  - Ziele, KPIs, Constraints, Autonomielevel (`manual|assist|autonomous`) und harte Nutzerlimits (`per_day_run_limit`, `minimum_interval_minutes`).
- **Recurring Governed Playbooks mit Run-Ledger:**
  - Wiederkehrende Ausführung über einen Intervall-Worker.
  - Jede Ausführung wird als Run mit Status, Linkage und Details protokolliert.
  - Fehler stoppen das Playbook (Stop-on-Failure) und erzeugen Alerts.
- **Safe Action Composition (Allowlist-only):**
  - Playbook-Operationen sind auf bestehende interne Governance-Operationen begrenzt (Mission erstellen/freigeben/ausführen + Evidence).
  - Direkte Shell- oder Browser-Aktionen sind verboten.
  - Payment/Contract/Publishing bleiben ohne bestehende explizite Policy blockiert.
- **Emergency-Stop-Integration:**
  - Owner-/Tenant-Not-Aus sperrt Scheduler- und Outbound-Ausführung sofort.
- **Evidence- und Analytics-Linkage:**
  - Jeder erfolgreiche Run erfordert Evidence; ohne Evidence wird der Run als Fehler gewertet.
  - Empfehlungen (`business_os_optimization_recommendations`) und Alerts (`business_os_playbook_alerts`) schließen den Regelkreis.

### Readiness Closure Phasen 1–4

- **Phase 1–2 Governance & Evidence:** weiter aktiv, da Mission-Gates und Abschlussfreigaben unverändert erzwungen werden.
- **Phase 3 Portal-Fluss:** bleibt kompatibel; UI ergänzt Phase-5-Steuerflächen ohne Breaking Change.
- **Phase 4 Integration Hub:** wird wiederverwendet (Connections/Events/Policies/Health), nicht dupliziert.
- **Tests/Docs:** Business-OS-Integrationstests decken weiterhin Phase-1/4-Flow plus neue Phase-5-Run-Ledger-/Analytics-Pfade ab.