# Trust Suite — optionales Bundle

Die Trust Suite ist ausschließlich ein Upgrade-SKU mit einem eigenen Stripe-Produkt und einer eigenen Price-ID. Sie gewährt explizit beide unabhängigen Entitlements:

- `agent_firewall`
- `evidence_layer`

Die Usage-Zähler bleiben getrennt:

- `firewall.decisions`
- `evidence.records`
- `evidence.exports`
- `dispute.packages`

```json
{
  "id": "trust_suite_monthly",
  "name": "Trust Suite",
  "unitAmountCents": 6900,
  "recurringInterval": "month",
  "productDomain": "trust_suite",
  "stripeProductId": "prod_REPLACE",
  "stripePriceId": "price_REPLACE"
}
```

Trust Suite entfernt keine Einzel-SKUs und erzeugt keine stillen Firewall-, Evidence-, Zahlungs-, Publishing-, DNS- oder Routing-Seiteneffekte.
