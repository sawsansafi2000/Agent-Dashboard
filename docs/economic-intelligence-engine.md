# NATUR VITALE – Economic Intelligence Engine

## Status und Zweck

Dieses Dokument ist die technische Implementierungsspezifikation für den Ausbau von NaturVitale von einem Business-OS zu einer **Economic Intelligence Engine**.

Die wirtschaftliche Leitfrage lautet:

> Wie viel zusätzlichen, belegbaren Nettogewinn erzeugt NaturVitale gegenüber einer nachvollziehbaren Vergleichsbasis?

Diese Spezifikation verspricht keine Gewinne und erlaubt keine ungenehmigten Finanz- oder Rechtsaktionen. Sie definiert einen kontrollierten Lernkreislauf:

`Chance entdecken → klein validieren → echte Nachfrage belegen → Kosten und Zahlungen erfassen → Nettogewinn messen → kausale Wirkung schätzen → Erkenntnis freigeben → nächste Entscheidung verbessern`

## 1. Architekturabgleich mit dem heutigen System

### Bereits vorhanden

| Zielkomponente | Vorhandene Basis | Bewertung |
|---|---|---|
| Venture-Modell | `portal_ventures`, Umsatzbuchungen, Phasen und 30/70-Berechnung | Nutzbar, aber noch zu eng an Umsatz statt an Nettogewinn gekoppelt |
| Business Memory | versionierte Business-DNA, Missions, Evidenzdatensätze | Gute Grundlage; fehlt ein einheitlicher Entscheidungs-/Hypothesenraum |
| Realitätstest | Demand-Validation-Experimente, Evidenzmissionen | Gute Grundlage; benötigt finanzielle Baselines und Gegenfakten |
| Verified Truth | signierte Stripe-/Webhook-Events, `portal_verified_outcomes` | Gute technische Basis; Kosten, Verträge, Rückerstattungen und Belegverknüpfungen fehlen teilweise |
| Integrationen | verschlüsselte Connections, Event Ledger, Richtlinien, Outbound Actions | Nutzbar für weitere Evidenzquellen |
| Governance | Freigaben, Policies, Emergency Stop, Playbooks, Allowlist | Wesentliche Sicherheitsbasis |
| Optimierung | Playbook-Runs, Alerts und Empfehlungen | Erste Lernbasis, aber ohne belastbares Kausalmodell |
| Revenue | Venture-Revenue, 30/70-Anteil, Stripe-Abos | Berechnung und Connect-Onboarding sind live; Transfers bleiben bis zu Umsatzverifikation, Nutzerfreigabe, Händlerstatus und separater Admin-Freigabe gesperrt |
| Nutzerstart | First-Income-Blueprint und 14-Tage-Plan | Guter geführter Einstieg, noch nicht an Echt-Ergebnisentscheidungen gekoppelt |

### Neu festgelegt: Phase 0 – Closed Economic Exchange

Migration 29 führt einen zunächst geschlossenen Wirtschaftsmarktplatz für Ventures desselben Eigentümers ein. Ventures können Nachfrage oder eigene Kapazitäten veröffentlichen; der Matching-Kern schlägt Kombinationen anhand semantischer Übereinstimmungen, Kategorie und Zielmarkt vor. Vorschläge bleiben Empfehlungen und erzeugen weder Verträge, Zahlungen noch externe Veröffentlichungen.

Migration 30 ergänzt den **Demand Compiler**. Nutzer erfassen ungelöste Probleme, Zielmarkt, Dringlichkeit, Kaufbereitschaft und Belegstatus. Ähnliche Signale werden zu Opportunity-Clustern gebündelt. Selbstberichtete Signale bleiben `early_signal`.

Migration 31 öffnet den anonymisierten Demand-Eingang öffentlich und kompiliert globale Opportunity-Hypothesen. Migration 32 ergänzt eine geschützte **1-EUR-Stripe-Nachfragereservierung** mit signiertem Webhook, stabilen Cluster-Schlüsseln, Ablaufstatus und einer geplanten vollständigen Rückerstattung nach 90 Tagen, sofern keine genehmigte Validierungs- oder Entwicklungsphase begonnen hat. Reservierungen sind weder Investments noch Produktkäufe und lösen weder Venture-Gründung noch Kapitalfreigabe automatisch aus. Danach setzt Migration 33 mit dem Economic Truth Layer fort.

### Zentrale Lücken

