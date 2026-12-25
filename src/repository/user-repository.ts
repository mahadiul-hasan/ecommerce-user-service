import type pg from "pg";
import type { Address, PlatformRole, UserProfile } from "../domain/user.js";
import { publishEvent } from "../events/outbox.js";
import type { ProfilePatch, UserRepositoryInterface } from "./types.js";

// Repository layer: the ONLY place SQL lives. Every value is bound through
// a $n placeholder - never interpolated - so SQL injection is impossible
// by construction. Column names below are fixed literals, not user input.
// Mutations that emit domain events write them to the transactional outbox
// in the same transaction (the relay publishes them to RabbitMQ).

type Row = Record<string, unknown>;

const PROFILE_COLUMNS =
  "user_id, display_name, email, phone, avatar_media_id, avatar_url, role, created_at, updated_at";
const ADDRESS_COLUMNS =
  "id, user_id, label, recipient_name, phone, line1, line2, city, division, district, area, street_address, postal_code, is_default";

function toProfile(r: Row): UserProfile {
  return {
    userId: r.user_id as string,
    displayName: r.display_name as string,
    email: (r.email as string | null) ?? "",
    phone: (r.phone as string | null) ?? null,
    avatarMediaId: (r.avatar_media_id as string | null) ?? null,
    avatarUrl: (r.avatar_url as string | null) ?? null,
    role: r.role as UserProfile["role"],
    createdAt: r.created_at as Date,
    updatedAt: r.updated_at as Date,
  };
}

function toAddress(r: Row): Address {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    label: r.label as string,
    recipientName: r.recipient_name as string,
    phone: r.phone as string,
    line1: (r.line1 as string | null) ?? undefined,
    line2: (r.line2 as string | null) ?? null,
    city: (r.city as string | null) ?? undefined,
    // Proto fields; fall back to the legacy columns for pre-002 rows.
    division: (r.division as string | null) ?? (r.city as string | null) ?? "",
    district: r.district as string,
    area: (r.area as string | null) ?? (r.line2 as string | null) ?? "",
    streetAddress: (r.street_address as string | null) ?? (r.line1 as string | null) ?? "",
    postalCode: (r.postal_code as string | null) ?? null,
    isDefault: r.is_default as boolean,
  };
}

export class UserRepository implements UserRepositoryInterface {
  constructor(private readonly pool: pg.Pool) {}

  async getProfile(userId: string): Promise<UserProfile | null> {
    const { rows } = await this.pool.query(
      `SELECT ${PROFILE_COLUMNS} FROM user_profiles WHERE user_id = $1`,
      [userId],
    );
    return rows[0] ? toProfile(rows[0]) : null;
  }

