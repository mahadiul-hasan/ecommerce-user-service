-- user-service initial schema. Own database; no cross-service foreign keys.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id         UUID PRIMARY KEY,  -- identity id from auth-service
  display_name    TEXT NOT NULL,
  phone           TEXT,
  avatar_media_id UUID,              -- media-service reference, no FK across services
  role            TEXT NOT NULL DEFAULT 'customer'
                  CHECK (role IN ('customer','delivery_person','support_agent',
                                  'finance','platform_admin','super_admin')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS addresses (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
  label          TEXT NOT NULL DEFAULT 'Home',
  recipient_name TEXT NOT NULL,
  phone          TEXT NOT NULL,
  line1          TEXT NOT NULL,
  line2          TEXT,
  city           TEXT NOT NULL,
  district       TEXT NOT NULL,
  postal_code    TEXT,
  is_default     BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_addresses_user ON addresses (user_id);
-- At most one default address per user.
CREATE UNIQUE INDEX IF NOT EXISTS idx_addresses_one_default
  ON addresses (user_id) WHERE is_default;

-- Wishlist: product IDs only, never a copied price (live price join at read).
CREATE TABLE IF NOT EXISTS wishlist_items (
  user_id    UUID NOT NULL REFERENCES user_profiles(user_id) ON DELETE CASCADE,
  product_id UUID NOT NULL,  -- product-service id, no cross-service FK
  added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

-- Transactional outbox (see src/events/outbox.ts).
CREATE TABLE IF NOT EXISTS outbox_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type   TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload      JSONB NOT NULL,
  occurred_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_outbox_unpublished
  ON outbox_events (occurred_at) WHERE published_at IS NULL;
