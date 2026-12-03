import { Menu, PanelLeftOpen } from "lucide-react";
import type { PageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { EmptyState } from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";

export function AskNoModelsWorkspace(props: {
    isAdmin: boolean;
    desktopSidebarCollapsed: boolean;
    onOpenDrawer: () => void;
    onExpandSidebar: () => void;
    Link: PageHost["Link"];
}) {
    const {
        isAdmin,
        desktopSidebarCollapsed,
        onOpenDrawer,
        onExpandSidebar,
        Link,
    } = props;
    return (
        <div className="ask-workspace">
            <header
                className="ask-header"
                aria-label="对话标题与操作"
            >
                <div className="ask-header__left">
                    <Button
                        variant="ghost"
                        size="icon"
                        className="ask-header__drawer-toggle"
                        onClick={onOpenDrawer}
                        aria-label="打开历史对话"
                    >
                        <Menu
                            size="1em"
                            className="icon-md"
                            aria-hidden="true"
                        />
                    </Button>
                    {desktopSidebarCollapsed && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="ask-header__icon-btn ask-header__sidebar-expand"
                                        onClick={onExpandSidebar}
                                        aria-label="展开历史侧栏"
                                    />
                                }
                            >
                                <PanelLeftOpen
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            </TooltipTrigger>
                            <TooltipContent>
                                展开历史侧栏
                            </TooltipContent>
                        </Tooltip>
                    )}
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
                            render={
                                <Link
                                    to={routes.settings("ai")}
                                />
                            }
                        >
                            前往 AI 设置
                        </Button>
                    }
                />
            </div>
        </div>
    );
}