1. **Kein vollständiger Nettogewinn-Ledger:** Einnahmen, variable Kosten, Fixkosten, Gebühren, Steuern, Rückerstattungen und Währung müssen als gemeinsame Wirtschaftswahrheit abbildbar sein.
2. **Keine robuste Kausalattribution:** Ein Umsatz nach einer Empfehlung beweist nicht, dass die Empfehlung ihn verursacht hat.
3. **Keine formale Vergleichsbasis:** Historischer Vergleich, Kontrollgruppe, Holdout oder gematchte Baseline fehlen.
4. **Kein übertragbares Lernobjekt:** Erkenntnisse besitzen noch keine Transferierbarkeits-, Kontext- und Konfidenzmetadaten.
5. **Keine kontrollierte Kapitalallokation:** Budgets existieren als Grenzwerte, aber nicht als genehmigte Kapitalpositionen mit Freigabestatus und Wirtschaftlichkeitsbewertung.
6. **Live-Abrechnung noch nicht Ende-zu-Ende im Verkehr nachgewiesen:** Stripe Connect, Händler-KYC, 30/70-Abrechnung und Zwei-Freigaben-Ausführung sind technisch live. Ein echter erster Umsatz-, Refund- und Auszahlungsdurchlauf sowie landesspezifische Steuerprofile müssen noch im Produktionsbetrieb belegt werden.
7. **Keine klare Venture-Hierarchie:** Tenant, Venture, Experiment, Empfehlung und Entscheidung sind noch nicht durchgehend als eine gemeinsame Kette modelliert.
8. **Keine personelle und rechtliche Identität für Unternehmensgründungen:** Das System darf keine Verträge, Auszahlungen oder neue juristische Personen eigenmächtig erzeugen.

## 2. Verbindliche Produktregeln

1. **Keine Skalierung ohne Nachweise.** Eine Venture-Empfehlung darf erst auf `eligible_for_scale` wechseln, wenn Nachfrage, Wirtschaftlichkeit und Kapitalfreigabe belegt sind.
2. **Keine Umsatzbehauptung als Delta-Gewinn.** Reale Einnahmen, zugerechneter zusätzlicher Umsatz und zusätzlicher Nettogewinn sind getrennte Werte.
3. **Jede wirtschaftliche Aussage braucht Herkunft.** Quelle, Zeitpunkt, Währung, Beleg, Verifizierungsstatus und Idempotenzschlüssel sind verpflichtend.
4. **Vergleich vor Attribution.** Wirkung wird gegen Baseline, Kontrollgruppe, Holdout oder vorab definierten Vergleich berechnet.
5. **Keine unkontrollierten Geldflüsse.** Kapital, Verträge, Zahlungen und Auszahlungen benötigen Budget, Policy und menschliche Freigabe.
6. **Kein autonomes Unternehmensgründen.** Das System kann vorbereiten und empfehlen; Rechtsvertretung, Verträge, Bankkonten und öffentliche Registrierungen bleiben genehmigungspflichtig.
7. **Erkenntnisse werden nicht ungeprüft übertragen.** Transfer benötigt Kontextähnlichkeit, Evidenzgrad und separate Bestätigung.
8. **Tenant- und Venture-Isolation ist absolut.** Rohdaten und personenbezogene Kundendaten werden nie ohne explizite Zustimmung zwischen Nutzern geteilt.
9. **Keine Einkommensgarantie.** Empfehlungen bleiben Experimente mit Risiken, Unsicherheit und nachprüfbaren Annahmen.
10. **Systemfehler sind konservativ.** Bei fehlenden Daten, widersprüchlichen Belegen oder unbekannter Kausalität wird `inconclusive` statt positiv gemessen.

## 3. Zielarchitektur

### Economic Truth Layer

Zentrale Quelle für externe wirtschaftliche Fakten:

- Zahlungen und Stripe-Events;
- Rechnungen und Rechnungspositionen;
- variable und fixe Kosten;
- Gebühren, Steuern und FX-Kosten;
- Rückerstattungen und Rücklastschriften;
- Verträge und Aufträge;
- Kundenzahlungen, nicht bloß Klicks oder Engagement;
- dokumentierte Budgetzahlungen;
- Währungen und Wechselkurse mit Quelle und Zeitstempel.

### Universal Business Memory

Speichert nur strukturierte, nachvollziehbare Entitäten:

