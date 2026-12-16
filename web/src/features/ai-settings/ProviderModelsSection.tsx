import {
    Collapsible,
    CollapsiblePanel,
    CollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import {
    ChevronDown,
    ChevronRight,
    MoreHorizontal,
    Pencil,
    Power,
    PowerOff,
    RefreshCw,
    SlidersHorizontal,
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
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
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
    const activeDefaultId =
        providerModels.find((model) => model.isDefault && isModelUsable(model))
            ?.id ?? null;

    const renderModelRow = (model: AiModelDto) => {
        const reasoning = describeReasoning(
            resolveEffectiveCapability(model.metadataJson, model.modelId),
        );
        const modelPending = pendingModelIds.has(model.id) || isBatchBusy;
        const usable = isModelUsable(model);
        const effectiveEnabled = provider.scope === "user"
            ? model.enabled && model.visibleToUsers
            : model.enabled;
        const summary = buildModelCapabilitySummary(model);

        return (
            <div
                key={model.id}
                className="ai-model-row"
                data-pending={modelPending || undefined}
                data-inactive={!usable || !provider.enabled || undefined}
            >
                <div className="ai-model-head">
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
                            {!manageable && model.isDefault && (
                                <Badge variant="secondary">默认</Badge>
                            )}
                            {manageable &&
                                provider.scope === "system" &&
                                model.enabled &&
                                !model.visibleToUsers && (
                                <Badge variant="secondary">
                                    仅管理员可见
                                </Badge>
                            )}
                        </div>
                        <div className="ai-model-meta">
                            {summary}
                            {summary && " · "}
                            <span title={reasoning.title}>
                                {reasoning.label}
                            </span>
                            {model.nativeWebSearchMode &&
                                model.nativeWebSearchMode !== "disabled" && (
                                <>
                                    {" · "}
                                    <span>
                                        {model.nativeWebSearchMode ===
                                                "gemini_native"
                                            ? "原生联网（Gemini）"
                                            : "原生联网（Responses）"}
                                    </span>
                                </>
                            )}
                        </div>
                    </div>
                </div>
                {manageable && (
                    <div className="ai-model-controls">
                        <label
                            className="ai-model-toggle"
                            data-disabled={modelPending || undefined}
                        >
                            <Switch
                                aria-label={`启用 ${model.displayName}`}
                                checked={effectiveEnabled}
                                disabled={modelPending || working}
                                onCheckedChange={(checked) =>
                                    onToggleModelEnabled(
                                        provider,
                                        model,
                                        checked,
                                    )}
                            />
                            <span>启用</span>
                        </label>
                        {provider.scope === "system" && (
                            <label
                                className="ai-model-toggle"
                                data-disabled={modelPending || undefined}
                            >
                                <Switch
                                    aria-label={`对用户可见 ${model.displayName}`}
                                    checked={model.visibleToUsers}
                                    disabled={modelPending || working}
                                    onCheckedChange={(checked) =>
                                        onToggleModelVisible(model, checked)}
                                />
                                <span>对用户可见</span>
                            </label>
                        )}
                        <RadioGroupItem
                            value={model.id}
                            disabled={!usable || modelPending || working}
                            className="ai-model-default-radio"
                            aria-label={`设为本服务商默认 ${model.displayName}`}
                        >
                            默认
                        </RadioGroupItem>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="ai-model-reasoning-btn"
                            disabled={modelPending || working}
                            onClick={() => onOpenModelConfig(model)}
                        >
                            <SlidersHorizontal
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>能力设置</span>
                        </Button>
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
                    data-disabled={!provider.enabled || undefined}
                />
            }
        >
            <header className="ai-provider-header">
                <CollapsibleTrigger className="ai-provider-collapse-btn">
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
                    <h3 className="ai-provider-title">{provider.name}</h3>
                    <span className="ai-provider-badges">
                        <Badge variant="secondary">
                            {provider.scope === "system" ? "系统共享" : "个人"}
                        </Badge>
                        {!provider.enabled && (
                            <Badge variant="destructive">已禁用</Badge>
                        )}
                    </span>
                    <span className="ai-provider-count">
                        {`${usableCount} / ${providerModels.length} 可用`}
                    </span>
                </CollapsibleTrigger>

                {manageable && (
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
                            <MoreHorizontal size="1em" className="icon-md" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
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
                                        ? "禁用服务商"
                                        : "启用服务商"}
                                </span>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                disabled={working}
                                onClick={() => onRefreshProvider(provider.id)}
                            >
                                <RefreshCw
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>刷新模型</span>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                variant="destructive"
                                disabled={working || isDeleting}
                                onClick={() => onDeleteProvider(provider)}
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
                )}
            </header>

            <CollapsiblePanel
                render={<SettingsCard id={panelId} className="ai-provider-card" />}
            >
                    {!provider.enabled && (
                        <div className="ai-provider-disabled-banner">
                            <span>该服务商已禁用，其模型暂不可用</span>
                            {manageable && (
                                <div className="ai-provider-disabled-banner-actions">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={working}
                                        onClick={() =>
                                            onEditProvider(provider)}
                                    >
                                        编辑
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="default"
                                        size="sm"
                                        disabled={working}
                                        onClick={() =>
                                            onToggleProviderEnabled(provider)}
                                    >
                                        启用
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}

                    {showToolbar && (
                        <div className="ai-model-toolbar">
                            <SearchField
                                wrapperClassName="ai-model-search"
                                value={filterValue}
                                onValueChange={(value) =>
                                    onFilterChange(provider.id, value)}
                                placeholder="筛选模型名称或 ID…"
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
                                <span>没有匹配的模型</span>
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
                        : manageable
                        ? (
                            <RadioGroup
                                variant="rows"
                                aria-label={`${provider.name} 默认模型（本服务商）`}
                                value={activeDefaultId}
                                onValueChange={(modelId) =>
                                    onSetDefaultModel(String(modelId))}
                            >
                                {filteredModels.map(renderModelRow)}
                            </RadioGroup>
                        )
                        : (
                            <div>
                                {filteredModels.map(renderModelRow)}
                            </div>
                        )}
            </CollapsiblePanel>

            <p className="settings-group-footer">
                <span className="ai-provider-meta">
                    {`${provider.baseUrl} · Key ${provider.apiKeyMasked}`}
                </span>
            </p>
        </Collapsible>
    );
}
