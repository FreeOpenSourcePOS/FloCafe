# Gaps

- Partner money is entered per order by the owner (`PUT /api/partners/orders/:id/money`); no adapter writes it yet, so partner-reported fees need a real adapter. No default commission rate per partner is stored.
- No UI for entering or viewing partner money, and `partnerSales` is not shown on the Z-report screen, printout or export (no new UI strings were allowed).
- `/api/reports/partners` windows by order `created_at`; the Z-report `partnerSales` windows by bill `paid_at`, matching the other Z sections.
- Refunds are not netted against partner sales.
