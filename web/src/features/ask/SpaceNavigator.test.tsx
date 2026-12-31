import { expect, test, vi } from "vitest";
import { useState } from "react";
import { MemoryPanel } from "./MemoryPanel.tsx";
import {
    flushMicrotasks,
    okEnvelopeResponse,
    requestPath,
    withMockFetch,
} from "../../testing/helpers.ts";
import { withMounted, type MountedDomContext } from "../../testing/react.ts";
import { setInputValue } from "./test-helpers.ts";
import type { AiChange } from "@shared/ai/spaces.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { subscribeAiEvents } from "./useAiEvents.ts";

async function click(ctx: MountedDomContext, selector: string) {
    const target = ctx.document.querySelector<HTMLButtonElement>(selector)!;
    await ctx.actFlush(async () => {
        target.click();
        await flushMicrotasks(8);
    });
}

test.each([["行程", "行程"], ["École", "école"]])("memory replacement %s is shown side by side, only writes after review and binds origin revision", (existing, topic) => {
    const writes: unknown[] = [];
    const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body === "string") {
            writes.push(JSON.parse(init.body));
            return okEnvelopeResponse({ id: "new" });
        }
        return okEnvelopeResponse([
            {
                id: "old",
                scope: "space",
                spaceId: "s",
                topic: existing,
                content: "周三出发",
                revision: 7,
                enabled: true,
                status: "active",
                confirmedAt: 123,
            },
        ]);
    };
    return withMockFetch(fetcher as typeof fetch, () =>
        withMounted(async (ctx) => {
            const { MemoryPanel } = await import("./MemoryPanel.tsx");
            await ctx.render(
                <MemoryPanel spaceId="s" epoch={1} initialContent="周二出发" />,
            );
            await ctx.actFlush(async () => {
                await flushMicrotasks(10);
                setInputValue(
                    ctx.document.querySelector<HTMLInputElement>(
                        'input[maxlength="120"]',
                    )!,
                    topic,
                    ctx.env.win,
                );
            });
            expect(
                ctx.document.querySelector<HTMLButtonElement>(
                    'button[type="submit"]',
                )!.disabled,
            ).toBe(false);
            await click(ctx, 'button[type="submit"]');
            const form = ctx.document.querySelector("form")!;
            expect(form.textContent).toContain("周三出发");
            expect(form.textContent).toContain("周二出发");
            expect(writes).toEqual([]);
            await click(ctx, '[data-ask-action="confirm-memory"]');
            expect(writes).toMatchObject([
                {
                    topic,
                    content: "周二出发",
                    replace: { id: "old", revision: 7 },
                },
            ]);
        }),
    );
});

