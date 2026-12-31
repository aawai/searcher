import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { UsageMetrics, UsagePeriod, UsageReport } from "@shared/ai/tasks.ts";
import type { AiProviderDto } from "@shared/ai/types.ts";
import type { PageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { api } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group.tsx";
import { SettingsRow, SettingsGroup, StatusBanner } from "../../components/searcher/semantic.tsx";
import { errorMessage, useAppState } from "../../app/state.tsx";
import { usagePurposeLabel } from "./usage-display.ts";

function size(value: number) {
    if (value < 1024) return `${value} B`;
    const unit = value < 1048576 ? 1024 : 1048576;
    return `${(value / unit).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} ${unit === 1024 ? "KiB" : "MiB"}`;
}

function formatQuotaCap(value: number | null, suffix = ""): string {
    return value === null ? "不限" : `${value}${suffix}`;
}

function usageDescription(m: UsageMetrics) {
    const attempts = m.calls + m.possibleCalls;
    function tokens(value: number, missing: number) {
        if (missing > 0 && missing === attempts) return "未报告";
        return `${value.toLocaleString("zh-CN")}${missing ? "（部分未报告）" : ""}`;
    }

    const calls = m.possibleCalls ? `${m.calls} 次（另有 ${m.possibleCalls} 次待确认）` : `${m.calls} 次`;
    const images = [];
    if (m.images || (!m.pendingImages && !m.missingImages))
        images.push(`${m.images} 张`);
    if (m.pendingImages) images.push(`${m.pendingImages} 张待确认`);
    if (m.missingImages) images.push(`${m.missingImages} 次未报告`);
    return `${calls} · 图片 ${images.join("，")} · 输入 ${tokens(m.inputTokens, m.missingInput)} / 输出 ${tokens(m.outputTokens, m.missingOutput)} Token`;
}

function dismissedKey(userId: string) {
    return `searcher:dismissed-legacy-personal-cost-notice:${userId}`;
}

function isLegacyNoticeDismissed(userId: string): boolean {
    try {
        return globalThis.localStorage?.getItem(dismissedKey(userId)) === "1";
    } catch {
        return false;
    }
}

function dismissLegacyNotice(userId: string): void {
    try {
        globalThis.localStorage?.setItem(dismissedKey(userId), "1");
    } catch {
        // ignore storage errors
    }
}

type Props = {
    Link: PageHost["Link"];
    revision: number;
    providers: Pick<AiProviderDto, "id" | "scope" | "name">[];
};

export function BoundedUsageSettings(props: Props) {
    const { user } = useAppState();
    return user ? <AccountUsage key={user.id} {...props} owner={user.id} /> : null;
}

function AccountUsage({ Link, revision, owner }: Props & { owner: string }) {
    const { authSession, user } = useAppState();
    const [report, setReport] = useState<UsageReport>();
    const [period, setPeriod] = useState<UsagePeriod>("month");
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");
    const [refresh, setRefresh] = useState(0);
    const [noticeDismissed, setNoticeDismissed] = useState(() => isLegacyNoticeDismissed(owner));
    const pending = useRef<AbortController | null>(null);
    const [zone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const endpoint = `/api/ai/usage?period=${period}&timeZone=${encodeURIComponent(zone)}`;

    useEffect(() => {
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        setError("");
        void api<UsageReport>(endpoint, { signal: controller.signal, expectedUserId: owner })
            .then((value) => {
                if (!controller.signal.aborted && authSession.isCurrent()) setReport(value);
            })
            .catch((e) => {
                if (controller.signal.aborted || !authSession.isCurrent()) return;
                setReport(undefined);
                setError(errorMessage(e));
            })
            .finally(() => {
                if (!controller.signal.aborted && authSession.isCurrent()) setBusy(false);
            });
        return () => pending.current?.abort();
    }, [endpoint, refresh, owner, authSession, revision]);

    const current = report?.period === period ? report : undefined;
    const personal = current ? (current.personalUsage ?? current) : undefined;
    const shared = report?.sharedSummary;
    const showShared = Boolean(
        shared &&
        (shared.availableModelsCount > 0 ||
            shared.usage.calls > 0 ||
            shared.access === "disabled"),
    );
    const showLegacyNotice = Boolean(report?.legacyPersonalCostLimitNotice && !noticeDismissed);

    return (
        <>
            {showLegacyNotice && (
                <StatusBanner
                    open
                    tone="info"
                    density="compact"
                    data-ai-notice="legacy-personal-cost-limit"
                    className="flex flex-wrap items-center justify-between gap-2"
                >
                    <span className="min-w-0 flex-1">
                        个人 API Key 费用现由服务商控制台管理，本平台不再限制个人消费。
                    </span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label="关闭提示"
                        onClick={() => {
                            dismissLegacyNotice(owner);
                            setNoticeDismissed(true);
                        }}
                    >
                        <X size="1em" className="icon-sm me-1" aria-hidden="true" />
                        知道了
                    </Button>
                </StatusBanner>
            )}

            {error && (
                <StatusBanner open tone="error" className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 flex-1">共享额度与个人用量加载失败：{error}</span>
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setRefresh((i) => i + 1)}>
                        重试
                    </Button>
                </StatusBanner>
            )}
            {showShared && shared && (
                <SettingsGroup title="系统共享额度">
                    <SettingsRow
                        title={shared.access === "disabled" ? "共享模型已停用" : "只读共享配额"}
                        description={
                            shared.access === "disabled"
                                ? "管理员已停用您的共享模型使用权限，请使用个人 API Key。"
                                : `调用 ${shared.usage.calls} / ${formatQuotaCap(shared.effectivePolicy.maxCalls, " 次")} · 图片 ${shared.usage.images} / ${formatQuotaCap(shared.effectivePolicy.maxImages, " 张")} · Token ${shared.usage.tokens} / ${formatQuotaCap(shared.effectivePolicy.maxTokens)}${
                                      shared.usage.resetsAt
                                          ? ` · ${new Date(shared.usage.resetsAt).toLocaleString("zh-CN", { timeZone: shared.usage.timeZone })} 重置`
                                          : ""
                                  }`
                        }
                    >
                        {user?.role === "admin" && (
                            <Button variant="outline" size="sm" render={<Link to={routes.admin("ai")} />}>
                                前往管理后台
                            </Button>
                        )}
                    </SettingsRow>
                </SettingsGroup>
            )}

            <details className="rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)]/40">
                <summary className="min-h-11 cursor-pointer px-4 py-2 text-sm font-medium text-[var(--muted)]">
                    个人存储与基础用量
                    {report ? `（附件及资料 ${size(report.storageBytes)}）` : ""}
                </summary>
                <div className="flex flex-col gap-3 px-2 pb-3">
                    <SettingsGroup
                        title="基础用量"
                        actions={
                            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setRefresh((i) => i + 1)}>
                                刷新用量
                            </Button>
                        }
                    >
                        <SettingsRow
                            title="统计周期"
                            description={current && `按派发时间统计 · ${current.timeZone}${current.since == null ? "" : ` · ${new Date(current.since).toLocaleDateString("zh-CN", { timeZone: current.timeZone })} 起`}`}
                        >
                            <RadioGroup<UsagePeriod> variant="segmented" aria-label="统计周期" value={period} onValueChange={setPeriod} disabled={busy}>
                                <RadioGroupItem value="month">本月</RadioGroupItem>
                                <RadioGroupItem value="30d">近 30 天</RadioGroupItem>
                                <RadioGroupItem value="total">累计</RadioGroupItem>
                            </RadioGroup>
                        </SettingsRow>

                        {busy && !current && <SettingsRow title="正在加载用量…" />}
                        {current && personal && (
                            <>
                                <SettingsRow
                                    title="周期汇总"
                                    description={`请求 ${usageDescription(personal)}`}
                                />
                                {personal.groups.map((group) => (
                                    <SettingsRow
                                        key={`${group.providerId}:${group.modelId}:${group.purpose}`}
                                        title={`${group.providerName ?? group.providerId} · ${group.modelId} · ${usagePurposeLabel(group.purpose)}`}
                                        description={usageDescription(group)}
                                    />
                                ))}
                            </>
                        )}
                    </SettingsGroup>
                    {report && (
                        <SettingsGroup title="存储">
                            <SettingsRow
                                title={`附件及资料 ${size(report.storageBytes)} / ${size(report.limits.maxStorageBytes)}`}
                                description={`可清理 ${size(report.reclaimableBytes)}。在对话或空间资料中移除不再使用的内容，无其他引用的原件会自动清理。`}
                            >
                                <Button variant="outline" size="sm" render={<Link to={routes.ask} />}>管理对话和资料</Button>
                            </SettingsRow>
                        </SettingsGroup>
                    )}
                </div>
            </details>
        </>
    );
}
