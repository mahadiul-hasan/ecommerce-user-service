# user-service

Phase 1 service of the multi-vendor microservice e-commerce platform.
Independent repo / independent database / independent deploy.

## Responsibilities
- User profile (name, phone, avatar reference) keyed by the auth identity id.
- Address book (delivery addresses).
- Wishlist — stores **product IDs only**, never a copied price. Prices are
  always read live from product-service through the gateway, so a stale
  wishlist can never show (or charge) an old price.
- Platform role assignment (`customer`, `support_agent`, `finance`,
  `platform_admin`, `super_admin`, `delivery_person`) feeding RBAC.

## Not here
- Passwords / login / tokens — that is auth-service. This service never sees
  credentials.
- Store membership roles — that is store-service (store-scoped RBAC).

## Run locally
```bash
cp .env.example .env   # set DATABASE_URL to this service's own Postgres
npm install
psql "$DATABASE_URL" -f migrations/001_init.sql
npm run dev            # health: GET http://localhost:8082/healthz
```

## Rules
- Parameterized SQL only (`$1` placeholders) — see `src/repository/`.
- Events go through the transactional outbox (`src/events/outbox.ts`).
- No secrets in code; configuration via environment only.
