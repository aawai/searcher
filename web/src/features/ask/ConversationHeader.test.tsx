import { expect, test, vi } from "vitest";
import { makeAiMessage, legacyMentionFixture } from "./test-helpers.ts";
import { assertEquals, assertStringIncludes } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { withMounted } from "../../testing/react.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { TooltipProvider } from "../../components/ui/tooltip.tsx";
import {
    ConversationHeader,
    prepareBranchExport,
} from "./ConversationHeader.tsx";
import type { AiConversationDto, AiMessageDto } from "./types.ts";

const sampleConversation: AiConversationDto = {
    id: "conv-1",
    userId: "u-1",
    title: "本周深圳天气",
    historyEnabled: true,
    systemInstruction: null,
    activeLeafMessageId: "m-1",
    createdAt: 1000,
    updatedAt: 1000,
};

const sampleMessages: AiMessageDto[] = [
    {
        id: "m-1",
        conversationId: "conv-1",
        parentMessageId: null,
        role: "user",
        content: "本周深圳天气",
        providerId: null,
        modelId: null,
        status: "complete",
        variantGroupId: null,
        inputTokens: null,
        outputTokens: null,
        createdAt: 1000,
    },
];

test("导出补载完整旁支，排除其他叶、临时租约、工具数据和旧引用正文", async () => {
    const conversation = {
        ...sampleConversation,
        id: "c-1",
        systemInstruction: "private-instruction",
        temporaryLease: { id: "private-lease", expiresAt: 100 },
    };
    const root = makeAiMessage({
        id: "root",
        role: "user",
        content: legacyMentionFixture(
            [
                {
                    id: "note-1",
                    title: "文档",
                    body: "private-note",
                    truncated: false,
                },
            ],
            "原问题",
        ),
    });
    const side = makeAiMessage({
        id: "side",
        role: "assistant",
        parentMessageId: root.id,
        content: "旁支答案",
        sideThreadId: "private-thread",
        parts: [{ type: "text", text: "private-part" }],
    });
    const main = makeAiMessage({
        id: "m-1",
        role: "assistant",
        parentMessageId: root.id,
        content: "private-main",
    });
    const branch = [{ ...root, content: "", unloaded: true }, side];
    let messages = [root, main];
    const fetcher = vi.fn(async () =>
        Response.json({
            status: true,
            data: { conversation, messages },
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
        const prepare = (format: "markdown" | "json") =>
            prepareBranchExport(conversation, branch, side.id, format);
        await expect(prepare("json")).rejects.toThrow("分支正文不完整");
        messages = [...branch, main];
        await expect(prepare("markdown")).rejects.toThrow("分支正文不完整");
        messages = [root, side, main];
        const json = await prepare("json");
        const md = await prepare("markdown");
        expect(fetcher.mock.calls[0]).toContain("/api/ai/conversations/c-1");
        expect(JSON.parse(json)).toMatchObject({
            conversation: { activeLeafMessageId: side.id },
            messages: [{ content: "原问题" }, { content: "旁支答案" }],
        });
        expect(md).toContain("原问题");
        expect(md).toContain("旁支答案");
        expect(json + md).not.toContain("private-");
        await expect(
            prepareBranchExport(conversation, branch, main.id, "json"),
        ).rejects.toThrow("找不到指定分支");
    } finally {
        vi.unstubAllGlobals();
    }
});

test("补载期间同分支刷新后仍可重试，成功只下载一次", async () => {
    await withMounted(async ({ document, render, actFlush, mustQuery }) => {
        const messages = [
            { ...sampleMessages[0], content: "", unloaded: true },
        ];
        const pending = Promise.withResolvers<Response>();
        const fetcher = vi
            .fn()
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValueOnce(
                Response.json({
                    status: true,
                    data: {
                        conversation: sampleConversation,
                        messages: sampleMessages,
                    },
                }),
            );
        vi.stubGlobal("fetch", fetcher);
        const click = vi
            .spyOn(document.defaultView!.HTMLAnchorElement.prototype, "click")
            .mockImplementation(() => {});
        const create = vi
            .spyOn(URL, "createObjectURL")
            .mockReturnValue("blob:export");
        try {
            const show = () => render(
                <EscapeLayerProvider>
                    <TooltipProvider>
                        <ConversationHeader
                            conversation={{ ...sampleConversation }}
                            messages={[...messages]}
                            onOpenDrawer={() => {}}
                            onRename={async () => {}}
                            onDelete={async () => {}}
                            onToggleHistory={async () => {}}
                            onSaveSystemInstruction={async () => {}}
                            onOpenSearch={() => {}}
                        />
                    </TooltipProvider>
                </EscapeLayerProvider>,
            );
            await show();
            await actFlush(() => mustQuery('[data-ask-action="menu"]').click());
            const button = (selector: string, label: string) =>
                Array.from(
                    document.querySelectorAll<HTMLElement>(selector),
                ).find((el) => el.textContent?.includes(label))!;
            await actFlush(() =>
                button('[role="menuitem"]', "导出 JSON").click(),
            );
            await show();
            await actFlush(() => pending.reject(new Error("offline")));
            expect(create).not.toHaveBeenCalled();
            expect(click).not.toHaveBeenCalled();
            await actFlush(() =>
                button('[role="alertdialog"] button', "重试").click(),
            );
            expect(click).toHaveBeenCalledOnce();
            expect(create).toHaveBeenCalledOnce();
        } finally {
            click.mockRestore();
            create.mockRestore();
            vi.unstubAllGlobals();
        }
    });
});

test("ConversationHeader: renders accessible heading and new-conversation triggers for existing chats", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationHeader
                conversation={sampleConversation}
                messages={sampleMessages}
                sidebarCollapsed
                onExpandSidebar={() => {}}
                onNewConversation={() => {}}
                onOpenDrawer={() => {}}
                onRename={() => Promise.resolve()}
                onDelete={() => Promise.resolve()}
                onToggleHistory={() => Promise.resolve()}
                onSaveSystemInstruction={() => Promise.resolve()}
                onOpenSearch={() => {}}
            />
        </TooltipProvider>,
    );

    assertStringIncludes(html, 'data-sidebar-collapsed="true"');
    assertStringIncludes(html, "ask-header__new-btn--desktop");
    assertStringIncludes(html, "ask-header__new-btn--narrow");
    assertStringIncludes(html, 'aria-label="新建对话"');
    assertStringIncludes(html, "本周深圳天气");
});