test("仅本次背景与三种持久范围分开，无冲突按最终范围单步保存", async () => {
    const writes: unknown[] = [];
    await withMockFetch(async (input, init) => {
        if (typeof init?.body === "string")
            writes.push({ path: requestPath(input), ...JSON.parse(init.body) });
        return okEnvelopeResponse([]);
    }, () => withMounted(async (ctx) => {
        function Harness() {
            const [background, update] = useState("");
            return <MemoryPanel spaceId="s" conversationId="c" epoch={1}
                background={background} onBackgroundChange={update} />;
        }
        await ctx.render(<Harness />);
        const choose = (name: string) => ctx.actFlush(() =>
            [...ctx.host.querySelectorAll("button")].find((b) => b.textContent === name)!.click(),
        );
        const content = () => ctx.mustQuery<HTMLTextAreaElement>("textarea");
        await ctx.actFlush(() => setInputValue(content(), "一次性资料", ctx.env.win));
        expect(ctx.host.querySelector("form")).toBeNull();
        await choose("本对话");
        expect(content().value).toBe("");
        await ctx.actFlush(() => {
            setInputValue(content(), "周五出发", ctx.env.win);
            setInputValue(ctx.mustQuery<HTMLInputElement>("input"), "日期", ctx.env.win);
        });
        await choose("所有对话");
        expect(ctx.host.querySelector('[data-ask-action="confirm-memory"]')).toBeNull();
        await choose("本空间");
        expect(writes).toEqual([]);
        expect(ctx.host.querySelector("form details")?.hasAttribute("open")).toBe(false);
        await choose("记住这条");
        expect(writes).toEqual([{
            path: "/api/ai/spaces/s/memories", scope: "space", conversationId: null,
            topic: "日期", content: "周五出发", expiresAt: null,
        }]);
        expect(content().value).toBe("一次性资料");
    }));
});
test.each([false, true])("隐藏记忆预检未命中自动保存，修订过期则停止（过期：%s）", async (stale) => {
    const requests: unknown[] = [];
    await withMockFetch(async (_input, init) => {
        if (typeof init?.body === "string") {
            const body = JSON.parse(init.body);
            requests.push(body);
            return okEnvelopeResponse({ conflict: stale ? { id: "old", revision: 8 } : null });
        }
        return okEnvelopeResponse([{
            id: "old", scope: "space", enabled: true, status: "unavailable", revision: 7,
        }]);
    }, () => withMounted(async (ctx) => {
        await ctx.render(<MemoryPanel spaceId="s" epoch={1} initialContent="新决定" />);
        await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLInputElement>("form input"), "预算", ctx.env.win));
        await click(ctx, 'button[type="submit"]');
        const target = { topic: "预算", scope: "space", conversationId: null };
        expect(requests).toEqual([
            { ...target, preview: true },
            ...(stale ? [] : [{ ...target, content: "新决定", expiresAt: null }]),
        ]);
        expect(ctx.host.querySelector('[data-ask-action="confirm-memory"]')).toBeNull();
        if (stale) expect(ctx.host.textContent).toContain("记忆已更新");
    }));
});
test("失效记忆仅按主题核对，确认后绑定原修订号并锁定提交中的表单", () => {
    const pending = Promise.withResolvers<Response>();
    const writes: unknown[] = [];
    return withMockFetch(async (_input, init) => {
        if (typeof init?.body === "string") {
            const body = JSON.parse(init.body);
            if (body.preview) {
                expect(body).not.toHaveProperty("content");
                return okEnvelopeResponse({ conflict: { id: "old", revision: 7 } });
            }
            writes.push(body);
            return pending.promise;
        }
        return okEnvelopeResponse([{
            id: "old", scope: "space", enabled: true, status: "unavailable",
            topic: "来源失效", content: "", revision: 7, confirmedAt: 123,
        }]);
    }, () => withMounted(async (ctx) => {
        const { MemoryPanel } = await import("./MemoryPanel.tsx");
        await ctx.render(<MemoryPanel spaceId="s" epoch={1} initialContent="新决定" />);
        const form = ctx.document.querySelector("form")!;
        const input = form.querySelector("input")!;
        await ctx.actFlush(() => setInputValue(input, "预算", ctx.env.win));
        await click(ctx, 'button[type="submit"]');
        expect(form.textContent).toContain("同主题旧记忆的来源已失效");
        expect(writes).toEqual([]);
        await click(ctx, '[data-ask-action="confirm-memory"]');
        expect(writes).toMatchObject([{ topic: "预算", replace: { id: "old", revision: 7 } }]);
        expect(input.disabled).toBe(true);
        expect(form.querySelector("textarea")?.disabled).toBe(true);
        await ctx.actFlush(() => pending.resolve(okEnvelopeResponse({ id: "new" })));
        expect(input.value).toBe("");
    }));
});

