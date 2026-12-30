import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { ComponentProps } from "react";
import ReactDOMServer from "react-dom/server";
import type { PageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { TooltipProvider } from "../../components/ui/tooltip.tsx";
import { AskNoModelsWorkspace } from "./AskNoModelsWorkspace.tsx";

const StubLink: PageHost["Link"] = (
    { to, children, ...rest }: ComponentProps<PageHost["Link"]>,
) => (
    <a href={typeof to === "string" ? to : ""} {...rest}>
        {children}
    </a>
);

function renderNoModels(opts: {
    isAdmin: boolean;
    imageOnly?: boolean;
    desktopSidebarCollapsed?: boolean;
}): string {
    return ReactDOMServer.renderToString(
        <TooltipProvider>
            <AskNoModelsWorkspace
                isAdmin={opts.isAdmin}
                imageOnly={opts.imageOnly}
                desktopSidebarCollapsed={opts.desktopSidebarCollapsed ?? false}
                onOpenDrawer={() => {}}
                onExpandSidebar={() => {}}
                Link={StubLink}
            />
        </TooltipProvider>,
    );
}

test("AskNoModelsWorkspace: renders a single page h1 and an h2 empty state for signed-in users without models", () => {
    const html = renderNoModels({ isAdmin: false });
    const h1Matches = html.match(/<h1\b[^>]*>.*?<\/h1>/g) ?? [];
    assertEquals(h1Matches, ['<h1 class="sr-only">AI</h1>']);

    const h2Matches = html.match(/<h2\b[^>]*>.*?<\/h2>/g) ?? [];
    assertEquals(h2Matches.length, 1);
    assertEquals(h2Matches[0]?.includes("对话模型"), true);

    assertEquals(
        html.includes("请添加服务商，或联系管理员。"),
        true,
    );
    assertEquals(html.includes(`href="${routes.settings("ai")}"`), true);
});

test("仅有图片模型时，不提示用户重复添加服务商", () => {
    const html = renderNoModels({ isAdmin: false, imageOnly: true });
    assertEquals(html.includes("图片工作台"), true);
    assertEquals(html.includes("请添加服务商"), false);
    assertEquals(html.includes("配置对话模型"), true);
});

test("AskNoModelsWorkspace: renders admin hint and collapsed sidebar toggle without duplicating h1", () => {
    const html = renderNoModels({
        isAdmin: true,
        desktopSidebarCollapsed: true,
    });
    const h1Matches = html.match(/<h1\b[^>]*>.*?<\/h1>/g) ?? [];
    assertEquals(h1Matches, ['<h1 class="sr-only">AI</h1>']);
    assertEquals(
        html.includes("请添加服务商或启用模型。"),
        true,
    );
    assertEquals(html.includes('aria-label="展开历史侧栏"'), true);
});

test("AskNoModelsWorkspace: falls back to inline header when mergeIntoTitlebar is requested without a DOM toolbar mount", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <AskNoModelsWorkspace
                isAdmin={false}
                desktopSidebarCollapsed={false}
                onOpenDrawer={() => {}}
                onExpandSidebar={() => {}}
                Link={StubLink}
                windowToolbar={null}
                mergeIntoTitlebar
            />
        </TooltipProvider>,
    );
    assertEquals(html.includes('class="ask-header"'), true);
    assertEquals(html.includes("ask-header--in-titlebar"), false);
});

test("AskNoModelsWorkspace: omits drawer toggle when hosted in window titlebar leading slot", () => {
    const html = ReactDOMServer.renderToString(
        <TooltipProvider>
            <AskNoModelsWorkspace
                isAdmin={false}
                desktopSidebarCollapsed={false}
                hideDesktopSidebarToggle
                hideDrawerToggle
                onOpenDrawer={() => {}}
                onExpandSidebar={() => {}}
                Link={StubLink}
            />
        </TooltipProvider>,
    );
    assertEquals(html.includes('data-ask-action="history"'), false);
});
