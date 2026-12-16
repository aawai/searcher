import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import type {
    AiModelDto,
    AiProviderDto,
    NativeWebSearchMode,
} from "@shared/ai/types.ts";
import type { ReasoningOverride } from "@shared/ai/model-capabilities.ts";
import type { PageHost } from "./page-host.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import { api, json } from "../lib/api.ts";
import { notifyAiModelsChanged } from "../features/omnibox/useAiModels.ts";
import { errorMessage, useAppState } from "./state.tsx";
import {
    ConfirmAlertDialog,
    useAutoClear,
    useLastDefined,
} from "./shared-ui.tsx";
import { AiIconPromptSettings } from "./AiIconPromptSettings.tsx";
import { authPath } from "./routes.ts";
import {
    countTotalUsableModels,
    selectBatchToggleCandidates,
} from "../features/ai-settings/ai-settings-helpers.ts";
import {
    ProviderDialog,
    type ProviderSavePayload,
} from "../features/ai-settings/ProviderDialog.tsx";
import { ReasoningConfigDialog } from "../features/ai-settings/ReasoningConfigDialog.tsx";
import { ProviderModelsSection } from "../features/ai-settings/ProviderModelsSection.tsx";
import { WebSearchSettingsSection } from "../features/ai-settings/WebSearchSettingsSection.tsx";
import "./settings.css";
import "./ai-settings.css";

type ChangeModelResult =
    | { ok: true }
    | { ok: false; message: string };

function modelEnablePatch(
    scope: AiProviderDto["scope"],
    enabled: boolean,
): Record<string, unknown> {
    return scope === "user"
        ? { enabled, visibleToUsers: enabled }
        : { enabled };
}

function updateSet(
    prev: Set<string>,
    id: string,
    mode: "add" | "delete" | "toggle",
): Set<string> {
    const next = new Set(prev);
    if (mode === "add" || (mode === "toggle" && !next.has(id))) {
        next.add(id);
    } else {
        next.delete(id);
    }
    return next;
}

