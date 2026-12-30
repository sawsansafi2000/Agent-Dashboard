# Agent-Firewall — Produkt #4

## Wertversprechen

Die Agent-Firewall entscheidet vor einer Agentenaktion, ob sie nach Zero-Trust-Regeln zulässig, blockiert oder menschlich freizugeben ist. Sie führt selbst keine externe Aktion aus.

## Eigener Vertrag

- Entitlement: `agent_firewall`
- Scopes: `firewall:decide`, `firewall:history.read`
- Meter: `firewall.decisions`
- Export: JSON-Entscheidungsverlauf
- Webhookereignisse: `firewall.decision.allowed`, `firewall.decision.blocked`, `firewall.approval.required`

Das separat verkaufte Evidence Layer wird durch dieses Abo nicht freigeschaltet.

## Stripe-Konfiguration

```json
{
  "id": "agent_firewall_monthly",
  "name": "Agent-Firewall",
  "unitAmountCents": 2900,
  "recurringInterval": "month",
  "productDomain": "agent_firewall",
  "stripeProductId": "prod_REPLACE",
  "stripePriceId": "price_REPLACE"
}
```

Produkt- und Price-ID müssen eigenständig sein. Testwerte müssen aus dem Stripe-Testmodus stammen; live wird keine Außenwirkung durch dieses Repository ausgelöst.

## Quickstart

```http
POST /api/v1/firewall/decisions
Content-Type: application/json

{
  "actionType": "agent.webhook_dispatch",
  "targetUrl": "https://example.com/webhook",
  "estimatedCostEur": 0.2,
  "risk": "medium"
}
```

Ergebnis ist `allowed`, `blocked` oder `approval_required`. Bei jeder Antwort ist `externalActionExecuted: false`.

```http
GET /api/v1/firewall/decisions
```

## Grenzen

- Keine Zahlungs-, Publishing-, DNS- oder Routing-Ausführung.
- Kritische Risiken und Aktionen oberhalb des Freigabelimits bleiben `approval_required`.
- Ein Erfolg der Firewall ist keine Garantie für Rechtmäßigkeit oder den fachlichen Inhalt der Aktion.
