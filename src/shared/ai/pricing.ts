export const unknownPriceNotice = "价格未提供，可能收费，金额以服务商账单为准";

export const priceLabels = {
    input: "输入", output: "输出", read: "缓存命中", write: "缓存写入",
    call: "每次调用", image: "每张生成图", inputImage: "每张输入图", tool: "每次工具调用",
};
export type PriceKey = keyof typeof priceLabels;
/** Decimal strings in currency units; no binary floating-point conversion. */
export type UnitPrices = Partial<Record<PriceKey, string>>;
export const tokenUnits = ["token", "1K", "1M"] as const;
export interface PriceRule {
    prices: UnitPrices;
    above?: number;
    fromIndex?: number;
    start?: number;
    end?: number;
    days?: number[];
    size?: string;
    quality?: string;
}
export interface Rate {
    currency: string;
    unit: typeof tokenUnits[number];
    prices: UnitPrices;
    rules?: PriceRule[];
}
export interface CatalogPrice extends Rate {
    provider: "openrouter";
    updatedAt?: number;
    partial?: boolean;
}
export const referenceModels = ["gpt-4o-mini", "gpt-4.1-mini", "deepseek-flash", "deepseek-v4-pro"] as const;
export type ManualPrice =
    | ({ kind: "metered" } & Rate)
    | { kind: "multiplier"; base: "automatic" | typeof referenceModels[number]; multiplier: string }
    | { kind: "free" | "subscription"; currency: string };
export interface PriceBase {
    source: keyof typeof priceSources;
    reference: string;
    version: string;
}
export interface PriceSnapshot extends Rate {
    source: keyof typeof priceSources;
    kind: "metered" | "free" | "subscription" | "local";
    version: string;
    updatedAt: number;
    citation?: string;
    reference?: string;
    multiplier?: string;
    base?: PriceBase;
    stale?: boolean;
    maxPricedInput?: number;
    tier?: string;
    partial?: boolean;
}
export interface ModelPrice {
    manual: ManualPrice | null;
    automatic: PriceSnapshot | null;
    effective: PriceSnapshot | null;
    confirmedBase?: PriceBase;
    warning?: string;
    revision: string;
}
export const priceSources = { manual: "手动费率", catalog: "服务商目录参考价", official: "官方直连参考价", local: "本机",
    modelsDev: "Models.dev 参考价", liteLLM: "LiteLLM 参考价" };
export function priceSummary(price: PriceSnapshot | null): string {
    if (!price) return unknownPriceNotice;
    if (price.kind === "local") return "本机运行，价格未提供";
    if (price.kind === "subscription") return "订阅计费，额度与超额费用以服务商为准";
    if (price.kind === "free") return "手动标记免费（无按量费用）";
    const tokens: string[] = [], other: string[] = [];
    for (const key of Object.keys(priceLabels) as PriceKey[]) {
        const value = price.prices[key];
        if (value !== undefined) (isTokenPrice(key) ? tokens : other).push(`${priceLabels[key]} ${value}`);
    }
    const unit = price.unit === "token" ? "" : price.unit;
    return [priceSources[price.source], price.base && priceSources[price.base.source], price.reference, price.currency,
        tokens.length ? `${tokens.join("、")} / ${unit} Token` : "", ...other,
        price.multiplier && `基价 × ${price.multiplier}`, price.tier,
        price.rules?.length ? "按条件分档" : "", price.partial && "仅部分可估算",
        price.maxPricedInput !== undefined && `适用输入 ≤ ${price.maxPricedInput} Token`,
        price.stale && "参考价可能已过期",
    ].filter(Boolean).join(" · ");
}
// 18 rate decimals + 6 per million + 18 multiplier decimals - 12 for picos.
const picoDecimals = 30;
export function exactPicos(units: bigint): string {
    const digits = String(units).padStart(picoDecimals + 1, "0");
    const fraction = digits.slice(-picoDecimals).replace(/0+$/, "");
    return digits.slice(0, -picoDecimals) + (fraction ? "." + fraction : "");
}
function picoUnits(picos: string) {
    const [whole, fraction = ""] = picos.split(".");
    return BigInt(whole + fraction.padEnd(picoDecimals, "0"));
}
export function addPicos(a: string, b: string): string {
    if (a === "0") return b;
    if (b === "0") return a;
    if (!a.includes(".") && !b.includes(".")) return String(BigInt(a) + BigInt(b));
    return exactPicos(picoUnits(a) + picoUnits(b));
}
export function formatPicos(picos: string): string {
    const [whole, remainder = ""] = picos.split(".");
    const value = BigInt(whole) + (remainder.charAt(0) >= "5" ? 1n : 0n);
    if (!value && /[1-9]/.test(remainder)) return "<0.000000000001";
    const scale = 1_000_000_000_000n;
    const fraction = String(value % scale).padStart(12, "0").replace(/0+$/, "");
    return String(value / scale) + (fraction ? "." + fraction : "");
}
export function isTokenPrice(key: PriceKey) {
    return key === "input" || key === "output" || key === "read" || key === "write";
}