  /**
   * Create-or-patch profile + user.profile.updated outbox event, atomically.
   * There is no CreateProfile rpc: the first UpdateProfile (or an address /
   * wishlist write) provisions the profile row for the auth identity.
   */
  async upsertProfile(userId: string, patch: ProfilePatch): Promise<UserProfile> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `INSERT INTO user_profiles (user_id, display_name, email, phone, avatar_url)
         VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), $4, $5)
         ON CONFLICT (user_id) DO UPDATE SET
           display_name = COALESCE($2, user_profiles.display_name),
           email = COALESCE($3, user_profiles.email),
           phone = COALESCE($4, user_profiles.phone),
           avatar_url = COALESCE($5, user_profiles.avatar_url),
           updated_at = now()
         RETURNING ${PROFILE_COLUMNS}`,
        [
          userId,
          patch.displayName ?? null,
          patch.email ?? null,
          patch.phone ?? null,
          patch.avatarUrl ?? null,
        ],
      );
      await publishEvent(client, {
        type: "user.profile.updated",
        aggregateId: userId,
        payload: { userId },
      });
      await client.query("COMMIT");
      return toProfile(rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /** Backwards-compatible alias for the original Phase 1 method. */
  async updateProfile(
    userId: string,
    patch: { displayName?: string; phone?: string | null },
  ): Promise<UserProfile | null> {
    return this.upsertProfile(userId, patch);
  }

  async listUsers(opts: {
    search?: string;
    role?: PlatformRole;
    limit: number;
    offset: number;
  }): Promise<{ users: UserProfile[]; total: number }> {
    const search = opts.search ? `%${opts.search}%` : null;
    const { rows } = await this.pool.query(
      `SELECT ${PROFILE_COLUMNS}, count(*) OVER () AS total_count
         FROM user_profiles
        WHERE ($1::text IS NULL OR display_name ILIKE $1 OR email ILIKE $1)
          AND ($2::text IS NULL OR role = $2)
        ORDER BY created_at ASC
        LIMIT $3 OFFSET $4`,
      [search, opts.role ?? null, opts.limit, opts.offset],
    );
    return {
      users: rows.map(toProfile),
      total: rows[0] ? Number(rows[0].total_count) : 0,
    };
  }

  async listAddresses(userId: string): Promise<Address[]> {
    const { rows } = await this.pool.query(
      `SELECT ${ADDRESS_COLUMNS} FROM addresses WHERE user_id = $1
        ORDER BY is_default DESC, created_at ASC`,
      [userId],
    );
    return rows.map(toAddress);
  }

  async createAddress(address: Omit<Address, "id">): Promise<Address> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.ensureProfileRow(client, address.userId);
      if (address.isDefault) {
        await client.query(
          `UPDATE addresses SET is_default = false WHERE user_id = $1 AND is_default`,
          [address.userId],
        );
      }
      const { rows } = await client.query(
        `INSERT INTO addresses
           (user_id, label, recipient_name, phone, line1, line2, city,
            division, district, area, street_address, postal_code, is_default)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING ${ADDRESS_COLUMNS}`,
        [
          address.userId,
          address.label,
          address.recipientName,
          address.phone,
          address.streetAddress,
          address.area || null,
          address.area || address.district,
          address.division,
          address.district,
          address.area,
          address.streetAddress,
          address.postalCode,
          address.isDefault,
        ],
      );
      await client.query("COMMIT");
      return toAddress(rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async updateAddress(address: Address): Promise<Address | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (address.isDefault) {
        await client.query(
          `UPDATE addresses SET is_default = false
            WHERE user_id = $1 AND is_default AND id <> $2`,
          [address.userId, address.id],
        );
      }
      const { rows } = await client.query(
        `UPDATE addresses SET
           label = $3, recipient_name = $4, phone = $5,
           line1 = $6, line2 = $7, city = $8, division = $9,
           district = $10, area = $11, street_address = $6,
           postal_code = $12, is_default = $13
         WHERE id = $1 AND user_id = $2
         RETURNING ${ADDRESS_COLUMNS}`,
        [
          address.id,
          address.userId,
          address.label,
          address.recipientName,
          address.phone,
          address.streetAddress,
          address.area || null,
          address.area || address.district,
          address.division,
          address.district,
          address.area,
          address.postalCode,
          address.isDefault,
        ],
      );
      await client.query(rows[0] ? "COMMIT" : "ROLLBACK");
      return rows[0] ? toAddress(rows[0]) : null;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteAddress(userId: string, addressId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `DELETE FROM addresses WHERE id = $1 AND user_id = $2`,
      [addressId, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  async listWishlist(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{ productIds: string[]; total: number }> {
    // Product IDs only - price/title are joined live by the gateway.
    const { rows } = await this.pool.query(
      `SELECT product_id, count(*) OVER () AS total_count
         FROM wishlist_items
        WHERE user_id = $1 ORDER BY added_at DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return {
      productIds: rows.map((r) => r.product_id as string),
      total: rows[0] ? Number(rows[0].total_count) : 0,
    };
  }

  async addToWishlist(userId: string, productId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.ensureProfileRow(client, userId);
      await client.query(
        `INSERT INTO wishlist_items (user_id, product_id) VALUES ($1, $2)
         ON CONFLICT (user_id, product_id) DO NOTHING`,
        [userId, productId],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async removeFromWishlist(userId: string, productId: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM wishlist_items WHERE user_id = $1 AND product_id = $2`,
      [userId, productId],
    );
  }

  /** Stub profile row so address/wishlist FKs hold before first profile edit. */
  private async ensureProfileRow(client: pg.PoolClient, userId: string): Promise<void> {
    await client.query(
      `INSERT INTO user_profiles (user_id, display_name) VALUES ($1, '')
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );
  }
}
