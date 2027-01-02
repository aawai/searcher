import { useLayoutEffect } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { api } from "../../lib/api.ts";
import { withMounted } from "../../testing/react.ts";
import { type LogoSession, useLogoSession } from "./useLogoSession.ts";

function model(id: string, generation: boolean, editing: boolean) {
    return {
        id, modelId: id, displayName: id, providerId: "p", enabled: true, visibleToUsers: true,
        imageProtocol: "gemini", configurationId: "version-" + id,
        capabilityStates: { imageGeneration: { effective: generation }, imageEditing: { effective: editing } },
    };
}

test("logo picker isolates generation from reference editing and reviews a legacy protocol mismatch", () =>
    withMounted(async ({ render, actFlush, host, document, mustQuery }) => {
        const { EscapeLayerProvider } = await import("../ui/escape-layer-stack.tsx");
        const { LogoCandidatePicker } = await import("./LogoCandidatePicker.tsx");
        const { createAgent } = await import("@ui-sdk/react/agent");
        const agent = createAgent();
        const onError = vi.fn();
        const submitted: Record<string, unknown>[] = [];
        let referenceTemplate = "原模板 {{siteName}}";
        const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
            const ok = (data: unknown) => Response.json({ status: true, data });
            switch (String(url)) {
                case "/api/ai/model-defaults": return ok({
                    models: [model("chat", false, false), model("draw", true, false), model("edit", false, true)],
                    defaults: { imageEditing: "missing", imageGeneration: "draw" },
                });
                case "/api/ai/providers": return ok([{ id: "p", enabled: true, name: "Illustrations", baseUrl: "https://example.org" }]);
                case "/api/preferences": return ok({ aiGenerationDefaults: { iconGeneration: { defaultProtocol: "openai", referenceTemplate } } });
                case "/api/ai/logo-candidates":
                    submitted.push(JSON.parse(String(options?.body)));
                    if (submitted.length === 1) throw new TypeError("response lost");
                    if (submitted.length === 3) return Response.json({ status: false, message: "模板已变化" }, { status: 409 });
                    return ok({ images: [{ dataUrl: "data:image/webp;base64,YQ==", style: "minimal" }] });
                default: throw new Error(String(url));
            }
        });
        let session: LogoSession;
        function Editor() {
            const value = useLogoSession({
                sessionKey: "draft", enabled: true, iconEpoch: 0, request: api, siteName: "Site",
                currentIconAssetId: "asset", currentIconPreviewUrl: "/asset", currentIconSource: "upload",
                onSelect: vi.fn(), onClose: vi.fn(), onError,
            });
            useLayoutEffect(() => { session = value; });
            return <LogoCandidatePicker session={value} />;
        }
        try {
            await render(<MemoryRouter><EscapeLayerProvider><Editor /></EscapeLayerProvider></MemoryRouter>);
            expect(session!.models.map((item) => item.id)).toEqual(["edit"]);
            expect(session!.selectedId).toBe("");
            expect(host.textContent).toContain("原模型已不可用");
            expect(agent.snapshot().map((c) => c.label)).toEqual(expect.arrayContaining(["参考当前图标", "模型"]));
            const reference = mustQuery("#ai-use-reference-icon");
            await actFlush(() => reference.click());
            expect(session!.models.map((item) => item.id)).toEqual(["draw"]);
            expect(session!.selectedId).toBe("draw");
            expect(host.textContent).toContain("与旧图标偏好不同");
            await actFlush(() => reference.click());
            expect(session!.selectedId).toBe("");
            await actFlush(() => { session.setSelectedId("edit"); session.setCount(2); });
            await actFlush(() => session.promptGenerateConfirm());
            expect(document.body.textContent).toContain("使用模型协议并继续");
            expect(submitted).toEqual([]);
            const dismissed = session!.confirmSnapshot!;
            await actFlush(() => {
                session.setConfirmOpen(false);
                void session.executeGenerate(dismissed);
            });
            expect(submitted).toEqual([]);
            await actFlush(() => session.promptGenerateConfirm());
            const snapshot = session!.confirmSnapshot!;
            const prompts = Array.from(document.querySelectorAll("pre"), (node) => node.textContent);
            expect(prompts).toEqual([expect.stringContaining("Candidate 1 of 2"), expect.stringContaining("Candidate 2 of 2")]);
            await actFlush(() => mustQuery('[data-agent-confirm]').click());
            expect(onError).toHaveBeenCalledWith("网络异常，请重试");
            await actFlush(() => session.executeGenerate(snapshot));
            expect(submitted).toEqual([expect.objectContaining({
                requestKey: snapshot.requestKey, configurationId: "version-edit", modelId: "edit",
                referenceIconAssetId: "asset", imageProtocol: "gemini", reviewedProtocol: true,
                reviewedPrompts: prompts,
            })]);
            expect(snapshot.requestKey).toBeTruthy();
            expect(submitted[0]).not.toHaveProperty("confirmUnknownCost");
            await actFlush(() => session.promptGenerateConfirm());
            const reconnect = session!.confirmSnapshot!;
            expect(reconnect.requestKey).toBe(snapshot.requestKey);
            await actFlush(() => session.executeGenerate(reconnect));
            expect(submitted).toEqual([submitted[0], submitted[0]]);
            expect(session!.candidates[0].style).toBe("minimal");
            await actFlush(() => session.promptGenerateConfirm());
            expect(session!.confirmSnapshot!.requestKey).not.toBe(snapshot.requestKey);
            referenceTemplate = "新模板 {{siteName}}";
            await actFlush(() => session.executeGenerate(session.confirmSnapshot!));
            expect(onError).toHaveBeenCalledWith("模板已变化");
            expect(submitted[2].reviewedPrompts).toEqual(prompts);
            expect(session!.confirmOpen).toBe(false);
            await actFlush(() => session.promptGenerateConfirm());
            expect(document.body.textContent).toContain("新模板 Site");
            expect(submitted).toHaveLength(3);
        } finally {
            fetcher.mockRestore();
        }
    }));

