import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import * as grpc from "@grpc/grpc-js";
import { MemoryEventPublisher } from "../src/events/publisher.js";
import { createUserGrpcServer } from "../src/grpc/handlers.js";
import { InMemoryUserRepository } from "../src/repository/in-memory-user-repository.js";
import { UserService } from "../src/service/user-service.js";
import { asUser, startTestClient, type TestClient } from "./support.js";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const ADMIN = "99999999-9999-4999-8999-999999999999";

let client: TestClient;
let publisher: MemoryEventPublisher;

before(async () => {
  publisher = new MemoryEventPublisher();
  const service = new UserService(new InMemoryUserRepository(), publisher, {
    publishDirect: true,
  });
  client = await startTestClient(createUserGrpcServer(service), "user.proto", "UserService");
});
after(async () => client.close());

const codeOf = (err: unknown) => (err as grpc.ServiceError).code;

describe("UserService gRPC", () => {
  test("happy path: first UpdateProfile provisions, GetProfile reads it back", async () => {
    const updated = await client.call(
      "updateProfile",
      { userId: ALICE, fullName: "Alice Rahman", phone: "01700000000", avatarUrl: "https://x/a.png" },
      asUser(ALICE),
    );
    assert.equal(updated.fullName, "Alice Rahman");
    assert.equal(updated.role, "ROLE_CUSTOMER");
    const profile = await client.call("getProfile", { userId: ALICE }, asUser(ALICE));
    assert.equal(profile.userId, ALICE);
    assert.equal(profile.phone, "01700000000");
    assert.equal(profile.avatarUrl, "https://x/a.png");
    // In-memory mode publishes user.profile.updated directly.
    assert.ok(publisher.events.some((e) => e.eventType === "user.profile.updated"));
  });

  test("permission denial: another user cannot read Alice's profile", async () => {
    await assert.rejects(
      client.call("getProfile", { userId: ALICE }, asUser(BOB)),
      (err: unknown) => codeOf(err) === grpc.status.PERMISSION_DENIED,
    );
    await assert.rejects(
      client.call("listUsers", { pagination: { page: 1, pageSize: 10 } }, asUser(BOB)),
      (err: unknown) => codeOf(err) === grpc.status.PERMISSION_DENIED,
    );
    await assert.rejects(
      client.call("getProfile", { userId: ALICE }),
      (err: unknown) => codeOf(err) === grpc.status.UNAUTHENTICATED,
    );
  });

  test("not found: unknown profile and unknown address", async () => {
    await assert.rejects(
      client.call("getUser", { userId: BOB }, asUser(ADMIN, { "x-roles": "admin" })),
      (err: unknown) => codeOf(err) === grpc.status.NOT_FOUND,
    );
    await assert.rejects(
      client.call(
        "deleteAddress",
        { userId: ALICE, addressId: "33333333-3333-4333-8333-333333333333" },
        asUser(ALICE),
      ),
      (err: unknown) => codeOf(err) === grpc.status.NOT_FOUND,
    );
  });

  test("validation: short name and missing address fields are INVALID_ARGUMENT", async () => {
    await assert.rejects(
      client.call("updateProfile", { userId: ALICE, fullName: "A" }, asUser(ALICE)),
      (err: unknown) => codeOf(err) === grpc.status.INVALID_ARGUMENT,
    );
    await assert.rejects(
      client.call(
        "createAddress",
        { userId: ALICE, address: { recipientName: "Alice" } },
        asUser(ALICE),
      ),
      (err: unknown) => codeOf(err) === grpc.status.INVALID_ARGUMENT,
    );
  });

  test("address book CRUD with single default", async () => {
    const first = await client.call(
      "createAddress",
      {
        userId: ALICE,
        address: {
          label: "Home", recipientName: "Alice Rahman", phone: "01700000000",
          division: "Rangpur", district: "Rangpur", area: "Dhap",
          streetAddress: "Road 1, House 2", postalCode: "5400", isDefault: true,
        },
      },
      asUser(ALICE),
    );
    assert.ok(first.addressId);
    assert.equal(first.isDefault, true);
    const second = await client.call(
      "createAddress",
      {
        userId: ALICE,
        address: {
          label: "Office", recipientName: "Alice Rahman", phone: "01700000000",
          district: "Dhaka", streetAddress: "Banani 11", isDefault: true,
        },
      },
      asUser(ALICE),
    );
    const { addresses } = await client.call("listAddresses", { userId: ALICE }, asUser(ALICE));
    assert.equal(addresses.length, 2);
    assert.equal(addresses.filter((a: any) => a.isDefault).length, 1);
    assert.equal(addresses.find((a: any) => a.isDefault).addressId, second.addressId);

    const updated = await client.call(
      "updateAddress",
      {
        userId: ALICE,
        address: {
          addressId: first.addressId, label: "Home", recipientName: "Alice Rahman",
          phone: "01800000000", district: "Rangpur", streetAddress: "Road 9",
        },
      },
      asUser(ALICE),
    );
    assert.equal(updated.phone, "01800000000");

    await client.call(
      "deleteAddress",
      { userId: ALICE, addressId: second.addressId },
      asUser(ALICE),
    );
    const after = await client.call("listAddresses", { userId: ALICE }, asUser(ALICE));
    assert.equal(after.addresses.length, 1);
  });

  test("wishlist stores product ids only, paginated", async () => {
    await client.call("addToWishlist", { userId: ALICE, productId: "p-1" }, asUser(ALICE));
    await client.call("addToWishlist", { userId: ALICE, productId: "p-1" }, asUser(ALICE));
    await client.call("addToWishlist", { userId: ALICE, productId: "p-2" }, asUser(ALICE));
    const list = await client.call(
      "listWishlist",
      { userId: ALICE, pagination: { page: 1, pageSize: 10 } },
      asUser(ALICE),
    );
    assert.deepEqual([...list.productIds].sort(), ["p-1", "p-2"]);
    assert.equal(String(list.pagination.totalItems), "2");
    await client.call("removeFromWishlist", { userId: ALICE, productId: "p-1" }, asUser(ALICE));
    const after = await client.call("listWishlist", { userId: ALICE }, asUser(ALICE));
    assert.deepEqual(after.productIds, ["p-2"]);
  });

  test("admin ListUsers + internal GetUser with permission", async () => {
    const { users, pagination } = await client.call(
      "listUsers",
      { pagination: { page: 1, pageSize: 10 }, search: "alice" },
      asUser(ADMIN, { "x-roles": "admin" }),
    );
    assert.equal(users.length, 1);
    assert.equal(String(pagination.totalItems), "1");
    const user = await client.call(
      "getUser",
      { userId: ALICE },
      asUser("order-service", { "x-permissions": "user:read" }),
    );
    assert.equal(user.fullName, "Alice Rahman");
  });
});
