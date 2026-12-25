import {
  assertValidDisplayName,
  type Address,
  type PlatformRole,
  type UserProfile,
} from "../domain/user.js";
import { makeEnvelope, type EventPublisher } from "../events/publisher.js";
import {
  hasAnyPermission,
  isPlatformAdmin,
  requireCaller,
  type CallerContext,
  type Page,
} from "../grpc/context.js";
import { forbidden, notFound, validation } from "../grpc/errors.js";
import type { ProfilePatch, UserRepositoryInterface } from "../repository/types.js";

// Service layer: authorization + validation, then repository. Ownership
// rule (existing RBAC): a user touches only their own profile/addresses/
// wishlist; moderators (user:moderate) and platform admins may read others,
// admins may also write. Internal GetUser needs a read permission.

export interface AddressInput {
  label?: string;
  recipientName: string;
  phone: string;
  division?: string;
  district: string;
  area?: string;
  streetAddress: string;
  postalCode?: string;
  isDefault?: boolean;
}

export class UserService {
  constructor(
    private readonly repo: UserRepositoryInterface,
    private readonly publisher: EventPublisher,
    private readonly opts: { producer?: string; publishDirect?: boolean } = {},
  ) {}

  private async emit(eventType: string, payload: Record<string, unknown>): Promise<void> {
    // Postgres mode: the repository already wrote the outbox row in the
    // same transaction and the relay publishes it. In-memory mode has no
    // outbox, so publish directly after the mutation commits.
    if (!this.opts.publishDirect) return;
    await this.publisher.publish(
      makeEnvelope(this.opts.producer ?? "user-service", eventType, payload),
    );
  }

  private requireSelfOrModerator(caller: CallerContext, targetUserId: string): void {
    requireCaller(caller);
    if (caller.userId === targetUserId) return;
    if (isPlatformAdmin(caller) || hasAnyPermission(caller, "user:moderate")) return;
    throw forbidden("Cannot access another user's data");
  }

  private requireSelfOrAdmin(caller: CallerContext, targetUserId: string): void {
    requireCaller(caller);
    if (caller.userId === targetUserId || isPlatformAdmin(caller)) return;
    throw forbidden("Cannot modify another user's data");
  }

  async getProfile(caller: CallerContext, targetUserId: string): Promise<UserProfile> {
    if (!targetUserId) throw validation("user_id is required");
    this.requireSelfOrModerator(caller, targetUserId);
    const profile = await this.repo.getProfile(targetUserId);
    if (!profile) throw notFound("User profile");
    return profile;
  }

  /** Internal lookup for other services: read permission or admin. */
  async getUser(caller: CallerContext, targetUserId: string): Promise<UserProfile> {
    if (!targetUserId) throw validation("user_id is required");
    requireCaller(caller);
    if (
      caller.userId !== targetUserId &&
      !isPlatformAdmin(caller) &&
      !hasAnyPermission(caller, "user:read", "profile:read", "user:moderate")
    ) {
      throw forbidden("Missing permission: user:read");
    }
    const profile = await this.repo.getProfile(targetUserId);
    if (!profile) throw notFound("User profile");
    return profile;
  }

  async updateProfile(
    caller: CallerContext,
    targetUserId: string,
    patch: ProfilePatch,
  ): Promise<UserProfile> {
    if (!targetUserId) throw validation("user_id is required");
    this.requireSelfOrAdmin(caller, targetUserId);
    if (patch.displayName !== undefined) {
      try {
        assertValidDisplayName(patch.displayName);
      } catch (err) {
        throw validation(err instanceof Error ? err.message : "Invalid display name");
      }
    }
    const existing = await this.repo.getProfile(targetUserId);
    if (!existing && patch.displayName === undefined) {
      // No CreateProfile rpc exists; first update provisions the profile,
      // but it must carry a name.
      throw validation("full_name is required when creating a profile");
    }
    const profile = await this.repo.upsertProfile(targetUserId, patch);
    await this.emit("user.profile.updated", { userId: targetUserId });
    return profile;
  }

