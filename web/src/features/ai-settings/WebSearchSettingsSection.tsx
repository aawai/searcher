import { useEffect, useState } from "react";
import type {
    AiCapabilitiesDto,
    WebSearchProviderType,
} from "@shared/ai/types.ts";
import type { PageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { api } from "../../lib/api.ts";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import { Badge } from "../../components/ui/badge.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    SettingsGroup,
    SettingsRow,
} from "../../components/searcher/semantic.tsx";

const PROVIDER_LABELS: Readonly<Record<WebSearchProviderType, string>> = {
    searxng: "SearXNG",
    brave: "Brave Search",
    serper: "Serper（Google）",
    google_cse: "Google Custom Search",
};

interface WebSearchSettingsSectionProps {
    isAdmin: boolean;
    Link: PageHost["Link"];
}

export function WebSearchSettingsSection({
    isAdmin,
    Link,
}: WebSearchSettingsSectionProps) {
    const [capabilities, setCapabilities] = useState<AiCapabilitiesDto | null>(
        null,
    );

    useEffect(() => {
        let alive = true;
        const load = () => {
            void api<AiCapabilitiesDto>("/api/ai/capabilities")
                .then((caps) => {
                    if (alive) setCapabilities(caps);
                })
                .catch(() => {});
        };
        load();
        const unsubscribe = subscribeAiCapabilitiesChanged(load);
        return () => {
            alive = false;
            unsubscribe();
        };
    }, []);

    const configured = capabilities?.tools.webSearch === true;
    const provider = capabilities?.webSearch?.externalProvider ?? null;
    const providerLabel = provider ? PROVIDER_LABELS[provider] : "外置搜索";

    const description = !capabilities
        ? "正在读取状态…"
        : configured
        ? `当前使用 ${providerLabel}，全站 AI 问答可用`
        : "未启用；可在模型「能力设置」中单独开启原生联网";

    return (
        <SettingsGroup title="联网搜索">
            <SettingsRow title="外置搜索服务" description={description}>
                <div className="ai-web-search-status-actions">
                    <Badge variant={configured ? "default" : "secondary"}>
                        {!capabilities
                            ? "加载中"
                            : configured
                            ? "已启用"
                            : "未配置"}
                    </Badge>
                    {isAdmin && (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            render={<Link to={routes.admin("settings")} />}
                        >
                            前往管理后台
                        </Button>
                    )}
                </div>
            </SettingsRow>
        </SettingsGroup>
    );
}