export function AiSettings({ host }: { host: PageHost }) {
    const { user } = useAppState();
    const { location, Link } = host;
    const [providers, setProviders] = useState<AiProviderDto[]>([]);
    const [models, setModels] = useState<AiModelDto[]>([]);
    const [editing, setEditing] = useState<string | null>(null);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [configuringModel, setConfiguringModel] = useState<AiModelDto | null>(
        null,
    );
    const [working, setWorking] = useState(false);
    const [pendingModelIds, setPendingModelIds] = useState<Set<string>>(
        () => new Set(),
    );
    const [batchProviderId, setBatchProviderId] = useState<string | null>(null);
    const [collapsedProviders, setCollapsedProviders] = useState<Set<string>>(
        () => new Set(),
    );
    const [modelFilters, setModelFilters] = useState<Record<string, string>>(
        {},
    );
    const [error, setError] = useState("");
    const [status, setStatus] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<AiProviderDto | null>(
        null,
    );
    const [isDeleting, setIsDeleting] = useState(false);
    const deleteTriggerRef = useRef<HTMLElement | null>(null);
    const addButtonRef = useRef<HTMLButtonElement | null>(null);
    const headerHeadingRef = useRef<HTMLHeadingElement | null>(null);
    const activeDeleteTarget = useLastDefined(deleteTarget);

    async function load() {
        const [p, m] = await Promise.all([
            api<AiProviderDto[]>("/api/ai/providers"),
            api<AiModelDto[]>("/api/ai/models"),
        ]);
        setProviders(p);
        setModels(m);
    }

    useEffect(() => {
        if (!user) return;
        void load().catch((e) => setError(errorMessage(e)));
    }, [user?.id]);

    useAutoClear(status !== "", () => setStatus(""), 4000);

    if (!user) {
        return (
            <SettingsGroup>
                <SettingsRow title="管理 AI 服务商">
                    <Button
                        variant="outline"
                        render={<Link to={authPath("login", location)} />}
                    >
                        登录
                    </Button>
                </SettingsRow>
            </SettingsGroup>
        );
    }

    function openProviderModal(providerId: string | null) {
        setEditing(providerId);
        setIsModalOpen(true);
    }

    async function changeModel(
        id: string,
        patch: Record<string, unknown>,
        options?: { showPageError?: boolean; reload?: boolean },
    ): Promise<ChangeModelResult> {
        const showPageError = options?.showPageError ?? true;
        const reload = options?.reload ?? true;
        if (showPageError) setError("");
        setPendingModelIds((prev) => updateSet(prev, id, "add"));
        try {
            await api(
                "/api/ai/models/" + encodeURIComponent(id),
                json("PATCH", patch),
            );
            if (reload) {
                await load();
                notifyAiModelsChanged();
            }
            return { ok: true };
        } catch (e) {
            const message = errorMessage(e);
            if (showPageError) setError(message);
            return { ok: false, message };
        } finally {
            setPendingModelIds((prev) => updateSet(prev, id, "delete"));
        }
    }

    async function updateModelReasoning(
        modelId: string,
        reasoningOverride: ReasoningOverride | null,
        successMessage: string,
        nativeWebSearchMode?: NativeWebSearchMode,
    ): Promise<string | null> {
        setWorking(true);
        setStatus("");
        try {
            const result = await changeModel(
                modelId,
                {
                    reasoningOverride,
                    ...(nativeWebSearchMode !== undefined
                        ? { nativeWebSearchMode }
                        : {}),
                },
                { showPageError: false },
            );
            if (!result.ok) return result.message;
            setConfiguringModel(null);
            setStatus(successMessage);
            return null;
        } finally {
            setWorking(false);
        }
    }

    async function saveProvider(
        payload: ProviderSavePayload,
    ): Promise<string | null> {
        setStatus("");
        setWorking(true);
        try {
            const url = payload.editingId
                ? "/api/ai/providers/" + encodeURIComponent(payload.editingId)
                : "/api/ai/providers";
            const body = payload.editingId
                ? {
                    name: payload.name,
                    baseUrl: payload.baseUrl,
                    ...(payload.apiKey.trim()
                        ? { apiKey: payload.apiKey.trim() }
                        : {}),
                    discoveryMode: payload.discoveryMode,
                    enabled: payload.enabled,
                }
                : {
                    name: payload.name,
                    baseUrl: payload.baseUrl,
                    apiKey: payload.apiKey,
                    scope: payload.scope,
                    discoveryMode: payload.discoveryMode,
                };
            await api(url, json(payload.editingId ? "PUT" : "POST", body));
            await load();
            notifyAiModelsChanged();
            setEditing(null);
            setIsModalOpen(false);
            setStatus(
                payload.editingId
                    ? "服务商配置已保存"
                    : "已添加服务商并同步模型",
            );
            return null;
        } catch (e) {
            return errorMessage(e);
        } finally {
            setWorking(false);
        }
    }

    async function runProviderAction(
        request: () => Promise<unknown>,
        successMessage: string,
        clearStatus = false,
    ) {
        if (working) return;
        setWorking(true);
        setError("");
        if (clearStatus) setStatus("");
        try {
            await request();
            await load();
            notifyAiModelsChanged();
            setStatus(successMessage);
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setWorking(false);
        }
    }

    async function handleToggleModelEnabled(
        provider: AiProviderDto,
        model: AiModelDto,
        checked: boolean,
    ) {
        const result = await changeModel(
            model.id,
            modelEnablePatch(provider.scope, checked),
        );
        if (result.ok && !checked && model.isDefault) {
            setStatus("已停用该模型，并取消其默认设置");
        }
    }

    async function handleToggleModelVisible(
        model: AiModelDto,
        checked: boolean,
    ) {
        const result = await changeModel(model.id, { visibleToUsers: checked });
        if (result.ok && !checked && model.isDefault) {
            setStatus("已对用户隐藏该模型，并取消其默认设置");
        }
    }

    async function batchToggleModels(
        provider: AiProviderDto,
        targetModels: AiModelDto[],
        enable: boolean,
    ) {
        if (working || batchProviderId) return;
        const candidates = selectBatchToggleCandidates(
            provider.scope,
            targetModels,
            enable,
        );
        if (candidates.length === 0) return;

        setBatchProviderId(provider.id);
        setError("");
        setStatus("");
        let changed = 0;
        let firstError = "";
        try {
            const patch = modelEnablePatch(provider.scope, enable);
            for (const model of candidates) {
                const result = await changeModel(model.id, patch, {
                    showPageError: false,
                    reload: false,
                });
                if (result.ok) changed++;
                else if (!firstError) firstError = result.message;
            }
            await load();
            if (changed > 0) notifyAiModelsChanged();
            if (firstError) {
                setError(firstError);
            } else if (changed > 0) {
                setStatus(
                    enable
                        ? `已启用 ${changed} 个模型`
                        : `已停用 ${changed} 个模型`,
                );
            }
        } finally {
            setBatchProviderId(null);
        }
    }

    function openDelete(provider: AiProviderDto) {
        deleteTriggerRef.current =
            document.getElementById("provider-menu-" + provider.id) ??
                (document.activeElement as HTMLElement | null);
        setDeleteTarget(provider);
    }

    function handleCloseDelete() {
        if (isDeleting) return;
        setDeleteTarget(null);
        requestAnimationFrame(() => deleteTriggerRef.current?.focus());
    }

    async function handleConfirmDelete() {
        if (!deleteTarget || isDeleting) return;
        setIsDeleting(true);
        setWorking(true);
        setError("");
        try {
            await api(
                "/api/ai/providers/" + encodeURIComponent(deleteTarget.id),
                { method: "DELETE" },
            );
            setDeleteTarget(null);
            await load();
            notifyAiModelsChanged();
            setStatus("服务商已删除");
            requestAnimationFrame(() => {
                (addButtonRef.current ?? headerHeadingRef.current)?.focus();
            });
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setIsDeleting(false);
            setWorking(false);
        }
    }

    const editingProvider = editing
        ? providers.find((p) => p.id === editing) ?? null
        : null;
    const totalUsableModels = countTotalUsableModels(providers, models);
    const addProviderButton = (
        <Button
            ref={addButtonRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={working}
            onClick={() => openProviderModal(null)}
        >
            <Plus size="1em" className="icon-sm" aria-hidden="true" />
            <span>添加服务商</span>
        </Button>
    );

    return (
        <div className="ai-settings-root">
            <header className="ai-settings-header">
                <div className="ai-settings-header-main">
                    <h2
                        ref={headerHeadingRef}
                        tabIndex={-1}
                        className="ai-settings-heading"
                    >
                        服务商与模型
                    </h2>
                    {providers.length > 0 && (
                        <span className="ai-settings-summary">
                            {`${providers.length} 个服务商 · ${totalUsableModels} 个可用模型`}
                        </span>
                    )}
                </div>
                {providers.length > 0 && addProviderButton}
            </header>

            <StatusBanner
                open={Boolean(error) && !isModalOpen && !configuringModel}
                tone="error"
                className="ai-top-error"
            >
                {error}
            </StatusBanner>

            {providers.length === 0 && (
                <SettingsGroup footer="添加 OpenAI 兼容服务商并启用模型即可使用 AI 问答。">
                    <SettingsRow title="尚未添加 AI 服务商">
                        {addProviderButton}
                    </SettingsRow>
                </SettingsGroup>
            )}

            {providers.map((provider) => (
                <ProviderModelsSection
                    key={provider.id}
                    provider={provider}
                    models={models.filter((m) => m.providerId === provider.id)}
                    manageable={provider.ownerUserId === user.id ||
                        user.role === "admin"}
                    collapsed={collapsedProviders.has(provider.id)}
                    filterValue={modelFilters[provider.id] ?? ""}
                    working={working}
                    isBatchBusy={batchProviderId === provider.id}
                    isDeleting={isDeleting}
                    pendingModelIds={pendingModelIds}
                    onToggleCollapse={(id) =>
                        setCollapsedProviders((prev) =>
                            updateSet(prev, id, "toggle")
                        )}
                    onFilterChange={(providerId, value) =>
                        setModelFilters((prev) => ({
                            ...prev,
                            [providerId]: value,
                        }))}
                    onEditProvider={(p) => openProviderModal(p.id)}
                    onToggleProviderEnabled={(p) =>
                        void runProviderAction(
                            () =>
                                api(
                                    "/api/ai/providers/" +
                                        encodeURIComponent(p.id),
                                    json("PUT", { enabled: !p.enabled }),
                                ),
                            !p.enabled
                                ? `已启用服务商“${p.name}”`
                                : `已禁用服务商“${p.name}”`,
                            true,
                        )}
                    onRefreshProvider={(id) =>
                        void runProviderAction(
                            () =>
                                api(
                                    "/api/ai/providers/" +
                                        encodeURIComponent(id) + "/refresh",
                                    { method: "POST" },
                                ),
                            "模型列表已刷新",
                        )}
                    onDeleteProvider={openDelete}
                    onToggleModelEnabled={(p, m, checked) =>
                        void handleToggleModelEnabled(p, m, checked)}
                    onToggleModelVisible={(m, checked) =>
                        void handleToggleModelVisible(m, checked)}
                    onSetDefaultModel={(modelId) =>
                        void changeModel(modelId, { isDefault: true })}
                    onBatchToggleModels={(p, targetModels, enable) =>
                        void batchToggleModels(p, targetModels, enable)}
                    onOpenModelConfig={setConfiguringModel}
                />
            ))}

            <WebSearchSettingsSection
                isAdmin={user.role === "admin"}
                Link={Link}
            />

            <AiIconPromptSettings onStatus={setStatus} onError={setError} />

            <ProviderDialog
                open={host.active && isModalOpen}
                editingProvider={editingProvider}
                isAdmin={user.role === "admin"}
                working={working}
                onClose={() => {
                    if (!working) setIsModalOpen(false);
                }}
                onSave={saveProvider}
            />

            <ReasoningConfigDialog
                open={host.active && configuringModel !== null}
                model={configuringModel}
                providerDiscoveryMode={configuringModel
                    ? providers.find((p) =>
                        p.id === configuringModel.providerId
                    )?.discoveryMode
                    : undefined}
                working={working}
                onClose={() => {
                    if (!working) setConfiguringModel(null);
                }}
                onSave={(modelId, override, nativeWebSearchMode) =>
                    updateModelReasoning(
                        modelId,
                        override,
                        "模型能力配置已保存",
                        nativeWebSearchMode,
                    )}
                onRevert={(modelId) =>
                    updateModelReasoning(
                        modelId,
                        null,
                        "已恢复该模型的自动识别配置",
                        "disabled",
                    )}
            />

            <ConfirmAlertDialog
                open={host.active && deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open) handleCloseDelete();
                }}
                title="删除服务商？"
                description={activeDeleteTarget
                    ? `“${activeDeleteTarget.name}”及其模型将被永久删除。`
                    : "该服务商及其模型将被永久删除。"}
                confirmLabel={isDeleting ? "删除中…" : "删除"}
                agentConfirm="永久删除该 AI 服务商及其模型配置"
                busy={isDeleting}
                onConfirm={() => void handleConfirmDelete()}
            />

            <StatusBanner
                tone="success"
                presentation="floating"
                open={host.active && status !== ""}
            >
                {status}
            </StatusBanner>
        </div>
    );
}
