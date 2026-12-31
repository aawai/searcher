import { useState } from "react";
import type { AiModelDto } from "@shared/ai/types.ts";
import {
    priceSummary, priceLabels, referenceModels, tokenUnits,
    type ManualPrice, type ModelPrice, type PriceRule, type PriceKey, type UnitPrices,
} from "@shared/ai/pricing.ts";
import { useAiPolicy, useAiScope } from "../ask/ai-access.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { FormField, StatusBanner } from "../../components/searcher/semantic.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.tsx";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";

const modes = { automatic: "自动获取", metered: "手动单价", multiplier: "基价与倍率", free: "免费（无按量费用）", subscription: "订阅" };
const conditions = { above: "输入超过阈值，整次换档", fromIndex: "仅超出部分换档", start: "每日时段（UTC）", image: "图片尺寸或质量" };
const priceKeys = Object.keys(priceLabels) as PriceKey[];

function Choice<T extends string>({ label, options, value, change }: {
    label: string; options: Record<T, string>; value: T; change: (value: T) => void;
}) {
    const items = (Object.keys(options) as T[]).map((key) => ({ value: key, label: options[key] }));
    return <FormField label={label}>
        <Select<T> value={value} items={items} onValueChange={(next) => { if (next) change(next); }}>
            <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
            <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
    </FormField>;
}