test("空间设置等待保存时禁止继续修改，完成后恢复编辑", () => {
    const pending = Promise.withResolvers<Response>();
    const space = {
        id: "s", name: "旅行", instruction: "说明", revision: 1, createdAt: 1, updatedAt: 1,
        historySearch: false, toolPreference: "ask" as const, conversationCount: 0, memoryCount: 0, sourceCount: 0,
    };
    return withMockFetch(async (input, init) => {
        if (init?.method === "PATCH") return pending.promise;
        if (requestPath(input).includes("/model-defaults"))
            return okEnvelopeResponse({ defaults: {}, models: [] });
        return okEnvelopeResponse([]);
    },
        () => withMounted(async (ctx) => {
            const { SpaceHome } = await import("./SpaceHome.tsx");
            await ctx.render(<SpaceHome spaceId="s" state={{ userId: "u", spaces: [space], epoch: 1, loading: false, error: undefined, refresh: vi.fn() }}
                onOpenConversation={vi.fn()} onNewConversation={vi.fn()} onClose={vi.fn()} />);
            const details = [...ctx.host.querySelectorAll("details")].find((d) => d.textContent?.includes("空间设置"))!;
            await ctx.actFlush(() => {
                details.open = true;
                details.dispatchEvent(new Event("toggle"));
            });
            const field = details.querySelector("textarea")!;
            await ctx.actFlush(() => details.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
            expect(field.disabled).toBe(true);
            expect(details.querySelector("input")?.disabled).toBe(true);
            await ctx.actFlush(() => pending.resolve(okEnvelopeResponse({ ...space, revision: 2 })));
            expect(field.disabled).toBe(false);
        }));
});

test("account notifications drop old events, reset on gaps and reconnect, disconnect on dispose", () =>
    withMounted(async (ctx) => {
        class Source {
            onmessage?: (event: { data: string }) => void;
            close = vi.fn();
        }
        const source = new Source();
        const focus = vi.spyOn(ctx.document, "hasFocus").mockReturnValue(true);
        vi.stubGlobal(
            "EventSource",
            class {
                constructor() {
                    return source;
                }
            },
        );
        try {
            const changes: AiChange[] = [];
            const close = subscribeAiEvents((change) => changes.push(change));
            const emit = (sequence: number, kind = "memory") =>
                source.onmessage?.({
                    data: JSON.stringify({ sequence, kind, id: "x" }),
                });
            emit(10, "reset");
            emit(11);
            emit(11);
            emit(8);
            emit(14);
            emit(0, "reset");
            emit(1);
            ctx.env.win.dispatchEvent(new ctx.env.win.Event("blur"));
            expect(source.close).toHaveBeenCalledTimes(1);
            emit(2);
            ctx.env.win.dispatchEvent(new ctx.env.win.Event("focus"));
            emit(3, "reset");
            close();
            emit(2);
            ctx.env.win.dispatchEvent(new ctx.env.win.Event("focus"));
            expect(changes.map((item) => item.kind)).toEqual([
                "reset",
                "memory",
                "reset",
                "reset",
                "memory",
                "reset",
            ]);
            expect(source.close).toHaveBeenCalledTimes(2);
        } finally {
            focus.mockRestore();
            vi.unstubAllGlobals();
        }
    }));

test("分支事件更新计数但不卸载空间，空间变更则立即失效", () => {
    const next = Promise.withResolvers<Response>();
    const policy = Promise.withResolvers<Response>();
    const space = { id: "s", name: "North", conversationCount: 1 };
    const fetcher = vi.fn<() => Promise<Response>>()
        .mockResolvedValueOnce(okEnvelopeResponse([space]))
        .mockReturnValueOnce(next.promise).mockReturnValueOnce(policy.promise);
    return withMockFetch(fetcher as unknown as typeof fetch, () => withMounted(async (ctx) => {
        const { useSpaces } = await import("./SpaceNavigator.tsx");
        const focus = vi.spyOn(ctx.document, "hasFocus").mockReturnValue(true);
        class Source {
            onmessage?: (event: { data: string }) => void;
            close = vi.fn();
        }
        const source = new Source();
        vi.stubGlobal("EventSource", class { constructor() { return source; } });
        let state!: ReturnType<typeof useSpaces>;
        function Harness() {
            state = useSpaces("one");
            return null;
        }
        try {
            await ctx.render(<Harness />);
            await ctx.actFlush(() => flushMicrotasks(10));
            expect(state.spaces).toEqual([space]);
            const emit = (kind: string, sequence: number) => ctx.actFlush(() =>
                source.onmessage?.({ data: JSON.stringify({ sequence, kind, id: "s" }) }));
            await emit("conversation", 0);
            expect(state.loading).toBe(false);
            expect(state.spaces).toEqual([space]);
            await ctx.actFlush(async () => {
                next.resolve(okEnvelopeResponse([{ ...space, conversationCount: 2 }]));
                await flushMicrotasks(10);
            });
            expect(state.spaces[0].conversationCount).toBe(2);
            await emit("space", 1);
            expect(state.loading).toBe(true);
            expect(state.spaces).toEqual([]);
            await ctx.actFlush(() => policy.resolve(okEnvelopeResponse([])));
        } finally {
            focus.mockRestore();
            vi.unstubAllGlobals();
        }
    }));
});

test("unresolved response from the previous account cannot refill a cleared navigator", () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
        finish = resolve;
    });
    return withMockFetch((() => pending) as typeof fetch, () =>
        withMounted(async (ctx) => {
            const { SpaceNavigator, useSpaces } =
                await import("./SpaceNavigator.tsx");
            function Harness({ owner }: { owner: string | null }) {
                const state = useSpaces(owner);
                return (
                    <SpaceNavigator
                        activeId={null}
                        streamingConversationIds={new Set()}
                        state={state}
                        onOpenSpace={vi.fn()}
                        onOpenConversation={vi.fn()}
                    />
                );
            }
            await ctx.render(<Harness owner="one" />);
            await ctx.render(<Harness owner={null} />);
            await ctx.actFlush(async () => {
                finish(okEnvelopeResponse([{ id: "1", name: "私有旅行" }]));
                await flushMicrotasks(8);
            });
            expect(ctx.document.body.textContent).not.toContain("私有旅行");
            expect(
                ctx.document.querySelector('[data-ask-action="create-space"]'),
            ).toBeNull();
        }),
    );
});
test("temporary move confirms before saving, uses the returned revision and keeps independent history on destination conflict", () => {
    const initial = {
        id: "c",
        title: "临时",
        userId: "u",
        historyEnabled: false,
        revision: 3,
        createdAt: 1,
        updatedAt: 1,
    };
    const saved = {
        ...initial,
        historyEnabled: true,
        revision: 4,
        spaceId: null,
    };
    const writes: unknown[] = [];
    const handler = async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body === "string") writes.push(JSON.parse(init.body));
        return writes.length === 1
            ? okEnvelopeResponse(saved)
            : new Response(
                  JSON.stringify({ status: false, message: "目标变更" }),
                  {
                      status: 409,
                      headers: { "content-type": "application/json" },
                  },
              );
    };
    return withMockFetch(handler as typeof fetch, () =>
        withMounted(async (ctx) => {
            const { MoveConversationDialog } =
                await import("./MoveConversationDialog.tsx");
            const { EscapeLayerProvider } =
                await import("../../components/ui/escape-layer-stack.tsx");
            const moved = vi.fn();
            const state = {
                userId: "u",
                spaces: [
                    {
                        id: "s",
                        name: "旅行",
                        instruction: "按天规划",
                        revision: 8,
                        createdAt: 1,
                        updatedAt: 1,
                        historySearch: false,
                        toolPreference: "ask" as const,
                        memoryCount: 1,
                        sourceCount: 2,
                        conversationCount: 0,
                    },
                ],
                error: undefined,
                loading: false,
                epoch: 1,
                refresh: vi.fn(),
            };
            await ctx.render(
                <EscapeLayerProvider>
                    <MoveConversationDialog
                        conversation={initial}
                        state={state}
                        onMoved={moved}
                        onClose={vi.fn()}
                    />
                </EscapeLayerProvider>,
            );
            await click(ctx, 'button[aria-pressed="false"]');
            expect(ctx.document.body.textContent).toContain("按天规划");
            expect(writes).toEqual([]);
            await click(ctx, '[data-ask-action="confirm-space-move"]');
            expect(writes).toEqual([
                { expectedRevision: 3, historyEnabled: true },
                { expectedRevision: 4, spaceId: "s", expectedSpaceRevision: 8 },
            ]);
            expect(moved).toHaveBeenCalledWith(saved);
            expect(ctx.document.body.textContent).toContain("目标变更");
        }),
    );
});
test("空间首页自然展开，空间导航深链可见且标记运行中对话", async ({ onTestFinished }) => {
    const rows = Array.from({ length: 75 }, (_, i) => ({
        id: String(i), title: i === 0 || i === 74 ? "同名路线" : "行程" + i, updatedAt: 1000 * i,
    }));
    const state = {
        userId: "u", loading: false, error: undefined, epoch: 1, refresh: vi.fn(),
        spaces: [{
            id: "s", name: "旅行", instruction: "", revision: 1, createdAt: 1, updatedAt: 1,
            historySearch: false, toolPreference: "ask" as const, conversationCount: rows.length,
            memoryCount: 0, sourceCount: 0,
        }],
    };
    await withMockFetch(async () => okEnvelopeResponse(rows), () => withMounted(async (ctx) => {
        let intersect!: () => void;
        onTestFinished(() => { vi.unstubAllGlobals(); });
        vi.stubGlobal("IntersectionObserver", class {
            private callback: IntersectionObserverCallback;
            constructor(callback: IntersectionObserverCallback) {
                this.callback = callback;
            }
            observe(target: Element) {
                intersect = () => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
            }
            disconnect() {}
        });
        const { SpaceHome } = await import("./SpaceHome.tsx");
        const { SpaceNavigator } = await import("./SpaceNavigator.tsx");
        const open = vi.fn();
        await ctx.render(<SpaceHome spaceId="s" state={state} onOpenConversation={open}
            onNewConversation={vi.fn()} onClose={vi.fn()} />);
        expect(ctx.host.querySelectorAll(".ask-space-result")).toHaveLength(40);
        expect(ctx.host.textContent).not.toMatch(/上一页|下一页/);
        expect(ctx.host.querySelectorAll(".ask-space-result time")).toHaveLength(1);
        await ctx.actFlush(() => intersect());
        expect(ctx.host.querySelectorAll(".ask-space-result")).toHaveLength(75);
        expect(ctx.host.querySelectorAll(".ask-space-result time")).toHaveLength(2);
        await click(ctx, ".ask-space-result:last-of-type");
        expect(open).toHaveBeenCalledWith("74");
        await ctx.render(<SpaceNavigator state={state} activeId="52" streamingConversationIds={new Set(["52", "53"])}
            onOpenSpace={vi.fn()} onOpenConversation={open} />);
        await click(ctx, '[aria-label="展开对话：旅行"]');
        expect(ctx.mustQuery('[aria-current="page"]').textContent).toBe("行程52");
        expect(ctx.host.querySelectorAll('[aria-label="正在生成"]')).toHaveLength(2);
        expect(ctx.host.querySelector('[data-ask-space-conversation="52"]')?.getAttribute("aria-current")).toBe("page");
        expect(ctx.host.querySelectorAll("[data-ask-conversation]")).toHaveLength(0);
        const last = Array.from(ctx.host.querySelectorAll<HTMLButtonElement>("[data-ask-space-conversation]")).at(-1)!;
        const index = Number(last.dataset.askSpaceConversation);
        await ctx.actFlush(() => {
            last.focus();
            last.dispatchEvent(new ctx.env.win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }) as unknown as Event);
        });
        expect(ctx.document.activeElement?.getAttribute("data-ask-space-conversation")).toBe(String(index + 1));
        expect(open).toHaveBeenCalledTimes(1);
        const times = ctx.host.querySelectorAll("[data-ask-space-conversation] time");
        expect(times).toHaveLength(2);
        expect(times[0].textContent).not.toBe(times[1].textContent);
        await click(ctx, '.ask-space-toggle');
        expect(ctx.host.textContent).not.toContain("行程52");
    }));
});

