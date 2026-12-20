import {
    type FormEvent,
    type ReactNode,
    useEffect,
    useRef,
    useState,
} from "react";
import { ShieldCheck, SlidersHorizontal } from "lucide-react";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../components/ui/select.tsx";
import { Switch } from "../components/ui/switch.tsx";
import {
    EmptyState,
    LoadingState,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import { ThemeChoices } from "../components/searcher/ThemeChoices.tsx";
import { THEME_LABELS } from "../design-system/theme.ts";
import { api, json } from "../lib/api.ts";
import { errorMessage } from "./state.tsx";
import type { SystemSettingsDto } from "./AdminOverview.tsx";
import { normalizeTheme } from "@shared/contracts.ts";
import type { AiWebSearchConfigDto } from "@shared/ai/types.ts";
import { SEARCH_ENGINES } from "@shared/engines.ts";
import { AdminPanelHeader } from "./AdminShell.tsx";
import { ConfirmAlertDialog, useAutoClear } from "./shared-ui.tsx";
import {
    AdminOpsCard,
    AdminOpsRow,
    AdminPill,
} from "../features/admin/admin-shared.tsx";
import {
    AdminWebSearchCard,
    describeWebSearchPill,
} from "../features/admin/AdminWebSearchCard.tsx";
import {
    DESTRUCTIVE_ACTION_KEY,
    useNavigationGuard,
} from "./navigation-guards.tsx";
import "../features/admin/admin-ops.css";

const DEFAULT_ENGINE_ITEMS = SEARCH_ENGINES.map((engine) => ({
    value: engine.id,
    label: engine.label,
}));

const DEFAULT_ENGINE_LABELS = Object.fromEntries(
    SEARCH_ENGINES.map((engine) => [engine.id, engine.label]),
) as Record<SystemSettingsDto["defaultEngine"], string>;

const RETENTION_MIN = 1;
const RETENTION_MAX = 3650;
const RETENTION_PRESETS: readonly number[] = [30, 90, 180, 365];
const SAVED_NOTICE_MS = 4000;

function parseRetentionDays(raw: string): number | null {
    if (!/^\d+$/.test(raw.trim())) return null;
    const days = Number(raw.trim());
    return days >= RETENTION_MIN && days <= RETENTION_MAX ? days : null;
}

export function AdminSystemSettings() {
    const [settings, setSettings] = useState<SystemSettingsDto>({
        auditRetentionDays: 90,
        allowRegistration: true,
        defaultEngine: "bing",
        defaultTheme: "system",
        defaultSearchTarget: "same",
    });
    const [savedSettings, setSavedSettings] = useState<
        SystemSettingsDto | null
    >(null);
    // The field keeps what was typed; an empty or out-of-range value is an
    // error of the field, never silently replaced.
    const [retentionInput, setRetentionInput] = useState("90");
    const [retentionError, setRetentionError] = useState("");
    const retentionRef = useRef<HTMLInputElement>(null);
    const [initialized, setInitialized] = useState(false);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [savedAt, setSavedAt] = useState<number | null>(null);
    const [webSearchConfig, setWebSearchConfig] = useState<
        AiWebSearchConfigDto | null
    >(null);
    const [webSearchNotice, setWebSearchNotice] = useState("");

    const parsedRetention = parseRetentionDays(retentionInput);
    const retentionSummary = parsedRetention !== null
        ? `${parsedRetention} 天`
        : retentionInput.trim()
        ? `${retentionInput.trim()} 天（无效）`
        : "未填写";

    const summaryItems: {
        label: string;
        changed: boolean;
        value: ReactNode;
        tone?: "danger";
    }[] = [
        {
            label: "访客注册",
            changed: savedSettings !== null &&
                settings.allowRegistration !== savedSettings.allowRegistration,
            value: (
                <AdminPill
                    tone={settings.allowRegistration ? "success" : "neutral"}
                    dot
                >
                    <span>
                        {settings.allowRegistration
                            ? "开放注册"
                            : "仅管理员"}
                    </span>
                </AdminPill>
            ),
        },
        {
            label: "审计保留",
            changed: savedSettings !== null &&
                retentionInput.trim() !==
                    String(savedSettings.auditRetentionDays),
            value: retentionSummary,
            tone: parsedRetention === null ? "danger" : undefined,
        },
        {
            label: "默认搜索引擎",
            changed: savedSettings !== null &&
                settings.defaultEngine !== savedSettings.defaultEngine,
            value: DEFAULT_ENGINE_LABELS[settings.defaultEngine],
        },
        {
            label: "默认主题",
            changed: savedSettings !== null &&
                settings.defaultTheme !== savedSettings.defaultTheme,
            value: THEME_LABELS[settings.defaultTheme],
        },
        {
            label: "打开方式",
            changed: savedSettings !== null &&
                settings.defaultSearchTarget !==
                    savedSettings.defaultSearchTarget,
            value: settings.defaultSearchTarget === "new"
                ? "新标签页"
                : "当前标签页",
        },
        {
            label: "AI 联网搜索",
            changed: false,
            value: (() => {
                const pill = describeWebSearchPill(webSearchConfig);
                return (
                    <AdminPill tone={pill.tone} dot={pill.dot}>
                        <span>{pill.label}</span>
                    </AdminPill>
                );
            })(),
        },
    ];
    const changedCount = summaryItems.filter((item) => item.changed).length;
    const isDirty = changedCount > 0;

    function patchSetting<K extends keyof SystemSettingsDto>(
        key: K,
        value: SystemSettingsDto[K],
    ) {
        setSettings((prev) => ({ ...prev, [key]: value }));
    }

    const blocked = useNavigationGuard({
        blocks: (intent) => {
            if (!isDirty) return false;
            if (intent.nextLocation.key === DESTRUCTIVE_ACTION_KEY) return true;
            return intent.nextLocation.pathname !==
                intent.currentLocation.pathname;
        },
        warnOnUnload: () => isDirty,
    });

    useAutoClear(savedAt !== null, () => setSavedAt(null), SAVED_NOTICE_MS);
    useAutoClear(
        webSearchNotice !== "",
        () => setWebSearchNotice(""),
        SAVED_NOTICE_MS,
    );

    function applySettings(next: SystemSettingsDto) {
        setSettings(next);
        setSavedSettings(next);
        setRetentionInput(String(next.auditRetentionDays));
        setRetentionError("");
    }

    async function loadSettings() {
        setLoading(true);
        setError("");
        try {
            applySettings(
                await api<SystemSettingsDto>("/api/admin/system/settings"),
            );
            setInitialized(true);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        void loadSettings();
    }, []);

    function handleDiscard() {
        if (savedSettings) applySettings(savedSettings);
        setError("");
    }

    async function handleSubmit(e: FormEvent) {
        e.preventDefault();
        const auditRetentionDays = parseRetentionDays(retentionInput);
        if (auditRetentionDays === null) {
            setRetentionError(
                `保留期限须为 ${RETENTION_MIN}–${RETENTION_MAX} 之间的整数`,
            );
            retentionRef.current?.focus();
            return;
        }
        setSaving(true);
        setError("");
        setSavedAt(null);
        try {
            applySettings(
                await api<SystemSettingsDto>(
                    "/api/admin/system/settings",
                    json("PATCH", { ...settings, auditRetentionDays }),
                ),
            );
            setSavedAt(Date.now());
        } catch (err) {
            setError(`保存失败：${errorMessage(err)}`);
        } finally {
            setSaving(false);
        }
    }

    if (!initialized) {
        return (
            <div className="admin-ops-section flex flex-col gap-5 min-w-0">
                <AdminPanelHeader title="设置" />
                {loading
                    ? <LoadingState>加载中…</LoadingState>
                    : (
                        <EmptyState
                            illustration="load-error"
                            title="加载失败"
                            description={error}
                            action={
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => void loadSettings()}
                                >
                                    重试
                                </Button>
                            }
                        />
                    )}
            </div>
        );
    }

    return (
        <form
            onSubmit={handleSubmit}
            noValidate
            className="admin-ops-section flex flex-col gap-5 min-w-0 [&>.admin-panel-header]:mb-0"
        >
            <AdminPanelHeader title="设置" />

            {error && (
                <StatusBanner tone="error" density="compact">
                    {error}
                </StatusBanner>
            )}

            <StatusBanner
                tone="success"
                presentation="floating"
                open={savedAt !== null || webSearchNotice !== ""}
            >
                {webSearchNotice || "系统设置已保存"}
            </StatusBanner>

            <div className="admin-settings-layout grid gap-5 items-start min-w-0">
                <div className="admin-settings-main flex flex-col gap-5 min-w-0">
                    <AdminOpsCard
                        headingId="admin-settings-security-heading"
                        title="访问与安全"
                        icon={<ShieldCheck size="1.05em" />}
                        iconTone="accent"
                    >
                        <div className="admin-ops-card-body flex flex-col min-w-0">
                            <AdminOpsRow
                                title="允许访客注册"
                                labelFor="allowRegistration"
                                description="关闭后仅管理员可创建账户"
                            >
                                <div className="admin-ops-row-control flex items-center justify-end flex-wrap gap-2 min-w-0">
                                    <Switch
                                        id="allowRegistration"
                                        aria-label="允许访客注册"
                                        checked={settings.allowRegistration}
                                        disabled={saving}
                                        onCheckedChange={(checked) =>
                                            patchSetting(
                                                "allowRegistration",
                                                checked,
                                            )}
                                    />
                                </div>
                            </AdminOpsRow>

                            <AdminOpsRow
                                title="审计日志保留"
                                labelFor="auditRetentionDays"
                                description="超期记录自动清理"
                                vertical
                            >
                                <div className="admin-ops-retention-stack flex flex-col items-start gap-3 min-w-0">
                                    <div className="admin-ops-retention-controls flex items-center flex-wrap gap-3 min-w-0">
                                        <div className="admin-ops-retention-field inline-flex items-center gap-2">
                                            <Input
                                                ref={retentionRef}
                                                id="auditRetentionDays"
                                                data-field="standalone"
                                                className="admin-ops-retention-input"
                                                placeholder={`${RETENTION_MIN}–${RETENTION_MAX}`}
                                                type="number"
                                                inputMode="numeric"
                                                min={RETENTION_MIN}
                                                max={RETENTION_MAX}
                                                disabled={saving}
                                                aria-invalid={Boolean(
                                                    retentionError,
                                                ) || undefined}
                                                aria-describedby={retentionError
                                                    ? "auditRetentionDays-error"
                                                    : undefined}
                                                value={retentionInput}
                                                onChange={(e) => {
                                                    setRetentionInput(
                                                        e.target.value,
                                                    );
                                                    setRetentionError("");
                                                }}
                                            />
                                            <span className="admin-ops-unit text-[var(--muted)]">
                                                天
                                            </span>
                                        </div>

                                        <RadioGroup
                                            variant="segmented"
                                            aria-label="审计日志保留期限快捷选项"
                                            disabled={saving}
                                            value={RETENTION_PRESETS.map(String)
                                                    .includes(
                                                        retentionInput.trim(),
                                                    )
                                                ? retentionInput.trim()
                                                : ""}
                                            onValueChange={(next) => {
                                                setRetentionInput(String(next));
                                                setRetentionError("");
                                            }}
                                        >
                                            {RETENTION_PRESETS.map((days) => (
                                                <RadioGroupItem
                                                    key={days}
                                                    value={String(days)}
                                                >
                                                    {days} 天
                                                </RadioGroupItem>
                                            ))}
                                        </RadioGroup>
                                    </div>

                                    {retentionError && (
                                        <div
                                            id="auditRetentionDays-error"
                                            role="alert"
                                            className="admin-ops-field-message text-[var(--muted)]"
                                            data-tone="danger"
                                        >
                                            {retentionError}
                                        </div>
                                    )}
                                </div>
                            </AdminOpsRow>
                        </div>
                    </AdminOpsCard>

                    <AdminOpsCard
                        headingId="admin-settings-defaults-heading"
                        title="新账户与访客默认"
                        icon={<SlidersHorizontal size="1.05em" />}
                        iconTone="neutral"
                    >
                        <div className="admin-ops-card-body flex flex-col min-w-0">
                            <AdminOpsRow title="默认搜索引擎">
                                <div className="admin-ops-row-control flex items-center justify-end flex-wrap gap-2 min-w-0">
                                    <Select
                                        items={DEFAULT_ENGINE_ITEMS}
                                        value={settings.defaultEngine}
                                        disabled={saving}
                                        onValueChange={(next) => {
                                            if (next !== null) {
                                                patchSetting(
                                                    "defaultEngine",
                                                    next as SystemSettingsDto[
                                                        "defaultEngine"
                                                    ],
                                                );
                                            }
                                        }}
                                    >
                                        <SelectTrigger
                                            aria-label="默认搜索引擎"
                                            className="admin-ops-select-trigger"
                                        >
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {SEARCH_ENGINES.map((engine) => (
                                                <SelectItem
                                                    key={engine.id}
                                                    value={engine.id}
                                                >
                                                    {engine.label}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </AdminOpsRow>

                            <AdminOpsRow title="默认主题" vertical>
                                <div className="admin-ops-row-control flex items-center justify-end flex-wrap gap-2 min-w-0">
                                    <ThemeChoices
                                        value={settings.defaultTheme}
                                        label="默认主题"
                                        onValueChange={(next) =>
                                            patchSetting(
                                                "defaultTheme",
                                                normalizeTheme(next),
                                            )}
                                    />
                                </div>
                            </AdminOpsRow>

                            <AdminOpsRow title="打开方式">
                                <div className="admin-ops-row-control flex items-center justify-end flex-wrap gap-2 min-w-0">
                                    <RadioGroup
                                        variant="segmented"
                                        aria-label="打开方式"
                                        disabled={saving}
                                        value={settings.defaultSearchTarget}
                                        onValueChange={(next) =>
                                            patchSetting(
                                                "defaultSearchTarget",
                                                next as SystemSettingsDto[
                                                    "defaultSearchTarget"
                                                ],
                                            )}
                                    >
                                        <RadioGroupItem value="same">
                                            当前标签页
                                        </RadioGroupItem>
                                        <RadioGroupItem value="new">
                                            新标签页
                                        </RadioGroupItem>
                                    </RadioGroup>
                                </div>
                            </AdminOpsRow>
                        </div>
                    </AdminOpsCard>

                    {isDirty && (
                        <div
                            className="admin-dirty-bar sticky flex items-center justify-between flex-wrap gap-3 px-4 py-3 rounded-[var(--radius)]"
                            role="region"
                            aria-label="未保存设置操作栏"
                        >
                            <div className="admin-dirty-bar-info inline-flex items-center gap-2 font-medium text-[var(--foreground)] tabular-nums">
                                <span
                                    className="admin-dirty-bar-dot rounded-[var(--radius-pill)] shrink-0"
                                    aria-hidden="true"
                                />
                                <span>{changedCount} 项未保存</span>
                            </div>
                            <div className="admin-dirty-bar-actions flex items-center gap-2 ms-auto">
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={saving}
                                    onClick={handleDiscard}
                                >
                                    放弃
                                </Button>
                                <Button
                                    type="submit"
                                    variant="default"
                                    disabled={saving || loading}
                                >
                                    <span>
                                        {saving ? "保存中…" : "保存"}
                                    </span>
                                </Button>
                            </div>
                        </div>
                    )}

                    <AdminWebSearchCard
                        onConfigChange={setWebSearchConfig}
                        onNotify={setWebSearchNotice}
                    />
                </div>

                <aside
                    className="admin-surface ui-surface-card admin-ops-card admin-settings-summary sticky flex flex-col min-w-0"
                    aria-labelledby="admin-settings-summary-heading"
                >
                    <header className="admin-ops-card-head flex items-start justify-between gap-3 px-5 py-4 min-w-0">
                        <div className="admin-ops-card-titles flex flex-col gap-[var(--space-half)] min-w-0">
                            <h3
                                id="admin-settings-summary-heading"
                                className="admin-ops-card-title m-0 font-semibold text-[var(--foreground)]"
                            >
                                策略生效摘要
                            </h3>
                        </div>
                        <AdminPill tone={isDirty ? "accent" : "neutral"}>
                            {isDirty ? `${changedCount} 项变更` : "已生效"}
                        </AdminPill>
                    </header>

                    <dl className="admin-ops-summary-list flex flex-col m-0 py-2">
                        {summaryItems.map(({ label, changed, value, tone }) => (
                            <div
                                key={label}
                                className="admin-ops-summary-item flex items-center justify-between gap-2 px-5 py-2"
                                data-changed={changed || undefined}
                            >
                                <dt className="inline-flex items-center gap-1 text-[var(--muted)] m-0 shrink-0">
                                    {changed && (
                                        <span
                                            className="admin-ops-changed-dot inline-block rounded-[var(--radius-pill)] shrink-0"
                                            aria-hidden="true"
                                        />
                                    )}
                                    <span>{label}</span>
                                </dt>
                                <dd
                                    data-tone={tone}
                                    className="m-0 font-medium text-[var(--foreground)] tabular-nums text-end min-w-0 [overflow-wrap:anywhere]"
                                >
                                    {value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                </aside>
            </div>

            <ConfirmAlertDialog
                open={blocked !== null}
                onOpenChange={(open) => {
                    if (!open) blocked?.reset();
                }}
                title="放弃未保存更改？"
                description={`有 ${changedCount} 项未保存修改，离开将丢失。`}
                cancelLabel="继续编辑"
                confirmLabel="放弃并离开"
                agentConfirm="放弃未保存的系统设置修改并离开"
                onConfirm={() => blocked?.proceed()}
            />
        </form>
    );
}
