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
import type {
    AiModelDto,
    AiProviderDto,
} from "@shared/ai/types.ts";
import { resolveEffectiveCapability } from "@shared/ai/model-capabilities.ts";
import { Badge } from "../../components/ui/badge.tsx";
import { Button, buttonVariants } from "../../components/ui/button.tsx";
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
    onEditProvider: (provider: AiProviderDto) => void;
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
    const providerModels = sortProviderModels(models, provider.scope);
    const usableCount = providerModels.filter(isModelUsable).length;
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
        const effectiveEnabled = provider.scope === "user"
            ? model.enabled && model.visibleToUsers
            : model.enabled;
        const hasManualConfig = model.reasoningCapabilitySource === "manual" ||
            Boolean(
                model.nativeWebSearchMode &&
                    model.nativeWebSearchMode !== "disabled",
            );

        const metaParts: string[] = [];
        const baseSummary = buildModelCapabilitySummary(model);
        if (baseSummary) metaParts.push(baseSummary);
        if (capability.supportsReasoning) {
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

        const controlsDisabled = modelPending || working || providerDisabled;

        return (
            <div
                key={model.id}
                className="ai-model-row"
                data-pending={modelPending || undefined}
                data-inactive={!usable || providerDisabled || undefined}
            >
                <div className="ai-model-identity">
                    <div className="ai-model-title-line">
                        <span className="ai-model-name">
                            {model.displayName}
                        </span>
                        {model.displayName !== model.modelId && (
                            <span className="ai-model-subid">
                                {model.modelId}
                            </span>
                        )}
                        {!manageable && isDefault && (
                            <Badge variant="secondary">默认</Badge>
                        )}
                        {manageable &&
                            provider.scope === "system" &&
                            model.enabled &&
                            !model.visibleToUsers && (
                            <Badge variant="secondary">
                                仅管理员
                            </Badge>
                        )}
                    </div>
                    {metaParts.length > 0 && (
                        <div className="ai-model-meta" title={reasoning.title}>
                            {metaParts.join(" · ")}
                        </div>
                    )}
                </div>

                {manageable && (
                    <div className="ai-model-actions">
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
                                        disabled={!usable || controlsDisabled}
                                        onClick={() => {
                                            if (!isDefault) {
                                                onSetDefaultModel(model.id);
                                            }
                                        }}
                                    >
                                        <Star
                                            size="1em"
                                            className="icon-sm"
                                            fill={isDefault
                                                ? "currentColor"
                                                : "none"}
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

                        {provider.scope === "system" && (
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="ai-model-icon-btn"
                                            data-dim={!model.visibleToUsers ||
                                                undefined}
                                            aria-pressed={model.visibleToUsers}
                                            aria-label={`对用户可见 ${model.displayName}`}
                                            disabled={controlsDisabled}
                                            onClick={() =>
                                                onToggleModelVisible(
                                                    model,
                                                    !model.visibleToUsers,
                                                )}
                                        >
                                            {model.visibleToUsers
                                                ? (
                                                    <Eye
                                                        size="1em"
                                                        className="icon-sm"
                                                        aria-hidden="true"
                                                    />
                                                )
                                                : (
                                                    <EyeOff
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
                                        disabled={controlsDisabled}
                                        onClick={() => onOpenModelConfig(model)}
                                    >
                                        <SlidersHorizontal
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        {hasManualConfig && (
                                            <span
                                                className="ai-model-config-dot"
                                                aria-hidden="true"
                                            />
                                        )}
                                    </Button>
                                }
                            />
                            <TooltipContent>能力设置</TooltipContent>
                        </Tooltip>

                        <Switch
                            aria-label={`启用 ${model.displayName}`}
                            checked={effectiveEnabled}
                            disabled={controlsDisabled}
                            onCheckedChange={(checked) =>
                                onToggleModelEnabled(
                                    provider,
                                    model,
                                    checked,
                                )}
                        />
                    </div>
                )}
            </div>
        );
    };

    return (
        <Collapsible
            open={!collapsed}
            onOpenChange={() => onToggleCollapse(provider.id)}
            render={
                <section
                    className="ai-provider-section"
                    data-disabled={providerDisabled || undefined}
                />
            }
        >
            <SettingsCard className="ai-provider-card">
                <header
                    className="ai-provider-header"
                    data-collapsed={collapsed || undefined}
                >
                    <CollapsibleTrigger className="ai-provider-collapse-btn">
                        <span className="ai-provider-chevron-wrap">
                            {collapsed
                                ? (
                                    <ChevronRight
                                        size="1em"
                                        className="icon-sm ai-provider-chevron"
                                        aria-hidden="true"
                                    />
                                )
                                : (
                                    <ChevronDown
                                        size="1em"
                                        className="icon-sm ai-provider-chevron"
                                        aria-hidden="true"
                                    />
                                )}
                        </span>
                        <span className="ai-provider-header-copy">
                            <span className="ai-provider-title-row">
                                <h3 className="ai-provider-title">
                                    {provider.name}
                                </h3>
                                <span className="ai-provider-badges">
                                    <Badge variant="secondary">
                                        {provider.scope === "system"
                                            ? "系统共享"
                                            : "个人"}
                                    </Badge>
                                    {providerDisabled && (
                                        <Badge variant="destructive">
                                            已禁用
                                        </Badge>
                                    )}
                                </span>
                                <span className="ai-provider-count">
                                    {providerDisabled
                                        ? `${usableCount} / ${providerModels.length} 已选`
                                        : `${usableCount} / ${providerModels.length} 可用`}
                                </span>
                            </span>
                            <span className="ai-provider-meta">
                                {`${provider.baseUrl} · Key ${provider.apiKeyMasked}`}
                            </span>
                        </span>
                    </CollapsibleTrigger>

                    {manageable && (
                        <div className="ai-provider-header-actions">
                            <Switch
                                aria-label={`启用服务商 ${provider.name}`}
                                checked={provider.enabled}
                                disabled={working || isBatchBusy}
                                onCheckedChange={() =>
                                    onToggleProviderEnabled(provider)}
                            />
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    id={"provider-menu-" + provider.id}
                                    className={buttonVariants({
                                        variant: "ghost",
                                        size: "icon",
                                        className: "ai-provider-menu-btn",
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
                                    <DropdownMenuItem
                                        disabled={working}
                                        onClick={() =>
                                            onRefreshProvider(provider.id)}
                                    >
                                        <RefreshCw
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>刷新模型</span>
                                    </DropdownMenuItem>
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
                                            onToggleProviderEnabled(provider)}
                                    >
                                        {provider.enabled
                                            ? (
                                                <PowerOff
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                            )
                                            : (
                                                <Power
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                            )}
                                        <span>
                                            {provider.enabled
                                                ? "禁用"
                                                : "启用"}
                                        </span>
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="destructive"
                                        disabled={working || isDeleting}
                                        onClick={() =>
                                            onDeleteProvider(provider)}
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
                        <div className="ai-model-toolbar">
                            <SearchField
                                wrapperClassName="ai-model-search"
                                value={filterValue}
                                onValueChange={(value) =>
                                    onFilterChange(provider.id, value)}
                                placeholder="筛选模型…"
                                aria-label={`筛选 ${provider.name} 的模型`}
                                clearLabel={`清除 ${provider.name} 的筛选`}
                            />
                            {manageable && (
                                <div className="ai-model-batch-actions">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={working ||
                                            isBatchBusy ||
                                            providerDisabled ||
                                            filteredModels.length === 0}
                                        onClick={() =>
                                            onBatchToggleModels(
                                                provider,
                                                filteredModels,
                                                true,
                                            )}
                                    >
                                        全部启用
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={working ||
                                            isBatchBusy ||
                                            providerDisabled ||
                                            filteredModels.length === 0}
                                        onClick={() =>
                                            onBatchToggleModels(
                                                provider,
                                                filteredModels,
                                                false,
                                            )}
                                    >
                                        全部停用
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}

                    {providerModels.length === 0
                        ? (
                            <SettingsRow title="暂无模型">
                                {manageable && (
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={working}
                                        onClick={() =>
                                            onRefreshProvider(provider.id)}
                                    >
                                        刷新
                                    </Button>
                                )}
                            </SettingsRow>
                        )
                        : filteredModels.length === 0
                        ? (
                            <div className="ai-empty-row">
                                <span>无匹配模型</span>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() =>
                                        onFilterChange(provider.id, "")}
                                >
                                    清除筛选
                                </Button>
                            </div>
                        )
                        : (
                            <div className="ai-model-list">
                                {filteredModels.map(renderModelRow)}
                            </div>
                        )}
                </CollapsiblePanel>
            </SettingsCard>
        </Collapsible>
    );
}
