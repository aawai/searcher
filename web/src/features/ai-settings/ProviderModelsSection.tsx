import {
    Collapsible,
    CollapsiblePanel,
    CollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import {
    ChevronDown,
    ChevronRight,
    Eye,
    EyeOff,
    MoreHorizontal,
    Pencil,
    Power,
    PowerOff,
    RefreshCw,
    SlidersHorizontal,
    Star,
    Trash2,
} from "lucide-react";
import { useAiPolicy } from "../ask/ai-access.tsx";
import type { AiModelDto, AiProviderDto } from "@shared/ai/types.ts";
import { effectiveCapability } from "@shared/ai/capability.ts";
import { resolveEffectiveCapability } from "@shared/ai/model-capabilities.ts";
import { Badge } from "../../components/ui/badge.tsx";
import { Button, buttonVariants } from "../../components/ui/button.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    SearchField,
    SettingsCard,
    SettingsRow,
} from "../../components/searcher/semantic.tsx";
import { sortProviderModels } from "../../app/ai-settings-models.ts";
import {
    buildModelCapabilitySummary,
    describeReasoning,
    filterProviderModels,
    isModelUsable,
    MODEL_FILTER_THRESHOLD,
} from "./ai-settings-helpers.ts";

interface ProviderModelsSectionProps {
    provider: AiProviderDto;
    models: readonly AiModelDto[];
    manageable: boolean;
    collapsed: boolean;
    filterValue: string;
    working: boolean;
    isBatchBusy: boolean;
    isDeleting: boolean;
    pendingModelIds: ReadonlySet<string>;
    onToggleCollapse: (providerId: string) => void;
    onFilterChange: (providerId: string, value: string) => void;
    onEditProvider: (provider: AiProviderDto, action?: "manual" | "review") => void;
    onToggleProviderEnabled: (provider: AiProviderDto) => void;
    onRefreshProvider: (providerId: string) => void;
    onDeleteProvider: (provider: AiProviderDto) => void;
    onToggleModelEnabled: (
        provider: AiProviderDto,
        model: AiModelDto,
        checked: boolean,
    ) => void;
    onToggleModelVisible: (model: AiModelDto, checked: boolean) => void;
    onSetDefaultModel: (modelId: string) => void;
    onBatchToggleModels: (
        provider: AiProviderDto,
        targetModels: AiModelDto[],
        enable: boolean,
    ) => void;
    onOpenModelConfig: (model: AiModelDto) => void;
}

