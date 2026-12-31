import { PurposeDefaultsSettings } from "../features/ai-settings/PurposeDefaultsSettings.tsx";
import { BoundedUsageSettings } from "../features/ask/BoundedUsageSettings.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import type {
    AiModelDto,
    UpdateModelInput,
    AiProviderDto,
    NativeWebSearchMode,
} from "@shared/ai/types.ts";
import { effectiveCapability, type PurposePolicy } from "@shared/ai/capability.ts";
import type { ReasoningOverride } from "@shared/ai/model-capabilities.ts";
import type { PageHost } from "./page-host.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import { api, json } from "../lib/api.ts";
import { createDeferred, type Deferred } from "../lib/deferred.ts";
import { notifyAiModelsChanged } from "../features/omnibox/useAiModels.ts";
import { errorMessage, useAppState } from "./state.tsx";
import {
    ConfirmAlertDialog,
    useAutoClear,
    useLastDefined,
} from "./shared-ui.tsx";
import { AiIconPromptSettings } from "./AiIconPromptSettings.tsx";
import { authPath, routes } from "./routes.ts";
import { selectBatchToggleCandidates } from "../features/ai-settings/ai-settings-helpers.ts";
import {
    ProviderDialog,
    type ProviderSavePayload,
} from "../features/ai-settings/ProviderDialog.tsx";
import { ReasoningConfigDialog } from "../features/ai-settings/ReasoningConfigDialog.tsx";
import { ProviderModelsSection } from "../features/ai-settings/ProviderModelsSection.tsx";
import { WebSearchSettingsSection } from "../features/ai-settings/WebSearchSettingsSection.tsx";
import "./settings.css";
import "./ai-settings.css";

type ChangeModelResult = { ok: true; model: AiModelDto } | { ok: false; message: string };

// A provider refresh can withdraw a model before an earlier PATCH replies.
// Only an explicit default selection may promote a previously unselected row.
function mergeModel(model: AiModelDto, updated: AiModelDto | undefined) {
    if (!updated || model.updatedAt > updated.updatedAt) return model;
    return updated.isDefault && !model.isDefault ? { ...updated, isDefault: false } : updated;
}

