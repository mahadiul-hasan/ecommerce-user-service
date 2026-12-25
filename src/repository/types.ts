import type { Address, PlatformRole, UserProfile } from "../domain/user.js";

// Repository contract shared by the Postgres and in-memory implementations.
// The Postgres implementation writes domain events to the transactional
// outbox inside the same transaction; the in-memory one does not, so the
// service layer publishes directly when running in-memory.

export interface ProfilePatch {
  displayName?: string;
  email?: string;
  phone?: string | null;
  avatarUrl?: string | null;
}

export interface UserRepositoryInterface {
  getProfile(userId: string): Promise<UserProfile | null>;
  /** Create the profile if missing (first UpdateProfile), else patch it. */
  upsertProfile(userId: string, patch: ProfilePatch): Promise<UserProfile>;
  listUsers(opts: {
    search?: string;
    role?: PlatformRole;
    limit: number;
    offset: number;
  }): Promise<{ users: UserProfile[]; total: number }>;
  listAddresses(userId: string): Promise<Address[]>;
  createAddress(address: Omit<Address, "id">): Promise<Address>;
  updateAddress(address: Address): Promise<Address | null>;
  deleteAddress(userId: string, addressId: string): Promise<boolean>;
  listWishlist(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{ productIds: string[]; total: number }>;
  addToWishlist(userId: string, productId: string): Promise<void>;
  removeFromWishlist(userId: string, productId: string): Promise<void>;
}
