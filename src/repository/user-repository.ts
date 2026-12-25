import type pg from "pg";
import type { Address, UserProfile, WishlistItem } from "../domain/user.js";
import { publishEvent } from "../events/outbox.js";

// Repository layer: the ONLY place SQL lives. Every value is bound through
// a $n placeholder - never interpolated - so SQL injection is impossible
// by construction. Column names below are fixed literals, not user input.

type Row = Record<string, unknown>;

function toProfile(r: Row): UserProfile {
  return {
    userId: r.user_id as string,
    displayName: r.display_name as string,
    phone: (r.phone as string | null) ?? null,
    avatarMediaId: (r.avatar_media_id as string | null) ?? null,
    role: r.role as UserProfile["role"],
    createdAt: r.created_at as Date,
    updatedAt: r.updated_at as Date,
  };
}

export class UserRepository {
  constructor(private readonly pool: pg.Pool) {}

  async getProfile(userId: string): Promise<UserProfile | null> {
    const { rows } = await this.pool.query(
      `SELECT user_id, display_name, phone, avatar_media_id, role,
              created_at, updated_at
         FROM user_profiles WHERE user_id = $1`,
      [userId],
    );
    return rows[0] ? toProfile(rows[0]) : null;
  }

  async updateProfile(
    userId: string,
    patch: { displayName?: string; phone?: string | null },
  ): Promise<UserProfile | null> {
    // State change + outbox event in one transaction.
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `UPDATE user_profiles
            SET display_name = COALESCE($2, display_name),
                phone = $3,
                updated_at = now()
          WHERE user_id = $1
          RETURNING user_id, display_name, phone, avatar_media_id, role,
                    created_at, updated_at`,
        [userId, patch.displayName ?? null, patch.phone ?? null],
      );
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return null;
      }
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

  async listAddresses(userId: string): Promise<Address[]> {
    const { rows } = await this.pool.query(
      `SELECT id, user_id, label, recipient_name, phone, line1, line2,
              city, district, postal_code, is_default
         FROM addresses WHERE user_id = $1
         ORDER BY is_default DESC, created_at ASC`,
      [userId],
    );
    return rows.map((r) => ({
      id: r.id as string,
      userId: r.user_id as string,
      label: r.label as string,
      recipientName: r.recipient_name as string,
      phone: r.phone as string,
      line1: r.line1 as string,
      line2: (r.line2 as string | null) ?? null,
      city: r.city as string,
      district: r.district as string,
      postalCode: (r.postal_code as string | null) ?? null,
      isDefault: r.is_default as boolean,
    }));
  }

  async listWishlist(userId: string, limit: number, offset: number): Promise<WishlistItem[]> {
    // Product IDs only - price/title are joined live by the gateway.
    const { rows } = await this.pool.query(
      `SELECT user_id, product_id, added_at FROM wishlist_items
        WHERE user_id = $1 ORDER BY added_at DESC LIMIT $2 OFFSET $3`,
      [userId, Math.min(limit, 50), Math.max(offset, 0)],
    );
    return rows.map((r) => ({
      userId: r.user_id as string,
      productId: r.product_id as string,
      addedAt: r.added_at as Date,
    }));
  }

  async addToWishlist(userId: string, productId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO wishlist_items (user_id, product_id) VALUES ($1, $2)
       ON CONFLICT (user_id, product_id) DO NOTHING`,
      [userId, productId],
    );
  }

  async removeFromWishlist(userId: string, productId: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM wishlist_items WHERE user_id = $1 AND product_id = $2`,
      [userId, productId],
    );
  }
}
