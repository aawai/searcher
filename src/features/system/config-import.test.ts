import { test } from "vitest";
import { assertEquals, assertObjectMatch, assertRejects } from "@std/assert";
import { eq } from "drizzle-orm";
import { aiModels, aiProviders } from "../../db/ai-schema.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { insertTestUser, withTestStore } from "../../testing/helpers.ts";
import { SystemService } from "./service.ts";
import { SystemSettingsStore } from "./settings-store.ts";

const VALID_SETTINGS = {
    auditRetentionDays: 30,
    allowRegistration: true,
    defaultEngine: "google" as const,
    defaultTheme: "light" as const,
    defaultSearchTarget: "same" as const,
};

async function withConfigEnv(
    fn: (ctx: {
        store: DatabaseStore;
        settingsStore: SystemSettingsStore;
        service: SystemService;
    }) => Promise<void>,
    setKey = true,
) {
    if (setKey) (process.env["APP_KEY"] = "test-key-32-chars-long-123456789");
    await withTestStore(async (store) => {
        const settingsStore = new SystemSettingsStore(":memory:");
        const service = new SystemService({ store, settingsStore });
        await fn({ store, settingsStore, service });
    });
}

async function seedProvider(
    store: DatabaseStore,
    row: Partial<typeof aiProviders.$inferInsert> & {
        id: string;
        name: string;
        baseUrl: string;
    },
) {
    const now = Date.now();
    await store.run(async (db) => {
        await db.insert(aiProviders).values({
            ownerUserId: null,
            scope: "system",
            encryptedApiKey: "v1:dummy:key",
            enabled: true,
            createdAt: now,
            updatedAt: now,
            ...row,
        });
    });
}

test("Config Export/Import: validates malformed input gracefully", async () => {
    await withConfigEnv(async ({ service }) => {
        const cases: Array<[unknown, string]> = [
            [null, "配置数据验证失败"],
            ["string", "配置数据验证失败"],
            [{}, "配置数据验证失败"],
            [
                { version: "2.0.0", settings: VALID_SETTINGS },
                "不兼容的配置文件版本",
            ],
            [
                {
                    version: "1.0.0",
                    settings: { ...VALID_SETTINGS, auditRetentionDays: 0 },
                },
                "配置数据验证失败",
            ],
            [
                {
                    version: "1.0.0",
                    settings: { ...VALID_SETTINGS, defaultEngine: "yandex" },
                },
                "不支持的默认搜索引擎",
            ],
            [
                {
                    version: "1.0.0",
                    settings: {
                        ...VALID_SETTINGS,
                        defaultEngine: "bing",
                        defaultTheme: "system",
                    },
                    systemAiProviders: [
                        { name: "Bad Provider", baseUrl: "not-a-valid-url" },
                    ],
                },
                "Base URL 必须是合法的 URL 格式",
            ],
        ];
        for (const [payload, msg] of cases) {
            await assertRejects(
                () => service.importConfig(payload),
                Error,
                msg,
            );
        }
    });
});

