import type { ChatSuggestion, ModelFields, PreviewModel } from "@shared/ai/provider-preview.ts";
import type { ProtocolChoice } from "@shared/ai/provider-protocol.ts";

import { getCapabilitySourceLabel, getReasoningEffortLabel } from "./ai-settings-helpers.ts";

export function describeChatSuggestion(value: ChatSuggestion): string {
    return [
        value.vision && "视觉",
        value.tools && "工具",
        value.reasoning && `推理（${value.reasoning.levels.map(getReasoningEffortLabel).join(" / ")}）`,
        value.nativeWebSearch && (value.nativeWebSearch.mode === "openai_responses" ? "OpenAI Responses 联网" : "Gemini 原生联网"),
    ].filter(Boolean).join("、");
}

export const protocols: Record<ProtocolChoice, string> = {
    auto: "自动", "openai-compatible": "OpenAI 兼容", gemini: "Gemini 原生",
    anthropic: "Anthropic Messages", ollama: "Ollama 原生",
};
export const fieldLabels: Record<string, string> = {
    displayName: "显示名称", contextWindow: "上下文", maxInputTokens: "输入上限", maxOutputTokens: "输出上限",
    chat: "对话", text: "文本", streaming: "流式", vision: "视觉输入", tools: "工具",
    reasoning: "推理", nativeWebSearch: "原生联网", imageGeneration: "生成图片",
    imageEditing: "编辑图片", imageProtocol: "图片协议", deprecated: "弃用状态",
};
const sourceLabels: Record<string, string> = {
    provider: "服务商声明", manual: "手动设置",
    suggestion: "名称建议", unknown: "来源未知",
};
export function sourceLabel(source: string) {
    return sourceLabels[source] ?? getCapabilitySourceLabel(source);
}
function isDeniedValue(value: unknown): boolean {
    if (value === false) return true;
    return !!value && typeof value === "object" && !Array.isArray(value) &&
        (value as Record<string, unknown>).status === "unsupported";
}
export function connectionDenial(item: ModelFields[string] | undefined) {
    const evidence = item?.source === "manual" ? item.automatic : item;
    if (!isDeniedValue(evidence?.value)) return;
    if (evidence?.source === "derived") return "推断不支持";
    if (evidence?.source === "provider" || evidence?.source === "legacy") return "明确不支持";
}
export function declarationLabel(item: ModelFields[string] | undefined, declared: boolean, suggested = false) {
    const denial = connectionDenial(item);
    if (denial) return denial;
    if (item?.source === "manual") return declared ? "已配置" : "手动关闭";
    if (item?.source === "conflict") return "资料冲突，需核对";
    if (isDeniedValue(item?.value) && item && ["preset", "modelsDev", "liteLLM"].includes(item.source)) return "明确不支持";
    if (item?.source === "suggestion" || (!declared && suggested)) return "待确认";
    if (item?.source === "unknown") return "未识别";
    return declared ? "已配置" : "未识别";
}
function describe(value: unknown): string {
    if (value == null) return "未知";
    if (typeof value === "boolean") return value ? "支持" : "不支持";
    if (Array.isArray(value)) return value.join(" / ") || "未指定档位";
    if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${key}: ${describe(item)}`).join("，");
    return String(value);
}
export function CatalogEvidence({ fields }: Pick<PreviewModel, "fields">) {
    return <div className="grid min-w-0 gap-1 break-all text-sm">
        {Object.entries(fields ?? {}).map(([key, item]) => (
            <p key={key}>
                {fieldLabels[key] ?? key}：{item.source === "unknown" ? "未识别" : item.source === "conflict" ? "需核对" : describe(item.value)} · {sourceLabel(item.source)}
                {item.automatic && <span>（自动：{describe(item.automatic.value)} · {sourceLabel(item.automatic.source)}）</span>}
                {item.version && ` · ${item.version}`}
                {!!item.updatedAt && ` · ${new Date(item.updatedAt).toLocaleString("zh-CN")}`}
                {item.stale && " · 可能过期"}
                {item.conflictingSupportAt !== undefined && <span> · 主目录同时存在支持声明（{new Date(item.conflictingSupportAt).toLocaleString("zh-CN")}）</span>}
            </p>
        ))}
    </div>;
}
function Snapshot({ model }: { model: PreviewModel }) {
    return <div className="min-w-0 break-all">
        <p>{model.displayName}</p>
        <p>{model.missing ? "主目录缺席，停止派发" : [model.chat && "对话", model.streaming && "流式", model.tools && "工具",
            model.vision && "视觉", model.imageGeneration && "生成", model.imageEditing && "编辑"].filter(Boolean).join("、") || "无可用用途"}</p>
        {(model.imageGeneration || model.imageEditing) && <p>{model.imageProtocol === "openai" ? "OpenAI Images" : "Gemini"}</p>}
        {!!model.reasoning?.length && <p>推理：{model.reasoning.join(" / ")}</p>}
        {model.contextWindow != null && <p>上下文：{model.contextWindow} Token</p>}
        {model.outputLimit != null && <p>输出上限：{model.outputLimit} Token</p>}
        <p>{model.price ?? "价格未提供"}</p>
        <p>{sourceLabel(model.source)}</p>
        <CatalogEvidence fields={model.fields} />
    </div>;
}
export function ModelComparison({ model }: { model: PreviewModel }) {
    return <div className="ai-provider-comparison grid min-w-0 gap-3 text-sm">
        <div className="min-w-0"><strong>原值</strong>{model.previous ? <Snapshot model={model.previous} /> : <p>尚未添加</p>}</div>
        <div className="min-w-0"><strong>识别结果</strong><Snapshot model={model} /></div>
    </div>;
}
