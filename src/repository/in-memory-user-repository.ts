import { randomUUID } from "node:crypto";
import type { Address, UserProfile } from "../domain/user.js";
import type { ProfilePatch, UserRepositoryInterface } from "./types.js";

// In-memory repository for standalone dev/test mode (no DATABASE_URL).
// Data is lost on restart; never use in production.

export class InMemoryUserRepository implements UserRepositoryInterface {
  private profiles = new Map<string, UserProfile>();
  private addresses = new Map<string, Address>();
  private wishlist = new Map<string, Map<string, Date>>();

  /** Test/seed helper. */
  seedProfile(profile: UserProfile): void {
    this.profiles.set(profile.userId, { ...profile });
  }

  private ensureStub(userId: string): UserProfile {
    let profile = this.profiles.get(userId);
    if (!profile) {
      const now = new Date();
      profile = {
        userId,
        displayName: "",
        email: "",
        phone: null,
        avatarMediaId: null,
        avatarUrl: null,
        role: "customer",
        createdAt: now,
        updatedAt: now,
      };
      this.profiles.set(userId, profile);
    }
    return profile;
  }

  async getProfile(userId: string): Promise<UserProfile | null> {
    const profile = this.profiles.get(userId);
    return profile ? { ...profile } : null;
  }

  async upsertProfile(userId: string, patch: ProfilePatch): Promise<UserProfile> {
    const profile = this.ensureStub(userId);
    if (patch.displayName !== undefined) profile.displayName = patch.displayName;
    if (patch.email !== undefined) profile.email = patch.email;
    if (patch.phone !== undefined) profile.phone = patch.phone;
    if (patch.avatarUrl !== undefined) profile.avatarUrl = patch.avatarUrl;
    profile.updatedAt = new Date();
    return { ...profile };
  }

  async listUsers(opts: {
    search?: string;
    role?: UserProfile["role"];
    limit: number;
    offset: number;
  }): Promise<{ users: UserProfile[]; total: number }> {
    let users = [...this.profiles.values()];
    if (opts.role) users = users.filter((u) => u.role === opts.role);
    if (opts.search) {
      const needle = opts.search.toLowerCase();
      users = users.filter(
        (u) =>
          u.displayName.toLowerCase().includes(needle) ||
          u.email.toLowerCase().includes(needle),
      );
    }
    users.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return {
      users: users.slice(opts.offset, opts.offset + opts.limit).map((u) => ({ ...u })),
      total: users.length,
    };
  }

  async listAddresses(userId: string): Promise<Address[]> {
    return [...this.addresses.values()]
      .filter((a) => a.userId === userId)
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map((a) => ({ ...a }));
  }

  async createAddress(address: Omit<Address, "id">): Promise<Address> {
    this.ensureStub(address.userId);
    const created: Address = { ...address, id: randomUUID() };
    if (created.isDefault) this.clearDefault(address.userId);
    this.addresses.set(created.id, created);
    return { ...created };
  }

  async updateAddress(address: Address): Promise<Address | null> {
    const existing = this.addresses.get(address.id);
    if (!existing || existing.userId !== address.userId) return null;
    if (address.isDefault) this.clearDefault(address.userId, address.id);
    this.addresses.set(address.id, { ...address });
    return { ...address };
  }

  async deleteAddress(userId: string, addressId: string): Promise<boolean> {
    const existing = this.addresses.get(addressId);
    if (!existing || existing.userId !== userId) return false;
    this.addresses.delete(addressId);
    return true;
  }

  private clearDefault(userId: string, exceptId?: string): void {
    for (const address of this.addresses.values()) {
      if (address.userId === userId && address.id !== exceptId) address.isDefault = false;
    }
  }

  async listWishlist(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{ productIds: string[]; total: number }> {
    const items = [...(this.wishlist.get(userId)?.entries() ?? [])].sort(
      (a, b) => b[1].getTime() - a[1].getTime(),
    );
    return {
      productIds: items.slice(offset, offset + limit).map(([productId]) => productId),
      total: items.length,
    };
  }

  async addToWishlist(userId: string, productId: string): Promise<void> {
    this.ensureStub(userId);
    let items = this.wishlist.get(userId);
    if (!items) {
      items = new Map();
      this.wishlist.set(userId, items);
    }
    if (!items.has(productId)) items.set(productId, new Date());
  }

  async removeFromWishlist(userId: string, productId: string): Promise<void> {
    this.wishlist.get(userId)?.delete(productId);
  }
}