- Venture;
- Business-DNA-Version;
- Hypothese;
- Entscheidung und Begründung;
- Aktion und Freigabe;
- Experiment;
- Kontroll-/Vergleichsgruppe;
- Outcome und Belege;
- Folgeentscheidung;
- Lernhinweis und Übertragbarkeitskriterien.

Freitext kann ergänzen, ersetzt aber nie strukturierte Felder.

### Reality Validation Engine

Verifiziert in aufsteigender Stärke:

1. qualifiziertes Problemgespräch;
2. konkrete Anfrage;
3. Pilotvereinbarung;
4. bezahlte Vorbestellung oder Zahlung;
5. abgeschlossene Leistung;
6. Wiederkauf oder nachweisbare Empfehlung.

Aufmerksamkeit, Klicks, Reichweite und Formularabgaben bleiben Signale, aber keine Umsatzevidenz.

### Causal Measurement Layer

Für jede wirtschaftlich relevante Empfehlung wird ein Vergleich definiert:

- `historical_baseline`: gleicher Zeitraum oder vergleichbarer früherer Zyklus;
- `holdout`: Teilgruppe ohne die Empfehlung;
- `matched_cohort`: statistisch vergleichbare Zielgruppen oder Segmente;
- `synthetic_control`: gewichtetes Vergleichsmodell aus mehreren historischen Gruppen;
- `pre_registered_manual`: vorab definierter manueller Vergleich mit dokumentierten Annahmen.

Die erste Plattformversion nutzt priorisiert `pre_registered_manual`, historische Baselines und kleine Holdouts. Synthetische Kontrollen sind erst ab ausreichender Datenmenge erlaubt.

### Capital Intelligence

Kapital wird als begrenzte Experimentposition behandelt:

- Gesamtbudget;
- Per-Experiment-Cap;
- Verlustgrenze;
- maximale Laufzeit;
- Risikostufe;
- Erwartungswert;
- Unsicherheit;
- Freigabeinhaber;
- Stop-Bedingungen;
- tatsächlicher Verbrauch.

Kein Agent darf ein Budget erhöhen, freigeben oder ausführen.

### Cross-Venture Intelligence

Ein Lerntransfer ist zulässig, wenn:

- Quelle und Ziel einen Mindestgrad gemeinsamer Merkmale haben;
- die Quellstrategie verifiziert war;
- sensible oder personenbezogene Daten ausgeschlossen sind;
- ein kleiner separater Test geplant ist;
- eine Freigabe und Stop-Regel existieren;
- die übertragene Korrelation nicht als Ursachenbeweis dargestellt wird.

## 4. Datenmodell

Alle neuen Tabellen verwenden `user_id` oder gleichwertige Tenant-Zuordnung. Währungen werden nach ISO 4217 gespeichert; monetäre Werte grundsätzlich in Minor Units. Zeitfelder sind Integer-Millisekunden, sofern nicht ausdrücklich anders angegeben.

### Migration 33 – Venture Truth Core

#### `portal_economic_ledger`

Ein append-only Ledger für wirtschaftliche Bewegungen.

| Feld | Bedeutung |
|---|---|
| `id` | Primärschlüssel |
| `user_id`, `tenant_id`, `venture_id` | isolierter Eigentümer und Venture |
| `entry_type` | `revenue`, `refund`, `variable_cost`, `fixed_cost`, `payment_fee`, `tax`, `fx_cost`, `transfer`, `adjustment` |
| `direction` | `inflow`, `outflow` |
| `amount_minor`, `currency` | Originalbetrag |
| `base_amount_minor`, `base_currency` | normalisierter Betrag |
| `fx_rate`, `fx_source`, `fx_observed_at` | Wechselkursherkunft |
| `external_source`, `external_reference` | externe Provenienz |
| `source_event_id` | idempotente Referenz |
| `evidence_id`, `contract_id`, `invoice_id` | belegter Zusammenhang |
| `occurred_at`, `verified_at`, `created_at` | Zeitachsen |
| `verification_status` | `pending`, `verified`, `rejected`, `reversed` |
| `reversal_of_id` | Gegenbuchung |
| `idempotency_key` | eindeutige Verarbeitung |

Invarianten:

- Buchungen mit `verified` werden nie überschrieben; Korrekturen sind Gegenbuchungen.
- `base_amount_minor` wird nur mit dokumentiertem FX-Datensatz erzeugt.
- `verified_at` erfordert Quelle, Idempotenzschlüssel und Beleg oder strengere externe Verifikation.

