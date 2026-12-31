import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { eligibleChat, pickDefaultAiModel } from "@shared/ai/capability.ts";
import { attachCapabilities, configurationId, migrateCheckId, type ModelRow, type ProviderRow } from "./capability-policy.ts";

const provider: ProviderRow = {
    id: "p", ownerUserId: "u", scope: "user", name: "Example", baseUrl: "https://example.org/v1",
    encryptedApiKey: "ciphertext", protocol: "openai-compatible", authMode: "key", manualOnly: false,
    sharedUsagePending: false, discoveryMode: "auto", enabled: true, createdAt: 1, updatedAt: 1,
};
const model: ModelRow = {
    id: "m", providerId: "p", modelId: "private", displayName: "Example", enabled: true,
    visibleToUsers: true, isDefault: true, supportsText: true, supportsVision: true,
    supportsTools: true, supportsStreaming: true, metadataJson: null, updatedAt: 1,
};

it("never lets a star bypass streaming, verification holds or unknown evidence", () => {
    const chat = { chat: true, streaming: true, explicit: true, source: "legacy" };
    expect(eligibleChat(chat)).toBe(true);
    expect(eligibleChat({ ...chat, streaming: false })).toBe(false);
    expect(eligibleChat({ ...chat, unverified: true })).toBe(false);
    for (const source of ["unknown", "suggestion", "conflict", undefined])
        expect(eligibleChat({ ...chat, source })).toBe(false);
    const known = { ...model, fields: { chat: { value: true, source: "preset", version: "1", updatedAt: 1 } } };
    expect(pickDefaultAiModel([{ ...known, supportsStreaming: false }, { ...model, id: "other" }])).toBeNull();
    expect(pickDefaultAiModel([model, { ...known, id: "other" }])?.id).toBe("other");
});

it("keeps failures bound across evidence changes, not across identities or actual request parameters", () => {
    const tools = configurationId(provider, model, "tools");
    const flipped = { ...model, supportsTools: false, metadataJson: JSON.stringify({ price: 2, catalogSource: "preset" }) };
    expect(configurationId(provider, flipped, "tools")).toBe(tools);
    expect(configurationId(provider, flipped)).not.toBe(configurationId(provider, model));
    for (const change of [{ encryptedApiKey: "rotated" }, { baseUrl: "https://example.org/proxy/v1" }, { id: "q" }])
        expect(configurationId({ ...provider, ...change }, model, "tools")).not.toBe(tools);
    const changed = { ...model, metadataJson: JSON.stringify({ capabilities: { overrides: { imageProtocol: "gemini" } } }) };
    expect(configurationId(provider, changed, "tools")).toBe(tools);
    expect(configurationId(provider, changed, "imageEditing")).not.toBe(configurationId(provider, model, "imageEditing"));
    const stale = { modelPk: model.id, purpose: "tools" as const, checkedAt: 1, configurationId: "", reason: null };
    expect(migrateCheckId(provider, model, stale, null)).toBe("");
    // Empty configurationId (e.g. rotated key / changed endpoint) must never resurrect a failed check.
    expect(migrateCheckId(provider, model, { ...stale, reason: "未返回指定的工具调用" }, null)).toBe("");
    // Same-connection legacy failure with flipped boolean column still migrates cleanly.
    const flippedModel = { ...model, supportsTools: false };
    const legacyTrueTools = createHash("sha256").update(JSON.stringify([
        provider.id, provider.ownerUserId, provider.scope, provider.baseUrl, provider.encryptedApiKey,
        provider.protocol, provider.authMode, true, model.id, model.modelId, "tools", true,
    ])).digest("hex");
    expect(migrateCheckId(provider, flippedModel, {
        ...stale, configurationId: legacyTrueTools, reason: "未返回指定的工具调用",
    }, null)).toBe(tools);
});