test("home search stays inside the chosen space and opens the exact message without creating a new conversation", () => {
    const requests: string[] = [];
    const handler = async (input: RequestInfo | URL) => {
        const path =
            typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url;
        requests.push(path);
        if (path.startsWith("/api/ai/search?"))
            return okEnvelopeResponse({
                items: [
                    {
                        title: "同名",
                        conversationId: "conversation",
                        messageId: "match",
                        snippet: "取票",
                    },
                ],
                total: 1,
                nextCursor: null,
            });
        return okEnvelopeResponse([]);
    };
    return withMockFetch(handler as typeof fetch, () =>
        withMounted(async (ctx) => {
            const { SpaceHome } = await import("./SpaceHome.tsx");
            const open = vi.fn(),
                create = vi.fn();
            const space = {
                id: "target",
                name: "旅行",
                instruction: "规划",
                revision: 1,
                createdAt: 1,
                updatedAt: 1,
                historySearch: false,
                toolPreference: "ask" as const,
                conversationCount: 0,
                memoryCount: 0,
                sourceCount: 0,
            };
            const state = {
                userId: "u",
                spaces: [space],
                epoch: 1,
                loading: false,
                error: undefined,
                refresh: vi.fn(),
            };
            await ctx.render(
                <SpaceHome
                    spaceId="target"
                    state={state}
                    onOpenConversation={open}
                    onNewConversation={create}
                    onClose={vi.fn()}
                />,
            );
            await ctx.actFlush(() =>
                setInputValue(
                    ctx.mustQuery<HTMLInputElement>(
                        'input[data-variant="search"]',
                    ),
                    "取票",
                    ctx.env.win,
                ),
            );
            await click(ctx, 'input[data-variant="search"] + button');
            const url = new URL(requests.at(-1)!, "http://localhost");
            expect(url.searchParams.get("spaceId")).toBe("target");
            expect(url.searchParams.get("query")).toBe("取票");
            await click(ctx, ".ask-space-result");
            expect(open).toHaveBeenCalledWith("conversation", "match");
            expect(create).not.toHaveBeenCalled();
            await click(ctx, 'button[type="submit"]');
            expect(create).toHaveBeenCalledWith(space, "");
            const send = ctx.mustQuery<HTMLButtonElement>('[data-ask-action="space-chat"]');
            expect(send.textContent).toBe("新建对话");
            await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLTextAreaElement>('textarea[aria-label="在空间内新建对话"]'), "  如何取票？  ", ctx.env.win));
            expect(send.textContent).toBe("发送");
            await ctx.actFlush(() => send.click());
            expect(create).toHaveBeenLastCalledWith(space, "如何取票？");
        }),
    );
});

