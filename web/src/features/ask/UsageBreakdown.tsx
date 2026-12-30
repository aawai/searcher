import { useState } from "react";
import { addPicos } from "@shared/ai/pricing.ts";
import type { UsageGroup, UsageMetrics, UsageTotal } from "@shared/ai/tasks.ts";
import { SettingsRow } from "../../components/searcher/semantic.tsx";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group.tsx";
import { amount } from "./usage-display.ts";

const purposes: Record<string, string> = {
    chat: "对话",
    comparison: "多模型对比",
    research: "深度研究",
    "image-editing": "图片编辑",
    "image-generation": "图片生成",
    "capability.probe": "能力验证",
    logo: "图标生成",
    unknown: "用途未记录",
};

type Dimension = "provider" | "model" | "purpose";

type Bucket = {
    label: string;
    detail: string;
    metrics: UsageMetrics;
};

function mergeCosts(totals: UsageTotal[], incoming: UsageTotal[]) {
    for (const row of incoming) {
        const total = totals.find((item) => item.currency === row.currency);
        if (!total) {
            totals.push({ ...row, sources: [...row.sources] });
            continue;
        }
        total.receipts += row.receipts;
        total.settledMicros += row.settledMicros;
        total.reservedMicros += row.reservedMicros;
        total.legacyMicros += row.legacyMicros;
        total.legacyDeclarations += row.legacyDeclarations;
        total.estimates += row.estimates;
        total.partial += row.partial;
        total.estimatedPicos = addPicos(total.estimatedPicos, row.estimatedPicos);
        if (row.receivedAt != null && (total.receivedAt == null || row.receivedAt > total.receivedAt))
            total.receivedAt = row.receivedAt;
        total.sources.push(...row.sources);
    }
}

function aggregate(groups: UsageGroup[], by: Dimension) {
    const buckets = new Map<string, Bucket>();
    for (const group of groups) {
        const { providerId, providerName, modelId, purpose, totals, ...values } = group;
        const key = by === "provider" ? providerId : by === "purpose" ? purpose : JSON.stringify([providerId, modelId]);
        let bucket = buckets.get(key);
        if (!bucket) {
            bucket = {
                label: by === "provider" ? providerName || providerId : by === "model" ? modelId : purposes[purpose] ?? purpose,
                detail: by === "purpose" ? "" : by === "model" && providerName ? `${providerName} · ${providerId}` : providerId,
                metrics: { ...values, totals: [] },
            };
            buckets.set(key, bucket);
        } else {
            for (const field of Object.keys(values) as (keyof typeof values)[])
                bucket.metrics[field] += values[field];
        }
        mergeCosts(bucket.metrics.totals, totals);
    }
    return buckets;
}

function reported(value: number, missing: number, calls: number) {
    if (!missing) return value.toLocaleString("zh-CN");
    if (!value && missing === calls) return "未报告";
    return `${value.toLocaleString("zh-CN")}（${missing} 次未报告）`;
}

function Charges({ total, zone }: { total: UsageTotal; zone: string }) {
    const date = (time: number) => new Date(time).toLocaleString("zh-CN", { timeZone: zone });
    const sources = new Map(total.sources.map((source) => [JSON.stringify(source), source]));
    return (
        <SettingsRow
            title={total.currency}
            description={
                <div className="tabular-nums [overflow-wrap:anywhere]">
                    {total.receipts > 0 && (
                        <p>服务商回执 {amount(total.settledMicros)}（{total.receipts} 次）
                            {total.receivedAt != null && ` · 最近收到 ${date(total.receivedAt)}`}
                        </p>
                    )}
                    {total.estimates > 0 && (
                        <p>未回执部分估算 {amount(total.estimatedPicos, 12)}（{total.estimates} 次
                            {total.partial > 0 ? `，其中 ${total.partial} 次仅计部分用量` : ""}）</p>
                    )}
                    {total.reservedMicros > 0 && <p>本期预占 {amount(total.reservedMicros)}，未计入回执</p>}
                    {total.legacyDeclarations > 0 && (
                        <p>历史个人申报 {amount(total.legacyMicros)}（{total.legacyDeclarations} 次），不属于服务商回执，不抵扣共享预占。</p>
                    )}
                    {sources.size > 0 && (
                        <details>
                            <summary className="min-h-11 cursor-pointer py-2">费率来源与计价范围</summary>
                            {Array.from(sources, ([id, s]) => (
                                <p key={id}>
                                    {s.source} · {s.version} · {date(s.updatedAt)}
                                    {s.tier && ` · ${s.tier}`}
                                    {s.covered.length > 0 && ` · 已计入：${s.covered.join("、")}`}
                                </p>
                            ))}
                        </details>
                    )}
                </div>
            }
        />
    );
}

