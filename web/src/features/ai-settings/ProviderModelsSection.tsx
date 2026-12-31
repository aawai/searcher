import { protocols } from "./CatalogEvidence.tsx";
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
    const names = new Map<string, number>();
    const available = new Set<string>();
    for (const model of providerModels) {
        names.set(model.displayName, (names.get(model.displayName) ?? 0) + 1);
        if (provider.enabled
            ? effectiveCapability(model, "chat") || effectiveCapability(model, "imageGeneration") || effectiveCapability(model, "imageEditing")
            : isModelUsable(model)) available.add(model.id);
    }
    const usableCount = available.size;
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
        const usable = !providerDisabled && available.has(model.id);
        const repeated = names.get(model.displayName)! > 1 && model.displayName !== model.modelId;
        const identity = repeated ? model.displayName + " · " + model.modelId : model.displayName;
        const eligibleDefault = !model.missing && (!model.deprecated || model.isDefault) && usable &&
            effectiveCapability(model, "chat") && model.capabilityStates?.chat.automatic !== false;
        const isDefault = model.isDefault && eligibleDefault;
        const effectiveEnabled =
            provider.scope === "user"
                ? model.enabled && model.visibleToUsers
                : model.enabled;
        const fields = Object.values(model.fields ?? {});
        const hasManualConfig = fields.some((item) => item.source === "manual") ||
            model.reasoningCapabilitySource === "manual" ||
            Boolean(
                model.nativeWebSearchMode &&
                model.nativeWebSearchMode !== "disabled",
            );

        const metaParts: string[] = [];
        const status = modelPending ? "更新中…" : model.missing ? "已下架" : providerDisabled ? "服务商已禁用"
            : !model.enabled ? "已停用" : !model.visibleToUsers ? (provider.scope === "system" ? "仅管理员" : "未公开")
            : usable ? "可用" : "不可用";
        if (model.isDefault && !eligibleDefault) metaParts.push("默认对话已失效");
        if (hasManualConfig) metaParts.push("手动配置");
        if (fields.some((item) => item.source === "conflict" || item.conflictingSupportAt !== undefined))
            metaParts.push("能力声明冲突，请核对识别依据");
        if (model.deprecated) metaParts.push("已弃用");
        if (model.manual) metaParts.push("手动添加");
        if (model.missing) metaParts.push("已停止派发，请在能力设置中转为手动模型后再启用");
        if (manageable && canSetDefault && model.chatSuggestion) metaParts.push("能力建议待确认");
        if (model.alias && model.alias !== model.displayName) metaParts.push("别名：" + model.alias);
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
        if (!model.missing && model.enabled && model.visibleToUsers && !providerDisabled) {
            if (model.supportsText && model.supportsStreaming && !eligibleDefault)
                metaParts.push(model.deprecated ? "不可设为新默认" : "对话不可自动选用");
            if (!usable && (model.supportsText && model.supportsStreaming || model.supportsImageGeneration || model.supportsImageEditing))
                metaParts.push("请在能力设置中核对验证记录");
        }
        const controlsDisabled = modelPending || working || providerDisabled;

        return (
            <div
                key={model.id}
                data-ai-model={model.id}
                data-ai-model-id={model.modelId}
                role="group"
                aria-label={identity}
                className="ai-model-row relative flex flex-row items-center justify-between gap-3 px-[var(--space-card-padding)] py-2 min-w-0"
                data-pending={modelPending || undefined}
                data-inactive={!usable || providerDisabled || undefined}
            >
                <div className="ai-model-identity flex flex-col gap-px flex-auto min-w-0">
                    <div className="ai-model-title-line flex items-center flex-wrap gap-x-2 gap-y-1 min-w-0">
                        <span className="ai-model-name font-medium text-[var(--foreground)] [overflow-wrap:anywhere]">
                            {model.displayName}
                        </span>
                        {repeated && (
                            <span className="ai-model-subid font-mono text-[var(--muted)] [overflow-wrap:anywhere]">
                                {model.modelId}
                            </span>
                        )}
                        {(!manageable || !canSetDefault) && isDefault && (
                            <Badge variant="secondary">默认对话</Badge>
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

                <div className="ai-model-actions inline-flex items-center gap-2">
                    <span className="ai-model-status" data-model-status="">{status}</span>
                    {manageable && canSetDefault && !model.missing && model.supportsText && model.supportsStreaming && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size={isDefault ? "sm" : "icon"}
                                        className="ai-model-default-btn"
                                        data-ai-action="default-model"
                                        data-active={isDefault || undefined}
                                        aria-pressed={isDefault}
                                        aria-label={`设为本服务商默认对话 ${identity}`}
                                        disabled={
                                            !eligibleDefault || controlsDisabled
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
                                {isDefault ? "本服务商默认对话" : "设为本服务商默认对话"}
                            </TooltipContent>
                        </Tooltip>
                    )}

                    {manageable && !model.missing && provider.scope === "system" && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="ai-model-icon-btn"
                                        data-ai-action="visible-model"
                                        aria-pressed={model.visibleToUsers}
                                        aria-label={`对用户可见 ${identity}`}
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
                                    data-ai-action="configure-model"
                                    aria-label={`能力设置 ${identity}`}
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
                            aria-label={`启用 ${identity}`}
                            checked={effectiveEnabled}
                            disabled={controlsDisabled || model.missing}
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
                    data-ai-provider={provider.id}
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
                            <span className="ai-provider-meta flex min-w-0 flex-wrap gap-x-2 text-[var(--muted)] tabular-nums [overflow-wrap:anywhere]">
                                <span>{provider.baseUrl}</span>
                                <span>{protocols[provider.protocol ?? "openai-compatible"]} · {provider.authMode === "none" ? "本机免认证" : "Key " + provider.apiKeyMasked}</span>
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
                                    data-ai-action="provider-menu"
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
                                        <DropdownMenuItem data-ai-action="check-models" onClick={() => onEditProvider(provider, "review")}>
                                            检查模型更新
                                        </DropdownMenuItem>
                                    )}
                                    {canSetDefault && (
                                        <DropdownMenuItem onClick={() => onEditProvider(provider, "manual")}>
                                            按 ID 添加
                                        </DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem
                                        data-ai-action="edit-provider"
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
                            {manageable && canSetDefault && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={working}
                                    onClick={() => provider.manualOnly
                                        ? onEditProvider(provider, "manual")
                                        : onEditProvider(provider, "review")}
                                >
                                    {provider.manualOnly ? "按 ID 添加" : "检查模型更新"}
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
