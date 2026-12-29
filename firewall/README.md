# Agent-Firewall und Evidence-Log

Die Firewall prüft derzeit ausschließlich die OpenAI-Aufrufe des Agent-Runners
in [`src/agentLoop.ts`](../src/agentLoop.ts): Ideengenerierung, Nutzeraufträge
und API-Wiederherstellungsprüfungen. Andere Provider, Portalaktionen, lokale
Modelle, Zahlungen und Social-Media-Aufrufe werden damit **nicht** überwacht.

Vor einem Aufruf werden Aktion, Zielhost und geschätzte Maximalkosten geprüft
und die Entscheidung protokolliert. Bei erforderlicher Freigabe wartet der
Runner auf eine Entscheidung im geschützten Owner-Bereich `/admin-dev`.
Genehmigung gilt einmalig für den gebundenen Lauf; Budget, Allowlist und
Kill-Switch werden vor der Ausführung erneut geprüft. Ablehnung blockiert
diesen Lauf dauerhaft. Fehler der Firewall oder des Logs verhindern den Aufruf.
Offene Entscheidungen und Entscheidungen selbst werden aus verketteten
Evidence-Einträgen abgeleitet; eine zweite Datei ist nicht erforderlich.

## Konfiguration

Die Umgebungsvariablen müssen dem Agent-Runner zur Verfügung stehen. Grenzwerte
sind nichtnegative Euro-Beträge; Listen sind kommagetrennt.

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `FIREWALL_ENABLED` | `true` | Bei `false` werden überwachte Aufrufe blockiert (Fail-closed). |
| `KILL_SWITCH` | `false` | Bei `true` werden überwachte Aufrufe blockiert. |
| `MAX_DAILY_BUDGET_EUR` | `5` | Tageslimit für die im Evidence-Log erfassten Kosten und Reservierungen; Tageswechsel UTC. |
| `MAX_SINGLE_ACTION_EUR` | `1` | Obergrenze für die geschätzten Kosten eines Aufrufs. |
| `FIREWALL_APPROVAL_THRESHOLD_EUR` | `0.50` | Oberhalb dieses Werts wird `APPROVAL_REQUIRED` zurückgegeben. |
| `FIREWALL_ALLOWED_ACTIONS` | `openai.chat.completions,openai.models.list` | Erlaubte Aktionstypen. |
| `FIREWALL_ALLOWED_URLS` | `api.openai.com` | Erlaubte Zielhosts, keine vollständigen URLs. |
| `FIREWALL_EVIDENCE_LOG` | `data/firewall/evidence_log.jsonl` | Pfad des JSONL-Logs, relativ zum Projektverzeichnis oder absolut. |
| `FIREWALL_PYTHON` | `python3` | Python-Interpreter für den Agent-Runner. |

Der Agent-Runner setzt das Arbeitsverzeichnis des Firewall-Prozesses auf das
Projektverzeichnis. Im regulären Container liegt das Standard-Log daher unter
`/app/data/firewall/evidence_log.jsonl` auf dem vorhandenen Daten-Volume.
Bei isolierten Testinstanzen muss ein eigener Logpfad verwendet werden.
App und Runner benötigen denselben Evidence-Pfad und dieselbe Firewall-Konfiguration.

## Freigaben

Nach der zusätzlichen Admin-Anmeldung zeigt die Karte **Offene Freigaben /
Firewall** die wartenden Läufe. Die geschützten Endpunkte sind:

- `GET /api/admin-dev/firewall/approvals`
- `POST /api/admin-dev/firewall/approvals/:id/approve`
- `POST /api/admin-dev/firewall/approvals/:id/reject`

In einer Installation hinter `/agenten-intern` steht dieses Präfix vor den
Endpunkten. Die Admin-Sitzung und die vorhandenen Gateway- und CSRF-Schutzregeln
bleiben erforderlich. Bereits entschiedene oder unbekannte Anfragen liefern
HTTP 409. Es werden nur neue, fortsetzbare Freigabeanfragen angezeigt.
Zum Schutz möglicher Zugangsdaten im URL-Pfad zeigen Log und Karte nur das
Ziel-Origin; die vollständige Provider-URL ist an die Aktions-ID gebunden.

Zum lokalen Test eine isolierte App und einen Runner mit demselben eigenen
`FIREWALL_EVIDENCE_LOG` starten, das Testziel in `FIREWALL_ALLOWED_URLS`
erlauben und `FIREWALL_APPROVAL_THRESHOLD_EUR=0` setzen. Eine Agent-Aufgabe
absenden, die Karte aktualisieren und sie genehmigen oder ablehnen. Mit dem
JSON-Export unten die Entscheidung und Hashkette kontrollieren. Für einen
vollständigen Test keinen echten kostenpflichtigen Anbieter verwenden.

## Export und Prüfung

Aus dem Projektverzeichnis, mit denselben Umgebungsvariablen wie der Runner:

```sh
python3 -m firewall.policy_engine export json
python3 -m firewall.policy_engine export csv
```

Beide Exporte prüfen die Hashkette und schlagen bei erkannten Abweichungen fehl.
Die Kette erkennt Änderungen an vorhandenen Einträgen, schützt aber nicht allein
gegen das Löschen, Kürzen oder vollständige Neuschreiben des Logs. Für einen
belastbaren Nachweis muss ein aktueller Hash zusätzlich extern gesichert werden.
Die Euro-Werte sind Schätzungen anhand der konfigurierten Tokenpreise, keine
Garantie für die tatsächliche Anbieterrechnung. Fehlgeschlagene Anfragen geben
ihre Reservierung derzeit frei, auch wenn der Anbieter sie berechnet haben
sollte. Das Tageslimit ist daher keine harte Obergrenze für die reale Rechnung.

Tests: `python3 -m unittest firewall.test_firewall`.
