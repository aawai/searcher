import { useEffect, useId, useRef, useState } from "react";
import type { UsageLimits, UsagePeriod, UsageReport } from "@shared/ai/tasks.ts";
import type { AiProviderDto } from "@shared/ai/types.ts";
import { SharedUsage, UsageExposure } from "./UsageExposure.tsx";
import type { PageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { api, json } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group.tsx";
import { SettingsRow, SettingsGroup, StatusBanner } from "../../components/searcher/semantic.tsx";
import { errorMessage, useAppState } from "../../app/state.tsx";
import { UsageBreakdown, UsageSummary } from "./UsageBreakdown.tsx";
import { amount } from "./usage-display.ts";

const fields = [
    ["maxCalls", "累计调用次数", 1],
    ["maxImages", "累计图片张数", 1],
    ["maxDurationMs", "累计调用时长（秒）", 1000],
    ["maxConcurrent", "同时运行任务数", 1],
    ["maxStorageBytes", "存储上限（MiB）", 1048576],
    ["maxCostMicros", "个人累计费用上限", 1000000],
] as const;

function size(value: number) {
    if (value < 1024) return `${value} B`;
    const unit = value < 1048576 ? 1024 : 1048576;
    return `${(value / unit).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} ${unit === 1024 ? "KiB" : "MiB"}`;
}

function Limits({ report, busy, save }: {
    report: UsageReport;
    busy: boolean;
    save: (limits: UsageLimits) => void;
}) {
    const prefix = useId();
    const [error, setError] = useState("");
    return (
        <details className="px-4 py-2">
            <summary className="min-h-11 cursor-pointer py-2">
                高级限制 · 个人费用上限{report.limits.maxCostMicros == null
                    ? "未设置"
                    : ` ${amount(report.limits.maxCostMicros)} ${report.limits.currency}`}
            </summary>
            <SettingsRow
                title="累计限制不随统计周期重置"
                description={`当前预占时长 ${report.reservedMs / 1000} 秒。任务次数、图片张数、并发、时长和存储限制始终有效。下调限额不会撤回已发出的请求。`}
            />
            <form
                key={report.revision}
                onSubmit={(event) => {
                    event.preventDefault();
                    const data = new window.FormData(event.currentTarget);
                    const limits = { ...report.limits, currency: String(data.get("currency")).toUpperCase() };
                    for (const [key, , scale] of fields) {
                        const raw = data.get(key);
                        if (key === "maxCostMicros" && raw === "") {
                            limits.maxCostMicros = null;
                            continue;
                        }
                        const value = Number(raw);
                        const scaled = Math.round(value * scale);
                        if (scaled / scale !== value || !Number.isSafeInteger(scaled)) {
                            setError("金额最多保留六位小数，时长精确到毫秒，存储精确到字节。");
                            return;
                        }
                        limits[key] = scaled;
                    }
                    setError("");
                    save(limits);
                }}
            >
                {fields.map(([key, label, scale]) => (
                    <SettingsRow
                        key={key}
                        title={label}
                        labelFor={`${prefix}-${key}`}
                        description={key === "maxCostMicros" ? (
                            <p id={`${prefix}-impact`}>
                                留空关闭金额限制，0 表示不允许产生费用。设置后，无法确定费用上界或币种不一致的请求将被阻止。估算不能作为上界。
                            </p>
                        ) : undefined}
                    >
                        <Input
                            className="max-w-40 tabular-nums"
                            id={`${prefix}-${key}`}
                            name={key}
                            type="number"
                            defaultValue={report.limits[key] === null ? "" : Number(report.limits[key]) / scale}
                            min={0}
                            max={key === "maxConcurrent" ? 32 : 1e12 / scale}
                            step={scale > 1 ? "any" : 1}
                            aria-describedby={key === "maxCostMicros" ? `${prefix}-impact` : undefined}
                            required={key !== "maxCostMicros"}
                            disabled={busy}
                        />
                    </SettingsRow>
                ))}
                <SettingsRow title="币种代码" labelFor={`${prefix}-currency`} description="使用三位字母代码，不自动换汇。">
                    <Input
                        className="max-w-40"
                        id={`${prefix}-currency`}
                        name="currency"
                        defaultValue={report.limits.currency}
                        pattern="[a-zA-Z]{3}"
                        maxLength={3}
                        disabled={busy}
                        required
                    />
                </SettingsRow>
                <UsageExposure data={report} personal />
                <StatusBanner open={!!error} tone="error">{error}</StatusBanner>
                <SettingsRow title="应用到账户的全部模型">
                    <Button type="submit" disabled={busy} data-agent-confirm="更改账户累计调用、存储及费用限额">
                        保存限额
                    </Button>
                </SettingsRow>
            </form>
        </details>
    );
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

function AccountUsage({ Link, revision, owner, providers }: Props & { owner: string }) {
    const { authSession, user } = useAppState();
    const [report, setReport] = useState<UsageReport>();
    const [period, setPeriod] = useState<UsagePeriod>("month");
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [refresh, setRefresh] = useState(0);
    const pending = useRef<AbortController | null>(null);
    const [zone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const endpoint = `/api/ai/usage?period=${period}&timeZone=${encodeURIComponent(zone)}`;
    useEffect(() => {
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        setError("");
        setNotice("");
        void api<UsageReport>(endpoint, { signal: controller.signal, expectedUserId: owner })
            .then((value) => {
                if (!controller.signal.aborted && authSession.isCurrent()) setReport(value);
            })
            .catch((e) => {
                if (!controller.signal.aborted && authSession.isCurrent()) setError(errorMessage(e));
            })
            .finally(() => {
                if (!controller.signal.aborted && authSession.isCurrent()) setBusy(false);
            });
        return () => pending.current?.abort();
    }, [endpoint, refresh, owner, authSession, revision]);

    async function save(limits: UsageLimits) {
        if (!report || busy || !authSession.isCurrent()) return;
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        setError("");
        setNotice("");
        try {
            const next = await api<UsageReport>(endpoint, {
                ...json("PUT", { limits, revision: report.revision }),
                signal: controller.signal,
                expectedUserId: owner,
            });
            if (!controller.signal.aborted && authSession.isCurrent()) {
                setReport(next);
                setNotice("已保存账户限额");
            }
        } catch (e) {
            if (!controller.signal.aborted && authSession.isCurrent()) setError(errorMessage(e));
        } finally {
            if (!controller.signal.aborted && authSession.isCurrent()) setBusy(false);
        }
    }
    const current = report?.period === period ? report : undefined;
    return (
        <>
            <SettingsGroup
                title="用量统计"
                actions={
                    <Button type="button" variant="outline" disabled={busy} onClick={() => setRefresh((i) => i + 1)}>
                        刷新用量
                    </Button>
                }
                footer={notice ? <span aria-live="polite">{notice}</span> : undefined}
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
                <StatusBanner open={!!error} tone="error">{error}</StatusBanner>
                {busy && !current && <SettingsRow title="正在加载用量…" />}
                {current && (
                    <>
                        <UsageSummary data={current} zone={current.timeZone} />
                        {current.groups.length > 0 && <UsageBreakdown groups={current.groups} zone={current.timeZone} />}
                    </>
                )}
                {report && (
                    <>
                        {report.overLimit && <StatusBanner open tone="error">累计用量已超限，请查看高级限制。</StatusBanner>}
                        <Limits report={report} busy={busy || !current} save={save} />
                        {user?.role === "admin" && (
                            <SharedUsage key={revision + ":" + refresh} providers={providers} owner={owner} />
                        )}
                    </>
                )}
            </SettingsGroup>
            {report && (
                <SettingsGroup title="存储">
                    <SettingsRow
                        title={`附件及资料 ${size(report.storageBytes)} / ${size(report.limits.maxStorageBytes)}`}
                        description={`可清理 ${size(report.reclaimableBytes)}。在对话或空间资料中移除不再使用的内容，无其他引用的原件会自动清理。`}
                    >
                        <Button variant="outline" render={<Link to={routes.ask} />}>管理对话和资料</Button>
                    </SettingsRow>
                </SettingsGroup>
            )}
        </>
    );
}
