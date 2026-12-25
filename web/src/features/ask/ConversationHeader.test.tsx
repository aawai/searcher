import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { TooltipProvider } from "../../components/ui/tooltip.tsx";
import { ConversationHeader } from "./ConversationHeader.tsx";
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