#### `portal_economic_evidence`

| Feld | Bedeutung |
|---|---|
| `id`, `user_id`, `tenant_id`, `venture_id` | Scope |
| `evidence_type` | `payment`, `invoice`, `contract`, `receipt`, `bank_record`, `refund`, `interview`, `other` |
| `provider` und `external_reference` | Herkunft |
| `payload_hash` | Integrität |
| `object_storage_key` | verschlüsselte Ablage, falls vorhanden |
| `status` | `pending`, `verified`, `rejected`, `expired` |
| `verified_by`, `verified_at` | Prüfer und Zeitpunkt |
| `occurred_at`, `expires_at`, `created_at` | Lebenszyklus |

Rohbelege bleiben getrennt von bereinigten Kennzahlen.

### Migration 34 – Decision and Causality

#### `portal_economic_decisions`

- Hypothese, erwartete Wirkung und erwartete Kosten;
- betroffene Venture(s);
- zugrunde liegende Business-DNA-/Memory-Version;
- Entscheidungstyp: `observe`, `test`, `operate`, `pause`, `scale`, `stop`, `transfer`;
- vorgeschlagene Aktion, Risiken und Stop-Bedingungen;
- Confidence und Unsicherheitsband;
- Policy- und Approval-Status;
- vorab definierte Vergleichsmethode;
- Akteur, Entscheidung und Zeitstempel.

#### `portal_economic_measurement_plans`

- `baseline_type` und Baseline-Zeitraum;
- Primär-KPI und Sekundär-KPIs;
- Start-/Endzeit;
- Konfidenz- oder Unsicherheitsverfahren;
- Mindeststichprobe;
- Mindestlaufzeit;
- Ausschlusskriterien;
- Datenschnitt und Definition des Nettogewinns.

Ein Measurement Plan wird vor Ausführung eingefroren und erhält einen Hash.

#### `portal_economic_effects`

- Vergleichsbasis und Methode;
- beobachteter Gewinn;
- erwarteter Gegenfakt-Umsatz/-Gewinn;
- `delta_revenue_minor`;
- `delta_net_profit_minor`;
- Unsicherheitsintervall;
- Attribution-Score;
- Evidenzstatus;
- Reviewer und Freigabe;
- `reversible` und `reversal_reason`.

`delta_net_profit_minor` darf nur bei ausreichender Datenqualität und `verified`-Belegen positiv ausgewiesen werden. Sonst `null` mit `inconclusive`.

### Migration 35 – Universal Business Memory

#### `portal_business_memory_records`

- normalisierte Entscheidung, Situation, Maßnahme und Ergebnisbeziehung;
- Branche, Markt, Zielgruppe und Geschäftsmodell als anonyme Merkmale;
- Evidenz- und Outcome-Referenzen;
- `record_type`: `decision`, `experiment`, `failure`, `learning`, `playbook`, `risk`;
- `confidence_score`, `transferability_score`;
- `generalizability_notes`;
- verifizierender Nutzer oder Prüfer;
- Widerruf/Fehlerkorrekturstatus.

Rohpersonen-, Vertrags- und Kundendaten bleiben außerhalb gemeinsam nutzbarer Memory-Datensätze.

#### `portal_business_memory_links`

Graphähnliche Relationen zwischen Quelle, abgeleitetem Wissen, Experiment, Outcome und Zielventure.

### Migration 36 – Capital Intelligence

#### `portal_capital_pools`

- Eigentümer, Währung, Gesamtlimit;
- verfügbare Mittel;
- maximaler Anteil pro Venture;
- maximale Verlusttoleranz;
- Status und menschliche Freigabe.

#### `portal_capital_allocations`

- Experiment/Venture;
- genehmigter Betrag und tatsächlicher Verbrauch;
- Erwartungswert, Downside und Unsicherheit;
- Freigabeinhaber und Freigabezeit;
- Stop-Loss oder Stop-Bedingung;
- Status: `requested`, `approved`, `active`, `paused`, `closed`, `rejected`.

#### `portal_capital_events`

Append-only Historie für Freigaben, Verbrauch, Sperren, Rückzahlungen und Anpassungen.

### Migration 37 – Learning and Portfolio Evaluation

