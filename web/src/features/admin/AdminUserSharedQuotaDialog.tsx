import { type FormEvent, useEffect, useState } from "react";
import type {
    QuotaOverrideValue,
    SharedAccessMode,
    SharedQuotaPolicy,
    SharedQuotaUsageSummary,
    SharedUserQuotaOverride,
} from "@shared/ai/tasks.ts";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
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
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    FormField,
    FormFields,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";

export interface AdminUserQuotaDetail {
    user: {
        id: string;
        username: string;
        displayName: string;
        role: string;
        disabled: boolean;
    };
    access: "allowed" | "disabled";
    override: SharedUserQuotaOverride;
    effective: SharedQuotaPolicy;
    defaultPolicy: SharedQuotaPolicy;
    revision: number;
    usage: SharedQuotaUsageSummary;
}

export const COST_LIMIT_HINT = "当前内置服务商不提供可信的单次费用上界，参考费率和手动费率仅供估算。设置或继承金额上限会阻止该范围内的所有共享调用，建议改用次数或 Token 上限。";

type FieldMode = "inherit" | "unlimited" | "custom";

function toMode(value: QuotaOverrideValue): FieldMode {
    if (value === "inherit") return "inherit";
    if (value === null) return "unlimited";
    return "custom";
}

function toText(value: QuotaOverrideValue): string {
    return typeof value === "number" ? String(value) : "";
}

function formatLimit(value: number | null, suffix = ""): string {
    return value === null ? "不限" : `${value}${suffix}`;
}

function formatMicros(micros: number) {
    const digits = Math.abs(micros).toString().padStart(7, "0");
    return (micros < 0 ? "-" : "") + digits.slice(0, -6) + "." + digits.slice(-6);
}

export function SharedQuotaCosts({ usage }: { usage: SharedQuotaUsageSummary }) {
    const totals = usage.currencyTotals?.length ? usage.currencyTotals : [usage];
    return (
        <>
            {totals.map(({ currency, settledMicros, reservedMicros }) => (
                <span className="block" key={currency}>
                    {currency}：已核算 {formatMicros(settledMicros)}
                    {reservedMicros > 0 && <> / 未决预留 {formatMicros(reservedMicros)}</>}
                </span>
            ))}
            {!!usage.unknownCosts && (
                <span className="block">另有 {usage.unknownCosts} 笔未决费用无金额上界，未计入预留</span>
            )}
        </>
    );
}

