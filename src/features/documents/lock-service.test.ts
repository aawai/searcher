import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { createTestStore } from "../../testing/helpers.ts";
import { users } from "../../db/schema.ts";
import { AuthService } from "../auth/service.ts";
import {
    DocumentEncryptionUnavailableError,
    DocumentLockConflictError,
    DocumentLockInvalidPasswordError,
    DocumentValidationError,
} from "./errors.ts";
import { DocumentsEvents } from "./events.ts";
import { DocumentLockGrantStore, hashLockSessionToken } from "./lock-grants.ts";
import { DocumentLockService } from "./lock-service.ts";

const TEST_KEY = "test-doc-lock-encryption-key-32b";

test("DocumentLockGrantStore enforces idle sliding TTL, on_leave scoping, and revocation", () => {
    let clock = 1_000_000;
    const grants = new DocumentLockGrantStore(() => clock);

    grants.grant("u1", "tok-a", "idle_5m");
    assertEquals(grants.isUnlocked("u1", "tok-a", "doc-1"), true);
    assertEquals(grants.isUnlocked("u2", "tok-a", "doc-1"), false);
    assertEquals(grants.isUnlocked("u1", "tok-b", "doc-1"), false);

    // Advance 4 minutes, touch extends TTL by another 5 minutes.
    clock += 4 * 60_000;
    assertEquals(
        grants.isUnlocked("u1", "tok-a", "doc-1", { touch: true }),
        true,
    );
    clock += 4 * 60_000;
    assertEquals(grants.isUnlocked("u1", "tok-a", "doc-1"), true);

    // Exceed TTL without touching -> expired.
    clock += 2 * 60_000;
    assertEquals(grants.isUnlocked("u1", "tok-a", "doc-1"), false);

    // on_leave mode only unlocks the specified documentId.
    grants.grant("u1", "tok-a", "on_leave", "doc-1");
    assertEquals(grants.isUnlocked("u1", "tok-a", "doc-1"), true);
    assertEquals(grants.isUnlocked("u1", "tok-a", "doc-2"), false);
    assertEquals(grants.isUnlocked("u1", "tok-a"), false);

    grants.revokeSession("tok-a");
    assertEquals(grants.isUnlocked("u1", "tok-a", "doc-1"), false);

    grants.grant("u1", "tok-a", "idle_10m");
    grants.grant("u1", "tok-b", "idle_10m");
    grants.revokeUser("u1");
    assertEquals(grants.getStatus("u1", "tok-a").unlocked, false);
    assertEquals(grants.getStatus("u1", "tok-b").unlocked, false);

    // maxEntries cleans up expired entries first and evicts oldest live entry when full.
    const bounded = new DocumentLockGrantStore(() => clock, 2);
    bounded.grant("u1", "s-1", "idle_5m");
    clock += 1000;
    bounded.grant("u1", "s-2", "idle_5m");
    clock += 1000;
    bounded.grant("u1", "s-3", "idle_5m");
    assertEquals(bounded.getStatus("u1", "s-1").unlocked, false);
    assertEquals(bounded.getStatus("u1", "s-2").unlocked, true);
    assertEquals(bounded.getStatus("u1", "s-3").unlocked, true);
});

test("DocumentsEvents.emitLockChanged targets matching sessionKey on relock and broadcasts when omitted", () => {
    const events = new DocumentsEvents();
    const sameSession: string[] = [];
    const otherDevice: string[] = [];
    events.onLockChanged(
        "u1",
        (ev) => sameSession.push(ev.type),
        undefined,
        hashLockSessionToken("session-desktop"),
    );
    events.onLockChanged(
        "u1",
        (ev) => otherDevice.push(ev.type),
        undefined,
        hashLockSessionToken("session-phone"),
    );

    events.emitLockChanged(
        "u1",
        { type: "relocked", updatedAt: 1 },
        hashLockSessionToken("session-desktop"),
    );
    assertEquals(sameSession, ["relocked"]);
    assertEquals(otherDevice, []);

    events.emitLockChanged("u1", { type: "policy_changed", updatedAt: 2 });
    assertEquals(sameSession, ["relocked", "policy_changed"]);
    assertEquals(otherDevice, ["policy_changed"]);
});