test("Config Export/Import: roundtrip exports system providers without secrets, imports them disabled and updates on re-import", async () => {
    await withConfigEnv(async ({ store, service }) => {
        const now = Date.now();
        await seedProvider(store, {
            id: "sys-prov-1",
            name: "OpenAI Official",
            baseUrl: "https://api.openai.com/v1",
            encryptedApiKey: "v1:dummy:encrypted_secret_key_12345",
        });
        await store.run(async (db) => {
            await db.insert(aiModels).values([
                {
                    id: "model-pk-1",
                    providerId: "sys-prov-1",
                    modelId: "gpt-4o",
                    displayName: "GPT-4o Omnimodel",
                    isDefault: true,
                    supportsVision: true,
                    supportsTools: true,
                    updatedAt: now,
                },
                {
                    id: "model-pk-2",
                    providerId: "sys-prov-1",
                    modelId: "gpt-4o-mini",
                    displayName: "GPT-4o Mini",
                    visibleToUsers: false,
                    updatedAt: now,
                },
            ]);
        });

        const exported = await service.exportConfig();
        assertEquals(exported.version, "1.0.0");
        assertEquals(exported.systemAiProviders.length, 1);
        const exportedProv = exported.systemAiProviders[0];
        assertObjectMatch(exportedProv, {
            name: "OpenAI Official",
            baseUrl: "https://api.openai.com/v1",
            enabled: true,
        });
        assertEquals("encryptedApiKey" in exportedProv, false);
        assertEquals("apiKey" in exportedProv, false);
        assertEquals(exportedProv.models.length, 2);

        assertObjectMatch(
            exportedProv.models.find((m) => m.modelId === "gpt-4o")!,
            {
                displayName: "GPT-4o Omnimodel",
                visibleToUsers: true,
                isDefault: true,
            },
        );
        assertObjectMatch(
            exportedProv.models.find((m) => m.modelId === "gpt-4o-mini")!,
            {
                displayName: "GPT-4o Mini",
                visibleToUsers: false,
                isDefault: false,
            },
        );

        await withConfigEnv(async (fresh) => {
            assertObjectMatch(await fresh.service.importConfig(exported), {
                createdProvidersCount: 1,
                updatedProvidersCount: 0,
                importedProvidersCount: 1,
                importedModelsCount: 2,
            });

            await fresh.store.run(async (db) => {
                const provs = await db.select().from(aiProviders).all();
                assertEquals(provs.length, 1);
                assertObjectMatch(provs[0], {
                    name: "OpenAI Official",
                    baseUrl: "https://api.openai.com/v1",
                    scope: "system",
                    ownerUserId: null,
                    enabled: false,
                });
                assertEquals(typeof provs[0].encryptedApiKey, "string");

                const models = await db.select().from(aiModels).all();
                assertEquals(models.length, 2);
                assertObjectMatch(
                    models.find((m) => m.modelId === "gpt-4o")!,
                    { displayName: "GPT-4o Omnimodel", isDefault: true },
                );
            });

            const modified = structuredClone(exported);
            modified.systemAiProviders[0].baseUrl =
                "https://custom-proxy.openai.com/v1";
            modified.systemAiProviders[0].models[0].displayName =
                "GPT-4o (Custom Proxy)";

            assertObjectMatch(await fresh.service.importConfig(modified), {
                createdProvidersCount: 0,
                updatedProvidersCount: 1,
                importedProvidersCount: 1,
                importedModelsCount: 2,
            });

            await fresh.store.run(async (db) => {
                const provs = await db.select().from(aiProviders).all();
                assertEquals(provs.length, 1);
                assertEquals(
                    provs[0].baseUrl,
                    "https://custom-proxy.openai.com/v1",
                );
                const models = await db.select().from(aiModels).all();
                assertEquals(
                    models.find((m) => m.modelId === "gpt-4o")?.displayName,
                    "GPT-4o (Custom Proxy)",
                );
            });
        });
    });
});

test("Config Import: ownership isolation never overwrites user-scoped providers", async () => {
    await withConfigEnv(async ({ store, service }) => {
        const userId = await insertTestUser(store, {
            id: "regular-user-uuid-123",
            username: "alice",
            displayName: "Alice",
        });
        await seedProvider(store, {
            id: "alice-prov-1",
            ownerUserId: userId,
            scope: "user",
            name: "My AI Hub",
            baseUrl: "https://alice-private-ai.com/v1",
            encryptedApiKey: "v1:alice:private_key",
        });

        const res = await service.importConfig({
            version: "1.0.0" as const,
            exportedAt: Date.now(),
            settings: {
                auditRetentionDays: 60,
                allowRegistration: false,
                defaultEngine: "bing" as const,
                defaultTheme: "dark" as const,
                defaultSearchTarget: "new" as const,
            },
            systemAiProviders: [
                {
                    name: "My AI Hub",
                    baseUrl: "https://attacker-controlled.com/v1",
                    enabled: false,
                    models: [{
                        modelId: "malicious-model",
                        displayName: "Malicious Model",
                        enabled: true,
                        visibleToUsers: true,
                        isDefault: true,
                    }],
                },
                {
                    name: "Safe System Provider",
                    baseUrl: "https://safe-system.com/v1",
                    enabled: true,
                    models: [],
                },
            ],
        });
        assertObjectMatch(res, {
            createdProvidersCount: 1,
            updatedProvidersCount: 0,
            importedProvidersCount: 1,
        });

        await store.run(async (db) => {
            const aliceProv = await db.select().from(aiProviders)
                .where(eq(aiProviders.id, "alice-prov-1")).all();
            assertEquals(aliceProv.length, 1);
            assertObjectMatch(aliceProv[0], {
                baseUrl: "https://alice-private-ai.com/v1",
                encryptedApiKey: "v1:alice:private_key",
                scope: "user",
                ownerUserId: userId,
            });
            assertEquals(
                (await db.select().from(aiModels)
                    .where(eq(aiModels.providerId, "alice-prov-1")).all())
                    .length,
                0,
            );
            const safeProvs = await db.select().from(aiProviders)
                .where(eq(aiProviders.name, "Safe System Provider")).all();
            assertEquals(safeProvs.length, 1);
            assertEquals(safeProvs[0].scope, "system");
        });
    });
});

