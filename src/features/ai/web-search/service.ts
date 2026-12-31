import type { DatabaseSync } from "node:sqlite";
import { eq } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../../db/database.ts";
import { aiWebSearchConfigs } from "../../../db/ai-schema.ts";
import { auditLogs } from "../../../db/schema.ts";
import { decryptApiKey, encryptApiKey, maskApiKey } from "../crypto.ts";
import { digest } from "../task-state.ts";
import { AiServiceError } from "../errors.ts";
import type {
    AiWebSearchConfigDto,
    TestWebSearchResultDto,
    UpdateAiWebSearchConfigInput,
    WebSearchProviderType,
} from "../types.ts";
import {
    executeExternalWebSearch,
    validateSearxngBaseUrl,
} from "./adapters.ts";
import type {
    ResolvedExternalWebSearchConfig,
    WebSearchCapabilitiesSummary,
    WebSearchExecutionResult,
} from "./types.ts";

const SYSTEM_CONFIG_ID = "system";

function isValidEnvHttpUrl(rawUrl: string | undefined): rawUrl is string {
    if (!rawUrl || !rawUrl.trim()) return false;
    try {
        const parsed = new URL(rawUrl.trim());
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
}

interface ExtraConfigPayload {
    googleCseCx?: string;
}

function parseExtraConfig(raw: string | null | undefined): ExtraConfigPayload {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return {};
        return {
            googleCseCx:
                typeof parsed.googleCseCx === "string"
                    ? parsed.googleCseCx.trim()
                    : undefined,
        };
    } catch {
        return {};
    }
}

function serializeExtraConfig(
    providerType: WebSearchProviderType,
    googleCseCx?: string | null,
): string | null {
    if (providerType !== "google_cse") return null;
    const trimmed = googleCseCx?.trim() ?? "";
    return trimmed ? JSON.stringify({ googleCseCx: trimmed }) : null;
}

export interface AiWebSearchServiceDeps {
    store: DatabaseStore;
    now: () => number;
    encryptionKey?: string;
    fetchFn: typeof fetch;
}

