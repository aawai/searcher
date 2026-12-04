import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import type {
    AiModelDto,
    AiProviderDto,
} from "../../../src/features/ai/types.ts";
import type { ReasoningOverride } from "../../../src/features/ai/model-capabilities.ts";
import type { PageHost } from "./page-host.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../components/ui/alert-dialog.tsx";
import {
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import { api, json } from "../lib/api.ts";
import { notifyAiModelsChanged } from "../features/omnibox/useAiModels.ts";
import { errorMessage, useAppState } from "./state.tsx";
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
import "./settings.css";
import "./ai-settings.css";

type ChangeModelResult =
    | { ok: true }
    | { ok: false; message: string };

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
    const lastDeleteTargetRef = useRef<AiProviderDto | null>(null);
    const addButtonRef = useRef<HTMLButtonElement | null>(null);
    const headerHeadingRef = useRef<HTMLHeadingElement | null>(null);
    if (deleteTarget) {
        lastDeleteTargetRef.current = deleteTarget;
    }
    const activeDeleteTarget = deleteTarget ?? lastDeleteTargetRef.current;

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

    useEffect(() => {
        if (!status) return;
        const timer = setTimeout(() => setStatus(""), 4000);
        return () => clearTimeout(timer);
    }, [status]);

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

    function openAdd() {
        setEditing(null);
        setIsModalOpen(true);
    }

    function openEdit(provider: AiProviderDto) {
        setEditing(provider.id);
        setIsModalOpen(true);
    }

    function closeProviderModal() {
        if (working) return;
        setIsModalOpen(false);
    }

    async function changeModel(
        id: string,
        patch: Record<string, unknown>,
        options?: { showPageError?: boolean; reload?: boolean },
    ): Promise<ChangeModelResult> {
        const showPageError = options?.showPageError ?? true;
        const reload = options?.reload ?? true;
        if (showPageError) setError("");
        setPendingModelIds((prev) => {
            const next = new Set(prev);
            next.add(id);
            return next;
        });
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
            setPendingModelIds((prev) => {
                const next = new Set(prev);
                next.delete(id);
                return next;
            });
        }
    }

    async function saveModelConfig(
        modelId: string,
        override: ReasoningOverride,
    ): Promise<string | null> {
        setWorking(true);
        setStatus("");
        try {
            const result = await changeModel(
                modelId,
                { reasoningOverride: override },
                { showPageError: false },
            );
            if (!result.ok) return result.message;
            setConfiguringModel(null);
            setStatus("模型推理配置已保存");
            return null;
        } finally {
            setWorking(false);
        }
    }

    async function revertModelConfig(modelId: string): Promise<string | null> {
        setWorking(true);
        setStatus("");
        try {
            const result = await changeModel(
                modelId,
                { reasoningOverride: null },
                { showPageError: false },
            );
            if (!result.ok) return result.message;
            setConfiguringModel(null);
            setStatus("已恢复该模型的自动识别配置");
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
            await api(
                payload.editingId
                    ? "/api/ai/providers/" +
                        encodeURIComponent(payload.editingId)
                    : "/api/ai/providers",
                json(
                    payload.editingId ? "PUT" : "POST",
                    payload.editingId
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
                        },
                ),
            );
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

    async function toggleProviderEnabled(provider: AiProviderDto) {
        if (working) return;
        const nextEnabled = !provider.enabled;
        setWorking(true);
        setError("");
        setStatus("");
        try {
            await api(
                "/api/ai/providers/" + encodeURIComponent(provider.id),
                json("PUT", { enabled: nextEnabled }),
            );
            await load();
            notifyAiModelsChanged();
            setStatus(
                nextEnabled
                    ? `已启用服务商“${provider.name}”`
                    : `已禁用服务商“${provider.name}”`,
            );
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
        const wasDefault = model.isDefault;
        const patch: Record<string, unknown> = provider.scope === "user"
            ? { enabled: checked, visibleToUsers: checked }
            : { enabled: checked };
        const result = await changeModel(model.id, patch);
        if (result.ok && !checked && wasDefault) {
            setStatus("已停用该模型，并取消其默认设置");
        }
    }

    async function handleToggleModelVisible(
        model: AiModelDto,
        checked: boolean,
    ) {
        const wasDefault = model.isDefault;
        const result = await changeModel(model.id, {
            visibleToUsers: checked,
        });
        if (result.ok && !checked && wasDefault) {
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
            for (const model of candidates) {
                const patch: Record<string, unknown> = provider.scope === "user"
                    ? { enabled: enable, visibleToUsers: enable }
                    : { enabled: enable };
                const result = await changeModel(model.id, patch, {
                    showPageError: false,
                    reload: false,
                });
                if (result.ok) {
                    changed++;
                } else if (!firstError) {
                    firstError = result.message;
                }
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

    async function refreshProvider(id: string) {
        if (working) return;
        setWorking(true);
        setError("");
        try {
            await api(
                "/api/ai/providers/" + encodeURIComponent(id) + "/refresh",
                { method: "POST" },
            );
            await load();
            notifyAiModelsChanged();
            setStatus("模型列表已刷新");
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setWorking(false);
        }
    }

    function toggleProviderCollapse(id: string) {
        setCollapsedProviders((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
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
        requestAnimationFrame(() => {
            deleteTriggerRef.current?.focus();
        });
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
                {providers.length > 0 && (
                    <Button
                        ref={addButtonRef}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={working}
                        onClick={openAdd}
                    >
                        <Plus
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>添加服务商</span>
                    </Button>
                )}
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
                        <Button
                            ref={addButtonRef}
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={working}
                            onClick={openAdd}
                        >
                            <Plus
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>添加服务商</span>
                        </Button>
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
                    onToggleCollapse={toggleProviderCollapse}
                    onFilterChange={(providerId, value) =>
                        setModelFilters((prev) => ({
                            ...prev,
                            [providerId]: value,
                        }))}
                    onEditProvider={openEdit}
                    onToggleProviderEnabled={(p) =>
                        void toggleProviderEnabled(p)}
                    onRefreshProvider={(id) => void refreshProvider(id)}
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

            <AiIconPromptSettings
                onStatus={setStatus}
                onError={setError}
            />

            <ProviderDialog
                open={host.active && isModalOpen}
                editingProvider={editingProvider}
                isAdmin={user.role === "admin"}
                working={working}
                onClose={closeProviderModal}
                onSave={saveProvider}
            />

            <ReasoningConfigDialog
                open={host.active && configuringModel !== null}
                model={configuringModel}
                working={working}
                onClose={() => {
                    if (!working) setConfiguringModel(null);
                }}
                onSave={saveModelConfig}
                onRevert={revertModelConfig}
            />

            <AlertDialog
                open={host.active && deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        handleCloseDelete();
                    }
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>删除服务商？</AlertDialogTitle>
                        <AlertDialogDescription>
                            {activeDeleteTarget
                                ? `“${activeDeleteTarget.name}”及其模型将被永久删除。`
                                : "该服务商及其模型将被永久删除。"}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={isDeleting}>
                            取消
                        </AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={isDeleting}
                            data-agent-confirm="永久删除该 AI 服务商及其模型配置"
                            onClick={() => void handleConfirmDelete()}
                        >
                            {isDeleting ? "删除中…" : "删除"}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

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
