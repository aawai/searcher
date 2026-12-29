import { useEffect, useId, useState } from "react";
import type { UsageLimits, UsageReport } from "@shared/ai/tasks.ts";
import { api, json } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    SettingsRow,
    SettingsGroup,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { errorMessage, useAppState } from "../../app/state.tsx";

const endpoint = "/api/ai/usage";
const fields = [
    ["maxCalls", "累计调用次数", 1],
    ["maxImages", "累计图片张数", 1],
    ["maxDurationMs", "累计调用时长（秒）", 1000],
    ["maxConcurrent", "同时运行任务数", 1],
    ["maxStorageBytes", "存储上限（MiB）", 1048576],
    ["maxCostMicros", "费用上限", 1000000],
] as const;
function money(value: number) {
    return (value / 1000000).toLocaleString("zh-CN", {
        maximumFractionDigits: 6,
    });
}
function size(value: number) {
    return `${(value / 1048576).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} MiB`;
}
export function BoundedUsageSettings() {
    const { user } = useAppState();
    return user ? <AccountUsage key={user.id} /> : null;
}
function AccountUsage() {
    const prefix = useId();
    const [report, setReport] = useState<UsageReport>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [refresh, setRefresh] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setBusy(true);
        setError("");
        setNotice("");
        void api<UsageReport>(endpoint, { signal: controller.signal })
            .then((value) => {
                if (!controller.signal.aborted) setReport(value);
            })
            .catch((e) => {
                if (!controller.signal.aborted) setError(errorMessage(e));
            })
            .finally(() => {
                if (!controller.signal.aborted) setBusy(false);
            });
        return () => controller.abort();
    }, [refresh]);
    async function submit(path: string, body: unknown, message: string) {
        setBusy(true);
        setError("");
        setNotice("");
        try {
            setReport(
                await api<UsageReport>(
                    path,
                    json(path === endpoint ? "PUT" : "POST", body),
                ),
            );
            setNotice(message);
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }
    return (
        <SettingsGroup
            title="用量与存储"
            actions={
                <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setRefresh((i) => i + 1)}
                >
                    刷新用量
                </Button>
            }
            footer={
                notice ? <span aria-live="polite">{notice}</span> : undefined
            }
        >
            <StatusBanner open={!!error} tone="error">
                {error}
            </StatusBanner>
            {!report && busy && <SettingsRow title="加载中…" />}
            {report && (
                <>
                    <SettingsRow
                        title="累计用量"
                        description={`调用 ${report.calls} 次，图片 ${report.images} 张，用时 ${(report.durationMs / 1000).toLocaleString()} 秒，预占 ${(report.reservedMs / 1000).toLocaleString()} 秒`}
                    >
                        {report.overLimit ? "已超限，请核对额度" : "含预占"}
                    </SettingsRow>
                    <SettingsRow
                        title="附件存储"
                        description={`可清理 ${size(report.reclaimableBytes)}`}
                    >
                        {size(report.storageBytes)} /{" "}
                        {size(report.limits.maxStorageBytes)}
                    </SettingsRow>
                    {report.totals.map((total) => (
                        <SettingsRow
                            key={total.currency}
                            title={`个人记账 ${total.currency} ${money(total.settledMicros)}`}
                            description="含个人申报，以服务商回执为准。"
                        >
                            预占 {money(total.reservedMicros)}
                        </SettingsRow>
                    ))}
                    <SettingsRow
                        title={`费用未知或待核对 ${report.unknown} 次`}
                        description="个人申报仅影响账户额度，不改变服务商或系统预占。未知费用不代表免费。设置金额上限后，无法确定费用上界的调用将被阻止。任务记录通常保留 7 天，未核对费用的记录会延长保留。临时内容仍按租约清理。"
                    />
                    {report.pending.map((a) => (
                        <details
                            key={a.attemptId}
                            className="px-4 py-2 break-words"
                        >
                            <summary className="min-h-11 cursor-pointer py-2">
                                {a.modelId} ·{" "}
                                {new Date(a.dispatchedAt).toLocaleString()} ·{" "}
                                {a.upperMicros === null
                                    ? "费用未知"
                                    : `预占 ${a.currency} ${money(a.upperMicros)}`}
                            </summary>
                            <form
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    const data = new window.FormData(
                                        e.currentTarget,
                                    );
                                    const cost = Number(data.get("cost"));
                                    if (Math.round(cost * 1e6) / 1e6 !== cost) {
                                        setError("金额最多保留六位小数。");
                                        return;
                                    }
                                    void submit(
                                        `/api/ai/tasks/${a.taskId}/reconcile`,
                                        {
                                            attemptId: a.attemptId,
                                            costMicros: Math.round(cost * 1e6),
                                            evidence: data.get("evidence"),
                                        },
                                        "已记录个人申报",
                                    );
                                }}
                            >
                                <SettingsRow
                                    title={`账单实际金额（${a.currency}）`}
                                    labelFor={`${prefix}${a.attemptId}-cost`}
                                >
                                    <Input
                                        id={`${prefix}${a.attemptId}-cost`}
                                        name="cost"
                                        type="number"
                                        required
                                        min="0"
                                        step="any"
                                    />
                                </SettingsRow>
                                <SettingsRow
                                    title="对账依据"
                                    description="填写账单编号，不要填写密钥或对话内容。"
                                    labelFor={`${prefix}${a.attemptId}-evidence`}
                                >
                                    <Input
                                        id={`${prefix}${a.attemptId}-evidence`}
                                        name="evidence"
                                        required
                                        maxLength={500}
                                    />
                                </SettingsRow>
                                <Button
                                    type="submit"
                                    disabled={busy}
                                    data-agent-confirm="按账单记录个人费用"
                                >
                                    确认个人申报
                                </Button>
                            </form>
                        </details>
                    ))}
                    <details className="px-4 py-2">
                        <summary className="min-h-11 cursor-pointer py-2">
                            调整账户限额
                        </summary>
                        <form
                            key={`${report.revision}-${refresh}`}
                            onSubmit={(event) => {
                                event.preventDefault();
                                const data = new window.FormData(
                                    event.currentTarget,
                                );
                                const currency = data.get("currency");
                                if (typeof currency !== "string") return;
                                const limits: UsageLimits = {
                                    ...report.limits,
                                    currency: currency.toUpperCase(),
                                };
                                for (const [key, , scale] of fields) {
                                    const raw = data.get(key);
                                    if (
                                        raw !== "" &&
                                        Math.round(Number(raw) * scale) /
                                            scale !==
                                            Number(raw)
                                    ) {
                                        setError(
                                            "金额最多保留六位小数，时长精确到毫秒，存储精确到字节。",
                                        );
                                        return;
                                    }
                                    if (key === "maxCostMicros" && raw === "")
                                        limits.maxCostMicros = null;
                                    else
                                        limits[key] = Math.round(
                                            Number(raw) * scale,
                                        );
                                }
                                void submit(
                                    endpoint,
                                    { limits, revision: report.revision },
                                    "已保存账户限额",
                                );
                            }}
                        >
                            {fields.map(([key, label, scale]) => (
                                <SettingsRow
                                    key={key}
                                    title={label}
                                    labelFor={`${prefix}-${key}`}
                                    description={
                                        key === "maxCostMicros"
                                            ? "留空仅限制数量和时长。0 表示不允许产生费用。"
                                            : undefined
                                    }
                                >
                                    <Input
                                        className="max-w-40 tabular-nums"
                                        id={`${prefix}-${key}`}
                                        name={key}
                                        type="number"
                                        defaultValue={
                                            report.limits[key] === null
                                                ? ""
                                                : Number(report.limits[key]) /
                                                  scale
                                        }
                                        min={0}
                                        max={
                                            key === "maxConcurrent"
                                                ? 32
                                                : 1e12 / scale
                                        }
                                        step={scale > 1 ? "any" : 1}
                                        required={key !== "maxCostMicros"}
                                    />
                                </SettingsRow>
                            ))}
                            <SettingsRow
                                title="币种代码"
                                labelFor={`${prefix}-currency`}
                                description="使用三位字母代码，不自动换汇。"
                            >
                                <Input
                                    className="max-w-40"
                                    id={`${prefix}-currency`}
                                    name="currency"
                                    defaultValue={report.limits.currency}
                                    pattern="[a-zA-Z]{3}"
                                    maxLength={3}
                                    required
                                />
                            </SettingsRow>
                            <SettingsRow title="下调限额不会撤回已发出的请求。">
                                <Button
                                    type="submit"
                                    disabled={busy}
                                    data-agent-confirm="更改账户累计调用、存储及费用限额"
                                >
                                    保存限额
                                </Button>
                            </SettingsRow>
                        </form>
                    </details>
                </>
            )}
        </SettingsGroup>
    );
}
