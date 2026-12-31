import { createPortal } from "react-dom";
import type { PageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { EmptyState } from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import { AskHeaderNavControls } from "./ConversationHeader.tsx";

export function AskNoModelsWorkspace({
    children,
    imageOnly = false,
    isAdmin,
    desktopSidebarCollapsed,
    hideDesktopSidebarToggle = false,
    hideDrawerToggle = false,
    onOpenDrawer,
    onExpandSidebar,
    onQuickConnect,
    Link,
    windowToolbar = null,
    mergeIntoTitlebar = false,
}: {
    children?: React.ReactNode;
    imageOnly?: boolean;
    isAdmin: boolean;
    desktopSidebarCollapsed: boolean;
    hideDesktopSidebarToggle?: boolean;
    hideDrawerToggle?: boolean;
    onOpenDrawer: () => void;
    onExpandSidebar: () => void;
    onQuickConnect?: () => void;
    Link: PageHost["Link"];
    windowToolbar?: HTMLElement | null;
    mergeIntoTitlebar?: boolean;
}) {
    const merged = Boolean(mergeIntoTitlebar && windowToolbar);
    const settingsLink = (
        <Button variant={imageOnly || onQuickConnect ? "ghost" : "default"} render={<Link to={routes.settings("ai")} />}>
            {imageOnly ? "配置对话模型" : "前往 AI 设置"}
        </Button>
    );
    const primaryAction = !imageOnly && onQuickConnect ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
            <Button type="button" data-ask-action="quick-connect-provider" onClick={onQuickConnect}>
                添加服务商
            </Button>
            {settingsLink}
        </div>
    ) : settingsLink;
    const header = (
        <header
            className={
                merged ? "ask-header ask-header--in-titlebar" : "ask-header"
            }
            aria-label="对话标题与操作"
        >
            <div className="ask-header__left flex min-w-0 items-center gap-2">
                <AskHeaderNavControls
                    sidebarCollapsed={desktopSidebarCollapsed}
                    hideDesktopSidebarToggle={hideDesktopSidebarToggle}
                    hideDrawerToggle={hideDrawerToggle}
                    onExpandSidebar={onExpandSidebar}
                    onOpenDrawer={onOpenDrawer}
                />
                <h1 className="sr-only">AI</h1>
            </div>
        </header>
    );

    return (
        <div className="ask-workspace relative flex h-full min-w-0 flex-1 flex-col">
            {merged && windowToolbar
                ? createPortal(header, windowToolbar)
                : header}
            <div className="ask-workspace__empty flex min-h-0 flex-1 flex-col items-center overflow-y-auto">
                <div className="ask-empty-models my-auto flex w-full min-w-0 max-w-2xl flex-col items-center gap-2 p-3">
                    <EmptyState
                        density={imageOnly ? "inline" : "default"}
                        illustration="empty-ask"
                        title={imageOnly ? "图片工作台" : "暂无可用对话模型"}
                        description={
                            imageOnly ? "使用图片模型，无需先配置文字对话。" : isAdmin
                                ? "请添加服务商或启用模型。"
                                : "请添加服务商，或联系管理员。"
                        }
                        action={imageOnly ? undefined : primaryAction}
                    />
                    <div className="ask-empty-composer-wrap w-full min-w-0">{children}</div>
                    {imageOnly && settingsLink}
                </div>
            </div>
        </div>
    );
}