- `portal_venture_scores`: Wirtschaftlichkeit, Belegstärke, Risiko, Datenreife und Skalierungsstatus;
- `portal_learning_transfers`: geplante Übertragung, Quellenkonfidenz, Zieltest und Ergebnis;
- `portal_policy_overrides`: dokumentierte, eng begrenzte Ausnahmen;
- `portal_economic_model_runs`: Version, Modell/Regel, Eingaben-Hash, Ergebnis und Freigabe.

### Migration 38 – Revenue Infrastructure

Nur nach Rechts-, KYC-, Stripe-Connect- und Testfreigabe aktivieren:

Technische Umsetzung im aktuellen Stand: Express Connect Onboarding, Status-Refresh, 30/70-Settlement-Vorbereitung, Einzelnutzerfreigabe und getrennte Admin-Ausführung sind implementiert. `PORTAL_STRIPE_CONNECT_MODE=disabled` ist der sichere Produktionsstandard. `sandbox` erlaubt Tests ohne echtes Geld; `live` ist technisch vorhanden, bleibt aber nur nach vollständiger Stripe-, KYC/KYB-, Steuer- und rechtlicher Freigabe zulässig.

#### `portal_connect_accounts`

Vorhandene Struktur bleibt Basis, wird um Anbieterprüfung, Land, Fähigkeiten, KYC-Status und Auszahlungsbereitschaft erweitert.

#### `portal_revenue_settlements`

- verifizierte Transaktionsgruppe;
- Bruttobetrag, Gebühren, Rückerstattungen und Steuern;
- Plattformanteil 30 %;
- Nutzeranteil 70 %;
- Währung und FX-Herkunft;
- Stripe-Transfer-/Payout-IDs;
- Status und Fehler;
- Idempotenz- und Gegenbuchungskontrolle.

#### `portal_revenue_settlement_lines`

Betragszerlegung je Quelle und Ledger-Buchung.

## 5. API-Spezifikation

Alle Routen bleiben nutzer- und tenant-isoliert. Sensible Aktionen benötigen zusätzlich CSRF, Session, Rolle und ggf. explizite zweite Freigabe.

### Truth Layer

- `POST /api/ventures/:ventureId/economic-ledger`
  - erzeugt eine `pending` oder externe Buchung;
  - niemals direkt `verified` über reguläre Nutzerbefugnisse.
- `GET /api/ventures/:ventureId/economic-ledger`
- `POST /api/ventures/:ventureId/evidence`
- `POST /api/ventures/:ventureId/evidence/:id/verify`
  - nur Reviewer/Owner nach Belegprüfung.
- `POST /api/economic/integrations/:connectionId/reconcile`
  - idempotente Synchronisation externer Systeme.
- `POST /api/economic/ledger/:entryId/reverse`
  - erzeugt eine neue Gegenbuchung; Original unverändert.

### Entscheidungs- und Messzyklus

- `POST /api/ventures/:ventureId/decisions`
- `POST /api/economic/decisions/:id/measurement-plan`
- `POST /api/economic/decisions/:id/approve`
- `POST /api/economic/decisions/:id/execute`
- `POST /api/economic/measurement-plans/:id/results`
- `POST /api/economic/effects/:id/review`
- `GET /api/ventures/:ventureId/economic-scorecard`
- `GET /api/ventures/:ventureId/delta-net-profit`

### Capital Intelligence

- `POST /api/capital-pools`
- `PUT /api/capital-pools/:id/policy`
- `POST /api/capital/allocations`
- `POST /api/capital/allocations/:id/approve`
- `POST /api/capital/allocations/:id/reject`
- `POST /api/capital/allocations/:id/stop`
- `POST /api/capital/allocations/:id/consume`
  - nur über verbundenen, verifizierten Zahlungs-/Kostenbeleg;
  - niemals direkte freie Ausgaberechte des Agenten.

### Cross-Venture Learning

- `POST /api/economic-memory/query`
  - datenschutzgefilterte Suche nach verifizierten Lernmustern.
- `POST /api/economic-memory/transfers`
- `POST /api/economic-memory/transfers/:id/approve`
- `POST /api/economic-memory/transfers/:id/experiment`
- `GET /api/economic-memory/transfers/:id/outcome`

### Portfolio- und Einnahmenanalyse

- `GET /api/economic/portfolio`
- `GET /api/economic/recommendations`
- `GET /api/economic/recommendations/:id/evidence`
- `POST /api/economic/recommendations/:id/approve`
- `GET /api/revenue-share/settlements`
- `POST /api/revenue-share/settlements/:id/approve`