function selectDefault(models: AiModelDto[], updated: AiModelDto) {
    const target = models.find((model) => model.id === updated.id);
    if (!target || target.updatedAt > updated.updatedAt || models.some((model) =>
        model.providerId === updated.providerId && model.isDefault && model.updatedAt > updated.updatedAt
    )) return models;
    return models.map((model) => {
        if (model.id === updated.id) return updated;
        return model.providerId === updated.providerId && model.isDefault
            ? { ...model, isDefault: false }
            : model;
    });
}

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
    const { user, authSession } = useAppState();
    const { location, Link } = host;
    const [providers, setProviders] = useState<AiProviderDto[]>([]);
    const [models, setModels] = useState<AiModelDto[]>([]);
    const [defaults, setDefaults] = useState<PurposePolicy["defaults"]>();
    const [action, setAction] = useState<"manual" | "review">();
    const [defaultsRevision, setDefaultsRevision] = useState(0);
    const noticeId = useRef(0);
    // Keep the address and revision the user reviewed together across background reloads.
    const [editingProvider, setEditingProvider] = useState<AiProviderDto | null>(null);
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
    const [savedRefreshError, setSavedRefreshError] = useState("");
    const [status, setStatus] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<AiProviderDto | null>(
        null,
    );
    const [isDeleting, setIsDeleting] = useState(false);
    const deleteTriggerRef = useRef<HTMLElement | null>(null);
    const addButtonRef = useRef<HTMLButtonElement | null>(null);
    const headerHeadingRef = useRef<HTMLHeadingElement | null>(null);
    const seenProviderIdsRef = useRef<Set<string>>(new Set());
    const activeDeleteTarget = useLastDefined(deleteTarget);

    const pendingLoad = useRef<{
        request: AbortController;
        done: Deferred<void>;
    } | null>(null);
    const mounted = useRef(false);
    const [modelWrites] = useState(() => new Map<string, Promise<void>>());
    const [defaultWrites] = useState(() => new Map<string, Promise<void>>());
    const refresh = useCallback(async (request: AbortController, expectedUserId: string) => {
        const options = { signal: request.signal, expectedUserId };
        try {
            const [p, m] = await Promise.all([
                api<AiProviderDto[]>("/api/ai/providers", options),
                api<AiModelDto[]>("/api/ai/models", options),
            ]);
            if (request.signal.aborted || !authSession.isCurrent()) return;
            const newlyDisabled: string[] = [];
            for (const provider of p) {
                if (!seenProviderIdsRef.current.has(provider.id)) {
                    seenProviderIdsRef.current.add(provider.id);
                    if (!provider.enabled) newlyDisabled.push(provider.id);
                }
            }
            if (newlyDisabled.length > 0) {
                setCollapsedProviders((prev) => {
                    const next = new Set(prev);
                    for (const id of newlyDisabled) next.add(id);
                    return next;
                });
            }
            setProviders(p);
            setModels(m);
            setSavedRefreshError("");
        } catch (error) {
            if (!request.signal.aborted && authSession.isCurrent()) {
                pendingLoad.current?.done.reject(error);
                pendingLoad.current = null;
            }
        } finally {
            if (!request.signal.aborted && pendingLoad.current) {
                pendingLoad.current.done.resolve();
                pendingLoad.current = null;
            }
        }
    }, [authSession]);

    const load = useCallback((initial = false) => {
        if (!mounted.current || !authSession.userId || !authSession.isCurrent()) {
            return Promise.resolve();
        }
        // The purpose policy loads itself on mount. Refresh it once per action,
        // not once per row receipt and again for the replacement snapshot.
        if (!initial) setDefaultsRevision((revision) => revision + 1);
        // Superseded callers stay pending and share the latest snapshot or error.
        const done = pendingLoad.current?.done ?? createDeferred<void>();
        pendingLoad.current?.request.abort();
        const request = new AbortController();
        pendingLoad.current = { request, done };
        void refresh(request, authSession.userId);
        return done.promise;
    }, [authSession, refresh]);

    useEffect(() => {
        mounted.current = true;
        void load(true).catch((e) => setError(errorMessage(e)));
        return () => {
            mounted.current = false;
            pendingLoad.current?.request.abort();
            pendingLoad.current?.done.resolve();
            pendingLoad.current = null;
        };
    }, [load]);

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

    const verificationProvider = configuringModel
        ? providers.find((p) => p.id === configuringModel.providerId)
        : undefined;
    const canManage = (provider: AiProviderDto) => provider.scope === "system"
        ? user.role === "admin" : provider.ownerUserId === user.id;
    function openProviderModal(provider: AiProviderDto | null, nextAction?: "manual" | "review") {
        setAction(nextAction);
        setEditingProvider(provider);
        setIsModalOpen(true);
    }

    function beginNotice(clear = true) {
        const id = ++noticeId.current;
        if (clear) setStatus("");
        return (message: string) => {
            if (id === noticeId.current && mounted.current && authSession.isCurrent()) setStatus(message);
        };
    }

    async function changeModel(
        id: string,
        patch: Record<string, unknown>,
        options?: { showPageError?: boolean; reload?: boolean; defaultProviderId?: string },
    ): Promise<ChangeModelResult> {
        const showPageError = options?.showPageError ?? true;
        const reload = options?.reload ?? true;
        if (!mounted.current || !authSession.userId || !authSession.isCurrent()) {
            return { ok: false, message: "" };
        }
        if (showPageError) setError("");
        if (reload) setPendingModelIds((prev) => updateSet(prev, id, "add"));
        try {
            // A batch can overlap a row edit. Default selections also write every
            // sibling's default flag, and updatedAt can tie across transactions.
            const providerId = options?.defaultProviderId;
            const previousModel = modelWrites.get(id);
            const previousDefault = providerId && defaultWrites.get(providerId);
            const done = createDeferred<void>();
            modelWrites.set(id, done.promise);
            if (providerId) defaultWrites.set(providerId, done.promise);
            let updated: AiModelDto;
            try {
                if (previousModel) await previousModel;
                if (previousDefault) await previousDefault;
                if (!mounted.current || !authSession.isCurrent()) {
                    return { ok: false, message: "" };
                }
                updated = await api<AiModelDto>(
                    "/api/ai/models/" + encodeURIComponent(id),
                    { ...json("PATCH", patch), expectedUserId: authSession.userId },
                );
            } finally {
                if (modelWrites.get(id) === done.promise) modelWrites.delete(id);
                if (providerId && defaultWrites.get(providerId) === done.promise) {
                    defaultWrites.delete(providerId);
                }
                done.resolve();
            }
            if (!authSession.isCurrent()) return { ok: false, message: "" };
            // A batch owns its receipts until completion. It must not cancel
            // another provider's GET or force a policy reload on each PATCH.
            if (!reload) return { ok: true, model: updated };
            notifyAiModelsChanged();
            if (!mounted.current) return { ok: false, message: "" };
            setModels((prev) => providerId && updated.isDefault
                ? selectDefault(prev, updated)
                : prev.map((model) => model.id === id ? mergeModel(model, updated) : model)
            );
            await load();
            if (!mounted.current || !authSession.isCurrent()) return { ok: false, message: "" };
            return { ok: true, model: updated };
        } catch (e) {
            const message = errorMessage(e);
            if (showPageError && mounted.current && authSession.isCurrent()) setError(message);
            return { ok: false, message };
        } finally {
            if (reload && mounted.current && authSession.isCurrent()) {
                setPendingModelIds((prev) => updateSet(prev, id, "delete"));
            }
        }
    }

    async function updateModelReasoning(
        modelId: string,
        reasoningOverride: ReasoningOverride | null | undefined,
        successMessage: string,
        nativeWebSearchMode?: NativeWebSearchMode,
        declarations?: UpdateModelInput,
    ): Promise<string | null> {
        setWorking(true);
        const publish = beginNotice();
        try {
            const result = await changeModel(
                modelId,
                {
                    reasoningOverride,
                    ...(nativeWebSearchMode !== undefined
                        ? { nativeWebSearchMode }
                        : {}),
                    ...declarations,
                },
                { showPageError: false },
            );
            if (!result.ok) return result.message;
            setConfiguringModel(null);
            publish(successMessage);
            return null;
        } finally {
            setWorking(false);
        }
    }

    async function refreshSavedProvider() {
        try {
            await load();
        } catch (error) {
            if (mounted.current && authSession.isCurrent()) {
                setSavedRefreshError(errorMessage(error));
            }
        } finally {
            setWorking(false);
        }
    }

    async function saveProvider(
        payload: ProviderSavePayload,
    ): Promise<string | null> {
        if (!authSession.userId || !authSession.isCurrent()) return "账户已切换，请重新打开设置";
        const publish = beginNotice();
        setWorking(true);
        try {
            const url = payload.editingId
                ? "/api/ai/providers/" + encodeURIComponent(payload.editingId)
                : "/api/ai/providers";
            const endpoint = payload.editingId && (payload.manualModels ? "manual" : payload.previewId ? "apply" : "");
            const body = endpoint === "manual" ? { manualModels: payload.manualModels, requestKey: payload.requestKey }
                : endpoint === "apply" ? {
                      previewId: payload.previewId,
                      selected: payload.selected,
                      changes: payload.changes,
                      generationDefault: payload.generationDefault,
                      editingDefault: payload.editingDefault,
                      replaceDefaults: payload.replaceDefaults,
                  }
                : payload.editingId
                ? {
                      name: payload.name,
                      baseUrl: payload.baseUrl,
                      ...(payload.apiKey.trim()
                          ? { apiKey: payload.apiKey.trim() }
                          : {}),
                      ...(user?.role === "admin"
                          ? { scope: payload.scope }
                          : {}),
                      discoveryMode: payload.discoveryMode,
                      protocol: payload.protocol,
                      authMode: payload.authMode,
                      enabled: payload.enabled,
                      approveSharedUsage: payload.approveSharedUsage,
                      expectedUpdatedAt: editingProvider?.updatedAt,
                  }
                : {
                      name: payload.name,
                      baseUrl: payload.baseUrl,
                      apiKey: payload.apiKey,
                      scope: payload.scope,
                      discoveryMode: payload.discoveryMode,
                      protocol: payload.protocol,
                      authMode: payload.authMode,
                      previewId: payload.previewId,
                      requestKey: payload.requestKey,
                      replaceDefaults: payload.replaceDefaults,
                      changes: payload.changes,
                      manualModels: payload.manualModels,
                      generationDefault: payload.generationDefault,
                      editingDefault: payload.editingDefault,
                  };
            await api(endpoint ? url + "/" + endpoint : url, {
                ...json(payload.editingId && !endpoint ? "PUT" : "POST", body),
                expectedUserId: authSession.userId,
            });
        } catch (e) {
            setWorking(false);
            return errorMessage(e);
        }
        if (!authSession.isCurrent()) return null;
        setEditingProvider(null);
        setIsModalOpen(false);
        notifyAiModelsChanged();
        await refreshSavedProvider();
        if (mounted.current && authSession.isCurrent()) {
            publish(payload.editingId ? "已保存" : "已添加服务商");
        }
        return null;
    }

    async function runProviderAction(
        request: () => Promise<unknown>,
        successMessage: string,
        clearStatus = false,
    ) {
        if (working) return;
        setWorking(true);
        setError("");
        const publish = beginNotice(clearStatus);
        try {
            await request();
            await load();
            if (authSession.isCurrent()) notifyAiModelsChanged();
            publish(successMessage);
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
        const publish = !checked && model.isDefault ? beginNotice() : undefined;
        const result = await changeModel(
            model.id,
            modelEnablePatch(provider.scope, checked),
        );
        if (result.ok) publish?.("已停用并取消默认");
    }

    async function handleToggleModelVisible(
        model: AiModelDto,
        checked: boolean,
    ) {
        const publish = !checked && model.isDefault ? beginNotice() : undefined;
        const result = await changeModel(model.id, { visibleToUsers: checked });
        if (result.ok) publish?.("已隐藏并取消默认");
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
        const publish = beginNotice();
        const changes = new Map<string, AiModelDto>();
        let firstError = "";
        try {
            const patch = modelEnablePatch(provider.scope, enable);
            for (const model of candidates) {
                if (!mounted.current || !authSession.isCurrent()) break;
                const result = await changeModel(model.id, patch, {
                    showPageError: false,
                    reload: false,
                });
                if (result.ok) changes.set(model.id, result.model);
                else if (!firstError) firstError = result.message;
            }
            if (!authSession.isCurrent()) return;
            const changed = changes.size;
            if (changed > 0) notifyAiModelsChanged();
            if (!mounted.current) return;
            if (changed > 0) {
                setModels((prev) => prev.map((model) => mergeModel(model, changes.get(model.id))));
            }
            // Even a fully rejected batch can mean the provider was removed elsewhere.
            await load();
            if (!mounted.current || !authSession.isCurrent()) return;
            if (firstError) {
                setError(firstError);
            } else if (changed > 0) {
                publish(
                    enable
                        ? `已启用 ${changed} 个模型`
                        : `已停用 ${changed} 个模型`,
                );
            }
        } catch (error) {
            setError(errorMessage(error));
        } finally {
            if (mounted.current && authSession.isCurrent()) setBatchProviderId(null);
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
        const publish = beginNotice();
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
            if (authSession.isCurrent()) notifyAiModelsChanged();
            publish("服务商已删除");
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


    const addProviderButton = (
        <Button
            ref={addButtonRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={working || Boolean(savedRefreshError)}
            onClick={() => openProviderModal(null)}
        >
            <Plus size="1em" className="icon-sm" aria-hidden="true" />
            <span>添加服务商</span>
        </Button>
    );

    const personalProviders = providers.filter((p) => p.scope === "user");
    const sharedProviders = new Map<string, AiProviderDto>();
    for (const provider of providers) {
        if (provider.scope === "system" && provider.enabled) sharedProviders.set(provider.id, provider);
    }
    const availableSharedModels = models.filter((model) => {
        const provider = sharedProviders.get(model.providerId);
        if (!provider || !model.enabled || !model.visibleToUsers || model.providerEnabled === false) return false;
        // Existing interactive chat remains available pending approval of new paid uses.
        return effectiveCapability(model, "chat") || (!provider.sharedUsagePending &&
            (effectiveCapability(model, "imageGeneration") || effectiveCapability(model, "imageEditing")));
    });

    return (
        <div className="ai-settings-root flex flex-col gap-4 min-w-0">
            <header className="ai-settings-header flex items-center justify-between flex-wrap gap-x-3 gap-y-2 px-1 min-w-0">
                <div className="ai-settings-header-main flex items-baseline flex-wrap gap-x-2 gap-y-1 min-w-0">
                    <h2
                        ref={headerHeadingRef}
                        tabIndex={-1}
                        className="ai-settings-heading m-0 font-semibold text-[var(--muted)]"
                    >
                        我的服务商
                    </h2>
                </div>
                {personalProviders.length > 0 && addProviderButton}
            </header>

            <StatusBanner
                open={Boolean(error) && !isModalOpen && !configuringModel}
                tone="error"
                className="ai-top-error m-0"
            >
                {error}
            </StatusBanner>

            {savedRefreshError && (
                <SettingsRow title="服务商已保存，列表刷新失败" description={savedRefreshError}>
                    <Button type="button" variant="outline" size="sm" disabled={working}
                        onClick={() => {
                            setWorking(true);
                            void refreshSavedProvider();
                        }}>
                        重新刷新列表
                    </Button>
                </SettingsRow>
            )}
            {personalProviders.length === 0 && (
                <SettingsGroup>
                    <SettingsRow title="暂无个人服务商">
                        {addProviderButton}
                    </SettingsRow>
                </SettingsGroup>
            )}

            {personalProviders.map((provider) => (
                <ProviderModelsSection
                    key={provider.id}
                    provider={provider}
                    models={models.filter((m) => m.providerId === provider.id)}
                    manageable={canManage(provider)}
                    collapsed={collapsedProviders.has(provider.id)}
                    filterValue={modelFilters[provider.id] ?? ""}
                    working={working}
                    isBatchBusy={batchProviderId === provider.id}
                    isDeleting={isDeleting}
                    pendingModelIds={pendingModelIds}
                    onToggleCollapse={(id) =>
                        setCollapsedProviders((prev) =>
                            updateSet(prev, id, "toggle"),
                        )
                    }
                    onFilterChange={(providerId, value) =>
                        setModelFilters((prev) => ({
                            ...prev,
                            [providerId]: value,
                        }))
                    }
                    onEditProvider={openProviderModal}
                    onToggleProviderEnabled={(p) =>
                        void runProviderAction(
                            () =>
                                api(
                                    "/api/ai/providers/" +
                                        encodeURIComponent(p.id),
                                    json("PUT", { enabled: !p.enabled }),
                                ),
                            !p.enabled
                                ? `已启用“${p.name}”`
                                : `已禁用“${p.name}”`,
                            true,
                        )
                    }
                    onRefreshProvider={(id) =>
                        void runProviderAction(
                            () =>
                                api(
                                    "/api/ai/providers/" +
                                        encodeURIComponent(id) +
                                        "/refresh",
                                    { method: "POST" },
                                ),
                            "模型列表已刷新",
                        )
                    }
                    onDeleteProvider={openDelete}
                    onToggleModelEnabled={(p, m, checked) =>
                        void handleToggleModelEnabled(p, m, checked)
                    }
                    onToggleModelVisible={(m, checked) =>
                        void handleToggleModelVisible(m, checked)
                    }
                    onSetDefaultModel={(modelId) =>
                        void changeModel(modelId, { isDefault: true }, { defaultProviderId: provider.id })
                    }
                    onBatchToggleModels={(p, targetModels, enable) =>
                        void batchToggleModels(p, targetModels, enable)
                    }
                    onOpenModelConfig={setConfiguringModel}
                />
            ))}

            {(availableSharedModels.length > 0 || user.role === "admin") && (
                <SettingsGroup title="系统共享模型">
                    <SettingsRow
                        title={
                            availableSharedModels.length > 0
                                ? `可用 ${availableSharedModels.length} 个共享模型`
                                : "暂无已开放的共享模型"
                        }
                        description={
                            availableSharedModels.length > 0
                                ? availableSharedModels
                                      .slice(0, 4)
                                      .map((m) => m.displayName)
                                      .join("、") +
                                  (availableSharedModels.length > 4 ? " 等" : "")
                                : "系统共享服务商、模型开放与共享额度统一在管理后台配置。"
                        }
                    >
                        {user.role === "admin" && (
                            <Button
                                variant="outline"
                                size="sm"
                                render={<Link to={routes.admin("ai")} />}
                            >
                                前往管理后台管理
                            </Button>
                        )}
                    </SettingsRow>
                </SettingsGroup>
            )}

            <details className="rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)]/40">
                <summary className="min-h-11 cursor-pointer px-4 py-2 text-sm font-medium text-[var(--muted)]">
                    高级：按用途固定默认模型
                </summary>
                <div className="px-2 pb-2">
                    <PurposeDefaultsSettings revision={defaultsRevision} onDefaults={setDefaults} />
                </div>
            </details>
            <BoundedUsageSettings Link={Link} revision={defaultsRevision} providers={providers} />
            <SettingsGroup title="扩展能力">
                <WebSearchSettingsSection
                    isAdmin={user.role === "admin"}
                    Link={Link}
                    embedded
                />
                <AiIconPromptSettings
                    onStatus={(message) => beginNotice(false)(message)}
                    onError={setError}
                    embedded
                />
            </SettingsGroup>

            <ProviderDialog
                open={isModalOpen}
                editingProvider={editingProvider}
                action={action}
                models={models}
                defaults={defaults ?? null}
                expectedUserId={user.id}
                isAdmin={user.role === "admin"}
                working={working}
                onClose={() => {
                    if (!working) setIsModalOpen(false);
                }}
                onSave={saveProvider}
            />

            <ReasoningConfigDialog
                open={configuringModel !== null}
                model={
                    models.find((m) => m.id === configuringModel?.id) ?? null
                }
                onRefresh={load}
                manageable={!!verificationProvider && canManage(verificationProvider)}
                allowPricing={false}
                sharedUsagePending={verificationProvider?.sharedUsagePending}
                recipient={
                    verificationProvider
                        ? verificationProvider.name +
                          " · " +
                          verificationProvider.baseUrl
                        : undefined
                }
                working={working}
                onClose={() => {
                    if (!working) setConfiguringModel(null);
                }}
                onSave={(
                    modelId,
                    override,
                    nativeWebSearchMode,
                    declarations,
                ) =>
                    updateModelReasoning(
                        modelId,
                        override,
                        "已保存",
                        nativeWebSearchMode,
                        declarations,
                    )
                }
                defaults={defaults}
                onRevert={(modelId, reset) =>
                    updateModelReasoning(
                        modelId,
                        undefined,
                        "已恢复自动配置",
                        undefined,
                        { reset },
                    )
                }
            />

            <ConfirmAlertDialog
                open={deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open) handleCloseDelete();
                }}
                title="删除服务商？"
                description={
                    activeDeleteTarget
                        ? `将永久删除“${activeDeleteTarget.name}”及关联模型。`
                        : "将永久删除该服务商及关联模型。"
                }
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
