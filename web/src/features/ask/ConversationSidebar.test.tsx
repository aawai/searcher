import { assertEquals, assertStringIncludes } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { TooltipProvider } from "../../components/ui/tooltip.tsx";
import { ConversationSidebar } from "./ConversationSidebar.tsx";
import type { AiConversationDto } from "./types.ts";

function makeConversation(
    id: string,
    title: string,
    updatedAt = Date.now(),
): AiConversationDto {
    return {
        id,
        userId: "u-1",
        title,
        historyEnabled: true,
        systemInstruction: null,
        activeLeafMessageId: null,
        createdAt: updatedAt,
        updatedAt,
    };
}

Deno.test("ConversationSidebar: renders both context-menu row trigger and accessible dropdown trigger", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationSidebar
                history={[makeConversation("c-1", "系统架构讨论")]}
                activeId="c-1"
                drawerOpen={false}
                onDrawerOpenChange={() => {}}
                onSelectConversation={() => {}}
                onNewConversation={() => {}}
                onRenameConversation={() => Promise.resolve()}
                onDeleteConversation={() => Promise.resolve()}
            />
        </TooltipProvider>,
    );

    assertStringIncludes(html, 'data-slot="menu-context-trigger"');
    assertStringIncludes(html, "ask-sidebar__item is-active");
    assertStringIncludes(html, 'aria-label="操作 系统架构讨论"');
    assertStringIncludes(html, "ask-sidebar__item-menu-btn");
});

Deno.test("ConversationSidebar: filters out temporary conversations from history list", () => {
    const temp: AiConversationDto = {
        ...makeConversation("c-temp", "临时会话"),
        historyEnabled: false,
    };
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <ConversationSidebar
                history={[temp]}
                activeId={null}
                drawerOpen={false}
                onDrawerOpenChange={() => {}}
                onSelectConversation={() => {}}
                onNewConversation={() => {}}
                onRenameConversation={() => Promise.resolve()}
                onDeleteConversation={() => Promise.resolve()}
            />
        </TooltipProvider>,
    );

    assertEquals(html.includes("临时会话"), false);
    assertStringIncludes(html, "暂无对话");
});

Deno.test("ConversationSidebar: .ask-sidebar__item-text fills row width so hover mask never clips short titles", async () => {
    const css = await Deno.readTextFile(
        new URL("./ask-workspace.css", import.meta.url),
    );
    const match = /\.ask-sidebar__item-text\s*\{([^}]*)\}/.exec(css);
    assertEquals(Boolean(match), true);
    assertStringIncludes(match?.[1] ?? "", "flex: 1;");
    assertStringIncludes(match?.[1] ?? "", "width: 100%;");
});