function Prices({ prices, change, prefix = "", fields = priceKeys }: {
    prices: UnitPrices; change: (value: UnitPrices) => void; prefix?: string; fields?: PriceKey[];
}) {
    return <div className="grid grid-cols-2 gap-2">
        {fields.map((key) => <FormField label={priceLabels[key]} key={key}>
            <Input aria-label={`${prefix}${priceLabels[key]}单价`} inputMode="decimal" value={prices[key] ?? ""}
                onValueChange={(value) => change({ ...prices, [key]: value.trim() || undefined })} />
        </FormField>)}
    </div>;
}
function clock(minutes: number) {
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
function Band({ rule, label, change }: { rule: PriceRule; label: string; change: (rule: PriceRule) => void }) {
    const kind = rule.above !== undefined ? "above" : rule.fromIndex !== undefined ? "fromIndex" : rule.start !== undefined ? "start" : "image";
    return <>
        <Choice label={`${label}条件`} value={kind} options={conditions} change={(key) => {
            if (key === "start") change({ prices: {}, start: 0, end: 480 });
            else if (key === "image") change({ prices: {}, size: "1024x1024" });
            else change({ prices: {}, [key]: 0 });
        }} />
        {kind === "image" ? <div className="grid grid-cols-2 gap-2">
            {(["size", "quality"] as const).map((field) => {
                const title = field === "size" ? "图片尺寸" : "图片质量";
                return <FormField key={field} label={title}>
                    <Input aria-label={`${label}${title}`} value={rule[field] ?? ""} onValueChange={(v) => change({ ...rule, [field]: v || undefined })} />
                </FormField>;
            })}
        </div> : kind === "start" ? <div className="grid grid-cols-2 gap-2">
            {(["start", "end"] as const).map((field) => {
                const title = field === "start" ? "开始（含）" : "结束（不含）";
                return <FormField key={field} label={title}>
                    <Input aria-label={`${label}${title}`} type="time" value={clock(rule[field]!)} onValueChange={(v) => {
                        const [h, m] = v.split(":").map(Number);
                        if (v) change({ ...rule, [field]: h * 60 + m });
                    }} />
                </FormField>;
            })}
        </div> : <FormField label="Token 阈值">
            <Input aria-label={`${label} Token 阈值`} inputMode="numeric" value={rule[kind]} onValueChange={(n) => {
                if (/^\d{0,15}$/.test(n)) change({ ...rule, [kind]: Number(n) });
            }} />
        </FormField>}
        <Prices prices={rule.prices} prefix={label} change={(prices) => change({ ...rule, prices })}
            fields={kind === "image" ? ["image"] : kind === "fromIndex" ? ["input", "read", "write", "output"] : priceKeys} />
    </>;
}

export function ModelPricing({ model }: { model: AiModelDto }) {
    const scope = useAiScope();
    return <Editor key={`${scope}:${model.id}`} path={`/api/ai/models/${encodeURIComponent(model.id)}/pricing`} />;
}
function Editor({ path }: { path: string }) {
    const { can, authorize } = useAiPolicy();
    const [current, setCurrent] = useState<ModelPrice>();
    const [draft, setDraft] = useState<ManualPrice | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [saved, setSaved] = useState(false);
    function edit(value: ManualPrice | null) {
        setDraft(value);
        setSaved(false);
        setError("");
    }
    async function request(save: boolean) {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            if (save && !(await authorize("write"))) {
                setError("当前没有模型编辑权限，未保存费率。");
                return;
            }
            const data = await api<ModelPrice>(path, save ? json("PATCH", { revision: current?.revision, manual: draft }) : undefined);
            setCurrent(data);
            setDraft(data.manual);
            setSaved(save);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }
    const currency = draft && "currency" in draft ? draft.currency : current?.automatic?.currency || "USD";
    const effective = current?.effective;
    const reconfirm = !!current?.warning && draft?.kind === "multiplier" && draft.base === "automatic";
    return <details className="min-w-0 text-sm" onToggle={(e) => {
        if (e.currentTarget.open && !current) void request(false);
    }}>
        <summary className="cursor-pointer font-medium py-2">模型价格与估算</summary>
        <div className="grid min-w-0 gap-3 [overflow-wrap:anywhere] tabular-nums">
            {busy && !current && <p>正在读取费率…</p>}
            {current && <>
                {current.warning
                    ? <StatusBanner tone="warning">{current.warning}</StatusBanner>
                    : <p>{priceSummary(current.effective)}</p>}
                {effective && effective.kind !== "local" && <p>
                    {effective.citation && <a className="underline" href={effective.citation} target="_blank" rel="noreferrer">定价依据</a>}
                    {` 更新于 ${new Date(effective.updatedAt).toLocaleString()} · 版本 ${effective.version}`}
                </p>}
                {current.manual && <p>{reconfirm ? "当前自动基价" : "恢复自动后"}：{priceSummary(current.automatic)}</p>}
                <p>仅用于此连接和模型的未来估算，不是消费上限或实际账单。费率单独保存。</p>
                {can("models", "write") ? <fieldset className="grid min-w-0 gap-3" disabled={busy}>
                    <Choice label="计费方式" value={draft?.kind ?? "automatic"} options={modes} change={(kind) => {
                        if (kind === "automatic") edit(null);
                        else if (kind === current.manual?.kind) edit(current.manual);
                        else if (kind === "multiplier") edit({ kind, base: "automatic", multiplier: "1" });
                        else if (kind === "metered") edit({ kind, prices: {}, unit: "1M", currency });
                        else edit({ kind, currency });
                    }} />
                    {draft && draft.kind !== "multiplier" && <FormField label="币种代码">
                        <Input aria-label="币种代码" value={draft.currency} maxLength={3} onValueChange={(v) => edit({ ...draft, currency: v.toUpperCase() })} />
                    </FormField>}
                    {draft?.kind === "multiplier" && <>
                        <Choice label="基价来源" value={draft.base} options={{ automatic: "当前连接的自动价格", ...Object.fromEntries(referenceModels.map((key) => [key, `官方参考 · ${key}`])) } as Record<typeof draft.base, string>}
                            change={(base) => edit({ ...draft, base })} />
                        <FormField label="倍率"><Input aria-label="倍率" inputMode="decimal" value={draft.multiplier} onValueChange={(multiplier) => edit({ ...draft, multiplier })} /></FormField>
                        <p>沿用基价币种和计费档，按最新适用基价乘以倍率。</p>
                    </>}
                    {draft?.kind === "metered" && <>
                        <Choice label="Token 单价单位" value={draft.unit} options={{ token: "每 Token", "1K": "每千 Token", "1M": "每百万 Token" }}
                            change={(unit: typeof tokenUnits[number]) => edit({ ...draft, unit })} />
                        <p>按服务商报价填写，未知项留空。缓存命中与写入从输入中扣除，按次和按图费用另加。</p>
                        <Prices prices={draft.prices} change={(prices) => edit({ ...draft, prices })} />
                        {draft.rules?.map((rule, i) => <div className="grid gap-2" key={i}>
                            <Band label={`第 ${i + 1} 档`} rule={rule} change={(value) => edit({ ...draft, rules: draft.rules?.map((old, index) => index === i ? value : old) })} />
                            <Button type="button" variant="ghost" size="sm" onClick={() => edit({ ...draft, rules: draft.rules?.filter((_, index) => index !== i) })}>移除第 {i + 1} 档</Button>
                        </div>)}
                        <Button type="button" variant="outline" size="sm" disabled={(draft.rules?.length ?? 0) >= 64}
                            onClick={() => edit({ ...draft, rules: [...draft.rules ?? [], { above: 0, prices: {} }] })}>添加计费档</Button>
                    </>}
                    <Button type="button" disabled={busy || (!draft && !current.manual) || (reconfirm && current.automatic?.kind !== "metered")} onClick={() => void request(true)}>
                        {busy ? "正在保存…" : reconfirm ? "确认新基价并保存" : !draft && current.manual ? "恢复自动价格" : "保存费率"}
                    </Button>
                </fieldset> : <p>当前权限仅允许查看费率。</p>}
            </>}
            {error && <StatusBanner tone="error">{error}<Button type="button" variant="outline" size="sm" onClick={() => void request(false)}>重新读取</Button></StatusBanner>}
            {saved && !error && <p aria-live="polite">费率已保存，历史估算不变。</p>}
        </div>
    </details>;
}