Die Write-APIs müssen Idempotenzkeys unterstützen. Antworten dürfen nie suggerieren, dass ein Geldfluss bereits erfolgt ist, solange nur ein Antrag oder eine Freigabe existiert.

## 6. Agenten und Jobs

Keine frei ausführenden Finanzagenten. Jeder Agent hat eine begrenzte Aufgabe und erzeugt Entwürfe oder nachweisbare Bewertungsdaten.

| Agent/Job | Aufgabe | Verbotene Aktion |
|---|---|---|
| `Economic Evidence Ingestor` | externe Ereignisse normalisieren und Belege hashen | Belege als wahr markieren ohne prüfbare Quelle |
| `Reality Validator` | Nachfragebelege klassifizieren | synthetische Nachfrage als echt darstellen |
| `Decision Designer` | Hypothese und Messplan entwerfen | Messplan nach Ergebnis ändern |
| `Causal Evaluator` | Vergleichsbasis, Delta und Unsicherheit berechnen | Umsatz als Kausalbeweis ausgeben |
| `Venture Economist` | Nettogewinn, Unit Economics und Risiko messen | Kosten oder Steuern stillschweigend schätzen |
| `Capital Allocator` | begrenzte Testbudgets vorschlagen | Budget freigeben oder ausgeben |
| `Transfer Learning Guard` | Kontextähnlichkeit und Übertragbarkeit prüfen | Nutzergeheimnisse oder Rohkundendaten übertragen |
| `Revenue Settlement Auditor` | 30/70-Abrechnung vorbereiten und prüfen | Auszahlung initiieren |
| `Anomaly Guard` | widersprüchliche oder rückwirkend geänderte Daten stoppen | fehlerhafte Kennzahlen korrigierend überschreiben |
| `Portfolio Reviewer` | skalieren, pausieren, stoppen oder testen empfehlen | Vertrag, Gesellschaft oder Zahlung autonom auslösen |

## 7. Rollen und Berechtigungen

| Aktion | Nutzer | Venture-Verantwortliche/r | Plattform-Reviewer | Agent |
|---|---:|---:|---:|---:|
| Beleg hochladen/verbinden | Ja | Ja | Ja | Vorbereiten |
| Beleg extern verifizieren | Nein | Beschränkt | Ja | Keine |
| Entscheidung vorschlagen | Ja | Ja | Ja | Ja |
| Messplan vorab freigeben | Ja | Ja | Ja | Nein |
| Experiment starten | Nach Policy | Ja | Ja | Nach Genehmigung |
| Budget beantragen | Ja | Ja | Ja | Ja |
| Budget freigeben | Nein, wenn Plattformmittel | Nein, wenn Plattformmittel | Ja + zweite Freigabe | Nein |
| Budget verbrauchen | Nur verifizierter Zahlungsweg | Nur verifizierter Zahlungsweg | Nur verifizierter Zahlungsweg | Nein |
| Erkenntnis transferieren | In eigenem Tenant | Ja | Prüfung | Vorschlagen |
| Skalieren/Stoppen empfehlen | Ja | Ja | Ja | Ja |
| Skalierung freigeben | Ja | Ja | Bei Plattformmittel zusätzlich | Nein |
| 30/70-Abrechnung vorbereiten | Nein | Lesen | Ja | Ja als Entwurf |
| Auszahlung | Nein | Anforderung | Zweifachfreigabe | Nein |
| Notfallstopp | Ja für eigenes Venture | Ja | Ja | Nein |

Alle Änderungen erzeugen Audit-Einträge mit Actor, Reason, Policy-Version, Request, Ergebnis und Zeitstempel.

## 8. Kennzahlen

### Monetäre Wahrheit

- `gross_revenue`
- `net_revenue = gross revenue - refunds - chargebacks`
- `variable_costs`
- `fixed_costs_allocated`
- `payment_and_platform_fees`
- `tax_reserve` oder `tax_status`
- `net_profit`
- `cash_collected`

### Entscheidungserfolg

Für eine Entscheidung `D` und einen Vergleich `C`:

```text
delta_revenue(D) = observed_revenue(D) - counterfactual_revenue(C)
delta_net_profit(D) = observed_net_profit(D) - counterfactual_net_profit(C)
```