test("DocumentLockService supports setup, unlock, change, account-password reset, policy update, and fail-closed missing key", async () => {
    const store = await createTestStore();
    let clock = 5_000_000;
    const now = () => clock;
    const auth = new AuthService({
        store,
        origin: "http://localhost:3000",
        now,
    });
    const grants = new DocumentLockGrantStore(now);
    const events = new DocumentsEvents();
    const lockEvents: string[] = [];
    events.onLockChanged("u1", (ev) => lockEvents.push(ev.type));

    const accountHash = await auth.hashPassword("AccountPass123!");
    await store.run(async (db) => {
        await db.insert(users).values({
            id: "u1",
            username: "alice",
            displayName: "Alice",
            passwordHash: accountHash,
            role: "user",
            createdAt: now(),
            updatedAt: now(),
        }).run();
    });

    const service = new DocumentLockService({
        store,
        grants,
        auth,
        events,
        now,
        encryptionKey: TEST_KEY,
    });

    // Initial state.
    const initial = await service.getStatus("u1", "s1");
    assertEquals(initial.hasPassword, false);
    assertEquals(initial.autoLockPolicy, "idle_10m");
    assertEquals(initial.unlocked, false);
    assertEquals(initial.encryptionAvailable, true);

    // Reject too short password.
    await assertRejects(
        () => service.setupPassword("u1", "s1", { password: "123" }),
        DocumentValidationError,
    );

    // Setup password unlocks current session by default.
    const afterSetup = await service.setupPassword("u1", "s1", {
        password: "secret-doc-pass",
    });
    assertEquals(afterSetup.hasPassword, true);
    assertEquals(afterSetup.unlocked, true);

    // Cannot setup twice.
    await assertRejects(
        () => service.setupPassword("u1", "s1", { password: "another-password" }),
        DocumentLockConflictError,
    );

    // Relock emits SSE lock event.
    const afterRelock = await service.relock("u1", "s1");
    assertEquals(afterRelock.unlocked, false);
    assertEquals(lockEvents.at(-1), "relocked");

    // Wrong password rejected.
    await assertRejects(
        () => service.unlock("u1", "s1", { password: "wrong-password" }),
        DocumentLockInvalidPasswordError,
    );

    // Correct password unlocks.
    const unlocked = await service.unlock("u1", "s1", {
        password: "secret-doc-pass",
    });
    assertEquals(unlocked.unlocked, true);

    // Change password revokes all grants.
    await assertRejects(
        () =>
            service.changePassword("u1", "s1", {
                currentPassword: "wrong-old-password",
                newPassword: "new-doc-password",
            }),
        DocumentLockInvalidPasswordError,
    );
    const afterChange = await service.changePassword("u1", "s1", {
        currentPassword: "secret-doc-pass",
        newPassword: "new-doc-password",
    });
    assertEquals(afterChange.unlocked, false);
    assertEquals(await service.verifyPassword("u1", "new-doc-password"), true);

    // Reset with account password.
    await assertRejects(
        () =>
            service.resetPasswordWithAccountPassword("u1", "s1", {
                accountPassword: "wrong-account-password",
                newPassword: "reset-doc-password",
            }),
        DocumentLockInvalidPasswordError,
    );
    await service.resetPasswordWithAccountPassword("u1", "s1", {
        accountPassword: "AccountPass123!",
        newPassword: "reset-doc-password",
    });
    assertEquals(await service.verifyPassword("u1", "reset-doc-password"), true);

    // Policy update revokes active grants.
    await service.unlock("u1", "s1", { password: "reset-doc-password" });
    const afterPolicy = await service.updatePolicy("u1", "s1", "on_leave");
    assertEquals(afterPolicy.autoLockPolicy, "on_leave");
    assertEquals(afterPolicy.unlocked, false);
    const replaced: (string | undefined)[] = [];
    const unrelated: string[] = [];
    events.onLockChanged(
        "u1",
        (event) => replaced.push(event.documentId),
        undefined,
        hashLockSessionToken("s1"),
    );
    events.onLockChanged(
        "u1",
        (event) => unrelated.push(event.type),
        undefined,
        hashLockSessionToken("s2"),
    );
    await service.unlock("u1", "s1", {
        password: "reset-doc-password",
        documentId: "first",
    });
    await service.unlock("u1", "s1", {
        password: "reset-doc-password",
        documentId: "second",
    });
    assertEquals(replaced, ["first"]);
    assertEquals(unrelated, []);
    assertEquals(grants.isUnlocked("u1", "s1", "first"), false);
    assertEquals(grants.isUnlocked("u1", "s1", "second"), true);

    // Missing encryption key fails closed.
    const prevEnv = {
        ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
        APP_KEY: process.env.APP_KEY,
        APP_SECRET: process.env.APP_SECRET,
    };
    delete process.env.ENCRYPTION_KEY;
    delete process.env.APP_KEY;
    delete process.env.APP_SECRET;
    try {
        const unconfigured = new DocumentLockService({
            store,
            grants,
            auth,
            now,
        });
        assertEquals(
            (await unconfigured.getStatus("u1", "s1")).encryptionAvailable,
            false,
        );
        await assertRejects(
            () =>
                unconfigured.unlock("u1", "s1", {
                    password: "reset-doc-password",
                }),
            DocumentEncryptionUnavailableError,
        );
    } finally {
        if (prevEnv.ENCRYPTION_KEY !== undefined) {
            process.env.ENCRYPTION_KEY = prevEnv.ENCRYPTION_KEY;
        }
        if (prevEnv.APP_KEY !== undefined) {
            process.env.APP_KEY = prevEnv.APP_KEY;
        }
        if (prevEnv.APP_SECRET !== undefined) {
            process.env.APP_SECRET = prevEnv.APP_SECRET;
        }
    }
});
