import { pickDefaultAiModel } from "@shared/ai/capability.ts";
import { expect, it } from "vitest";
import { DatabaseStore } from "../../db/database.ts";
import { jsonResponse } from "../../testing/helpers.ts";
import { AiProviderService } from "./provider-service.ts";
import { AiService } from "./service.ts";
import { TEST_KEY, TEST_USER, withAiTestStore } from "./test-helpers.ts";

const user = TEST_USER.id;
const connection = { name: "Catalog", baseUrl: "https://example.com/v1", apiKey: "fake-test-only-key" };

it("invalidates automatic routing when an earlier visible system star becomes personal", () =>
    withAiTestStore(async store => {
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now,
            fetchFn: async () => jsonResponse({ data: [{ id: "chat", supports_text: true }] }) });
        const first = await providers.createProvider(user, connection);
        await providers.updateProvider(user, first.id, { scope: "system" }, true);
        const [star] = await providers.listModels(user, first.id, true);
        await providers.updateModel(user, star.id, { visibleToUsers: true, isDefault: true }, true);
        const second = await providers.createProvider(user, { ...connection, name: "Second", baseUrl: "https://second.example/v1" });
        const target = await providers.resolveTargetModel(user);
        expect(target.provider.id).toBe(second.id);
        await providers.updateProvider(user, first.id, { scope: "user" }, true);
        expect((await providers.resolveTargetModel(user)).provider.id).toBe(first.id);
        expect(await store.read(db => target.routingCurrent(DatabaseStore.activeConnection(db)))).toBe(false);
    }));

it("keeps automatic routing valid across an unrelated alias edit but rejects a new star", () =>
    withAiTestStore(async store => {
        let now = Date.now();
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: () => now++,
            fetchFn: async () => jsonResponse({ data: ["a", "b"].map(id => ({ id, supports_text: true })) }) });
        await providers.createProvider(user, connection);
        const target = await providers.resolveTargetModel(user);
        const other = (await providers.listModels(user)).find(model => model.id !== target.model.id)!;
        await providers.updateModel(user, other.id, { alias: "Personal label" });
        expect(await store.read(db => target.routingCurrent(DatabaseStore.activeConnection(db)))).toBe(true);
        await providers.updateModel(user, other.id, { isDefault: true });
        expect(await store.read(db => target.routingCurrent(DatabaseStore.activeConnection(db)))).toBe(false);
    }));

it("V03 partial pages preserve an absent default until the catalog is complete", () =>
    withAiTestStore(async store => {
        const data = [{ id: "a", supports_text: true }, { id: "b", supports_text: true }];
        let hasNext = false;
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now,
            fetchFn: async () => jsonResponse({ data, pagination: { has_next: hasNext } }) });
        const provider = await providers.createProvider(user, connection);
        const b = (await providers.listModels(user)).find(m => m.modelId === "b")!;
        await providers.updateModel(user, b.id, { isDefault: true });
        data.pop();
        hasNext = true;
        await providers.refreshProviderModels(user, provider.id);
        expect((await providers.listModels(user)).find(m => m.id === b.id)).toMatchObject({ enabled: true, isDefault: true });
        expect((await providers.resolveTargetModel(user)).model.id).toBe(b.id);
        hasNext = false;
        await expect(providers.refreshProviderModels(user, provider.id)).rejects.toMatchObject({ statusCode: 409 });
        expect((await providers.resolveTargetModel(user)).model.id).toBe(b.id);
        const preview = await providers.previewExisting(user, provider.id, (await providers.listProviders(user))[0].updatedAt);
        expect(preview.models.find(m => m.id === "b")).toMatchObject({ missing: true, defaults: ["chat"] });
        await providers.applyExisting(user, provider.id, { previewId: preview.previewId, selected: ["b"] });
        const refreshed = await providers.listModels(user);
        expect(refreshed.find(m => m.id === b.id)).toMatchObject({ enabled: false, isDefault: false });
        expect(await providers.capabilities(user)).toMatchObject({ withdrawnDefault: true });
        await expect(providers.resolveTargetModel(user)).rejects.toThrow("下架");
        const a = (await providers.resolveTargetModel(user, provider.id, "a")).model;
        await providers.updateModel(user, a.id, { isDefault: true });
        expect((await providers.resolveTargetModel(user)).model.id).toBe(a.id);
        data.push({ id: "b", supports_text: true });
        const returned = await providers.previewExisting(user, provider.id, (await providers.listProviders(user))[0].updatedAt);
        await providers.applyExisting(user, provider.id, { previewId: returned.previewId, selected: ["b"] });
        expect((await providers.resolveTargetModel(user)).model.id).toBe(a.id);
        await providers.updateModel(user, a.id, { isDefault: false });
        expect((await providers.capabilities(user)).withdrawnDefault).toBeFalsy();
        expect((await providers.resolveTargetModel(user)).model.id).toBe(a.id);
    }));