Zusätzlich:

```text
evidence_quality = source_strength × completeness × timeliness × consistency
confidence = min(data_quality, comparison_quality, attribution_quality)
```

Kernkennzahlen:

- `verified_delta_net_profit_minor`;
- `delta_net_profit_confidence`;
- `verified_evidence_ratio`;
- `decision_precision_at_30_days`;
- `paid_conversion_rate`;
- `contribution_margin_percent`;
- `payback_period_days`;
- `customer_acquisition_cost` nur bei nachvollziehbaren Ausgaben;
- `repeat_purchase_rate`;
- `recommendation_follow_through_rate`;
- `recommendation_reversal_rate`;
- `capital_loss_limit_utilization`;
- `portfolio_net_profit`;
- `learning_transfer_lift` nur mit separatem Vergleich.

Keine Kennzahl wird als „verifiziert“ angezeigt, wenn die Quelle oder der Vergleich unvollständig ist.

## 9. Harte Skalierungsprüfung

Eine Entscheidung darf nur den Status `eligible_for_scale` erhalten, wenn alle obligatorischen Prüfungen erfüllt sind:

1. mindestens ein extern belegter zahlender Kunde;
2. Netto-Zahlungseingang oder nachgewiesene Rechnung mit Zahlungsstatus;
3. alle relevanten variablen Kosten erfasst;
4. relevante Fixkosten und Gebühren zugeordnet;
5. keine ungeklärte Rückerstattung oder Rücklastschrift;
6. vorab festgelegter Vergleich vorhanden;
7. gemessener Delta-Nettogewinn positiv oder explizit neutral mit anderem genehmigtem Lernziel;
8. Unsicherheit und Downside innerhalb der Policy;
9. Kapitalbudget genehmigt;
10. Nutzerfreigabe und gegebenenfalls zweite Reviewer-Freigabe vorhanden.

Fehlt ein Punkt, bleibt die Empfehlung `test`, `pause`, `inconclusive` oder `blocked`.

## 10. Pilot: genau ein Venture

Der erste Referenzlauf verwendet ein bestehendes oder neues, bewusst kleines Venture:

1. Venture, Zielkunde und Angebot anlegen.
2. Eine konkrete Nachfragehypothese definieren.
3. Vergleichsmethode vor Freigabe einfrieren.
4. Maximalbudget und Stop-Kriterien setzen.
5. Kontakt-/Content-Experiment ausführen.
6. Zahlende Transaktion über Stripe, Rechnung oder importierten Bankbeleg verifizieren.
7. Variable Kosten und Plattform-/Zahlungsgebühren erfassen.
8. Rückerstattungen und Nichtzahlung abwarten.
9. Nettogewinn und Gegenfakt vergleichen.
10. Entscheidung auf `stop`, `continue`, `repeat` oder `scale_test` setzen.
11. Das nachweisbare Lernen anonymisiert in Business Memory speichern.
12. Optional ein zweites Venture nur für den kleinsten Transfer-Test verwenden.

### Pilot-Abnahmekriterien

- Mindestens eine vollständige Entscheidungskette ist lückenlos nachvollziehbar.
- Jeder Money-Event ist idempotent und hat eine externe Quelle oder einen genehmigten manuellen Beleg.
- Gegenbuchung und Refund erzeugen keine Doppelzählung.
- Gleiches Experiment mit identischem Idempotenzkey verändert keine Kennzahl.
- Positive Delta-Nettogewinn-Anzeige ist nur mit Vergleich und ausreichender Evidenz möglich.
- Ein Agent kann Budget, Auszahlung oder Vertrag niemals selbst freigeben.
- Tenant A kann keine Daten, Belege, Memory-Einträge oder Kapitalpositionen von Tenant B lesen.
- Einem Nutzer werden 70 % und der Plattform 30 % berechnet; Auszahlung bleibt vor Connect-Freigabe gesperrt.
- Stop-/Emergency-Policies verhindern weitere Ausführung sofort.
- UI und API unterscheiden `pending`, `verified`, `inconclusive`, `rejected` und `reversed`.
- Eine vollständig falsche oder rückwirkend geänderte Eingabe wird abgelehnt oder als Gegenbuchung behandelt.

## 11. Sicherheits- und Compliance-Anforderungen

