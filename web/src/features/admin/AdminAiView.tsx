import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import type {
    SharedQuotaPeriod,
    SharedQuotaPolicy,
    SharedQuotaUsageSummary,
    SharedUserQuotaOverride,
} from "@shared/ai/tasks.ts";
import type {
    AiModelDto,
    AiProviderDto,
    NativeWebSearchMode,
    UpdateModelInput,
} from "@shared/ai/types.ts";
import type { ReasoningOverride } from "@shared/ai/model-capabilities.ts";
import { AdminPanelHeader } from "../../app/AdminShell.tsx";
import { errorMessage, useAppState } from "../../app/state.tsx";
import { ConfirmAlertDialog } from "../../app/shared-ui.tsx";
import { api, ApiError, json } from "../../lib/api.ts";
import { notifyAiModelsChanged } from "../omnibox/useAiModels.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    FormField,
    ManagementTable,
    SearchField,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import {
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "../../components/ui/table.tsx";
import { ProviderDialog, type ProviderSavePayload } from "../ai-settings/ProviderDialog.tsx";
import { applyModelUpdate, selectBatchToggleCandidates } from "../ai-settings/ai-settings-helpers.ts";
import { ProviderModelsSection } from "../ai-settings/ProviderModelsSection.tsx";
import { ReasoningConfigDialog } from "../ai-settings/ReasoningConfigDialog.tsx";
import { AdminOpsCard, AdminPill } from "./admin-shared.tsx";
import { AdminWebSearchCard } from "./AdminWebSearchCard.tsx";
import { AdminUserSharedQuotaDialog, COST_LIMIT_HINT, SharedQuotaCosts } from "./AdminUserSharedQuotaDialog.tsx";

interface QuotasOverview {
    system: { policy: SharedQuotaPolicy; revision: number; usage: SharedQuotaUsageSummary };
    defaultUser: { policy: SharedQuotaPolicy; revision: number };
    providers: Array<{
        id: string;
        name: string;
        baseUrl: string;
        enabled: boolean;
        sharedUsagePending: boolean;
        policy: SharedQuotaPolicy;
        revision: number;
        usage: SharedQuotaUsageSummary;
    }>;
    users: {
        items: Array<{
            id: string;
            username: string;
            displayName: string;
            role: string;
            disabled: boolean;
            access: "allowed" | "disabled";
            override: SharedUserQuotaOverride;
            effective: SharedQuotaPolicy;
            revision: number;
            usage: SharedQuotaUsageSummary;
        }>;
        total: number;
        page: number;
        pageSize: number;
    };
}

const PERIOD_ITEMS: Array<{ value: SharedQuotaPeriod; label: string }> = [
    { value: "day", label: "按天" },
    { value: "month", label: "按月" },
    { value: "total", label: "累计" },
];

function PolicyEditorCard({
    title,
    description,
    scope,
    policy,
    revision,
    usage,
    showSharedAccess = false,
    onSaved,
}: {
    title: string;
    description: string;
    scope: string;
    policy: SharedQuotaPolicy;
    revision: number;
    usage?: SharedQuotaUsageSummary;
    showSharedAccess?: boolean;
    onSaved: () => Promise<void>;
}) {
    const [period, setPeriod] = useState<SharedQuotaPeriod>(policy.period);
    const [timeZone, setTimeZone] = useState(policy.timeZone);
    const [maxCalls, setMaxCalls] = useState(policy.maxCalls === null ? "" : String(policy.maxCalls));
    const [maxImages, setMaxImages] = useState(policy.maxImages === null ? "" : String(policy.maxImages));
    const [maxTokens, setMaxTokens] = useState(policy.maxTokens === null ? "" : String(policy.maxTokens));
    const [maxCost, setMaxCost] = useState(policy.maxCostMicros === null ? "" : String(policy.maxCostMicros / 1_000_000));
    const [maxConcurrent, setMaxConcurrent] = useState(String(policy.maxConcurrent));
    const [maxDurationMin, setMaxDurationMin] = useState(
        policy.maxDurationMs === null ? "" : String(policy.maxDurationMs / 60_000),
    );
    const [sharedAccess, setSharedAccess] = useState<"allowed" | "disabled">(
        policy.sharedAccess === "disabled" ? "disabled" : "allowed",
    );
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const syncedKeyRef = useRef(`${scope}:${revision}`);

    useEffect(() => {
        // P2-14: resync draft only when scope or revision actually changes,
        // preserving unsaved edits during unrelated user searches or saves of other cards.
        const key = `${scope}:${revision}`;
        if (syncedKeyRef.current === key) return;
        syncedKeyRef.current = key;
        setPeriod(policy.period);
        setTimeZone(policy.timeZone);
        setMaxCalls(policy.maxCalls === null ? "" : String(policy.maxCalls));
        setMaxImages(policy.maxImages === null ? "" : String(policy.maxImages));
        setMaxTokens(policy.maxTokens === null ? "" : String(policy.maxTokens));
        setMaxCost(policy.maxCostMicros === null ? "" : String(policy.maxCostMicros / 1_000_000));
        setMaxConcurrent(String(policy.maxConcurrent));
        setMaxDurationMin(
            policy.maxDurationMs === null ? "" : String(policy.maxDurationMs / 60_000),
        );
        setSharedAccess(policy.sharedAccess === "disabled" ? "disabled" : "allowed");
    }, [scope, revision, policy]);

    async function handleSubmit(event: FormEvent) {
        event.preventDefault();
        if (saving) return;
        setError("");
        setNotice("");
        const parseNullable = (raw: string, scale = 1): number | null => {
            const trimmed = raw.trim();
            if (!trimmed) return null;
            const n = Number(trimmed);
            if (!Number.isFinite(n) || n < 0) throw new Error("限额必须为非负数字或留空表示不限");
            const scaled = Math.round(n * scale);
            if (!Number.isSafeInteger(scaled)) throw new Error("限额超出范围");
            return scaled;
        };
        let nextPolicy: Partial<SharedQuotaPolicy>;
        try {
            const parsedConcurrent = maxConcurrent.trim() === ""
                ? policy.maxConcurrent
                : Number(maxConcurrent.trim());
            if (!Number.isInteger(parsedConcurrent) || parsedConcurrent < 0 || parsedConcurrent > 32) {
                throw new Error("并发上限必须为 0–32 的整数");
            }
            nextPolicy = {
                period,
                timeZone: timeZone.trim() || "UTC",
                maxCalls: parseNullable(maxCalls),
                maxImages: parseNullable(maxImages),
                maxTokens: parseNullable(maxTokens),
                maxCostMicros: parseNullable(maxCost, 1_000_000),
                maxConcurrent: parsedConcurrent,
                maxDurationMs: parseNullable(maxDurationMin, 60_000),
                ...(showSharedAccess ? { sharedAccess } : {}),
            };
        } catch (err) {
            setError(errorMessage(err));
            return;
        }
        setSaving(true);
        try {
            await api(`/api/ai/usage/${encodeURIComponent(scope)}`, json("PUT", { revision, policy: nextPolicy }));
            setNotice("已保存");
            await onSaved();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    return (
        <AdminOpsCard
            headingId={`admin-ai-policy-${scope.replace(/[^a-z0-9_-]/gi, "-")}`}
            title={title}
            description={description}
        >
            {usage && (
                <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-[var(--muted)] tabular-nums">
                    <span>确定归属已用：调用 {usage.calls} 次 · 图片 {usage.images} 张 · Token {usage.tokens}</span>
                    <SharedQuotaCosts usage={usage} />
                    {usage.legacyUnknown !== undefined && usage.legacyUnknown > 0 && (
                        <AdminPill tone="warning">历史未归属 {usage.legacyUnknown} 条（单列）</AdminPill>
                    )}
                </div>
            )}
            <form className="grid gap-3 md:grid-cols-6 md:items-end" onInput={() => setNotice("")} onSubmit={(e) => void handleSubmit(e)}>
                <FormField label="统计周期">
                    <Select items={PERIOD_ITEMS} value={period} disabled={saving} onValueChange={(v) => {
                        if (v) {
                            setNotice("");
                            setPeriod(v as SharedQuotaPeriod);
                        }
                    }}>
                        <SelectTrigger aria-label={`${title}周期`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                            {PERIOD_ITEMS.map((item) => (
                                <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </FormField>
                <FormField label="时区">
                    <Input disabled={saving} value={timeZone} placeholder="UTC" aria-label={`${title}时区`} onInput={(e) => setTimeZone(e.currentTarget.value)} />
                </FormField>
                <FormField label="调用次数">
                    <Input disabled={saving} type="number" min={0} placeholder="不限" className="tabular-nums" aria-label={`${title}调用次数`} value={maxCalls} onInput={(e) => setMaxCalls(e.currentTarget.value)} />
                </FormField>
                <FormField label="图片张数">
                    <Input disabled={saving} type="number" min={0} placeholder="不限" className="tabular-nums" aria-label={`${title}图片张数`} value={maxImages} onInput={(e) => setMaxImages(e.currentTarget.value)} />
                </FormField>
                <FormField label="Token 上限">
                    <Input disabled={saving} type="number" min={0} placeholder="不限" className="tabular-nums" aria-label={`${title}Token上限`} value={maxTokens} onInput={(e) => setMaxTokens(e.currentTarget.value)} />
                </FormField>
                <FormField label={`金额上限（${policy.currency}）`}>
                    <Input disabled={saving} type="number" min={0} step="any" placeholder="不限" className="tabular-nums" aria-label={`${title}金额上限`} value={maxCost} onInput={(e) => setMaxCost(e.currentTarget.value)} />
                </FormField>
                <p className="md:col-span-6 text-xs text-[var(--muted)]">{COST_LIMIT_HINT}</p>
                <details className="md:col-span-6 rounded-[var(--control-radius)] border border-[var(--border-subtle)] px-3 py-2">
                    <summary className="cursor-pointer text-xs font-medium text-[var(--muted)]">
                        高级限额（并发与时长{showSharedAccess ? " / 默认权限" : ""}）
                    </summary>
                    <div className="mt-3 grid gap-3 md:grid-cols-3 md:items-end">
                        <FormField label="并发上限（0–32）">
                            <Input disabled={saving} type="number" min={0} max={32} step={1} className="tabular-nums" aria-label={`${title}并发上限`} value={maxConcurrent} onInput={(e) => setMaxConcurrent(e.currentTarget.value)} />
                        </FormField>
                        <FormField label="时长上限（分钟）">
                            <Input disabled={saving} type="number" min={0} step="any" placeholder="不限" className="tabular-nums" aria-label={`${title}时长上限`} value={maxDurationMin} onInput={(e) => setMaxDurationMin(e.currentTarget.value)} />
                        </FormField>
                        {showSharedAccess && (
                            <FormField label="默认共享权限">
                                <RadioGroup
                                    variant="segmented"
                                    aria-label="默认共享权限"
                                    value={sharedAccess}
                                    disabled={saving}
                                    onValueChange={(next) => {
                                        if (next === "allowed" || next === "disabled") {
                                            setNotice("");
                                            setSharedAccess(next);
                                        }
                                    }}
                                >
                                    <RadioGroupItem value="allowed">允许</RadioGroupItem>
                                    <RadioGroupItem value="disabled">默认禁用</RadioGroupItem>
                                </RadioGroup>
                            </FormField>
                        )}
                    </div>
                </details>
                <div className="flex flex-wrap items-center gap-2 md:col-span-6">
                    <Button type="submit" size="sm" disabled={saving}>
                        {saving ? "保存中…" : "保存限额"}
                    </Button>
                    {notice && <span className="text-xs text-[var(--muted)]">{notice}</span>}
                    {error && <StatusBanner tone="error" density="compact">{error}</StatusBanner>}
                </div>
            </form>
        </AdminOpsCard>
    );
}

export function AdminAiView() {
    const { user } = useAppState();
    const [providers, setProviders] = useState<AiProviderDto[]>([]);
    const [models, setModels] = useState<AiModelDto[]>([]);
    const [quotas, setQuotas] = useState<QuotasOverview | null>(null);
    const [webSearchNotice, setWebSearchNotice] = useState("");
    const [query, setQuery] = useState("");
    const currentSearch = useRef<{ query: string; page: number; pendingPage?: number } | null>(null);
    const [batchError, setBatchError] = useState("");
    const loadAbortRef = useRef<AbortController | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [working, setWorking] = useState(false);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [editingProvider, setEditingProvider] = useState<AiProviderDto | null>(null);
    const [providerAction, setProviderAction] = useState<"manual" | "review">();
    const [modelRefreshError, setModelRefreshError] = useState("");
    const [configuringModel, setConfiguringModel] = useState<AiModelDto | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<AiProviderDto | null>(null);
    const [quotaUser, setQuotaUser] = useState<{ id: string; username: string } | null>(null);
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
    const [filters, setFilters] = useState<Record<string, string>>({});

    const loadAll = useCallback(async (requestedPage?: number, afterModelSave = false) => {
        const searchState = currentSearch.current;
        if (!searchState) return;
        const { query: search, page, pendingPage } = searchState;
        const targetPage = requestedPage ?? pendingPage ?? page;
        searchState.pendingPage = targetPage;
        setLoading(true);
        loadAbortRef.current?.abort();
        const controller = new AbortController();
        loadAbortRef.current = controller;
        setError("");
        try {
            const opts = { signal: controller.signal, expectedUserId: user?.id };
            const [p, m, q] = await Promise.all([
                api<AiProviderDto[]>("/api/ai/providers", opts),
                api<AiModelDto[]>("/api/ai/models", opts),
                api<QuotasOverview>(`/api/admin/ai/quotas?q=${encodeURIComponent(search)}&page=${targetPage}&pageSize=20`, opts),
            ]);
            if (controller.signal.aborted) return;
            setProviders(p.filter((item) => item.scope === "system"));
            setModels(m);
            setModelRefreshError("");
            searchState.page = q.users.page;
            setQuotas(q);
        } catch (err) {
            if (controller.signal.aborted) return;
            const message = errorMessage(err);
            if (afterModelSave) setModelRefreshError(`模型已保存，但列表刷新失败：${message}`);
            setError(message);
        } finally {
            if (!controller.signal.aborted) {
                delete searchState.pendingPage;
                setLoading(false);
            }
        }
    }, [user?.id]);

    useLayoutEffect(() => {
        currentSearch.current = { query, page: 1 };
        void loadAll();
        return () => {
            currentSearch.current = null;
            loadAbortRef.current?.abort();
        };
    }, [loadAll, query]);

    async function saveProvider(payload: ProviderSavePayload): Promise<string | null | { conflict: string }> {
        setWorking(true);
        try {
            const opts = { expectedUserId: user?.id };
            const { editingId, selected, ...body } = payload;
            if (editingId && payload.manualModels) {
                await api(`/api/ai/providers/${encodeURIComponent(editingId)}/manual`, {
                    ...json("POST", { manualModels: payload.manualModels, requestKey: payload.requestKey, expectedUpdatedAt: editingProvider?.updatedAt }),
                    ...opts,
                });
            } else if (editingId && payload.previewId && selected) {
                await api(`/api/ai/providers/${encodeURIComponent(editingId)}/apply`, {
                    ...json("POST", {
                        previewId: payload.previewId,
                        expectedImageDefaults: payload.expectedImageDefaults,
                        selected,
                        changes: payload.changes,
                        generationDefault: payload.generationDefault,
                        editingDefault: payload.editingDefault,
                        replaceDefaults: payload.replaceDefaults,
                    }),
                    ...opts,
                });
            } else if (editingId) {
                const nextApiKey = payload.apiKey.trim();
                await api(`/api/ai/providers/${encodeURIComponent(editingId)}`, {
                    ...json("PUT", {
                        name: payload.name,
                        baseUrl: payload.baseUrl,
                        ...(nextApiKey ? { apiKey: nextApiKey } : {}),
                        scope: "system",
                        discoveryMode: payload.discoveryMode,
                        protocol: payload.protocol,
                        authMode: payload.authMode,
                        enabled: payload.enabled,
                        approveSharedUsage: payload.approveSharedUsage,
                        expectedUpdatedAt: editingProvider?.updatedAt,
                    }),
                    ...opts,
                });
            } else {
                await api("/api/ai/providers", {
                    ...json("POST", { ...body, scope: "system" }),
                    ...opts,
                });
            }
            setDialogOpen(false);
            setEditingProvider(null);
            notifyAiModelsChanged();
            await loadAll();
            return null;
        } catch (err) {
            if (payload.previewId && err instanceof ApiError && (err.code === 409 || err.code === 410)) {
                return { conflict: errorMessage(err) };
            }
            return errorMessage(err);
        } finally {
            setWorking(false);
        }
    }

    async function patchModel(modelId: string, patch: UpdateModelInput | Record<string, unknown>): Promise<string | null> {
        setWorking(true);
        setError("");
        try {
            const saved = await api<AiModelDto>(`/api/ai/models/${encodeURIComponent(modelId)}`, {
                ...json("PATCH", patch),
                expectedUserId: user?.id,
            });
            // The model write is committed even if a subsequent quota read fails.
            setModels((items) => applyModelUpdate(items, saved, patch.isDefault === true));
            notifyAiModelsChanged();
            await loadAll(undefined, configuringModel?.id === modelId);
            return null;
        } catch (err) {
            const msg = errorMessage(err);
            setError(msg);
            return msg;
        } finally {
            setWorking(false);
        }
    }

    async function saveModelReasoning(
        modelId: string,
        override: ReasoningOverride | undefined,
        nativeWebSearchMode: NativeWebSearchMode | undefined,
        declarations: UpdateModelInput,
    ): Promise<string | null> {
        return patchModel(modelId, {
            ...declarations,
            ...(override !== undefined ? { reasoningOverride: override } : {}),
            ...(nativeWebSearchMode !== undefined ? { nativeWebSearchMode } : {}),
        });
    }

    if (!user) return null;

    return (
        <section className="flex flex-col gap-5 min-w-0">
            <AdminPanelHeader
                title="共享 AI 治理"
                description="管理全站共享服务商、外置联网搜索、共享周期额度与单用户覆盖。个人 API Key 消耗与费用不在此统计或限制。"
                actions={(
                    <>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={loading || working}
                            onClick={() => {
                                setBatchError("");
                                void loadAll();
                            }}
                        >
                            <RefreshCw size="1em" className="icon-sm" aria-hidden="true" />
                            <span>刷新</span>
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            data-admin-ai-action="add-shared-provider"
                            onClick={() => {
                                setEditingProvider(null);
                                setProviderAction(undefined);
                                setDialogOpen(true);
                            }}
                        >
                            <Plus size="1em" className="icon-sm" aria-hidden="true" />
                            <span>添加共享服务商</span>
                        </Button>
                    </>
                )}
            />

            {error && <StatusBanner tone="error">{error}</StatusBanner>}
            {batchError && <StatusBanner tone="error">{batchError}</StatusBanner>}

            <div className="grid gap-4">
                {providers.length === 0 ? (
                    <AdminOpsCard
                        headingId="admin-ai-providers-empty"
                        title="共享服务商与模型"
                        description="暂无系统共享服务商。添加后新模型默认不对全员开放，由您勾选后生效。"
                    >
                        <p className="px-5 pb-4 text-sm text-[var(--muted)]">
                            点击右上角“添加共享服务商”开始配置。
                        </p>
                    </AdminOpsCard>
                ) : providers.map((provider) => (
                    <ProviderModelsSection
                        key={provider.id}
                        provider={provider}
                        models={models.filter((m) => m.providerId === provider.id)}
                        manageable
                        collapsed={collapsed.has(provider.id)}
                        filterValue={filters[provider.id] ?? ""}
                        working={working}
                        isBatchBusy={false}
                        isDeleting={false}
                        pendingModelIds={new Set()}
                        onToggleCollapse={(id) => setCollapsed((prev) => {
                            const next = new Set(prev);
                            if (next.has(id)) next.delete(id);
                            else next.add(id);
                            return next;
                        })}
                        onFilterChange={(id, value) => setFilters((prev) => ({ ...prev, [id]: value }))}
                        onEditProvider={(p, act) => {
                            setEditingProvider(p);
                            setProviderAction(act);
                            setDialogOpen(true);
                        }}
                        onToggleProviderEnabled={(p) => {
                            setWorking(true);
                            void api(`/api/ai/providers/${encodeURIComponent(p.id)}`, json("PUT", { enabled: !p.enabled }))
                                .then(() => { notifyAiModelsChanged(); return loadAll(); })
                                .catch((e) => setError(errorMessage(e)))
                                .finally(() => setWorking(false));
                        }}
                        onDeleteProvider={(p) => setDeleteTarget(p)}
                        onToggleModelEnabled={(_p, m, checked) => void patchModel(m.id, { enabled: checked })}
                        onToggleModelVisible={(m, checked) => void patchModel(m.id, { visibleToUsers: checked })}
                        onSetDefaultModel={(id) => void patchModel(id, { isDefault: true })}
                        onBatchToggleModels={(p, targetModels, enable) => {
                            const ids = selectBatchToggleCandidates(p.scope, targetModels, enable).map((m) => m.id);
                            if (!ids.length) return;
                            setWorking(true);
                            setBatchError("");
                            void api(`/api/ai/providers/${encodeURIComponent(p.id)}/toggle-models`, {
                                ...json("POST", { expectedUpdatedAt: p.updatedAt, ids, enabled: enable }),
                                expectedUserId: user.id,
                            })
                                .then(() => { notifyAiModelsChanged(); })
                                .catch((err) => setBatchError(errorMessage(err)))
                                .finally(async () => {
                                    await loadAll();
                                    setWorking(false);
                                });
                        }}
                        onOpenModelConfig={setConfiguringModel}
                    />
                ))}
            </div>

            <AdminWebSearchCard onNotify={setWebSearchNotice} />
            {webSearchNotice && <StatusBanner tone="info" density="compact">{webSearchNotice}</StatusBanner>}

            {quotas && (
                <div className="grid gap-4">
                    <PolicyEditorCard
                        title="全站共享总额度"
                        description="留空表示不限；单用户自定义上限不能突破此处硬约束。"
                        scope="system"
                        policy={quotas.system.policy}
                        revision={quotas.system.revision}
                        usage={quotas.system.usage}
                        onSaved={() => loadAll()}
                    />
                    <PolicyEditorCard
                        title="默认每用户共享额度"
                        description="未单独覆盖的用户自动继承此处配置。"
                        scope="shared:default_user"
                        policy={quotas.defaultUser.policy}
                        revision={quotas.defaultUser.revision}
                        showSharedAccess
                        onSaved={() => loadAll()}
                    />
                    {quotas.providers.map((p) => (
                        <PolicyEditorCard
                            key={p.id}
                            title={`服务商限额 · ${p.name}`}
                            description="针对该共享服务商的可选独立硬限额。"
                            scope={`provider:${p.id}`}
                            policy={p.policy}
                            revision={p.revision}
                            usage={p.usage}
                            onSaved={() => loadAll()}
                        />
                    ))}

                    <AdminOpsCard
                        headingId="admin-ai-user-quotas"
                        title="用户共享额度覆盖"
                        description="按用户名检索并单独调整访问权限或限额，不影响个人 API Key。"
                    >
                        <div className="mb-3 max-w-sm">
                            <SearchField
                                value={query}
                                placeholder="搜索用户名或显示名"
                                onValueChange={setQuery}
                            />
                        </div>
                        <ManagementTable>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>用户</TableHead>
                                    <TableHead>共享权限</TableHead>
                                    <TableHead>有效限额（次 / 图 / Token）</TableHead>
                                    <TableHead>本周期已用</TableHead>
                                    <TableHead className="text-end">操作</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {quotas.users.items.map((item) => (
                                    <TableRow key={item.id}>
                                        <TableCell>
                                            <div className="font-medium">{item.displayName}</div>
                                            <div className="text-xs text-[var(--muted)]">@{item.username}</div>
                                        </TableCell>
                                        <TableCell>
                                            <AdminPill tone={item.access === "disabled" ? "danger" : "success"}>
                                                {item.access === "disabled" ? "已禁用共享" : "允许"}
                                            </AdminPill>
                                        </TableCell>
                                        <TableCell className="tabular-nums text-xs">
                                            {item.effective.maxCalls ?? "不限"} / {item.effective.maxImages ?? "不限"} / {item.effective.maxTokens ?? "不限"}
                                        </TableCell>
                                        <TableCell className="tabular-nums text-xs">
                                            {item.usage.calls} / {item.usage.images} / {item.usage.tokens}
                                            <SharedQuotaCosts usage={item.usage} />
                                        </TableCell>
                                        <TableCell className="text-end">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                onClick={() => setQuotaUser({ id: item.id, username: item.username })}
                                            >
                                                调整额度
                                            </Button>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </ManagementTable>
                        {quotas.users.total > quotas.users.pageSize && (
                            <div className="mt-3 flex items-center justify-between gap-2 text-xs text-[var(--muted)] tabular-nums">
                                <span>
                                    第 {quotas.users.page} / {Math.ceil(quotas.users.total / quotas.users.pageSize)} 页（共 {quotas.users.total} 人）
                                </span>
                                <div className="flex items-center gap-2">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={quotas.users.page <= 1 || loading}
                                        onClick={() => void loadAll(quotas.users.page - 1)}
                                    >
                                        上一页
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={quotas.users.page >= Math.ceil(quotas.users.total / quotas.users.pageSize) || loading}
                                        onClick={() => void loadAll(quotas.users.page + 1)}
                                    >
                                        下一页
                                    </Button>
                                </div>
                            </div>
                        )}
                    </AdminOpsCard>
                </div>
            )}

            <ProviderDialog
                open={dialogOpen}
                editingProvider={editingProvider}
                action={providerAction}
                models={models}
                expectedUserId={user.id}
                isAdmin
                allowSystemScope
                fixedScope="system"
                working={working}
                onClose={() => { if (!working) setDialogOpen(false); }}
                onSave={saveProvider}
            />

            <ReasoningConfigDialog
                open={configuringModel !== null}
                model={models.find((m) => m.id === configuringModel?.id) ?? null}
                sharedUsagePending={providers.find((p) => p.id === configuringModel?.providerId)?.sharedUsagePending}
                manageable
                allowPricing
                refreshError={modelRefreshError}
                working={working}
                onClose={() => {
                    if (working) return;
                    setConfiguringModel(null);
                    setModelRefreshError("");
                }}
                onRefresh={() => loadAll()}
                onSave={saveModelReasoning}
                onRevert={(id, reset) => patchModel(id, { reset })}
            />

            <AdminUserSharedQuotaDialog
                userId={quotaUser?.id ?? null}
                username={quotaUser?.username}
                open={Boolean(quotaUser)}
                onClose={() => setQuotaUser(null)}
                onSaved={() => void loadAll()}
            />

            <ConfirmAlertDialog
                open={Boolean(deleteTarget)}
                onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
                title={`删除共享服务商“${deleteTarget?.name ?? ""}”？`}
                description="删除后所有用户将无法再使用该服务商下的共享模型。"
                confirmLabel="删除"
                agentConfirm="删除该系统共享服务商及其模型"
                onConfirm={() => {
                    if (!deleteTarget) return;
                    const targetId = deleteTarget.id;
                    setDeleteTarget(null);
                    setWorking(true);
                    void api(`/api/ai/providers/${encodeURIComponent(targetId)}`, { method: "DELETE" })
                        .then(() => { notifyAiModelsChanged(); return loadAll(); })
                        .catch((e) => setError(errorMessage(e)))
                        .finally(() => setWorking(false));
                }}
            />
        </section>
    );
}