export class AiWebSearchService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #encryptionKey?: string;
    readonly #fetchFn: typeof fetch;

    constructor(deps: AiWebSearchServiceDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#encryptionKey = deps.encryptionKey;
        this.#fetchFn = deps.fetchFn;
    }

    async #readSystemRow(): Promise<
        typeof aiWebSearchConfigs.$inferSelect | null
    > {
        return await this.#store.run(async (db: SearchDatabase) => {
            const [row] = await db
                .select()
                .from(aiWebSearchConfigs)
                .where(eq(aiWebSearchConfigs.id, SYSTEM_CONFIG_ID))
                .limit(1)
                .all();
            return row ?? null;
        });
    }

    async #safeMaskEncryptedKey(
        cipher: string | null | undefined,
    ): Promise<string> {
        if (!cipher) return "";
        try {
            const plain = await decryptApiKey(cipher, this.#encryptionKey);
            return maskApiKey(plain);
        } catch {
            return "********";
        }
    }

    async #rowToDto(
        row: typeof aiWebSearchConfigs.$inferSelect,
    ): Promise<AiWebSearchConfigDto> {
        const extra = parseExtraConfig(row.extraConfigJson);
        const hasApiKey = Boolean(row.encryptedApiKey);
        return {
            source: "db",
            enabled: row.enabled,
            providerType: row.providerType as WebSearchProviderType,
            baseUrl: row.baseUrl ?? null,
            googleCseCx: extra.googleCseCx ?? null,
            hasApiKey,
            apiKeyMasked: hasApiKey
                ? await this.#safeMaskEncryptedKey(row.encryptedApiKey)
                : "",
            preferNative: row.preferNative,
            updatedAt: row.updatedAt,
        };
    }

    async getAdminConfig(): Promise<AiWebSearchConfigDto> {
        const row = await this.#readSystemRow();
        if (row) {
            return await this.#rowToDto(row);
        }

        const envSearxng = process.env.SEARXNG_URL;
        if (isValidEnvHttpUrl(envSearxng)) {
            return {
                source: "env",
                enabled: true,
                providerType: "searxng",
                baseUrl: envSearxng.trim(),
                googleCseCx: null,
                hasApiKey: false,
                apiKeyMasked: "",
                preferNative: true,
                updatedAt: null,
            };
        }

        return {
            source: "none",
            enabled: false,
            providerType: null,
            baseUrl: null,
            googleCseCx: null,
            hasApiKey: false,
            apiKeyMasked: "",
            preferNative: true,
            updatedAt: null,
        };
    }

    async saveAdminConfig(
        actorUserId: string,
        input: UpdateAiWebSearchConfigInput,
    ): Promise<AiWebSearchConfigDto> {
        const existing = await this.#readSystemRow();
        const providerType = input.providerType;
        const enabled = Boolean(input.enabled);
        const preferNative =
            input.preferNative ?? existing?.preferNative ?? true;

        let normalizedBaseUrl: string | null = null;
        if (providerType === "searxng") {
            const rawBase = input.baseUrl?.trim() ?? "";
            if (!rawBase) {
                throw new AiServiceError("请填写 SearXNG 服务地址", 400);
            }
            try {
                normalizedBaseUrl = validateSearxngBaseUrl(rawBase);
            } catch (err: unknown) {
                throw new AiServiceError(
                    err instanceof Error ? err.message : String(err),
                    400,
                );
            }
        }

        const googleCseCx =
            providerType === "google_cse"
                ? (input.googleCseCx?.trim() ?? "")
                : "";
        if (providerType === "google_cse" && !googleCseCx) {
            throw new AiServiceError(
                "请填写 Google Custom Search 搜索引擎 ID（CX）",
                400,
            );
        }

        const incomingKey =
            typeof input.apiKey === "string" ? input.apiKey.trim() : "";
        const canReuseExistingKey = Boolean(
            existing?.encryptedApiKey && existing.providerType === providerType,
        );

        let encryptedApiKey: string | null = null;
        if (incomingKey.length > 0) {
            try {
                encryptedApiKey = await encryptApiKey(
                    incomingKey,
                    this.#encryptionKey,
                );
            } catch (err: unknown) {
                throw new AiServiceError(
                    err instanceof Error ? err.message : String(err),
                    400,
                );
            }
        } else if (canReuseExistingKey && input.apiKey !== null) {
            encryptedApiKey = existing!.encryptedApiKey;
        }

        if (providerType !== "searxng" && !encryptedApiKey) {
            throw new AiServiceError("请填写搜索服务的 API Key", 400);
        }

        const extraConfigJson = serializeExtraConfig(providerType, googleCseCx);
        const now = this.#now();

        const saved = await this.#store.run(async (db: SearchDatabase) => {
            if (existing) {
                await db
                    .update(aiWebSearchConfigs)
                    .set({
                        providerType,
                        baseUrl: normalizedBaseUrl,
                        extraConfigJson,
                        encryptedApiKey,
                        enabled,
                        preferNative,
                        updatedAt: now,
                    })
                    .where(eq(aiWebSearchConfigs.id, SYSTEM_CONFIG_ID))
                    .run();
            } else {
                await db
                    .insert(aiWebSearchConfigs)
                    .values({
                        id: SYSTEM_CONFIG_ID,
                        scope: "system",
                        ownerUserId: null,
                        providerType,
                        baseUrl: normalizedBaseUrl,
                        extraConfigJson,
                        encryptedApiKey,
                        enabled,
                        preferNative,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .run();
            }

            await db
                .insert(auditLogs)
                .values({
                    id: crypto.randomUUID(),
                    actorUserId,
                    action: "ai.web_search.update",
                    targetType: "system",
                    targetId: "web_search",
                    metadataJson: JSON.stringify({
                        providerType,
                        enabled,
                        preferNative,
                    }),
                    createdAt: now,
                })
                .run();

            const [row] = await db
                .select()
                .from(aiWebSearchConfigs)
                .where(eq(aiWebSearchConfigs.id, SYSTEM_CONFIG_ID))
                .limit(1)
                .all();
            return row;
        });

        if (!saved) {
            throw new AiServiceError("保存联网搜索配置失败", 500);
        }
        return await this.#rowToDto(saved);
    }

    async deleteAdminConfig(
        actorUserId: string,
    ): Promise<AiWebSearchConfigDto> {
        const now = this.#now();
        await this.#store.run(async (db: SearchDatabase) => {
            await db
                .delete(aiWebSearchConfigs)
                .where(eq(aiWebSearchConfigs.id, SYSTEM_CONFIG_ID))
                .run();
            await db
                .insert(auditLogs)
                .values({
                    id: crypto.randomUUID(),
                    actorUserId,
                    action: "ai.web_search.delete",
                    targetType: "system",
                    targetId: "web_search",
                    metadataJson: null,
                    createdAt: now,
                })
                .run();
        });
        return await this.getAdminConfig();
    }

    async resolveActiveExternalConfig() {
        return this.#resolveExternal(await this.#readSystemRow());
    }

    async externalSnapshot() {
        const row = await this.#readSystemRow();
        const config = await this.#resolveExternal(row);
        if (!config) return null;
        // Compare the row captured before asynchronous key decryption. An
        // in-place replacement can have the same millisecond timestamp.
        return {
            config,
            current: (db: DatabaseSync) => {
                if (!row)
                    return process.env.SEARXNG_URL?.trim() === config.baseUrl &&
                        !db.prepare("SELECT 1 FROM ai_web_search_configs WHERE id=?")
                            .get(SYSTEM_CONFIG_ID);
                return !!db.prepare(
                    `SELECT 1 FROM ai_web_search_configs WHERE id=? AND enabled=1
                       AND updated_at=? AND provider_type=? AND base_url IS ?
                       AND encrypted_api_key IS ? AND extra_config_json IS ? AND prefer_native=?`,
                ).get(SYSTEM_CONFIG_ID, row.updatedAt, row.providerType, row.baseUrl,
                    row.encryptedApiKey, row.extraConfigJson, Number(row.preferNative));
            },
        };
    }

    async #resolveExternal(
        row: typeof aiWebSearchConfigs.$inferSelect | null,
    ): Promise<ResolvedExternalWebSearchConfig | null> {
        if (row) {
            if (!row.enabled) {
                return null;
            }
            const providerType = row.providerType as WebSearchProviderType;
            const extra = parseExtraConfig(row.extraConfigJson);
            let apiKey: string | undefined;
            if (row.encryptedApiKey) {
                apiKey = await decryptApiKey(
                    row.encryptedApiKey,
                    this.#encryptionKey,
                );
            }
            if (providerType === "searxng" && !row.baseUrl) {
                return null;
            }
            if (providerType !== "searxng" && !apiKey) {
                return null;
            }
            if (providerType === "google_cse" && !extra.googleCseCx) {
                return null;
            }
            return {
                source: "db",
                providerType,
                baseUrl: row.baseUrl ?? undefined,
                apiKey,
                googleCseCx: extra.googleCseCx,
                preferNative: row.preferNative,
            };
        }

        const envSearxng = process.env.SEARXNG_URL;
        if (isValidEnvHttpUrl(envSearxng)) {
            return {
                source: "env",
                providerType: "searxng",
                baseUrl: envSearxng.trim(),
                preferNative: true,
            };
        }

        return null;
    }

    async getCapabilitiesSummary(): Promise<WebSearchCapabilitiesSummary> {
        const row = await this.#readSystemRow();
        if (row) {
            const extra = parseExtraConfig(row.extraConfigJson);
            const providerType = row.providerType as WebSearchProviderType;
            const hasRequiredFields =
                providerType === "searxng"
                    ? Boolean(row.baseUrl)
                    : providerType === "google_cse"
                      ? Boolean(row.encryptedApiKey && extra.googleCseCx)
                      : Boolean(row.encryptedApiKey);
            const configured = row.enabled && hasRequiredFields;
            return {
                externalConfigured: configured,
                externalProvider: configured ? providerType : null,
                preferNative: row.preferNative,
            };
        }

        const envSearxng = process.env.SEARXNG_URL;
        if (isValidEnvHttpUrl(envSearxng)) {
            return {
                externalConfigured: true,
                externalProvider: "searxng",
                preferNative: true,
            };
        }

        return {
            externalConfigured: false,
            externalProvider: null,
            preferNative: true,
        };
    }

    async executeSearch(
        query: string,
        signal?: AbortSignal,
        expectedConfiguration?: string,
        fetchFn: typeof fetch = this.#fetchFn,
    ): Promise<WebSearchExecutionResult> {
        const config = await this.resolveActiveExternalConfig();
        if (!config) {
            throw new AiServiceError(
                "当前服务器未配置或未启用联网搜索服务",
                400,
            );
        }
        if (expectedConfiguration && digest(config) !== expectedConfiguration)
            throw new AiServiceError(
                "联网服务已变更，请重新核对接收方",
                409,
                "WEB_SEARCH_CONFIG_CHANGED",
            );
        return await executeExternalWebSearch(config, query, {
            fetchFn,
            signal,
        });
    }

    async testExternalConfig(
        input?: Partial<UpdateAiWebSearchConfigInput>,
    ): Promise<TestWebSearchResultDto> {
        const startedAt = Date.now();
        let targetConfig: ResolvedExternalWebSearchConfig | null = null;

        if (input && input.providerType) {
            const existing = await this.#readSystemRow();
            const providerType = input.providerType;
            let baseUrl: string | undefined;
            if (providerType === "searxng") {
                const rawBase =
                    input.baseUrl?.trim() ??
                    (existing?.providerType === "searxng"
                        ? (existing.baseUrl ?? "")
                        : "");
                if (!rawBase) {
                    throw new AiServiceError("请填写 SearXNG 服务地址", 400);
                }
                try {
                    baseUrl = validateSearxngBaseUrl(rawBase);
                } catch (err: unknown) {
                    throw new AiServiceError(
                        err instanceof Error ? err.message : String(err),
                        400,
                    );
                }
            }

            const googleCseCx =
                providerType === "google_cse"
                    ? input.googleCseCx?.trim() ||
                      parseExtraConfig(existing?.extraConfigJson).googleCseCx ||
                      ""
                    : undefined;
            if (providerType === "google_cse" && !googleCseCx) {
                throw new AiServiceError(
                    "请填写 Google Custom Search 搜索引擎 ID（CX）",
                    400,
                );
            }

            let apiKey =
                typeof input.apiKey === "string" ? input.apiKey.trim() : "";
            if (
                !apiKey &&
                existing?.encryptedApiKey &&
                existing.providerType === providerType
            ) {
                apiKey = await decryptApiKey(
                    existing.encryptedApiKey,
                    this.#encryptionKey,
                );
            }
            if (providerType !== "searxng" && !apiKey) {
                throw new AiServiceError("请填写搜索服务的 API Key", 400);
            }

            targetConfig = {
                source: "db",
                providerType,
                baseUrl,
                apiKey: apiKey || undefined,
                googleCseCx,
                preferNative: input.preferNative ?? true,
            };
        } else {
            targetConfig = await this.resolveActiveExternalConfig();
        }

        if (!targetConfig) {
            throw new AiServiceError("当前未配置可测试的联网搜索服务", 400);
        }

        try {
            const res = await executeExternalWebSearch(targetConfig, "OpenAI", {
                fetchFn: this.#fetchFn,
                maxResults: 5,
                timeoutMs: 10_000,
            });
            const latencyMs = Date.now() - startedAt;
            return {
                ok: true,
                mode: targetConfig.providerType,
                latencyMs,
                resultCount: res.results.length,
                sampleTitles: res.results.slice(0, 3).map((r) => r.title),
                message:
                    res.results.length > 0
                        ? `连接成功，返回 ${res.results.length} 条结果（${latencyMs} ms）`
                        : `连接成功，但未返回搜索结果（${latencyMs} ms）`,
            };
        } catch (err: unknown) {
            const latencyMs = Date.now() - startedAt;
            return {
                ok: false,
                mode: targetConfig.providerType,
                latencyMs,
                resultCount: 0,
                message: err instanceof Error ? err.message : String(err),
            };
        }
    }
}
