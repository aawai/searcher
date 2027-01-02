import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { AskComposerTools, SessionNavigation, SessionToolActions } from "./AskComposerTools.tsx";
import { useImageWorkspace } from "./useImageWorkspace.ts";
import type { AskSession } from "./useAskSession.ts";

function Harness({ overrides, onReturn }: { overrides: Partial<AskSession>; onReturn?: () => void }) {
    const studio = useImageWorkspace("test");
    const session = {
        messages: [],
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
        view: { side: null },
        tasks: { tasks: [], verify: vi.fn(), revokedImageIds: new Set(), recoveringImageIds: new Set() },
        studio,
        feedback: {
            messages: {},
            channel: { report: vi.fn(), send: vi.fn(), action: vi.fn(), history: vi.fn(), read: vi.fn(), newDraft: vi.fn() },
        },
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
    return <AskComposerTools session={session} onReview={vi.fn()} onReturn={onReturn ?? (() => {})} />;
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

test.each([true, false])("工具菜单仅在无创作草稿时带入对话文字（草稿：%s）", dirty =>
    withMounted(async ctx => {
        const openImage = vi.fn();
        const session = { openImage, studio: { dirty }, view: {},
            editor: { draft: { versions: [] } } } as unknown as AskSession;
        await ctx.render(<SessionToolActions session={session} text="聊天文字" select={vi.fn()} />);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-create"]').click());
        expect(openImage).toHaveBeenCalledExactlyOnceWith("generate", dirty ? undefined : "聊天文字");
    }));

test("定位窗口外候选时可在进入预览前取消选择", () =>
    withMounted(async ctx => {
        const back = vi.fn();
        const session = { messages: [], view: { locatingLeaf: true, notice: "无法续写", reading: {}, back } } as unknown as AskSession;
        await ctx.render(<SessionNavigation session={session} />);
        expect(ctx.mustQuery('[role="status"]').textContent).toBe("无法续写");
        expect(ctx.query('[aria-label="关闭对话提示"]')).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="cancel-leaf"]').click());
        expect(back).toHaveBeenCalledOnce();
    }));

test("capabilityGap 与其他 guard 并存时不重复渲染清除推理档位按钮，且 saving 时禁用切换模型按钮", () =>
    withMounted(async ({ render, document, mustQuery }) => {
        await render(
            <Harness
                overrides={{
                    guard: "请重选或移除未恢复的附件。",
                    guardIsCapabilityGap: false,
                    clearReasoning: vi.fn(),
                    choice: {
                        saving: true,
                        error: undefined,
                        conflicts: undefined,
                        retry: vi.fn(),
                        discard: vi.fn(),
                    } as never,
                    capabilityGap: {
                        reason: "当前模型不支持推理",
                        suggestedModel: { displayName: "astra" } as never,
                        switchToSuggested: vi.fn(),
                        disableIncompatibleTools: undefined,
                        disableToolsLabel: undefined,
                        excludeHistoricalImages: undefined,
                        openModelSettings: undefined,
                    },
                }}
            />,
        );
        const clearButtons = Array.from(document.querySelectorAll("button")).filter(
            (btn) => btn.textContent?.trim() === "清除推理档位",
        );
        expect(clearButtons).toHaveLength(1);
        expect(mustQuery<HTMLButtonElement>('[data-ask-action="switch-capable-model"]').disabled).toBe(true);
    }));