export function AdminUserSharedQuotaDialog({
    userId,
    username,
    open,
    onClose,
    onSaved,
}: {
    userId: string | null;
    username?: string;
    open: boolean;
    onClose: () => void;
    onSaved?: () => void;
}) {
    const [detail, setDetail] = useState<AdminUserQuotaDetail | null>(null);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [access, setAccess] = useState<SharedAccessMode>("inherit");
    const [period, setPeriod] = useState<"inherit" | "day" | "month" | "total">("inherit");
    const [timeZone, setTimeZone] = useState("");
    const [maxConcurrentMode, setMaxConcurrentMode] = useState<FieldMode>("inherit");
    const [maxConcurrent, setMaxConcurrent] = useState("");
    const [modes, setModes] = useState<Record<"maxCalls" | "maxImages" | "maxTokens" | "maxCostMicros", FieldMode>>({
        maxCalls: "inherit",
        maxImages: "inherit",
        maxTokens: "inherit",
        maxCostMicros: "inherit",
    });
    const [values, setValues] = useState<Record<"maxCalls" | "maxImages" | "maxTokens" | "maxCostMicros", string>>({
        maxCalls: "",
        maxImages: "",
        maxTokens: "",
        maxCostMicros: "",
    });

    useEffect(() => {
        // P1-10: always clear stale previous-user detail immediately so failed loads can never write cross-user.
        setDetail(null);
        setError("");
        if (!open || !userId) {
            setLoading(false);
            return;
        }
        const ctl = new AbortController();
        setLoading(true);
        api<AdminUserQuotaDetail>(`/api/admin/ai/quotas/users/${encodeURIComponent(userId)}`, {
            signal: ctl.signal,
        })
            .then((next) => {
                if (ctl.signal.aborted) return;
                setDetail(next);
                setAccess(next.override.sharedAccess);
                setPeriod(next.override.period ?? "inherit");
                setTimeZone(
                    next.override.timeZone && next.override.timeZone !== "inherit"
                        ? next.override.timeZone
                        : "",
                );
                const conc =
                    next.override.maxConcurrent === undefined
                        ? "inherit"
                        : next.override.maxConcurrent;
                setMaxConcurrentMode(toMode(conc));
                setMaxConcurrent(typeof conc === "number" ? String(conc) : "");
                setModes({
                    maxCalls: toMode(next.override.maxCalls),
                    maxImages: toMode(next.override.maxImages),
                    maxTokens: toMode(next.override.maxTokens),
                    maxCostMicros: toMode(next.override.maxCostMicros),
                });
                setValues({
                    maxCalls: toText(next.override.maxCalls),
                    maxImages: toText(next.override.maxImages),
                    maxTokens: toText(next.override.maxTokens),
                    maxCostMicros: typeof next.override.maxCostMicros === "number"
                        ? String(next.override.maxCostMicros / 1_000_000)
                        : "",
                });
            })
            .catch((err) => {
                if (!ctl.signal.aborted) {
                    setDetail(null);
                    setError(errorMessage(err));
                }
            })
            .finally(() => {
                if (!ctl.signal.aborted) setLoading(false);
            });
        return () => ctl.abort();
    }, [open, userId]);

    async function handleSubmit(event: FormEvent) {
        event.preventDefault();
        if (!userId || !detail || detail.user.id !== userId || saving) return;
        setError("");
        const parse = (
            key: "maxCalls" | "maxImages" | "maxTokens" | "maxCostMicros",
            scale = 1,
        ): QuotaOverrideValue => {
            const mode = modes[key];
            if (mode === "inherit") return "inherit";
            if (mode === "unlimited") return null;
            const raw = values[key].trim();
            const num = Number(raw);
            if (!raw || !Number.isFinite(num) || num < 0) {
                throw new Error("自定义限额必须为非负数字");
            }
            const scaled = Math.round(num * scale);
            if (!Number.isSafeInteger(scaled)) {
                throw new Error("自定义限额超出范围");
            }
            return scaled;
        };

        let override: Partial<SharedUserQuotaOverride>;
        try {
            // P2-04: preserve explicit unlimited (null) concurrency separately from "inherit".
            let concVal: QuotaOverrideValue = "inherit";
            if (maxConcurrentMode === "unlimited") {
                concVal = null;
            } else if (maxConcurrentMode === "custom") {
                const concRaw = maxConcurrent.trim();
                const n = Number(concRaw);
                if (!concRaw || !Number.isInteger(n) || n < 0 || n > 32) {
                    throw new Error("并发上限覆盖必须为 0–32 的整数");
                }
                concVal = n;
            }
            override = {
                sharedAccess: access,
                period,
                timeZone: timeZone.trim() || "inherit",
                maxConcurrent: concVal,
                maxCalls: parse("maxCalls"),
                maxImages: parse("maxImages"),
                maxTokens: parse("maxTokens"),
                currency: detail.override.currency,
                maxCostMicros: parse("maxCostMicros", 1_000_000),
            };
        } catch (err) {
            setError(errorMessage(err));
            return;
        }

        setSaving(true);
        try {
            const updated = await api<AdminUserQuotaDetail>(
                `/api/admin/ai/quotas/users/${encodeURIComponent(userId)}`,
                json("PUT", { revision: detail.revision, override }),
            );
            setDetail(updated);
            onSaved?.();
            onClose();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    const quotaRows: Array<{
        key: "maxCalls" | "maxImages" | "maxTokens" | "maxCostMicros";
        label: string;
        defaultValue: string;
        step?: string;
    }> = [
        {
            key: "maxCalls",
            label: "调用次数",
            defaultValue: formatLimit(detail?.defaultPolicy.maxCalls ?? null, " 次"),
        },
        {
            key: "maxImages",
            label: "图片数量",
            defaultValue: formatLimit(detail?.defaultPolicy.maxImages ?? null, " 张"),
        },
        {
            key: "maxTokens",
            label: "Token 上限",
            defaultValue: formatLimit(detail?.defaultPolicy.maxTokens ?? null),
        },
        {
            key: "maxCostMicros",
            label: `金额上限（${detail?.effective.currency ?? "USD"}）`,
            defaultValue: detail?.defaultPolicy.maxCostMicros != null
                ? `${detail.defaultPolicy.maxCostMicros / 1_000_000} ${detail.defaultPolicy.currency}`
                : "不限",
            step: "any",
        },
    ];

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
            <DialogContent aria-label="调整共享 AI 额度" className="max-h-[85dvh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>调整共享 AI 额度</DialogTitle>
                    <DialogDescription>
                        @{detail?.user.username ?? username ?? ""} · 仅影响系统共享模型与共享外置搜索，不影响个人 API Key。
                    </DialogDescription>
                </DialogHeader>
                {loading && <p className="text-sm text-[var(--muted)]">读取中…</p>}
                {error && <StatusBanner tone="error" density="compact">{error}</StatusBanner>}
                {detail && detail.user.id === userId && !loading && (
                    <form className="grid gap-4" onSubmit={(e) => void handleSubmit(e)}>
                        <div className="rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--muted)] tabular-nums">
                            本周期已用：调用 {detail.usage.calls} 次 · 图片 {detail.usage.images} 张 · Token {detail.usage.tokens}
                            <SharedQuotaCosts usage={detail.usage} />
                        </div>
                        <FormFields>
                            <FormField label="共享访问权限">
                                <RadioGroup
                                    variant="segmented"
                                    aria-label="共享访问权限"
                                    value={access}
                                    disabled={saving}
                                    onValueChange={(next) => {
                                        if (next === "inherit" || next === "allowed" || next === "disabled") {
                                            setAccess(next);
                                        }
                                    }}
                                >
                                    <RadioGroupItem value="inherit">跟随默认</RadioGroupItem>
                                    <RadioGroupItem value="allowed">允许</RadioGroupItem>
                                    <RadioGroupItem value="disabled">禁用共享</RadioGroupItem>
                                </RadioGroup>
                            </FormField>
                            {quotaRows.map(({ key, label, defaultValue, step }) => (
                                <FormField
                                    key={key}
                                    label={label}
                                    hint={`默认：${defaultValue}`}
                                >
                                    <div className="flex flex-wrap items-center gap-2">
                                        <RadioGroup
                                            variant="segmented"
                                            aria-label={`${label}模式`}
                                            value={modes[key]}
                                            disabled={saving}
                                            onValueChange={(next) => {
                                                if (next === "inherit" || next === "unlimited" || next === "custom") {
                                                    setModes((prev) => ({ ...prev, [key]: next }));
                                                }
                                            }}
                                        >
                                            <RadioGroupItem value="inherit">默认</RadioGroupItem>
                                            <RadioGroupItem value="unlimited">不限</RadioGroupItem>
                                            <RadioGroupItem value="custom">自定义</RadioGroupItem>
                                        </RadioGroup>
                                        {modes[key] === "custom" && (
                                            <Input
                                                type="number"
                                                min={0}
                                                step={step ?? 1}
                                                required
                                                aria-label={`${label}自定义值`}
                                                className="max-w-36 tabular-nums"
                                                disabled={saving}
                                                value={values[key]}
                                                onInput={(e) => {
                                                    const v = e.currentTarget.value;
                                                    setValues((prev) => ({ ...prev, [key]: v }));
                                                }}
                                            />
                                        )}
                                    </div>
                                </FormField>
                            ))}
                            <p className="text-xs text-[var(--muted)]">{COST_LIMIT_HINT}</p>
                            <details className="rounded-[var(--control-radius)] border border-[var(--border-subtle)] px-3 py-2">
                                <summary className="cursor-pointer text-xs font-medium text-[var(--muted)]">
                                    周期、时区与并发覆盖
                                </summary>
                                <div className="mt-3 grid gap-3">
                                    <FormField label="统计周期" hint={`默认：${detail.defaultPolicy.period === "day" ? "按天" : detail.defaultPolicy.period === "month" ? "按月" : "累计"}`}>
                                        <Select
                                            items={[
                                                { value: "inherit", label: "跟随默认" },
                                                { value: "day", label: "按天" },
                                                { value: "month", label: "按月" },
                                                { value: "total", label: "累计" },
                                            ]}
                                            value={period}
                                            disabled={saving}
                                            onValueChange={(next) => {
                                                if (
                                                    next === "inherit" ||
                                                    next === "day" ||
                                                    next === "month" ||
                                                    next === "total"
                                                ) {
                                                    setPeriod(next);
                                                }
                                            }}
                                        >
                                            <SelectTrigger aria-label="用户统计周期">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="inherit">跟随默认</SelectItem>
                                                <SelectItem value="day">按天</SelectItem>
                                                <SelectItem value="month">按月</SelectItem>
                                                <SelectItem value="total">累计</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </FormField>
                                    <FormField label="时区" hint={`默认：${detail.defaultPolicy.timeZone}`}>
                                        <Input
                                            value={timeZone}
                                            placeholder="留空跟随默认"
                                            aria-label="用户时区"
                                            disabled={saving}
                                            onInput={(e) => setTimeZone(e.currentTarget.value)}
                                        />
                                    </FormField>
                                    <FormField label="并发上限（0–32）" hint={`默认：${detail.defaultPolicy.maxConcurrent}`}>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <RadioGroup
                                                variant="segmented"
                                                aria-label="用户并发上限模式"
                                                value={maxConcurrentMode}
                                                disabled={saving}
                                                onValueChange={(next) => {
                                                    if (next === "inherit" || next === "unlimited" || next === "custom") {
                                                        setMaxConcurrentMode(next);
                                                    }
                                                }}
                                            >
                                                <RadioGroupItem value="inherit">默认</RadioGroupItem>
                                                <RadioGroupItem value="unlimited">不限</RadioGroupItem>
                                                <RadioGroupItem value="custom">自定义</RadioGroupItem>
                                            </RadioGroup>
                                            {maxConcurrentMode === "custom" && (
                                                <Input
                                                    type="number"
                                                    min={0}
                                                    max={32}
                                                    step={1}
                                                    required
                                                    placeholder="0–32"
                                                    aria-label="用户并发上限"
                                                    className="max-w-36 tabular-nums"
                                                    disabled={saving}
                                                    value={maxConcurrent}
                                                    onInput={(e) => setMaxConcurrent(e.currentTarget.value)}
                                                />
                                            )}
                                        </div>
                                    </FormField>
                                </div>
                            </details>
                        </FormFields>
                        <DialogFooter>
                            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                                取消
                            </Button>
                            <Button type="submit" disabled={saving} data-admin-quota-action="save-user">
                                {saving ? "保存中…" : "保存"}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
