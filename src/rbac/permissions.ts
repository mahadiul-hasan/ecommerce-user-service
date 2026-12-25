import type { PlatformRole } from "../domain/user.js";

// RBAC: permissions are "resource:action" strings. Users hold a role, roles
// hold permissions - permissions are never granted to a user directly.
// NOTE: duplicated per service on purpose (no shared library between
// services); keep the vocabulary in sync via the master-repo contracts.
export type Permission =
  | "profile:read"
  | "profile:update"
  | "address:read"
  | "address:write"
  | "wishlist:read"
  | "wishlist:write"
  | "user:moderate"
  | "role:assign";

export const ROLE_PERMISSIONS: Record<PlatformRole, readonly Permission[]> = {
  customer: [
    "profile:read", "profile:update",
    "address:read", "address:write",
    "wishlist:read", "wishlist:write",
  ],
  delivery_person: ["profile:read", "profile:update"],
  support_agent: ["profile:read", "user:moderate"],
  finance: ["profile:read"],
  platform_admin: ["profile:read", "user:moderate"],
  super_admin: [
    "profile:read", "profile:update", "address:read", "address:write",
    "wishlist:read", "wishlist:write", "user:moderate", "role:assign",
  ],
};

export interface Actor {
  userId: string;
  role: PlatformRole;
}

export class ForbiddenError extends Error {
  readonly code = "FORBIDDEN";
  constructor(message = "Forbidden") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export function hasPermission(actor: Actor, permission: Permission): boolean {
  return ROLE_PERMISSIONS[actor.role].includes(permission);
}

export function requirePermission(actor: Actor, permission: Permission): void {
  if (!hasPermission(actor, permission)) {
    throw new ForbiddenError(`Missing permission: ${permission}`);
  }
}

/**
 * Ownership scope check: a customer may only touch their OWN profile,
 * addresses and wishlist. Staff roles with user:moderate may read others.
 * Call this in every handler before reading/writing user-owned data.
 */
export function requireSelfOrModerator(actor: Actor, targetUserId: string): void {
  if (actor.userId === targetUserId) return;
  if (hasPermission(actor, "user:moderate")) return;
  throw new ForbiddenError("Cannot access another user's data");
}
