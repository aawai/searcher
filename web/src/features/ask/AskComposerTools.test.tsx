import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { AskComposerTools } from "./AskComposerTools.tsx";
import type { AskSession } from "./useAskSession.ts";

function Harness({ overrides, onReturn }: { overrides: Partial<AskSession>; onReturn?: () => void }) {
    const session = {
        image: undefined,
        clearImage: vi.fn(),
        manageModels: undefined,
        setImageSurface: vi.fn(),
        imageDraft: { current: false },
        conversation: null,
        historyEnabled: true,
        spaceId: null,
        open: vi.fn(),
        imageSubmitted: vi.fn(),
        view: { side: null, loading: false },
        tasks: { tasks: [], verify: vi.fn(), revokedImageIds: new Set(), recoveringImageIds: new Set() },
        editor: {
            checking: false,
            missingBackground: false,
            referenceError: "",
            selection: {},
            update: vi.fn(),
            dismissBackground: vi.fn(),
            draft: {
                canUndoClear: false,
                failed: false,
                invalid: false,
                missing: false,
                versions: [],
                alternatives: [],
                current: undefined,
            },
        },
        choice: {
            saving: false,
            error: undefined,
            conflicts: undefined,
            retry: vi.fn(),
            discard: vi.fn(),
        },
        guard: null,
        guardIsCapabilityGap: false,
        capabilityGap: null,
        clearReasoning: undefined,
        space: undefined,
        spaces: { loading: false },
        makeIndependent: vi.fn(),
        ...overrides,
    } as unknown as AskSession;
    return <AskComposerTools session={session} onReturn={onReturn ?? (() => {})} />;
}

test("能力缺口与通用 guard 合并为单一横幅，并支持就地恢复动作", () =>
    withMounted(async ({ render, actFlush, mustQuery, query, host }) => {
        const clearReasoning = vi.fn();
        const disableIncompatibleTools = vi.fn();
        const excludeHistoricalImages = vi.fn();
        const openModelSettings = vi.fn();
        const switchToSuggested = vi.fn();
        await render(
            <Harness
                overrides={{
                    guard: "当前模型不支持本次请求，请更换模型或调整附件、工具和推理设置。",
                    guardIsCapabilityGap: true,
                    clearReasoning,
                    capabilityGap: {
                        reason: "当前模型不支持联网搜索、推理、历史图片",
                        suggestedModel: { displayName: "gpt-6.3-astra" } as never,
                        switchToSuggested,
                        disableIncompatibleTools,
                        disableToolsLabel: "关闭联网搜索",
                        excludeHistoricalImages,
                        openModelSettings,
                    },
                }}
            />,
        );

        const banner = mustQuery('[data-ask-notice="capability-gap"]');
        expect(banner.textContent).toContain("当前模型不支持联网搜索、推理、历史图片");
        expect(host.textContent).not.toContain("当前模型不支持本次请求");
        expect(query(".ask-scope-status")).toBeNull();

        await actFlush(() => mustQuery<HTMLButtonElement>('[data-ask-action="clear-reasoning"]').click());
        await actFlush(() => mustQuery<HTMLButtonElement>('[data-ask-action="disable-incompatible-tools"]').click());
        await actFlush(() => mustQuery<HTMLButtonElement>('[data-ask-action="exclude-historical-images"]').click());
        await actFlush(() => mustQuery<HTMLButtonElement>('[data-ask-action="open-model-settings"]').click());
        await actFlush(() => mustQuery<HTMLButtonElement>('[data-ask-action="switch-capable-model"]').click());

        expect(clearReasoning).toHaveBeenCalledOnce();
        expect(disableIncompatibleTools).toHaveBeenCalledOnce();
        expect(excludeHistoricalImages).toHaveBeenCalledOnce();
        expect(openModelSettings).toHaveBeenCalledOnce();
        expect(switchToSuggested).toHaveBeenCalledOnce();
    }));

test("非能力缺口 guard 仍独立显示并保留清除推理档位按钮", () =>
    withMounted(async ({ render, actFlush, mustQuery }) => {
        const clearReasoning = vi.fn();
        await render(
            <Harness
                overrides={{
                    guard: "默认模型的原生联网不可用，请重新选择模型或关闭联网搜索。",
                    guardIsCapabilityGap: false,
                    clearReasoning,
                }}
            />,
        );
        const status = mustQuery(".ask-scope-status");
        expect(status.textContent).toContain("默认模型的原生联网不可用");
        await actFlush(() => status.querySelector("button")?.click());
        expect(clearReasoning).toHaveBeenCalledOnce();
    }));
