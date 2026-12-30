import { expect, it } from "vitest";
import { jsonResponse } from "../../testing/helpers.ts";
import { AiProviderService } from "./provider-service.ts";
import { TEST_KEY, TEST_USER, withAiTestStore } from "./test-helpers.ts";

const user = TEST_USER.id;
const connection = { name: "Catalog", baseUrl: "https://example.com/v1", apiKey: "fake-test-only-key" };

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
        const refreshed = await providers.refreshProviderModels(user, provider.id);
        expect(refreshed.find(m => m.id === b.id)).toMatchObject({ enabled: false, isDefault: false });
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
