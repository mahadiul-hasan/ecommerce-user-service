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

## gRPC + events
- gRPC server: UserService (contracts/user.proto) on `0.0.0.0:GRPC_PORT` (default 50052); vendored
  contracts in `contracts/` (master repo is source of truth, re-sync copies).
- Caller identity via metadata: `x-user-id`, `x-permissions`, `x-store-ids`,
  `x-roles` (comma-separated). RBAC/ownership/store-scope enforced in the
  service layer; errors map to NOT_FOUND / INVALID_ARGUMENT /
  PERMISSION_DENIED / ALREADY_EXISTS / FAILED_PRECONDITION / INTERNAL.
- Events: transactional outbox relay polls every `OUTBOX_POLL_MS` (default
  2000) and publishes to RabbitMQ topic exchange `platform.events`
  (routing key = event type) when `RABBITMQ_URL` is set; unset means a
  no-op logger publisher. `EVENT_TRANSPORT=memory` selects the in-memory
  transport used by tests.
- Without `DATABASE_URL` the service boots standalone with in-memory
  repositories (dev/test only). With Postgres, apply both migrations:
  `psql "$DATABASE_URL" -f migrations/001_init.sql -f migrations/002_grpc_fields.sql`
- Tests: `npm test` (in-process gRPC server on an ephemeral port + real
  client, plus publisher/outbox-relay tests with a fake transport).
