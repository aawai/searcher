import type { PageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { EmptyState } from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import { AskHeaderNavControls } from "./ConversationHeader.tsx";

export function AskNoModelsWorkspace({
    isAdmin,
    desktopSidebarCollapsed,
    onOpenDrawer,
    onExpandSidebar,
    Link,
}: {
    isAdmin: boolean;
    desktopSidebarCollapsed: boolean;
    onOpenDrawer: () => void;
    onExpandSidebar: () => void;
    Link: PageHost["Link"];
}) {
    return (
        <div className="ask-workspace">
            <header className="ask-header" aria-label="对话标题与操作">
                <div className="ask-header__left">
                    <AskHeaderNavControls
                        sidebarCollapsed={desktopSidebarCollapsed}
                        onExpandSidebar={onExpandSidebar}
                        onOpenDrawer={onOpenDrawer}
                    />
                    <h1 className="sr-only">AI 问答</h1>
                </div>
            </header>
            <div className="ask-workspace__empty">
                <EmptyState
                    illustration="empty-ask"
                    title="暂无可用 AI 模型"
                    description={isAdmin
                        ? "请前往 AI 设置添加服务商或启用模型。"
                        : "请前往 AI 设置添加服务商，或联系管理员。"}
                    action={
                        <Button
                            variant="default"
                            render={<Link to={routes.settings("ai")} />}
                        >
                            前往 AI 设置
                        </Button>
                    }
                />
            </div>
        </div>
    );
}
