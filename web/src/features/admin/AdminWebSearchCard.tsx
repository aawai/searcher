import { type FormEvent, useEffect, useState } from "react";
import { Globe, Play, SlidersHorizontal, Trash2 } from "lucide-react";
import {
    type AiWebSearchConfigDto,
    type TestWebSearchResultDto,
    type UpdateAiWebSearchConfigInput,
    WEB_SEARCH_PROVIDER_TYPES,
    type WebSearchProviderType,
} from "@shared/ai/types.ts";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import { ConfirmAlertDialog } from "../../app/shared-ui.tsx";
import { notifyAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import {
    FormField,
    FormFields,
    SecretInput,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import {
    AdminOpsCard,
    AdminOpsRow,
    AdminPill,
    type AdminPillTone,
} from "./admin-shared.tsx";

export const WEB_SEARCH_PROVIDER_LABELS: Readonly<
    Record<WebSearchProviderType, string>
> = {
    searxng: "SearXNG",
    brave: "Brave Search",
    serper: "Serper（Google）",
    google_cse: "Google Custom Search",
};

const WEB_SEARCH_PROVIDER_SHORT_LABELS: Readonly<
    Record<WebSearchProviderType, string>
> = {
    searxng: "SearXNG",
    brave: "Brave",
    serper: "Serper",
    google_cse: "Google CSE",
};

const WEB_SEARCH_PROVIDER_TOOLTIPS: Readonly<
    Record<WebSearchProviderType, string>
> = {
    searxng: "SearXNG · 自建元搜索引擎",
    brave: "Brave Search · 独立索引搜索接口",
    serper: "Serper · Google 搜索结果接口",
    google_cse: "Google Custom Search · 官方自定义搜索接口",
};

export function describeWebSearchPill(
    config: AiWebSearchConfigDto | null,
): { tone: AdminPillTone; label: string; dot: boolean } {
    if (!config) return { tone: "neutral", label: "加载中", dot: false };
    if (config.source === "env") {
        return { tone: "accent", label: "环境变量 · SearXNG", dot: true };
    }
    if (config.source === "db" && config.enabled && config.providerType) {
        return {
            tone: "success",
            label: `已启用 · ${WEB_SEARCH_PROVIDER_LABELS[config.providerType]}`,
            dot: true,
        };
    }
    if (config.source === "db") {
        return { tone: "neutral", label: "已停用", dot: false };
    }
    return { tone: "neutral", label: "未配置", dot: false };
}

function summarizeConfiguredService(
    config: AiWebSearchConfigDto | null,
): string {
    if (!config) return "正在读取…";
    if (config.source === "none" || !config.providerType) {
        return "尚未配置外置搜索引擎";
    }
    if (config.providerType === "searxng") {
        return config.baseUrl
            ? `SearXNG · ${config.baseUrl}`
            : "SearXNG";
    }
    if (config.providerType === "google_cse") {
        return config.googleCseCx
            ? `Google Custom Search · CX ${config.googleCseCx}`
            : "Google Custom Search";
    }
    const label = WEB_SEARCH_PROVIDER_LABELS[config.providerType];
    return config.apiKeyMasked
        ? `${label} · ${config.apiKeyMasked}`
        : `${label} · 已配置密钥`;
}

interface AdminWebSearchCardProps {
    onConfigChange?: (config: AiWebSearchConfigDto | null) => void;
    onNotify?: (message: string) => void;
}

export function AdminWebSearchCard({
    onConfigChange,
    onNotify,
}: AdminWebSearchCardProps) {
    const [config, setConfig] = useState<AiWebSearchConfigDto | null>(null);
    const [loading, setLoading] = useState(true);
    const [cardBusy, setCardBusy] = useState(false);
    const [cardTesting, setCardTesting] = useState(false);
    const [cardError, setCardError] = useState("");
    const [cardTestResult, setCardTestResult] = useState<
        TestWebSearchResultDto | null
    >(null);
    const [preferNativeDraft, setPreferNativeDraft] = useState(true);

    // Config dialog state
    const [dialogOpen, setDialogOpen] = useState(false);
    const [enableOnSave, setEnableOnSave] = useState(true);
    const [providerType, setProviderType] = useState<WebSearchProviderType>(
        "searxng",
    );
    const [baseUrl, setBaseUrl] = useState("");
    const [apiKey, setApiKey] = useState("");
    const [googleCseCx, setGoogleCseCx] = useState("");
    const [dialogSaving, setDialogSaving] = useState(false);
    const [dialogTesting, setDialogTesting] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [confirmClearOpen, setConfirmClearOpen] = useState(false);
    const [dialogError, setDialogError] = useState("");
    const [dialogTestResult, setDialogTestResult] = useState<
        TestWebSearchResultDto | null
    >(null);

    function applyLoadedConfig(dto: AiWebSearchConfigDto) {
        setConfig(dto);
        setPreferNativeDraft(dto.preferNative);
        onConfigChange?.(dto);
    }

    useEffect(() => {
        let alive = true;
        api<AiWebSearchConfigDto>("/api/ai/web-search")
            .then((dto) => {
                if (alive) applyLoadedConfig(dto);
            })
            .catch((err) => {
                if (alive) setCardError(errorMessage(err));
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, []);

    const hasConfiguredService = Boolean(
        config && config.source !== "none" && config.providerType,
    );

    function openConfigDialog(forceEnable = false) {
        setProviderType(config?.providerType ?? "searxng");
        setBaseUrl(config?.baseUrl ?? "");
        setGoogleCseCx(config?.googleCseCx ?? "");
        setApiKey("");
        setEnableOnSave(forceEnable || !hasConfiguredService || Boolean(config?.enabled));
        setDialogError("");
        setDialogTestResult(null);
        setDialogOpen(true);
    }

    function buildConfigFromCurrent(
        overrides: Partial<UpdateAiWebSearchConfigInput>,
    ): UpdateAiWebSearchConfigInput | null {
        if (!config?.providerType) return null;
        return {
            providerType: config.providerType,
            enabled: config.enabled,
            baseUrl: config.providerType === "searxng" ? config.baseUrl : null,
            googleCseCx: config.providerType === "google_cse"
                ? config.googleCseCx
                : null,
            preferNative: preferNativeDraft,
            ...overrides,
        };
    }

    async function handleToggleEnabled(checked: boolean) {
        if (loading || cardBusy || cardTesting) return;
        setCardError("");
        setCardTestResult(null);
        if (!hasConfiguredService) {
            if (checked) openConfigDialog(true);
            return;
        }
        const payload = buildConfigFromCurrent({ enabled: checked });
        if (!payload) return;
        setCardBusy(true);
        try {
            const saved = await api<AiWebSearchConfigDto>(
                "/api/ai/web-search",
                json("PUT", payload),
            );
            applyLoadedConfig(saved);
            notifyAiCapabilitiesChanged();
            onNotify?.(checked ? "已启用外置搜索" : "已停用外置搜索");
        } catch (err) {
            setCardError(errorMessage(err));
        } finally {
            setCardBusy(false);
        }
    }

    async function handleChangePreferNative(nextPreferNative: boolean) {
        if (loading || cardBusy || cardTesting) return;
        setPreferNativeDraft(nextPreferNative);
        setCardError("");
        if (!hasConfiguredService) return;
        const payload = buildConfigFromCurrent({
            preferNative: nextPreferNative,
        });
        if (!payload) return;
        setCardBusy(true);
        try {
            const saved = await api<AiWebSearchConfigDto>(
                "/api/ai/web-search",
                json("PUT", payload),
            );
            applyLoadedConfig(saved);
            notifyAiCapabilitiesChanged();
            onNotify?.("优先策略已更新");
        } catch (err) {
            setPreferNativeDraft(config?.preferNative ?? true);
            setCardError(errorMessage(err));
        } finally {
            setCardBusy(false);
        }
    }

    async function handleCardTest() {
        if (loading || cardBusy || cardTesting || !hasConfiguredService) return;
        setCardTesting(true);
        setCardError("");
        setCardTestResult(null);
        try {
            const res = await api<TestWebSearchResultDto>(
                "/api/ai/web-search/test",
                json("POST", {}),
            );
            setCardTestResult(res);
        } catch (err) {
            setCardTestResult({
                ok: false,
                mode: config?.providerType ?? "searxng",
                latencyMs: 0,
                resultCount: 0,
                message: errorMessage(err),
            });
        } finally {
            setCardTesting(false);
        }
    }

    function buildDialogPayload(): UpdateAiWebSearchConfigInput {
        return {
            providerType,
            enabled: enableOnSave,
            baseUrl: providerType === "searxng" ? baseUrl.trim() : null,
            apiKey: apiKey.trim() ? apiKey.trim() : undefined,
            googleCseCx: providerType === "google_cse"
                ? googleCseCx.trim()
                : null,
            preferNative: preferNativeDraft,
        };
    }

    async function handleDialogSave(e: FormEvent) {
        e.preventDefault();
        if (dialogSaving || dialogTesting || clearing) return;
        setDialogSaving(true);
        setDialogError("");
        setDialogTestResult(null);
        try {
            const saved = await api<AiWebSearchConfigDto>(
                "/api/ai/web-search",
                json("PUT", buildDialogPayload()),
            );
            applyLoadedConfig(saved);
            notifyAiCapabilitiesChanged();
            setCardError("");
            setCardTestResult(null);
            setDialogOpen(false);
            onNotify?.("联网搜索配置已保存");
        } catch (err) {
            setDialogError(errorMessage(err));
        } finally {
            setDialogSaving(false);
        }
    }

    async function handleDialogTest() {
        if (dialogSaving || dialogTesting || clearing) return;
        setDialogTesting(true);
        setDialogError("");
        setDialogTestResult(null);
        try {
            const res = await api<TestWebSearchResultDto>(
                "/api/ai/web-search/test",
                json("POST", buildDialogPayload()),
            );
            setDialogTestResult(res);
        } catch (err) {
            setDialogTestResult({
                ok: false,
                mode: providerType,
                latencyMs: 0,
                resultCount: 0,
                message: errorMessage(err),
            });
        } finally {
            setDialogTesting(false);
        }
    }

    async function handleClear() {
        if (clearing) return;
        setClearing(true);
        setDialogError("");
        setDialogTestResult(null);
        try {
            const next = await api<AiWebSearchConfigDto>("/api/ai/web-search", {
                method: "DELETE",
            });
            applyLoadedConfig(next);
            notifyAiCapabilitiesChanged();
            setConfirmClearOpen(false);
            setDialogOpen(false);
            setCardError("");
            setCardTestResult(null);
            onNotify?.(
                next.source === "env"
                    ? "已清除配置，当前回退至环境变量 SEARXNG_URL"
                    : "已清除联网搜索配置",
            );
        } catch (err) {
            setDialogError(errorMessage(err));
        } finally {
            setClearing(false);
        }
    }

    const pill = describeWebSearchPill(config);
    const dialogBusy = dialogSaving || dialogTesting || clearing;
    const reusingSavedKey = Boolean(
        config?.source === "db" &&
            config.hasApiKey &&
            config.providerType === providerType,
    );

    return (
        <>
            <AdminOpsCard
                headingId="admin-settings-web-search-heading"
                title="AI 联网搜索"
                icon={<Globe size="1.05em" />}
                iconTone="accent"
                badge={
                    <AdminPill tone={pill.tone} dot={pill.dot}>
                        <span>{pill.label}</span>
                    </AdminPill>
                }
            >
                <div className="admin-ops-card-body">
                    <AdminOpsRow
                        title="启用外置搜索"
                        labelFor="admin-web-search-enabled"
                        description={config?.source === "env"
                            ? "当前由环境变量 SEARXNG_URL 提供"
                            : "为全站 AI 问答提供外置检索能力"}
                    >
                        <div className="admin-ops-row-control">
                            <Switch
                                id="admin-web-search-enabled"
                                aria-label="启用外置搜索"
                                checked={Boolean(config?.enabled)}
                                disabled={loading || cardBusy || cardTesting}
                                onCheckedChange={(checked) =>
                                    void handleToggleEnabled(checked)}
                            />
                        </div>
                    </AdminOpsRow>

                    <AdminOpsRow
                        title="优先策略"
                        description="原生联网与外置搜索同时可用时的默认通道"
                    >
                        <div className="admin-ops-row-control">
                            <RadioGroup
                                variant="segmented"
                                aria-label="联网搜索优先策略"
                                disabled={loading || cardBusy || cardTesting}
                                value={preferNativeDraft
                                    ? "native"
                                    : "external"}
                                onValueChange={(next) =>
                                    void handleChangePreferNative(
                                        next === "native",
                                    )}
                            >
                                <RadioGroupItem value="native">
                                    模型原生
                                </RadioGroupItem>
                                <RadioGroupItem value="external">
                                    外置搜索
                                </RadioGroupItem>
                            </RadioGroup>
                        </div>
                    </AdminOpsRow>

                    <AdminOpsRow
                        title="搜索服务"
                        description={summarizeConfiguredService(config)}
                    >
                        <div className="admin-ops-row-control">
                            {hasConfiguredService && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={loading || cardBusy ||
                                        cardTesting}
                                    onClick={() => void handleCardTest()}
                                >
                                    <Play
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>
                                        {cardTesting ? "测试中…" : "测试"}
                                    </span>
                                </Button>
                            )}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={loading || cardBusy || cardTesting}
                                onClick={() => openConfigDialog(false)}
                            >
                                <SlidersHorizontal
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>
                                    {hasConfiguredService
                                        ? "配置"
                                        : "配置搜索源"}
                                </span>
                            </Button>
                        </div>
                    </AdminOpsRow>

                    {(cardError || cardTestResult) && (
                        <div className="admin-web-search-inline-banner">
                            {cardError && (
                                <StatusBanner tone="error" density="compact">
                                    {cardError}
                                </StatusBanner>
                            )}
                            {cardTestResult && (
                                <StatusBanner
                                    tone={cardTestResult.ok
                                        ? "success"
                                        : "error"}
                                    density="compact"
                                >
                                    {cardTestResult.message}
                                </StatusBanner>
                            )}
                        </div>
                    )}
                </div>
            </AdminOpsCard>

            <Dialog
                open={dialogOpen}
                onOpenChange={(nextOpen) => {
                    if (!nextOpen && !dialogBusy) {
                        setDialogOpen(false);
                    }
                }}
            >
                <DialogContent aria-label="配置联网搜索">
                    <DialogHeader>
                        <DialogTitle>配置联网搜索</DialogTitle>
                    </DialogHeader>
                    <form onSubmit={(e) => void handleDialogSave(e)} noValidate>
                        <FormFields>
                            <FormField label="搜索源">
                                <RadioGroup
                                    variant="segmented"
                                    aria-label="选择搜索源"
                                    className="admin-web-search-dialog-tabs"
                                    disabled={dialogBusy}
                                    value={providerType}
                                    onValueChange={(next) => {
                                        setProviderType(
                                            next as WebSearchProviderType,
                                        );
                                        setDialogError("");
                                        setDialogTestResult(null);
                                    }}
                                >
                                    {WEB_SEARCH_PROVIDER_TYPES.map((t) => {
                                        const isActiveLive = Boolean(
                                            config?.enabled &&
                                                config.providerType === t,
                                        );
                                        return (
                                            <Tooltip key={t} delay={250}>
                                                <TooltipTrigger
                                                    render={
                                                        <RadioGroupItem
                                                            value={t}
                                                            className="admin-web-search-dialog-tab"
                                                        >
                                                            {isActiveLive && (
                                                                <span
                                                                    className="admin-web-search-active-dot"
                                                                    aria-hidden="true"
                                                                />
                                                            )}
                                                            <span>
                                                                {WEB_SEARCH_PROVIDER_SHORT_LABELS[
                                                                    t
                                                                ]}
                                                            </span>
                                                        </RadioGroupItem>
                                                    }
                                                />
                                                <TooltipContent side="top">
                                                    {isActiveLive
                                                        ? `${WEB_SEARCH_PROVIDER_TOOLTIPS[t]} · 当前生效`
                                                        : WEB_SEARCH_PROVIDER_TOOLTIPS[
                                                            t
                                                        ]}
                                                </TooltipContent>
                                            </Tooltip>
                                        );
                                    })}
                                </RadioGroup>
                            </FormField>

                            {providerType === "searxng" && (
                                <FormField
                                    label="服务地址"
                                    labelFor="admin-ws-dialog-base-url"
                                >
                                    <Input
                                        id="admin-ws-dialog-base-url"
                                        placeholder="http://searxng:8080"
                                        value={baseUrl}
                                        disabled={dialogBusy}
                                        onChange={(e) =>
                                            setBaseUrl(e.target.value)}
                                    />
                                </FormField>
                            )}

                            {providerType === "google_cse" && (
                                <FormField
                                    label="搜索引擎 ID（CX）"
                                    labelFor="admin-ws-dialog-google-cx"
                                >
                                    <Input
                                        id="admin-ws-dialog-google-cx"
                                        placeholder="请输入 CX"
                                        value={googleCseCx}
                                        disabled={dialogBusy}
                                        onChange={(e) =>
                                            setGoogleCseCx(e.target.value)}
                                    />
                                </FormField>
                            )}

                            <FormField
                                label={providerType === "searxng"
                                    ? "访问令牌（可选）"
                                    : "API Key"}
                                labelFor="admin-ws-dialog-api-key"
                                hint={reusingSavedKey
                                    ? `已保存密钥（${config?.apiKeyMasked || "********"}）`
                                    : undefined}
                            >
                                <SecretInput
                                    key={`${providerType}-${dialogOpen}`}
                                    id="admin-ws-dialog-api-key"
                                    autoComplete="off"
                                    disabled={dialogBusy}
                                    value={apiKey}
                                    onChange={(e) => setApiKey(e.target.value)}
                                    placeholder={reusingSavedKey
                                        ? "留空保留当前密钥"
                                        : providerType === "searxng"
                                        ? undefined
                                        : "请输入 API Key"}
                                    showLabel="显示密钥"
                                    hideLabel="隐藏密钥"
                                />
                            </FormField>

                            {dialogError && (
                                <StatusBanner tone="error" density="compact">
                                    {dialogError}
                                </StatusBanner>
                            )}

                            {dialogTestResult && (
                                <StatusBanner
                                    tone={dialogTestResult.ok
                                        ? "success"
                                        : "error"}
                                    density="compact"
                                >
                                    {dialogTestResult.message}
                                </StatusBanner>
                            )}
                        </FormFields>

                        <DialogFooter className="admin-web-search-dialog-footer">
                            <div className="admin-web-search-dialog-footer-left">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={dialogBusy}
                                    onClick={() => void handleDialogTest()}
                                >
                                    <Play
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>
                                        {dialogTesting ? "测试中…" : "测试连接"}
                                    </span>
                                </Button>
                                {config?.source === "db" && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={dialogBusy}
                                        onClick={() =>
                                            setConfirmClearOpen(true)}
                                    >
                                        <Trash2
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>清除</span>
                                    </Button>
                                )}
                            </div>
                            <div className="admin-web-search-dialog-footer-right">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={dialogBusy}
                                    onClick={() => setDialogOpen(false)}
                                >
                                    取消
                                </Button>
                                <Button
                                    type="submit"
                                    variant="default"
                                    size="sm"
                                    disabled={dialogBusy}
                                >
                                    {dialogSaving ? "保存中…" : "保存"}
                                </Button>
                            </div>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            <ConfirmAlertDialog
                open={confirmClearOpen}
                onOpenChange={setConfirmClearOpen}
                title="清除外置搜索配置？"
                description="将删除已保存的搜索源与密钥；若存在 SEARXNG_URL 环境变量将自动回退。"
                confirmLabel={clearing ? "清除中…" : "清除"}
                agentConfirm="永久清除数据库中保存的外置联网搜索配置"
                busy={clearing}
                onConfirm={() => void handleClear()}
            />
        </>
    );
}
