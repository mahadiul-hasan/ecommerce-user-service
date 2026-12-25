// Domain models for user-service. Plain types + validation; no framework.

/** Platform-level roles. Store-level roles live in store-service. */
export type PlatformRole =
  | "customer"
  | "delivery_person"
  | "support_agent"
  | "finance"
  | "platform_admin"
  | "super_admin";

export interface UserProfile {
  /** Identity id issued by auth-service; this service never stores passwords. */
  userId: string;
  displayName: string;
  /** Contact email mirrored from auth-service (proto UserProfile.email). */
  email: string;
  phone: string | null;
  avatarMediaId: string | null;
  /** Public avatar URL (proto UserProfile.avatar_url). */
  avatarUrl: string | null;
  role: PlatformRole;
  createdAt: Date;
  updatedAt: Date;
}

export interface Address {
  id: string;
  userId: string;
  label: string; // e.g. "Home", "Office"
  recipientName: string;
  phone: string;
  /** Legacy columns; streetAddress/area/division are the proto fields. */
  line1?: string;
  line2?: string | null;
  city?: string;
  division: string;
  district: string;
  area: string;
  streetAddress: string;
  postalCode: string | null;
  isDefault: boolean;
}

/**
 * Wishlist entry: product ID only. Deliberately NO price/title snapshot -
 * the gateway joins live product data at read time, so the price shown is
 * always the current server-side price from product-service.
 */
export interface WishlistItem {
  userId: string;
  productId: string;
  addedAt: Date;
}

export function assertValidDisplayName(name: string): void {
  if (name.trim().length < 2 || name.trim().length > 80) {
    throw new Error("displayName must be 2-80 characters");
  }
}