export function ProviderModelsSection({
    provider,
    models,
    manageable,
    collapsed,
    filterValue,
    working,
    isBatchBusy,
    isDeleting,
    pendingModelIds,
    onToggleCollapse,
    onFilterChange,
    onEditProvider,
    onToggleProviderEnabled,
    onRefreshProvider,
    onDeleteProvider,
    onToggleModelEnabled,
    onToggleModelVisible,
    onSetDefaultModel,
    onBatchToggleModels,
    onOpenModelConfig,
}: ProviderModelsSectionProps) {
    const { can, authorize } = useAiPolicy();
    const canSetDefault = can("models", "write");
    const providerModels = sortProviderModels(models, provider.scope);
    const usableCount = providerModels.reduce((count, model) => {
        const usable = provider.enabled
            ? effectiveCapability(model, "chat") || effectiveCapability(model, "imageGeneration") || effectiveCapability(model, "imageEditing")
            : isModelUsable(model);
        return usable ? count + 1 : count;
    }, 0);
    const showToolbar = providerModels.length > MODEL_FILTER_THRESHOLD;
    const filteredModels = filterProviderModels(providerModels, filterValue);
    const panelId = `ai-provider-panel-${provider.id}`;
    const providerDisabled = !provider.enabled;

    const renderModelRow = (model: AiModelDto) => {
        const capability = resolveEffectiveCapability(
            model.metadataJson,
            model.modelId,
        );
        const reasoning = describeReasoning(capability);
        const modelPending = pendingModelIds.has(model.id) || isBatchBusy;
        const usable = isModelUsable(model);
        const isDefault = Boolean(model.isDefault && usable);
        const effectiveEnabled =
            provider.scope === "user"
                ? model.enabled && model.visibleToUsers
                : model.enabled;
        const hasManualConfig =
            model.reasoningCapabilitySource === "manual" ||
            Boolean(
                model.nativeWebSearchMode &&
                model.nativeWebSearchMode !== "disabled",
            );

        const metaParts: string[] = [];
        if (model.deprecated) metaParts.push("已弃用");
        if (model.manual) metaParts.push("手动添加");
        if (model.missing) metaParts.push("目录缺席，已停止派发");
        if (manageable && canSetDefault && model.chatSuggestion) metaParts.push("能力建议待确认");
        if (model.alias) metaParts.push("别名：" + model.alias);
        const baseSummary = buildModelCapabilitySummary(model);
        if (baseSummary) metaParts.push(baseSummary);
        if (model.suggestedImageGeneration) metaParts.push("生成图片待确认");
        else if (!(model.supportsText && model.supportsStreaming) && !model.supportsImageGeneration && !model.supportsImageEditing)
            metaParts.push("无可用对话或图片用途");
        if (model.supportsReasoning) {
            metaParts.push(reasoning.label);
        }
        if (
            model.nativeWebSearchMode &&
            model.nativeWebSearchMode !== "disabled"
        ) {
            metaParts.push(
                model.nativeWebSearchMode === "gemini_native"
                    ? "Gemini 联网"
                    : "Responses 联网",
            );
        }

        const failed = Object.values(model.capabilityStates ?? {}).filter(
            (s) => s.declared && s.status === "failed",
        ).length;
        if (failed) metaParts.push(failed + " 项验证失败");
        const controlsDisabled = modelPending || working || providerDisabled;

        return (
            <div
                key={model.id}
                className="ai-model-row relative flex flex-row items-center justify-between gap-3 px-[var(--space-card-padding)] py-2 min-w-0"
                data-pending={modelPending || undefined}
                data-inactive={!usable || providerDisabled || undefined}
            >
                <div className="ai-model-identity flex flex-col gap-px flex-auto min-w-0">
                    <div className="ai-model-title-line flex items-center flex-wrap gap-x-2 gap-y-1 min-w-0">
                        <span className="ai-model-name font-medium text-[var(--foreground)] [overflow-wrap:anywhere]">
                            {model.displayName}
                        </span>
                        {model.displayName !== model.modelId && (
                            <span className="ai-model-subid font-mono text-[var(--muted)] [overflow-wrap:anywhere]">
                                {model.modelId}
                            </span>
                        )}
                        {(!manageable || !canSetDefault) && isDefault && (
                            <Badge variant="secondary">默认</Badge>
                        )}
                        {manageable &&
                            provider.scope === "system" &&
                            model.enabled &&
                            !model.visibleToUsers && (
                                <Badge variant="secondary">仅管理员</Badge>
                            )}
                    </div>
                    {metaParts.length > 0 && (
                        <div
                            className="ai-model-meta text-[var(--muted)] tabular-nums [overflow-wrap:anywhere]"
                            title={reasoning.title}
                        >
                            {metaParts.join(" · ")}
                        </div>
                    )}
                </div>

                <div className="ai-model-actions inline-flex items-center gap-1.5 shrink-0">
                    {manageable && canSetDefault && model.supportsText && model.supportsStreaming && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size={isDefault ? "sm" : "icon"}
                                        className="ai-model-default-btn"
                                        data-active={isDefault || undefined}
                                        aria-pressed={isDefault}
                                        aria-label={`设为本服务商默认 ${model.displayName}`}
                                        disabled={
                                            !usable ||
                                            controlsDisabled ||
                                            !effectiveCapability(model, "chat")
                                        }
                                        onClick={async () => {
                                            if (!isDefault && await authorize("write")) {
                                                onSetDefaultModel(model.id);
                                            }
                                        }}
                                    >
                                        <ChromeIcon
                                            name="star"
                                            fallback={Star}
                                            size="1em"
                                            className="icon-sm"
                                            fill={
                                                isDefault
                                                    ? "currentColor"
                                                    : "none"
                                            }
                                            aria-hidden="true"
                                        />
                                        {isDefault && <span>默认</span>}
                                    </Button>
                                }
                            />
                            <TooltipContent>
                                {isDefault ? "默认模型" : "设为默认"}
                            </TooltipContent>
                        </Tooltip>
                    )}

                    {manageable && provider.scope === "system" && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="ai-model-icon-btn"
                                        data-dim={
                                            !model.visibleToUsers ||
                                            undefined
                                        }
                                        aria-pressed={model.visibleToUsers}
                                        aria-label={`对用户可见 ${model.displayName}`}
                                        disabled={controlsDisabled}
                                        onClick={() =>
                                            onToggleModelVisible(
                                                model,
                                                !model.visibleToUsers,
                                            )
                                        }
                                    >
                                        {model.visibleToUsers ? (
                                            <ChromeIcon
                                                name="eye"
                                                fallback={Eye}
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        ) : (
                                            <ChromeIcon
                                                name="eye-off"
                                                fallback={EyeOff}
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        )}
                                    </Button>
                                }
                            />
                            <TooltipContent>
                                {model.visibleToUsers
                                    ? "所有用户可见"
                                    : "仅管理员可见"}
                            </TooltipContent>
                        </Tooltip>
                    )}

                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="ai-model-icon-btn ai-model-config-btn"
                                    aria-label={`能力设置 ${model.displayName}`}
                                    disabled={modelPending || working}
                                    onClick={() => onOpenModelConfig(model)}
                                >
                                    <SlidersHorizontal
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    {hasManualConfig && (
                                        <span
                                            className="ai-model-config-dot absolute top-1 right-1 w-[5px] h-[5px] rounded-[var(--radius-pill)] bg-[var(--accent)] pointer-events-none"
                                            aria-hidden="true"
                                        />
                                    )}
                                </Button>
                            }
                        />
                        <TooltipContent>{manageable && canSetDefault ? "能力设置" : "查看模型能力"}</TooltipContent>
                    </Tooltip>

                    {manageable && (
                        <Switch
                            aria-label={`启用 ${model.displayName}`}
                            checked={effectiveEnabled}
                            disabled={controlsDisabled}
                            onCheckedChange={(checked) =>
                                onToggleModelEnabled(provider, model, checked)
                            }
                        />
                    )}
                </div>
            </div>
        );
    };

    return (
        <Collapsible
            open={!collapsed}
            onOpenChange={() => onToggleCollapse(provider.id)}
            render={
                <section
                    className="ai-provider-section flex flex-col min-w-0"
                    data-disabled={providerDisabled || undefined}
                />
            }
        >
            <SettingsCard className="ai-provider-card">
                <header
                    className="ai-provider-header flex items-center justify-between gap-3 px-[var(--space-card-padding)] py-2.5 min-w-0"
                    data-collapsed={collapsed || undefined}
                >
                    <CollapsibleTrigger className="ai-provider-collapse-btn flex items-start gap-2 flex-auto min-w-0 px-1.5 py-1 border-0 rounded-[var(--control-radius)] bg-transparent text-[var(--foreground)] text-start cursor-pointer">
                        <span className="ai-provider-chevron-wrap inline-flex items-center justify-center shrink-0">
                            {collapsed ? (
                                <ChevronRight
                                    size="1em"
                                    className="icon-sm ai-provider-chevron text-[var(--muted)]"
                                    aria-hidden="true"
                                />
                            ) : (
                                <ChevronDown
                                    size="1em"
                                    className="icon-sm ai-provider-chevron text-[var(--muted)]"
                                    aria-hidden="true"
                                />
                            )}
                        </span>
                        <span className="ai-provider-header-copy flex flex-col gap-[var(--space-half)] flex-auto min-w-0">
                            <span className="ai-provider-title-row flex items-center flex-wrap gap-x-2 gap-y-1 min-w-0">
                                <h3 className="ai-provider-title m-0 font-semibold text-[var(--foreground)] [overflow-wrap:anywhere]">
                                    {provider.name}
                                </h3>
                                <span className="ai-provider-badges inline-flex items-center flex-wrap gap-1">
                                    <Badge variant="secondary">
                                        {provider.scope === "system"
                                            ? "系统共享"
                                            : "个人"}
                                    </Badge>
                                    {provider.manualOnly && <Badge variant="secondary">手动添加</Badge>}
                                    {provider.sharedUsagePending && <Badge variant="secondary">新付费用途待管理员确认</Badge>}
                                    {providerDisabled && (
                                        <Badge variant="destructive">
                                            已禁用
                                        </Badge>
                                    )}
                                </span>
                                <span className="ai-provider-count text-[var(--muted)] tabular-nums whitespace-nowrap">
                                    {providerDisabled
                                        ? `${usableCount} / ${providerModels.length} 已选`
                                        : `${usableCount} / ${providerModels.length} 可用`}
                                </span>
                            </span>
                            <span className="ai-provider-meta text-[var(--muted)] tabular-nums truncate">
                                {`${provider.baseUrl} · ${provider.authMode === "none" ? "本机免认证" : "Key " + provider.apiKeyMasked}`}
                            </span>
                        </span>
                    </CollapsibleTrigger>

                    {manageable && (
                        <div className="ai-provider-header-actions inline-flex items-center gap-2 shrink-0">
                            <Switch
                                aria-label={`启用服务商 ${provider.name}`}
                                checked={provider.enabled}
                                disabled={working || isBatchBusy}
                                onCheckedChange={() =>
                                    onToggleProviderEnabled(provider)
                                }
                            />
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    id={"provider-menu-" + provider.id}
                                    className={buttonVariants({
                                        variant: "ghost",
                                        size: "icon",
                                        className:
                                            "ai-provider-menu-btn shrink-0",
                                    })}
                                    aria-label={`服务商操作：${provider.name}`}
                                    disabled={working || isBatchBusy}
                                >
                                    <MoreHorizontal
                                        size="1em"
                                        className="icon-md"
                                    />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent>
                                    {canSetDefault && !provider.manualOnly && (
                                        <DropdownMenuItem onClick={() => onEditProvider(provider, "review")}>
                                            重新识别
                                        </DropdownMenuItem>
                                    )}
                                    {canSetDefault && (
                                        <DropdownMenuItem onClick={() => onEditProvider(provider, "manual")}>
                                            手动添加模型
                                        </DropdownMenuItem>
                                    )}
                                    {!provider.manualOnly && <DropdownMenuItem
                                        disabled={working}
                                        onClick={() =>
                                            onRefreshProvider(provider.id)
                                        }
                                    >
                                        <RefreshCw
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>刷新模型</span>
                                    </DropdownMenuItem>}
                                    <DropdownMenuItem
                                        onClick={() => onEditProvider(provider)}
                                    >
                                        <Pencil
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>编辑</span>
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        disabled={working}
                                        onClick={() =>
                                            onToggleProviderEnabled(provider)
                                        }
                                    >
                                        {provider.enabled ? (
                                            <PowerOff
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        ) : (
                                            <Power
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        )}
                                        <span>
                                            {provider.enabled ? "禁用" : "启用"}
                                        </span>
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="destructive"
                                        disabled={working || isDeleting}
                                        onClick={() =>
                                            onDeleteProvider(provider)
                                        }
                                    >
                                        <Trash2
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>删除</span>
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                    )}
                </header>

                <CollapsiblePanel
                    id={panelId}
                    className="ai-provider-card-body"
                    data-provider-disabled={providerDisabled || undefined}
                >
                    {showToolbar && (
                        <div className="ai-model-toolbar flex items-center flex-wrap gap-2 px-[var(--space-card-padding)] py-2 bg-[var(--surface)]">
                            <SearchField
                                wrapperClassName="ai-model-search flex-[1_1_180px] min-w-0"
                                value={filterValue}
                                onValueChange={(value) =>
                                    onFilterChange(provider.id, value)
                                }
                                placeholder="筛选模型…"
                                aria-label={`筛选 ${provider.name} 的模型`}
                                clearLabel={`清除 ${provider.name} 的筛选`}
                            />
                            {manageable && (
                                <div className="ai-model-batch-actions inline-flex items-center flex-wrap gap-1 shrink-0">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={
                                            working ||
                                            isBatchBusy ||
                                            providerDisabled ||
                                            filteredModels.length === 0
                                        }
                                        onClick={() =>
                                            onBatchToggleModels(
                                                provider,
                                                filteredModels,
                                                true,
                                            )
                                        }
                                    >
                                        全部启用
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={
                                            working ||
                                            isBatchBusy ||
                                            providerDisabled ||
                                            filteredModels.length === 0
                                        }
                                        onClick={() =>
                                            onBatchToggleModels(
                                                provider,
                                                filteredModels,
                                                false,
                                            )
                                        }
                                    >
                                        全部停用
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}

                    {providerModels.length === 0 ? (
                        <SettingsRow title="暂无模型">
                            {manageable && (!provider.manualOnly || canSetDefault) && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={working}
                                    onClick={() => provider.manualOnly
                                        ? onEditProvider(provider, "manual")
                                        : onRefreshProvider(provider.id)}
                                >
                                    {provider.manualOnly ? "手动添加模型" : "刷新"}
                                </Button>
                            )}
                        </SettingsRow>
                    ) : filteredModels.length === 0 ? (
                        <div className="ai-empty-row flex items-center justify-between gap-3 px-[var(--space-card-padding)] py-3 text-[var(--muted)]">
                            <span>无匹配模型</span>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => onFilterChange(provider.id, "")}
                            >
                                清除筛选
                            </Button>
                        </div>
                    ) : (
                        <div className="ai-model-list">
                            {filteredModels.map(renderModelRow)}
                        </div>
                    )}
                </CollapsiblePanel>
            </SettingsCard>
        </Collapsible>
    );
}