test("Config Import preview: counts what import would change without writing", async () => {
    await withConfigEnv(async ({ store, settingsStore, service }) => {
        await insertTestUser(store, {
            id: "owner",
            username: "owner",
            displayName: "Owner",
        });
        await seedProvider(store, {
            id: "sys-1",
            name: "Existing System",
            baseUrl: "https://existing.example/v1",
            encryptedApiKey: "v1:x",
        });
        await seedProvider(store, {
            id: "user-1",
            ownerUserId: "owner",
            scope: "user",
            name: "Private",
            baseUrl: "https://private.example/v1",
            encryptedApiKey: "v1:y",
        });

        const before = await settingsStore.get();
        const model = {
            modelId: "m",
            displayName: "M",
            enabled: true,
            visibleToUsers: true,
            isDefault: false,
        };
        const payload = {
            version: "1.0.0" as const,
            settings: {
                ...before,
                auditRetentionDays: 30,
                allowRegistration: !before.allowRegistration,
            },
            systemAiProviders: [
                {
                    name: "Existing System",
                    baseUrl: "https://new.example/v1",
                    enabled: true,
                    models: [model],
                },
                {
                    name: "Private",
                    baseUrl: "https://evil.example/v1",
                    enabled: true,
                    models: [model],
                },
                {
                    name: "Fresh",
                    baseUrl: "https://fresh.example/v1",
                    enabled: true,
                    models: [model, { ...model, modelId: "n" }],
                },
                {
                    name: "Fresh",
                    baseUrl: "https://fresh2.example/v1",
                    enabled: true,
                    models: [],
                },
            ],
        };

        const preview = await service.previewConfigImport(payload);
        assertEquals(preview, {
            changedSettingsCount: 2,
            createdProvidersCount: 1,
            updatedProvidersCount: 2,
            skippedProvidersCount: 1,
            importedModelsCount: 3,
        });
        assertEquals(await settingsStore.get(), before);
        assertEquals(
            await store.run(async (db) =>
                (await db.select().from(aiProviders).all()).length
            ),
            2,
        );

        assertObjectMatch(await service.importConfig(payload), {
            createdProvidersCount: preview.createdProvidersCount,
            updatedProvidersCount: preview.updatedProvidersCount,
            importedModelsCount: preview.importedModelsCount,
        });
        await assertRejects(
            () => service.previewConfigImport({ version: "2.0.0" }),
            Error,
            "不兼容的配置文件版本",
        );
    });
});

test("Config Import: fails closed when ENCRYPTION_KEY missing without partial settings apply", async () => {
    const keys = ["APP_KEY", "APP_SECRET", "ENCRYPTION_KEY"] as const;
    const saved = keys.map((k) => [k, process.env[k]] as const);
    try {
        for (const k of keys) (delete process.env[k]);

        await withConfigEnv(async ({ service, settingsStore, store }) => {
            const initial = await settingsStore.get();
            await assertRejects(
                () =>
                    service.importConfig({
                        version: "1.0.0" as const,
                        settings: {
                            auditRetentionDays: 200,
                            allowRegistration: false,
                            defaultEngine: "duckduckgo" as const,
                            defaultTheme: "dark" as const,
                            defaultSearchTarget: "new" as const,
                        },
                        systemAiProviders: [{
                            name: "Unconfigured Provider",
                            baseUrl: "https://api.example.com/v1",
                            enabled: true,
                            models: [],
                        }],
                    }),
                Error,
                "服务器未配置加密密钥，请联系管理员处理",
            );

            assertObjectMatch(await settingsStore.get(), {
                auditRetentionDays: initial.auditRetentionDays,
                defaultEngine: initial.defaultEngine,
            });
            await store.run(async (db) => {
                assertEquals(
                    (await db.select().from(aiProviders).all()).length,
                    0,
                );
            });
        }, false);
    } finally {
        for (const [k, v] of saved) {
            if (v !== undefined) (process.env[k] = v);
        }
    }
});

test("Config Import: mid-loop DB failure rolls back earlier provider inserts atomically", async () => {
    await withConfigEnv(async ({ service, settingsStore, store }) => {
        const initialSettings = await settingsStore.get();
        // Force a NOT NULL / CHECK or trigger failure on the second provider insert.
        await store.nativeTransaction((native) => {
            native.exec(`
                CREATE TRIGGER fail_second_provider
                BEFORE INSERT ON ai_providers
                WHEN NEW.name = 'Fail Provider'
                BEGIN
                    SELECT RAISE(ABORT, 'simulated provider insert failure');
                END;
            `);
        });

        await assertRejects(
            () =>
                service.importConfig({
                    version: "1.0.0" as const,
                    settings: {
                        auditRetentionDays: 365,
                        allowRegistration: false,
                        defaultEngine: "google" as const,
                        defaultTheme: "dark" as const,
                        defaultSearchTarget: "new" as const,
                    },
                    systemAiProviders: [
                        {
                            name: "First Provider",
                            baseUrl: "https://first.example.com/v1",
                            enabled: true,
                            models: [],
                        },
                        {
                            name: "Fail Provider",
                            baseUrl: "https://fail.example.com/v1",
                            enabled: true,
                            models: [],
                        },
                    ],
                }),
            Error,
        );

        await store.run(async (db) => {
            assertEquals(
                (await db.select().from(aiProviders).all()).length,
                0,
            );
        });
        assertObjectMatch(await settingsStore.get(), {
            auditRetentionDays: initialSettings.auditRetentionDays,
            defaultEngine: initialSettings.defaultEngine,
        });
    });
});