test("图标模型加载可重试，设置刷新保留草稿并撤销旧确认", () =>
    withMounted(async ({ render, actFlush, host, document }) => {
        const { EscapeLayerProvider } = await import("../ui/escape-layer-stack.tsx");
        const { LogoCandidatePicker } = await import("./LogoCandidatePicker.tsx");
        const { notifyAiModelsChanged } = await import("../../features/omnibox/useAiModels.ts");
        const { createDeferred } = await import("../../lib/deferred.ts");
        const delayed = createDeferred<Response>();
        const ok = (data: unknown) => Response.json({ status: true, data });
        const policy = (id: string) => ok({ models: [model(id, true, false)], defaults: { imageGeneration: id } });
        let reads = 0;
        const writes = vi.fn();
        const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
            switch (String(url)) {
                case "/api/ai/model-defaults":
                    if (++reads <= 2) throw new Error("离线");
                    if (reads === 4) return delayed.promise;
                    return policy(reads === 3 ? "first" : "new");
                case "/api/ai/providers": return ok([{ id: "p", enabled: true, name: "Provider" }]);
                case "/api/preferences": return ok({});
                default: writes(url); throw new Error(String(url));
            }
        });
        let session: LogoSession;
        function Editor({ enabled }: { enabled: boolean }) {
            const value = useLogoSession({
                sessionKey: "draft", enabled, iconEpoch: 0, request: api, siteName: "Site",
                onSelect: vi.fn(), onClose: vi.fn(), onError: vi.fn(),
            });
            useLayoutEffect(() => { session = value; });
            return enabled ? <LogoCandidatePicker session={value} /> : null;
        }
        const show = (enabled: boolean) => render(<MemoryRouter><EscapeLayerProvider><Editor enabled={enabled} /></EscapeLayerProvider></MemoryRouter>);
        try {
            await show(true);
            expect(host.textContent).toContain("图标模型加载失败");
            await show(false);
            await show(true);
            await actFlush(() => Array.from(document.querySelectorAll("button"))
                .find((button) => button.textContent === "重试加载模型")!.click());
            expect(session!.selectedId).toBe("first");
            await actFlush(() => { session.setDescription("山峰"); session.setCount(3); });
            await actFlush(() => session.promptGenerateConfirm());
            const snapshot = session!.confirmSnapshot!;
            expect(snapshot.modelId).toBe("first");
            await actFlush(() => { notifyAiModelsChanged(); void session.executeGenerate(snapshot); });
            expect(session!.confirmOpen).toBe(false);
            expect(host.textContent).toContain("加载模型");
            await actFlush(() => session.promptGenerateConfirm());
            expect(session!.confirmSnapshot).toBeNull();
            await actFlush(notifyAiModelsChanged);
            await actFlush(() => delayed.resolve(policy("obsolete")));
            await actFlush(() => session.promptGenerateConfirm());
            expect(session!.confirmSnapshot).toMatchObject({ modelId: "new", description: "山峰", count: 3 });
            expect(writes).not.toHaveBeenCalled();
        } finally {
            fetcher.mockRestore();
        }
    }));

test("useLogoSession filters out shared providers awaiting usage approval", () =>
    withMounted(async ({ render }) => {
        let session!: LogoSession;
        const ok = (data: unknown) => Response.json({ status: true, data });
        const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
            switch (String(url)) {
                case "/api/ai/model-defaults": return ok({
                    models: [
                        { ...model("pending-img", true, true), providerId: "p-pending" },
                        { ...model("ok-img", true, true), providerId: "p-ok" },
                    ],
                    defaults: { imageGeneration: "pending-img" },
                });
                case "/api/ai/providers": return ok([
                    { id: "p-pending", enabled: true, scope: "system", sharedUsagePending: true, name: "Pending" },
                    { id: "p-ok", enabled: true, scope: "user", name: "Mine" },
                ]);
                case "/api/preferences": return ok({});
                default: throw new Error(String(url));
            }
        });
        function Probe() {
            const value = useLogoSession({
                sessionKey: "filter-pending", enabled: true, iconEpoch: 0, request: api, siteName: "Site",
                onSelect: vi.fn(), onClose: vi.fn(), onError: vi.fn(),
            });
            useLayoutEffect(() => { session = value; });
            return null;
        }
        try {
            await render(<Probe />);
            expect(session.models.map((item) => item.id)).toEqual(["ok-img"]);
        } finally {
            fetcher.mockRestore();
        }
    }));