it("invalidates reasoning verification when new efforts or default level change", () => {
    const meta = (levels: string[], defaultLevel?: string, source = "provider") => JSON.stringify({
        capabilities: { discovered: { reasoning: { status: "supported", levels, ...(defaultLevel && { defaultLevel }), source } } },
        fields: { reasoning: { value: { status: "supported", levels, ...(defaultLevel && { defaultLevel }), source }, source, version: "1", updatedAt: 1 } },
    });
    const base = { ...model, metadataJson: meta(["low"], "low", "provider") };
    const baseId = configurationId(provider, base, "reasoning");
    // Pure provenance change does not invalidate verification.
    expect(configurationId(provider, { ...model, metadataJson: meta(["low"], "low", "modelsDev") }, "reasoning")).toBe(baseId);
    // Expanding efforts or changing default level invalidates verification.
    expect(configurationId(provider, { ...model, metadataJson: meta(["low", "high"], "low", "provider") }, "reasoning")).not.toBe(baseId);
    expect(configurationId(provider, { ...model, metadataJson: meta(["low", "high"], "high", "provider") }, "reasoning")).not.toBe(
        configurationId(provider, { ...model, metadataJson: meta(["low", "high"], "low", "provider") }, "reasoning"),
    );
});

it("binds home search failures to converted evidence and expires them only on connection change", () => {
    const metadata = (source: string) => JSON.stringify({ fields: {
        nativeWebSearch: { source, value: true, version: "1", updatedAt: 12 },
    } });
    const before = { ...model, metadataJson: metadata("home") };
    const after = { ...model, metadataJson: metadata("legacy") };
    const purpose = "nativeWebSearch";
    const current = configurationId(provider, after, purpose);
    const check = { modelPk: model.id, purpose, checkedAt: 42, reason: null, configurationId: current } as const;
    expect(migrateCheckId(provider, before, check, after.metadataJson)).toBe(current);
    const rotated = { ...provider, encryptedApiKey: "replacement" };
    expect(migrateCheckId(rotated, before, check, after.metadataJson)).toBe("");
    const failure = { ...check, reason: "未返回搜索结果" };
    const configuration = migrateCheckId(provider, before, failure, after.metadataJson);
    expect(migrateCheckId(rotated, before, failure, after.metadataJson)).toBe("");
    const state = (connection: ProviderRow) => attachCapabilities({
        ...after, nativeWebSearchMode: "openai_responses", supportsReasoning: false, reasoningEfforts: [],
        defaultReasoningEffort: null, reasoningCapabilitySource: "unknown",
        fields: { chat: { source: "provider", value: true, version: "1", updatedAt: 12 } },
    }, connection, after, [{ ...failure, configurationId: configuration }]).capabilityStates?.nativeWebSearch;
    expect(state(provider)).toMatchObject({ status: "failed", checkedAt: 42, reason: failure.reason, effective: false, canProbe: true });
    expect(state(rotated)).toMatchObject({ status: "expired", checkedAt: 42 });
});

it("separates an explicit text attempt, a usable declaration and a real per-purpose pass", () => {
    const dto = { ...model, supportsReasoning: false, reasoningEfforts: [], defaultReasoningEffort: null,
        reasoningCapabilitySource: "unknown" as const };
    const tentative = attachCapabilities({ ...dto }, provider, model, []);
    expect(tentative.capabilityStates?.chat).toMatchObject({
        status: "unverified", availability: "tentative", effective: true, automatic: false,
    });
    expect(tentative.capabilityStates?.tools.effective).toBe(false);
    expect(pickDefaultAiModel([tentative])).toBeNull();
    const fields = { chat: { value: true, source: "preset", version: "1", updatedAt: 1 } };
    const declared = attachCapabilities({ ...dto, fields }, provider, model, []);
    expect(declared.capabilityStates?.chat).toMatchObject({ status: "unverified", automatic: true });
    const check = { modelPk: model.id, purpose: "chat" as const, checkedAt: 1, reason: null,
        configurationId: configurationId(provider, model, "chat") };
    const verified = attachCapabilities({ ...dto }, provider, model, [check]);
    expect(verified.capabilityStates?.chat).toMatchObject({ status: "passed", automatic: true });
    expect(verified.capabilityStates?.vision.status).toBe("unverified");
    const blocked = attachCapabilities({ ...dto, fields }, provider, model, [{ ...check, reason: "未返回内容" }]);
    expect(blocked.capabilityStates?.chat).toMatchObject({ status: "failed", automatic: false, effective: false });
    expect(pickDefaultAiModel([blocked])).toBeNull();
});