- TLS und signierte/gesicherte Integrationen;
- verschlüsselte Provider-Secrets;
- strikte Tenant- und Venture-Berechtigungen;
- Idempotenzschlüssel und Event-Deduplizierung;
- unveränderliches oder append-only Prüfprotokoll;
- Datenschutz: keine Rohkundendaten im Cross-Venture-Memory;
- Lösch- und Aufbewahrungskonzept für Belege;
- KYC/KYB, Sanktionsprüfung und steuerliche Voraussetzungen vor Auszahlungen;
- Zwei-Personen-Freigabe für Plattformkapital oberhalb eines noch festzulegenden Schwellenwerts;
- Währungs- und Rundungsregeln pro Settlement dokumentieren;
- Stripe Connect Live nur mit verifiziertem Händlerkonto und Zwei-Freigaben-Ausführung nutzen;
- Refund-, Dispute- und Chargeback-Handling vor erster Auszahlung testen.

## 12. Umsetzung in kleinen Lieferpaketen

### P0 – Spezifikation und Baseline

- Diese Spezifikation abnehmen.
- Ein Pilot-Venture festlegen.
- Erfolgsdefinition, Markt, Zielgruppe, Vergleich und Stop-Regel schriftlich einfrieren.

### P1 – Economic Truth Layer

- Migration 37;
- Ledger-, Evidence- und Refund-Flows;
- Stripe-/Webhook-Reconciliation;
- wirtschaftliche Scorecard mit Brutto, Kosten und Nettogewinn.

**Abnahme:** Ein realer oder kontrolliert simulierter Zahlungsfall ist vollständig, idempotent und ohne Doppelzählung nachverfolgbar.

### P2 – Decision and Causal Measurement

- Migration 38;
- Entscheidungen und eingefrorene Messpläne;
- historische Baseline/Handle-Gruppe;
- Delta-Nettogewinn mit Konfidenz und Evidenzstatus.

**Abnahme:** Das System lehnt positives Delta bei fehlendem Gegenfakt oder unzureichender Evidenz ab.

### P3 – Universal Business Memory

- Migration 37;
- strukturierte Lerndatensätze;
- Herkunft, Konfidenz und Korrektur;
- datenschutzgefilterte Suche.

**Abnahme:** Jede Lernempfehlung kann bis zu Quelle, Experiment und Outcome zurückverfolgt werden.

### P4 – Capital Intelligence

- Migration 38;
- Pool- und Allocationsmodell;
- harte Caps, Stop-Loss, Freigaben und Notfallstopp;
- keine direkte Agent-Ausgabe.

**Abnahme:** Kein Budget kann ohne genehmigte Aktion den Status `active` oder `spent` erreichen.

### P5 – Controlled Cross-Venture Learning

- Migration 37;
- Transfer-Guard und kleine Zieltests;
- separate Transfer-Messung.

**Abnahme:** Kein Transfer erfolgt automatisch zwischen unähnlichen Kontexten oder ohne Zieltest.

### P6 – Revenue Infrastructure

- Migration 38;
- Stripe Connect, KYC/KYB, 30/70-Settlement, FX und Auszahlung;
- erst nach Rechts-, Steuer- und Compliance-Freigabe.

**Abnahme:** Refund-, FX- und Rundungstests sowie Doppelzahlungssperre bestehen; keine reale Auszahlung ohne Zwei-Personen-Freigabe.

## 13. Empfohlene erste Codeänderung

Als unmittelbar nächsten Implementierungsschritt nach dem geschlossenen Exchange sollte **P1**, nicht das Gesamtportfolio, umgesetzt werden:

1. `portal_economic_ledger` und `portal_economic_evidence` als Migration 33 anlegen.
2. Ventureregister mit Rechnungs-, Kosten-, Refund- und Währungsbelegen verbinden.
3. Scorecard-API für Bruttoumsatz, Gebühren, Kosten, Nettogewinn und Belegquote ergänzen.
4. Bestehende verifizierte Stripe-Outcomes in das Ledger idempotent überführen.
5. Ein Ende-zu-Ende-Test mit Zahlung, Gebühr, Kosten, Rückerstattung und Gegenbuchung bauen.
6. Erst danach eine Decision/Counterfactual-Migration beginnen.

Der erste Wert entsteht nicht durch weitere Agenten, sondern dadurch, dass NaturVitale zum ersten Mal nachweisen kann, welcher Venture-Nettogewinn tatsächlich vorhanden ist und welche Daten diesem Nachweis noch fehlen.
