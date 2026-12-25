import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { insertTestUser, withTestStore } from "../../testing/helpers.ts";
import { AuditService } from "./service.ts";

test("AuditService: sanitizes sensitive fields like passwords, tokens, note contents", () => {
    const sanitized = AuditService.sanitizeMetadata({
        username: "bob",
        password: "supersecretpassword",
        passwordHash: "hash123",
        token: "sessiontoken",
        apiKey: "sk-abcdef",
        secret: "topsecret",
        body: "note body content",
        content: "chat conversation content",
        nested: {
            currentPassword: "old",
            newPassword: "new",
            okField: "allowed",
        },
    });
    assertEquals(sanitized?.username, "bob");
    for (
        const key of [
            "password",
            "passwordHash",
            "token",
            "apiKey",
            "secret",
            "body",
            "content",
        ]
    ) {
        assertEquals(sanitized?.[key], undefined);
    }
    const nested = sanitized?.nested as Record<string, unknown>;
    assertEquals(nested?.currentPassword, undefined);
    assertEquals(nested?.newPassword, undefined);
    assertEquals(nested?.okField, "allowed");
});

test("AuditService: logs and retrieves audit records", async () => {
    await withTestStore(async (store) => {
        const audit = new AuditService({ store, now: () => 1000000 });
        const id = await audit.log({
            actorUserId: null,
            action: "admin.user.create",
            targetType: "user",
            targetId: "target-123",
            metadata: { username: "charlie" },
        });
        assertEquals(typeof id, "string");

        const list = await audit.list();
        assertEquals(list.total, 1);
        assertEquals(list.items[0].action, "admin.user.create");
        assertEquals(list.items[0].targetId, "target-123");
    });
});

test("AuditService: log persists metadata without secrets", async () => {
    await withTestStore(async (store) => {
        const audit = new AuditService({ store, now: () => 1000000 });
        await audit.log({
            actorUserId: null,
            action: "admin.user.create",
            targetType: "user",
            targetId: "target-456",
            metadata: {
                username: "dave",
                password: "supersecretpassword",
                token: "sessiontoken",
                body: "note body content",
            },
        });
        const { items } = await audit.list();
        assertEquals(items.length, 1);
        assertEquals(items[0].metadata, { username: "dave" });
    });
});

test("AuditService: resolves actor display info, supports category filter and escaped keyword search", async () => {
    await withTestStore(async (store) => {
        let currentTime = 2000000;
        const audit = new AuditService({ store, now: () => ++currentTime });
        const actorId = await insertTestUser(store, {
            username: "audit_alice",
            displayName: "Alice 管理员",
            role: "admin",
            createdAt: currentTime,
            updatedAt: currentTime,
        });

        await audit.log({
            actorUserId: actorId,
            action: "admin.user.create",
            targetType: "user",
            targetId: "user_100%real",
            metadata: { username: "bob_target" },
        });
        await audit.log({
            actorUserId: null,
            action: "admin.backup.create",
            targetType: "system",
            targetId: "backup",
            metadata: { note: "nightly" },
        });
        await audit.log({
            actorUserId: null,
            action: "ai.provider.create",
            targetType: "ai_provider",
            targetId: "prov-1",
            metadata: { name: "OpenAI" },
        });

        // Actor join & null handling
        const all = await audit.list();
        assertEquals(all.total, 3);
        const byAction = (action: string) =>
            all.items.find((i) => i.action === action);
        assertEquals(
            byAction("admin.user.create")?.actorUsername,
            "audit_alice",
        );
        assertEquals(
            byAction("admin.user.create")?.actorDisplayName,
            "Alice 管理员",
        );
        assertEquals(byAction("admin.backup.create")?.actorUsername, null);
        assertEquals(byAction("admin.backup.create")?.actorDisplayName, null);
        assertEquals(byAction("ai.provider.create")?.actorUserId, null);
        assertEquals(byAction("ai.provider.create")?.actorUsername, null);

        // Category filtering
        for (
            const [category, expectedAction] of [
                ["user", "admin.user.create"],
                ["system", "admin.backup.create"],
                ["ai", "ai.provider.create"],
            ] as const
        ) {
            assertEquals(
                (await audit.list({ category })).items.map((i) => i.action),
                [expectedAction],
            );
        }

        // Keyword search & escaped LIKE wildcards (`%` and `_` match literally)
        for (
            const [q, expected] of [
                ["Alice 管理员", 1],
                ["audit_alice", 1],
                ["OpenAI", 1],
                ["nightly", 1],
                ["100%real", 1],
                ["100xreal", 0],
                ["bob_target", 1],
                ["bobxtarget", 0],
            ] as const
        ) {
            assertEquals((await audit.list({ q })).total, expected, q);
        }
    });
});
