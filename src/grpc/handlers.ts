import * as grpc from "@grpc/grpc-js";
import type { Address, PlatformRole, UserProfile } from "../domain/user.js";
import type { UserService } from "../service/user-service.js";
import {
  callerFromMetadata,
  paginationResponse,
  parsePagination,
  unixSeconds,
} from "./context.js";
import { unary } from "./errors.js";
import { loadProto } from "./proto.js";

// gRPC handlers for every rpc in contracts/user.proto. Proto field names
// arrive camelCased (keepCase:false); int64 arrives as string (longs:String).

type Req = Record<string, any>;

function toProtoProfile(p: UserProfile) {
  return {
    userId: p.userId,
    email: p.email,
    fullName: p.displayName,
    phone: p.phone ?? "",
    avatarUrl: p.avatarUrl ?? "",
    role: toProtoRole(p.role),
    createdAt: unixSeconds(p.createdAt),
    updatedAt: unixSeconds(p.updatedAt),
  };
}

// Domain platform roles vs proto Role enum do not line up 1:1 (proto has
// seller/store_staff, which are store-service roles; domain has
// delivery_person/support_agent/finance). Unmapped roles report UNSPECIFIED.
function toProtoRole(role: PlatformRole): string {
  switch (role) {
    case "customer":
      return "ROLE_CUSTOMER";
    case "platform_admin":
      return "ROLE_ADMIN";
    case "super_admin":
      return "ROLE_SUPER_ADMIN";
    default:
      return "ROLE_UNSPECIFIED";
  }
}

function fromProtoRole(role: string | undefined): PlatformRole | "none" | undefined {
  switch (role) {
    case "ROLE_CUSTOMER":
      return "customer";
    case "ROLE_ADMIN":
      return "platform_admin";
    case "ROLE_SUPER_ADMIN":
      return "super_admin";
    case "ROLE_SELLER":
    case "ROLE_STORE_STAFF":
      return "none"; // no such platform role in this service
    default:
      return undefined;
  }
}

function toProtoAddress(a: Address) {
  return {
    addressId: a.id,
    userId: a.userId,
    label: a.label,
    recipientName: a.recipientName,
    phone: a.phone,
    division: a.division,
    district: a.district,
    area: a.area,
    streetAddress: a.streetAddress,
    postalCode: a.postalCode ?? "",
    isDefault: a.isDefault,
  };
}

function addressInput(address: Req | undefined) {
  const a = address ?? {};
  return {
    label: a.label,
    recipientName: a.recipientName ?? "",
    phone: a.phone ?? "",
    division: a.division,
    district: a.district ?? "",
    area: a.area,
    streetAddress: a.streetAddress ?? "",
    postalCode: a.postalCode,
    isDefault: a.isDefault ?? false,
  };
}

/** Empty string in proto3 means "not set" for optional patch fields. */
const patchField = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

export function createUserGrpcServer(service: UserService): grpc.Server {
  const definition = loadProto("user.proto").platform.v1.UserService;
  const server = new grpc.Server();
  server.addService(definition.service, {
    getProfile: unary(async (req: Req, call) =>
      toProtoProfile(await service.getProfile(callerFromMetadata(call.metadata), req.userId)),
    ),
    updateProfile: unary(async (req: Req, call) =>
      toProtoProfile(
        await service.updateProfile(callerFromMetadata(call.metadata), req.userId, {
          displayName: patchField(req.fullName),
          phone: patchField(req.phone),
          avatarUrl: patchField(req.avatarUrl),
        }),
      ),
    ),
    getUser: unary(async (req: Req, call) =>
      toProtoProfile(await service.getUser(callerFromMetadata(call.metadata), req.userId)),
    ),
    listUsers: unary(async (req: Req, call) => {
      const page = parsePagination(req.pagination);
      const { users, total } = await service.listUsers(callerFromMetadata(call.metadata), {
        search: req.search || undefined,
        role: fromProtoRole(req.role),
        page,
      });
      return { users: users.map(toProtoProfile), pagination: paginationResponse(page, total) };
    }),
    listAddresses: unary(async (req: Req, call) => ({
      addresses: (
        await service.listAddresses(callerFromMetadata(call.metadata), req.userId)
      ).map(toProtoAddress),
    })),
    createAddress: unary(async (req: Req, call) =>
      toProtoAddress(
        await service.createAddress(
          callerFromMetadata(call.metadata),
          req.userId,
          addressInput(req.address),
        ),
      ),
    ),
    updateAddress: unary(async (req: Req, call) =>
      toProtoAddress(
        await service.updateAddress(
          callerFromMetadata(call.metadata),
          req.userId,
          req.address?.addressId ?? "",
          addressInput(req.address),
        ),
      ),
    ),
    deleteAddress: unary(async (req: Req, call) => {
      await service.deleteAddress(callerFromMetadata(call.metadata), req.userId, req.addressId);
      return {};
    }),
    addToWishlist: unary(async (req: Req, call) => {
      await service.addToWishlist(callerFromMetadata(call.metadata), req.userId, req.productId);
      return {};
    }),
    removeFromWishlist: unary(async (req: Req, call) => {
      await service.removeFromWishlist(
        callerFromMetadata(call.metadata),
        req.userId,
        req.productId,
      );
      return {};
    }),
    listWishlist: unary(async (req: Req, call) => {
      const page = parsePagination(req.pagination);
      const { productIds, total } = await service.listWishlist(
        callerFromMetadata(call.metadata),
        req.userId,
        page,
      );
      return { productIds, pagination: paginationResponse(page, total) };
    }),
  });
  return server;
}
