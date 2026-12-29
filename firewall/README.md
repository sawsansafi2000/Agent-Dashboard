# Agent-Firewall und Evidence-Log

Die Firewall prüft derzeit ausschließlich die OpenAI-Aufrufe des Agent-Runners
in [`src/agentLoop.ts`](../src/agentLoop.ts): Ideengenerierung, Nutzeraufträge
und API-Wiederherstellungsprüfungen. Andere Provider, Portalaktionen, lokale
Modelle, Zahlungen und Social-Media-Aufrufe werden damit **nicht** überwacht.

Vor einem Aufruf werden Aktion, Zielhost und geschätzte Maximalkosten geprüft
und die Entscheidung protokolliert. Eine Ablehnung oder erforderliche Freigabe
bricht den Aufruf ab. Es gibt derzeit keine Oberfläche oder Schnittstelle,
über die eine solche Freigabe erteilt und der Auftrag fortgesetzt werden kann.
Fehler der Firewall oder des Logs verhindern ebenfalls den Aufruf.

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