  async listUsers(
    caller: CallerContext,
    opts: { search?: string; role?: PlatformRole | "none"; page: Page },
  ): Promise<{ users: UserProfile[]; total: number }> {
    requireCaller(caller);
    if (
      !isPlatformAdmin(caller) &&
      !hasAnyPermission(caller, "user:moderate", "user:list")
    ) {
      throw forbidden("Missing permission: user:list (admin only)");
    }
    if (opts.role === "none") return { users: [], total: 0 };
    return this.repo.listUsers({
      search: opts.search || undefined,
      role: opts.role,
      limit: opts.page.limit,
      offset: opts.page.offset,
    });
  }

  async listAddresses(caller: CallerContext, targetUserId: string): Promise<Address[]> {
    if (!targetUserId) throw validation("user_id is required");
    this.requireSelfOrModerator(caller, targetUserId);
    return this.repo.listAddresses(targetUserId);
  }

  private validateAddress(input: AddressInput): Omit<Address, "id" | "userId"> {
    const required: Array<[string, string | undefined]> = [
      ["recipient_name", input.recipientName],
      ["phone", input.phone],
      ["district", input.district],
      ["street_address", input.streetAddress],
    ];
    for (const [field, value] of required) {
      if (!value?.trim()) throw validation(`${field} is required`);
    }
    return {
      label: input.label?.trim() || "Home",
      recipientName: input.recipientName.trim(),
      phone: input.phone.trim(),
      division: input.division?.trim() ?? "",
      district: input.district.trim(),
      area: input.area?.trim() ?? "",
      streetAddress: input.streetAddress.trim(),
      postalCode: input.postalCode?.trim() || null,
      isDefault: input.isDefault ?? false,
    };
  }

  async createAddress(
    caller: CallerContext,
    targetUserId: string,
    input: AddressInput,
  ): Promise<Address> {
    if (!targetUserId) throw validation("user_id is required");
    this.requireSelfOrAdmin(caller, targetUserId);
    return this.repo.createAddress({ userId: targetUserId, ...this.validateAddress(input) });
  }

  async updateAddress(
    caller: CallerContext,
    targetUserId: string,
    addressId: string,
    input: AddressInput,
  ): Promise<Address> {
    if (!targetUserId) throw validation("user_id is required");
    if (!addressId) throw validation("address.address_id is required");
    this.requireSelfOrAdmin(caller, targetUserId);
    const updated = await this.repo.updateAddress({
      id: addressId,
      userId: targetUserId,
      ...this.validateAddress(input),
    });
    if (!updated) throw notFound("Address");
    return updated;
  }

  async deleteAddress(
    caller: CallerContext,
    targetUserId: string,
    addressId: string,
  ): Promise<void> {
    if (!targetUserId) throw validation("user_id is required");
    if (!addressId) throw validation("address_id is required");
    this.requireSelfOrAdmin(caller, targetUserId);
    const deleted = await this.repo.deleteAddress(targetUserId, addressId);
    if (!deleted) throw notFound("Address");
  }

  async addToWishlist(
    caller: CallerContext,
    targetUserId: string,
    productId: string,
  ): Promise<void> {
    if (!targetUserId) throw validation("user_id is required");
    if (!productId) throw validation("product_id is required");
    this.requireSelfOrAdmin(caller, targetUserId);
    await this.repo.addToWishlist(targetUserId, productId);
  }

  async removeFromWishlist(
    caller: CallerContext,
    targetUserId: string,
    productId: string,
  ): Promise<void> {
    if (!targetUserId) throw validation("user_id is required");
    if (!productId) throw validation("product_id is required");
    this.requireSelfOrAdmin(caller, targetUserId);
    await this.repo.removeFromWishlist(targetUserId, productId);
  }

  async listWishlist(
    caller: CallerContext,
    targetUserId: string,
    page: Page,
  ): Promise<{ productIds: string[]; total: number }> {
    if (!targetUserId) throw validation("user_id is required");
    this.requireSelfOrModerator(caller, targetUserId);
    return this.repo.listWishlist(targetUserId, page.limit, page.offset);
  }
}