it("rejects unreviewed catalog writes atomically and preserves manual fields across selected updates", () =>
    withAiTestStore(async store => {
        let data: Record<string, unknown>[] = [
            { id: "chat", supports_text: true, supports_vision: true, supports_tools: true },
            { id: "paint", supports_image_generation: true },
        ];
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now,
            fetchFn: async () => jsonResponse({ data }) });
        const provider = await providers.createProvider(user, connection);
        const rows = () => providers.listModels(user, provider.id);
        const [chat, paint] = await rows();
        await providers.updateModel(user, chat.id, { supportsVision: false, alias: "My model" });
        await providers.addManualModels(user, provider.id, { expectedUpdatedAt: provider.updatedAt, manualModels: [{ id: "offline", chat: true }] });
        const original = await rows();
        const originalProviders = await providers.listProviders(user);
        const refresh = () => providers.refreshProviderModels(user, provider.id);
        const preview = () => providers.previewExisting(user, provider.id, provider.updatedAt);
        const initial = data;
        data = [...initial, { id: "new", supports_image_generation: true }];
        await expect(refresh()).rejects.toThrow("/preview");
        data = [{ ...initial[0], supports_tools: false }, initial[1]];
        await expect(refresh()).rejects.toMatchObject({ statusCode: 409 });
        data = [data[0], { id: "new", supports_image_generation: true }];
        await expect(providers.updateProvider(user, provider.id, {
            name: "Changed", apiKey: "new-test-key", enabled: false,
        })).rejects.toMatchObject({ statusCode: 409 });
        expect(await providers.listProviders(user)).toEqual(originalProviders);
        const stale = await preview();
        expect(await rows()).toEqual(original);
        await providers.setPurposeDefault(user, "imageGeneration", paint.id);
        const apply = (previewId: string) => providers.applyExisting(user, provider.id, { previewId, selected: ["chat", "paint"] });
        await expect(apply(stale.previewId)).rejects.toMatchObject({ statusCode: 409 });
        expect(await rows()).toEqual(original);
        const review = await preview();
        expect(review.models.find(m => m.id === "paint")).toMatchObject({ missing: true, defaults: ["imageGeneration"] });
        await apply(review.previewId);
        const current = await rows();
        expect(current.find(m => m.id === chat.id)).toMatchObject({ supportsVision: false, supportsTools: false, alias: "My model",
            fields: { vision: { source: "manual", value: false } } });
        expect(current.find(m => m.modelId === "offline")).toMatchObject({ manual: true, enabled: true });
        expect(current.some(m => m.modelId === "new")).toBe(false);
        expect(await providers.defaultPurposeId(user, "imageGeneration")).toBe(paint.id);
        await expect(providers.resolvePurposeModel(user, "imageGeneration")).rejects.toMatchObject({ statusCode: 404 });
    }));

it("rejects stale connection reviews before discovery and manual writes", () =>
    withAiTestStore(async store => {
        let calls = 0;
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now,
            fetchFn: async () => { calls++; return jsonResponse({ data: [{ id: "chat" }] }); } });
        const provider = await providers.createProvider(user, connection);
        const shared = await providers.updateProvider(user, provider.id, { scope: "system" }, true);
        const before = calls;
        await expect(providers.previewExisting(user, provider.id, provider.updatedAt, true)).rejects.toMatchObject({ statusCode: 409 });
        const input = { expectedUpdatedAt: provider.updatedAt, manualModels: [{ id: "private", chat: true }] };
        await expect(providers.addManualModels(user, provider.id, input, true)).rejects.toMatchObject({ statusCode: 409 });
        await expect(providers.previewExisting(user, provider.id, shared.updatedAt)).rejects.toMatchObject({ statusCode: 403 });
        expect(calls).toBe(before);
        expect((await providers.listModels(user)).some(m => m.modelId === "private")).toBe(false);
    }));