test("ConversationHeader: omits new-conversation trigger on blank new chat", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationHeader
                conversation={null}
                messages={[]}
                onNewConversation={() => {}}
                onOpenDrawer={() => {}}
                onRename={() => Promise.resolve()}
                onDelete={() => Promise.resolve()}
                onToggleHistory={() => Promise.resolve()}
                onSaveSystemInstruction={() => Promise.resolve()}
                onOpenSearch={() => {}}
            />
        </TooltipProvider>,
    );

    assertEquals(html.includes('aria-label="新建对话"'), false);
    assertStringIncludes(html, '<h1 class="sr-only">新对话</h1>');
});

test("ConversationHeader: exposes data-search-open and renders inline search when active", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationHeader
                conversation={sampleConversation}
                messages={sampleMessages}
                searchOpen
                onNewConversation={() => {}}
                onOpenDrawer={() => {}}
                onRename={() => Promise.resolve()}
                onDelete={() => Promise.resolve()}
                onToggleHistory={() => Promise.resolve()}
                onSaveSystemInstruction={() => Promise.resolve()}
                onOpenSearch={() => {}}
            />
        </TooltipProvider>,
    );

    assertStringIncludes(html, 'data-search-open="true"');
    assertStringIncludes(html, "ask-inline-search");
    assertStringIncludes(html, 'aria-label="搜索当前对话消息"');
});

test("ConversationHeader: hides duplicate drawer toggle when hosted in window titlebar leading slot", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationHeader
                conversation={sampleConversation}
                messages={sampleMessages}
                hideDesktopSidebarToggle
                hideDrawerToggle
                fullScreen
                onNewConversation={() => {}}
                onOpenDrawer={() => {}}
                onRename={() => Promise.resolve()}
                onDelete={() => Promise.resolve()}
                onToggleHistory={() => Promise.resolve()}
                onSaveSystemInstruction={() => Promise.resolve()}
                onOpenSearch={() => {}}
            />
        </TooltipProvider>,
    );

    assertEquals(html.includes('data-ask-action="history"'), false);
    assertStringIncludes(html, 'data-fullscreen="true"');
});

test.each(["markdown", "json"] as const)("%s 导出隐藏无法拆分的旧引用和推理", async (format) => {
    const output = await prepareBranchExport(sampleConversation, [
        { ...sampleMessages[0], content: "<referenced_notes>\n[引用笔记 1] 文件\n</referenced_notes>\n私密正文\n</referenced_notes>\n问题" },
        { ...sampleMessages[0], id: "answer", role: "assistant", parentMessageId: "m-1", content: "<think>私密推理</think>公开回答" },
    ], "answer", format);
    expect(output).not.toContain("私密");
    expect(output).toContain("公开回答");
});

test("放大镜触发与菜单相同的完整搜索入口", async () => {
    await withMounted(async (ctx) => {
        const open = vi.fn();
        await ctx.render(
            <EscapeLayerProvider>
                <TooltipProvider>
                    <ConversationHeader conversation={sampleConversation} messages={sampleMessages}
                        onOpenDrawer={() => {}} onRename={async () => {}} onDelete={async () => {}}
                        onToggleHistory={async () => {}} onSaveSystemInstruction={async () => {}}
                        onOpenSearch={open} onSearchOpenChange={() => {}} />
                </TooltipProvider>
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>(".ask-inline-search__trigger").click());
        expect(open).toHaveBeenCalledOnce();
    });
});

test.each(["markdown", "json"] as const)("%s 分支导出按持久化摘录脱敏", async (format) => {
    const output = await prepareBranchExport(sampleConversation, [
        { ...sampleMessages[0], content: "敏感原文", projection: "公开问题" },
        { ...sampleMessages[0], id: "answer", role: "assistant", parentMessageId: "m-1", content: "敏感回答", projection: "" },
    ], "answer", format);
    expect(output).not.toContain("敏感");
    expect(output).toContain("公开问题");
});