export function UsageSummary({ data, zone }: { data: UsageMetrics; zone: string }) {
    const calls = data.calls + data.possibleCalls;
    const duration = data.durationMs / 1000;
    return (
        <div className="tabular-nums">
            <SettingsRow
                title={`已确认派发 ${data.calls} 次 · 可能派发 ${data.possibleCalls} 次`}
                description={calls > 0 && (
                    <>
                        <p>输入 Token {reported(data.inputTokens, data.missingInput, calls)} · 输出 Token {reported(data.outputTokens, data.missingOutput, calls)}</p>
                        <p>图片产出 {data.images} 张 · 申请 {data.requestedImages} 张 · 未决 {data.pendingImages} 张
                            {data.missingImages > 0 && ` · ${data.missingImages} 次未报告产出`}</p>
                        <p>耗时 {data.missingDuration === calls && !duration ? "未报告" : `${reported(duration, data.missingDuration, calls)} 秒`}</p>
                    </>
                )}
            />
            {data.totals.filter((t) => t.receipts || t.estimates || t.reservedMicros || t.legacyDeclarations).map((total) => (
                <Charges key={total.currency} total={total} zone={zone} />
            ))}
            {calls > 0 && (
                <SettingsRow
                    title={`费用未知 ${data.unknown} 次`}
                    description={
                        <>
                            {!!data.unknown && <p>费用未报告且无法估算，不代表免费。</p>}
                            {!!data.free && <p>明确免费 {data.free} 次</p>}
                            {!!data.local && <p>本地运行 {data.local} 次</p>}
                            {!!data.subscription && <p>订阅 {data.subscription} 次，不代表无限量。</p>}
                            {!!data.conflicts && <p>{data.conflicts} 次回执金额冲突，保留首次核实的金额。</p>}
                        </>
                    }
                />
            )}
        </div>
    );
}

export function UsageBreakdown({ groups, zone }: { groups: UsageGroup[]; zone: string }) {
    const [by, setBy] = useState<Dimension>("provider");
    const [open, setOpen] = useState(false);
    return (
        <details className="px-4 py-2" onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary className="min-h-11 cursor-pointer py-2">用量明细</summary>
            <RadioGroup<Dimension> variant="segmented" aria-label="明细分组" value={by} onValueChange={setBy}>
                <RadioGroupItem value="provider">服务商</RadioGroupItem>
                <RadioGroupItem value="model">模型</RadioGroupItem>
                <RadioGroupItem value="purpose">用途</RadioGroupItem>
            </RadioGroup>
            {open && Array.from(aggregate(groups, by), ([key, bucket]) => (
                <details className="[overflow-wrap:anywhere]" key={`${by}:${key}`}>
                    <summary className="min-h-11 cursor-pointer py-2">
                        {bucket.label} · 已确认 {bucket.metrics.calls} 次 · 可能派发 {bucket.metrics.possibleCalls} 次
                        {bucket.detail && <span className="settings-row-desc block">{bucket.detail}</span>}
                    </summary>
                    <UsageSummary data={bucket.metrics} zone={zone} />
                </details>
            ))}
        </details>
    );
}