it("keeps a hidden shared withdrawal out of personal routing and a chat withdrawal out of image selection", () =>
    withAiTestStore(async store => {
        let data = [{ id: "chat", supports_text: true }, { id: "paint", supports_image_generation: true }];
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now,
            fetchFn: async () => jsonResponse({ data }) });
        const shared = await providers.createProvider(user, { ...connection, scope: "system" }, true);
        const personal = await providers.createProvider(user, { ...connection, name: "Personal" });
        data = data.slice(1);
        for (const provider of [shared, personal]) {
            const preview = await providers.previewExisting(user, provider.id, provider.updatedAt, true);
            await providers.applyExisting(user, provider.id, { previewId: preview.previewId, selected: ["chat"] }, true);
            if (provider === shared) expect((await providers.resolveTargetModel(user)).provider.id).toBe(personal.id);
        }
        await expect(providers.resolveTargetModel(user)).rejects.toThrow("下架");
        expect((await providers.resolvePurposeModel(user, "imageGeneration")).model.modelId).toBe("paint");
    }));

it("does not redirect a withdrawn star to another provider, and rolls back mixed batches", () =>
    withAiTestStore(async store => {
        const data = [{ id: "a", supports_text: true }, { id: "b", supports_text: true }];
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async () => jsonResponse({ data }) });
        const p = await providers.createProvider(user, connection);
        const q = await providers.createProvider(user, { ...connection, name: "Other" });
        const [a, b] = await providers.listModels(user, p.id);
        const [other] = await providers.listModels(user, q.id);
        await providers.updateModel(user, a.id, { enabled: false });
        await providers.updateModel(user, b.id, { isDefault: true });
        data.pop();
        const preview = await providers.previewExisting(user, p.id, p.updatedAt);
        await providers.applyExisting(user, p.id, { previewId: preview.previewId, selected: ["b"] });
        const policy = await providers.capabilities(user);
        expect(policy.models.some(m => m.isDefault)).toBe(true);
        expect(pickDefaultAiModel(policy.models, policy.withdrawnDefault)).toBeNull();
        await expect(providers.resolveTargetModel(user)).rejects.toThrow("下架");
        await providers.setPurposeDefault(user, "chat", other.id);
        expect((await providers.resolveTargetModel(user)).model.id).toBe(other.id);
        const batch = { expectedUpdatedAt: p.updatedAt, ids: [a.id, b.id], enabled: true };
        await expect(providers.toggleModels(user, p.id, batch)).rejects.toThrow("目录");
        expect((await providers.listModels(user, p.id)).every(m => !m.enabled)).toBe(true);
        expect(await providers.toggleModels(user, p.id, { ...batch, ids: [a.id] })).toMatchObject([{ enabled: true, visibleToUsers: true }]);
    }));

it("requires explicit reselection after a starred model returns, even across refreshes and other providers' stars", () =>
    withAiTestStore(async store => {
        const data = ["a", "b"].map(id => ({ id, supports_text: true }));
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async () => jsonResponse({ data }) });
        const provider = await providers.createProvider(user, connection);
        await providers.createProvider(user, { ...connection, name: "Other" });
        const b = (await providers.listModels(user, provider.id)).find(row => row.modelId === "b")!;
        await providers.updateModel(user, b.id, { isDefault: true });
        const apply = async () => {
            const review = await providers.previewExisting(user, provider.id, provider.updatedAt);
            await providers.applyExisting(user, provider.id, { previewId: review.previewId, selected: ["b"] });
        };
        const service = new AiService({ store, encryptionKey: TEST_KEY });
        const recipient = await providers.resolveTargetModel(user);
        const request = { providerId: provider.id, modelId: b.modelId, message: "普通问答",
            configurationId: recipient.configurationId };
        const automatic = { ...request, automaticModel: true };
        expect((await service.chat.preview(user, automatic)).model).toBe(b.modelId);
        const removed = data.pop()!;
        await apply();
        data.push(removed);
        await apply();
        await providers.refreshProviderModels(user, provider.id);
        const policy = await providers.capabilities(user);
        expect(policy.models.some(row => row.id === b.id)).toBe(true);
        expect(policy.models.some(row => row.isDefault)).toBe(true);
        expect(pickDefaultAiModel(policy.models, policy.withdrawnDefault)).toBeNull();
        await expect(providers.resolveTargetModel(user)).rejects.toMatchObject({ statusCode: 404 });
        await expect(service.tasks.submit(user, { kind: "chat", requestKey: "stale-star",
            confirmUnknownCost: true, payload: automatic })).rejects.toThrow("下架");
        expect((await service.chat.preview(user, request)).model).toBe(b.modelId);
        await providers.updateModel(user, b.id, { isDefault: true });
        expect((await providers.capabilities(user)).withdrawnDefault).toBeFalsy();
        expect((await providers.resolveTargetModel(user, provider.id)).model.id).toBe(b.id);
    }));

