# Evidence & Dispute Layer — Produkt #3

## Wertversprechen

Der Evidence Layer speichert tenant-isolierte Nachweise in einer append-only Hash-Kette und erzeugt Audit-Exporte sowie Dispute-Pakete. Policy-Entscheidungen der Agent-Firewall sind nicht automatisch Teil dieses Produkts.

## Eigener Vertrag

- Entitlement: `evidence_layer`
- Scopes: `evidence:record.write`, `evidence:record.read`, `evidence:export`, `dispute:package.create`
- Meter: `evidence.records`, `evidence.exports`, `dispute.packages`
- Export: JSON, CSV
- Webhookereignisse: `evidence.record.created`, `dispute.package.created`, `evidence.chain.invalid`

Das separat verkaufte Agent-Firewall-Abo wird durch dieses Abo nicht freigeschaltet.

## Stripe-Konfiguration

```json
{
  "id": "evidence_layer_monthly",
  "name": "Evidence & Dispute Layer",
  "unitAmountCents": 4900,
  "recurringInterval": "month",
  "productDomain": "evidence_layer",
  "stripeProductId": "prod_REPLACE",
  "stripePriceId": "price_REPLACE"
}
```

Produkt- und Price-ID müssen eigenständig sein. Das Bundle verwendet einen dritten, separaten Stripe-Produkt-/Price-Datensatz.

## Quickstart

```http
POST /api/v1/evidence/records
Content-Type: application/json

{
  "recordType": "mandate.approved",
  "summary": "Freigabe für den dokumentierten Entscheidungsprozess",
  "payload": {
    "mandateId": "local-123",
    "approvedBy": "owner",
    "scope": "bounded-review"
  }
}
```

Auditexport:

```http
GET /api/v1/evidence/export?format=json
```

Dispute-Paket:

```http
POST /api/v1/dispute/packages
```

Export und Paketabgabe stoppen mit HTTP 409, wenn die Hash-Kette ungültig ist.

## Grenzen

- Kein automatischer Rechts-, Steuer- oder EU-AI-Act-Konformitätsentscheid.
- Exporte sind technische Nachweisartefakte und bedürfen fachlicher Prüfung.
- Keine externe Zustellung ohne separaten, explizit freigegebenen Outbound-Vertrag.