test("空间刷新失败暂停导入，重试恢复草稿，确认移除后清空", async () => {
    await withMockFetch(async (input) => {
        const path = requestPath(input);
        if (path.endsWith("/candidates"))
            return okEnvelopeResponse({ documents: [{ documentId: "d", documentVersion: 1, title: "预算", size: 1, preview: "三千" }], attachments: [] });
        return path.endsWith("/sources")
            ? okEnvelopeResponse({ items: [], used: 0, name: "旅行" })
            : okEnvelopeResponse([]);
    }, () => withMounted(async (ctx) => {
        const { SpaceHome } = await import("./SpaceHome.tsx");
        const space = {
            id: "s", name: "旅行", instruction: "", revision: 1, createdAt: 1, updatedAt: 1,
            historySearch: false, toolPreference: "ask" as const, conversationCount: 0, memoryCount: 0, sourceCount: 0,
        };
        const render = (status: "ready" | "loading" | "failed" | "removed") => ctx.render(
            <EscapeLayerProvider>
                <SpaceHome spaceId="s" state={{
                    userId: "u", spaces: status === "ready" ? [space] : [], epoch: 1,
                    loading: status === "loading", error: status === "failed" ? "失败" : undefined, refresh: vi.fn(),
                }} onOpenConversation={vi.fn()} onNewConversation={vi.fn()} onClose={vi.fn()} />
            </EscapeLayerProvider>,
        );
        await render("ready");
        const details = ctx.mustQuery('[data-ask-action="space-sources"]').closest("details")!;
        await ctx.actFlush(() => {
            details.open = true;
            details.dispatchEvent(new Event("toggle"));
        });
        await click(ctx, '[data-ask-action="add-source"]');
        const labels = { document: "文档与文件夹", text: "粘贴文字" } as const;
        const select = async (value: keyof typeof labels) => {
            await ctx.actFlush(async () => {
                ctx.mustQuery<HTMLButtonElement>('[data-ask-field="source-kind"]').click();
                await flushMicrotasks(6);
            });
            const option = Array.from(
                ctx.document.querySelectorAll<HTMLElement>('[role="option"]'),
            ).find((el) => el.textContent?.includes(labels[value]));
            expect(option).toBeTruthy();
            await ctx.actFlush(async () => {
                option!.click();
                await flushMicrotasks(6);
            });
        };
        await select("document");
        await ctx.actFlush(() => details.querySelector<HTMLElement>('[role="checkbox"]')!.click());
        await select("text");
        const body = () => ctx.mustQuery<HTMLTextAreaElement>('[data-ask-field="source-body"]');
        await ctx.actFlush(() => setInputValue(body(), "另一份草稿", ctx.env.win));
        const confirm = () => ctx.mustQuery<HTMLButtonElement>('[data-ask-action="import-source"]');
        for (const status of ["loading", "failed", "loading"] as const) {
            await render(status);
            expect(confirm().disabled).toBe(true);
            expect(body().value).toBe("另一份草稿");
        }
        await render("ready");
        expect(confirm().disabled).toBe(false);
        expect(body().value).toBe("另一份草稿");
        await render("removed");
        expect(ctx.host.querySelector('[data-ask-action="space-sources"]')).toBeNull();
        await render("ready");
        expect(ctx.host.querySelector('[data-ask-action="import-source"]')).toBeNull();
        expect(ctx.host.querySelector('[data-ask-field="source-body"]')).toBeNull();
    }));
});
test("来源撤权后空间决定、记忆及纠正草稿同步失效", async () => {
    let locked = false;
    await withMockFetch(async (input) => {
        const path = requestPath(input);
        if (!locked && path.endsWith("/decisions"))
            return okEnvelopeResponse([{ id: "d", topic: "决定", content: "私有决定" }]);
        if (!locked && path.endsWith("/memories"))
            return okEnvelopeResponse([{ id: "m", topic: "原计划", content: "私有记忆", scope: "space", status: "active", revision: 1 }]);
        return okEnvelopeResponse([]);
    }, () => withMounted(async (ctx) => {
        const { SpaceHome } = await import("./SpaceHome.tsx");
        const space = {
            id: "s", name: "旅行", instruction: "", revision: 1, createdAt: 1, updatedAt: 1,
            historySearch: false, toolPreference: "ask" as const, conversationCount: 0, memoryCount: 1, sourceCount: 1,
        };
        let connect: (() => void) | undefined;
        const events = new EventTarget();
        vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
            connect = callback;
            return 1;
        });
        vi.stubGlobal("cancelIdleCallback", vi.fn());
        vi.stubGlobal("EventSource", class {
            addEventListener = events.addEventListener.bind(events);
            close = vi.fn();
        });
        try {
            await ctx.render(<SpaceHome spaceId="s" state={{ userId: "u", spaces: [space], epoch: 1, loading: false, error: undefined, refresh: vi.fn() }}
                onOpenConversation={vi.fn()} onNewConversation={vi.fn()} onClose={vi.fn()} />);
            const details = [...ctx.host.querySelectorAll("details")].find((d) => d.textContent?.includes("记忆与决定"))!;
            await ctx.actFlush(() => {
                details.open = true;
                details.dispatchEvent(new Event("toggle"));
            });
            expect(details.textContent).toContain("私有决定");
            await ctx.actFlush(() => [...details.querySelectorAll("button")].find((b) => b.textContent === "纠正")!.click());
            expect(details.querySelector("textarea")?.value).toBe("私有记忆");
            connect!();
            locked = true;
            await ctx.actFlush(() => { events.dispatchEvent(new MessageEvent("document.lock.updated", {
                data: JSON.stringify({ type: "relocked", updatedAt: 123 }),
            })); });
            expect(details.textContent).not.toContain("私有决定");
            expect(details.textContent).not.toContain("私有记忆");
            expect(details.querySelector("textarea")?.value).toBe("");
        } finally {
            vi.unstubAllGlobals();
        }
    }));
});