it.each([true, false])("binds image replacements to settings before discovery and at commit (existing=%s)", existing =>
    withAiTestStore(async store => {
        const data = ["X", "Y"].map(id => ({ id, supports_image_generation: true }));
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async () => jsonResponse({ data }) });
        const provider = await providers.createProvider(user, connection);
        const [x, y] = await providers.listModels(user);
        await providers.setPurposeDefault(user, "imageGeneration", x.id);
        const stale = (await providers.capabilities(user)).imageDefaults;
        await providers.setPurposeDefault(user, "imageGeneration", y.id);
        data.push({ id: "Z", supports_image_generation: true });
        const review = existing ? await providers.previewExisting(user, provider.id, provider.updatedAt)
            : await providers.previewProvider(user, connection);
        const before = await providers.listModels(user);
        const submit = (expectedImageDefaults?: string) => {
            const input = { previewId: review.previewId, generationDefault: "Z", replaceDefaults: true, expectedImageDefaults };
            return existing ? providers.applyExisting(user, provider.id, { ...input, selected: ["Z"] })
                : providers.createProvider(user, { ...connection, ...input });
        };
        await expect(submit()).rejects.toMatchObject({ statusCode: 409 });
        await expect(submit(stale)).rejects.toMatchObject({ statusCode: 409 });
        expect(await providers.defaultPurposeId(user, "imageGeneration")).toBe(y.id);
        await providers.setPurposeDefault(user, "imageGeneration", x.id);
        await expect(submit(review.imageDefaults)).rejects.toMatchObject({ statusCode: 409 });
        expect(await providers.listModels(user)).toEqual(before);
        expect(await providers.listProviders(user)).toHaveLength(1);
        expect(await providers.defaultPurposeId(user, "imageGeneration")).toBe(x.id);
        await providers.setPurposeDefault(user, "imageGeneration", y.id);
        await submit(review.imageDefaults);
        expect((await providers.resolvePurposeModel(user, "imageGeneration")).model.modelId).toBe("Z");
    }));
it("binds manual replacements to the reviewed image choices without exposing hidden IDs", () =>
    withAiTestStore(async store => {
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async () => { throw Error("manual setup must not call discovery"); } });
        const manualModels = ["X", "Y"].map(id => ({ id, imageGeneration: true }));
        await providers.createProvider(user, { ...connection, requestKey: "initial", manualModels, generationDefault: "X" });
        const [x, y] = await providers.listModels(user);
        await providers.updateModel(user, x.id, { enabled: false });
        const policy = await providers.capabilities(user);
        expect(policy.defaults.imageGeneration).toBe("");
        expect(policy.imageDefaults).not.toContain(x.id);
        const request = { ...connection, requestKey: "replace", manualModels, generationDefault: "X", replaceDefaults: true };
        await expect(providers.createProvider(user, request)).rejects.toMatchObject({ statusCode: 409 });
        await providers.setPurposeDefault(user, "imageGeneration", y.id);
        await expect(providers.createProvider(user, { ...request, expectedImageDefaults: policy.imageDefaults })).rejects.toMatchObject({ statusCode: 409 });
        expect(await providers.defaultPurposeId(user, "imageGeneration")).toBe(y.id);
        expect(await providers.listProviders(user)).toHaveLength(1);
        await providers.createProvider(user, { ...request, expectedImageDefaults: (await providers.capabilities(user)).imageDefaults });
        expect(await providers.defaultPurposeId(user, "imageGeneration")).not.toBe(y.id);
    }));

it.each([true, false])("V05 skips transcription for automatic chat with preview=%s", preview =>
    withAiTestStore(async store => {
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now,
            fetchFn: async () => jsonResponse({ data: [
                { id: "whisper-1", input_modalities: ["audio"], output_modalities: ["text"] },
                { id: "dialog", endpoints: ["/chat/completions"], output_modalities: ["text"] },
            ] }) });
        const review = preview ? await providers.previewProvider(user, connection) : undefined;
        if (review) expect(review.models.map((m: { id: string; chat: boolean }) => [m.id, m.chat])).toEqual([["whisper-1", false], ["dialog", true]]);
        await providers.createProvider(user, { ...connection, previewId: review?.previewId });
        const rows = await providers.listModels(user);
        expect(rows.find(m => m.modelId === "whisper-1")).toMatchObject({ supportsText: false, isDefault: false });
        expect(rows.find(m => m.modelId === "dialog")).toMatchObject({ supportsText: true, isDefault: true });
        expect((await providers.resolveTargetModel(user)).model.modelId).toBe("dialog");
    }));
