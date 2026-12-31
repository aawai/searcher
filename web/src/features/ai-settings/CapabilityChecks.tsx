import { useAiPolicy } from "../ask/ai-access.tsx";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useRef, useState } from "react";
import type { AiModelDto } from "@shared/ai/types.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { purposes, requiresChat, type ModelPurpose } from "@shared/ai/capability.ts";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { errorMessage } from "../../app/state.tsx";
import { api, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { declarationLabel, sourceLabel } from "./CatalogEvidence.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import { Button } from "../../components/ui/button.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import {
    notifyAiModelsChanged,
} from "../omnibox/useAiModels.ts";
import { purposeNames } from "./PurposeDefaultsSettings.tsx";

const statusNames = {
    passed: "验证通过",
    failed: "验证失败",
    expired: "验证已过期",
    unverified: "未验证",
};
const probes: Record<ModelPurpose, string> = {
    chat: "请求回复 OK",
    reasoning: "按已配置的推理档位计算 137 × 11",
    vision: "识别测试方块的颜色",
    tools: "请求调用一次测试函数",
    nativeWebSearch: "联网搜索 example.com 并引用来源",
    imageGeneration: "生成一张白底黄圆图",
    imageEditing: "发送测试图，编辑为白底黄圆图",
};

function declaration(model: AiModelDto, purpose: ModelPurpose, declared: boolean) {
    const item = model.fields?.[purpose];
    const suggestion = purpose === "imageGeneration" ? model.suggestedImageGeneration
        : purpose === "chat" || purpose === "imageEditing" ? false : model.chatSuggestion?.[purpose];
    return declarationLabel(item, declared, !!suggestion);
}

export function CapabilityChecks({
    model,
    allowed,
    recipient,
    busy,
    onBusy,
    onRefresh,
}: {
    model: AiModelDto;
    allowed: boolean;
    recipient?: string;
    busy: boolean;
    onBusy: (busy: boolean) => void;
    onRefresh: () => Promise<void>;
}) {
    const { can, authorize } = useAiPolicy();
    const unavailable = model.missing ? "请先恢复模型，再验证用途。"
        : !model.providerEnabled ? "请先启用服务商。"
        : !model.enabled ? "请先启用模型。"
        : !model.visibleToUsers ? "请先设为用户可见。"
        : !model.configurationId ? "缺少配置版本，请刷新模型后再验证。" : null;
    const canCheck = allowed && can("models", "send");
    const canCheckImages = can("images", "send");
    function permitted(purpose: ModelPurpose) {
        const state = model.capabilityStates?.[purpose];
        if (!canCheck || unavailable || !state || (!requiresChat(purpose) && !canCheckImages)) return false;
        if (state.canProbe !== undefined) return state.canProbe;
        const hasTransport = !requiresChat(purpose) || purpose === "chat" || model.capabilityStates?.chat.effective;
        return hasTransport && state.declared && (state.effective || state.status === "failed");
    }
    const latest = useCommittedRef(permitted);
    const submissionSignal = useAiSubmission(canCheck ? model.configurationId : undefined);
    const [error, setError] = useState("");
    const [uncertain, setUncertain] = useState<ModelPurpose>();
    const [selected, setSelected] = useState<ModelPurpose[]>([]);
    const [stopping, setStopping] = useState(false);
    const [running, setRunning] = useState<ModelPurpose>();
    const stop = useRef(false);
    const pending = selected.filter(permitted);
    async function check() {
        if (!pending.length || busy || uncertain) return;
        onBusy(true);
        stop.current = false;
        setStopping(false);
        setError("");
        const signal = submissionSignal();
        try {
            for (const purpose of pending) {
                if (stop.current || signal.aborted || !latest.current(purpose)) break;
                setRunning(purpose);
                const extra = requiresChat(purpose) ? undefined : "images";
                if (!(await authorize("send", extra)) || stop.current || signal.aborted || !latest.current(purpose)) break;
                const task = await api<TaskSnapshot>("/api/ai/capability-checks", {
                    ...json("POST", {
                        purpose,
                        requestKey: createRandomId(),
                        modelPk: model.id,
                        configurationId: model.configurationId,
                    }),
                    signal,
                });
                if (signal.aborted) break;
                setSelected((prev) => prev.filter((item) => item !== purpose));
                notifyAiModelsChanged();
                if (task.status === "unknown" || task.attempts.some((attempt) => attempt.status === "unknown" || attempt.receiptConflict)) {
                    setUncertain(purpose);
                    break;
                }
                await onRefresh();
                if (task.status !== "succeeded") {
                    setError(task.reason ?? "验证未完成，请在任务记录中核对用量。");
                    break;
                }
            }
        } catch (err) {
            if (!signal.aborted) setError(errorMessage(err));
        } finally {
            setRunning(undefined);
            onBusy(false);
        }
    }
    return (
        <details className="model-capability-checks">
            <summary data-ai-action="capability-checks">
                {canCheck ? "逐项验证已保存的配置" : "能力验证记录"}
                {uncertain && <span role="alert"> · {purposeNames[uncertain]}验证结果未知，可能已计费。请在任务记录中核对。</span>}
            </summary>
            {canCheck && !unavailable && (
                <p className="[overflow-wrap:anywhere]">
                    {recipient ?? model.providerName} · {model.modelId}。选中项依次验证，每项最多调用一次，可能收费。不发送对话内容。
                </p>
            )}
            {canCheck && unavailable && <p>{unavailable}</p>}
            {!model.capabilityStates && <p>暂无验证记录。</p>}
            {canCheck && !unavailable && !canCheckImages && (
                <p>当前权限不允许验证生成或编辑图片。</p>
            )}
            {canCheck && !unavailable && !model.capabilityStates?.chat.effective &&
                purposes.some(p => p !== "chat" && requiresChat(p) && model.capabilityStates?.[p].declared && !permitted(p)) && (
                    <p>验证视觉、推理、工具或联网前，请先配置可用的流式对话。</p>
                )}
            {purposes.map((purpose) => {
                const state = model.capabilityStates?.[purpose];
                if (!state) return null;
                return (
                    <div
                        key={purpose}
                        className="flex gap-3 items-center justify-between py-2"
                    >
                        <div>
                            <span className="font-medium">{purposeNames[purpose]}</span>
                            <span> · {declaration(model, purpose, state.declared)} · {statusNames[state.status]}</span>
                            <div className="text-sm text-[var(--muted)]">
                                {sourceLabel(model.fields?.[purpose]?.source ?? "unknown")}
                                {state.availability === "tentative" ? " · 可尝试（仅限本次选择）"
                                    : state.effective ? " · 可用" : " · 当前不可用"}
                                {permitted(purpose) && " · " + probes[purpose]}
                            </div>
                            {state.checkedAt !== undefined && (
                                <div className="text-xs">
                                    {new Date(state.checkedAt).toLocaleString("zh-CN")}
                                </div>
                            )}
                            {state.reason && (
                                <div className="text-xs">{state.reason}</div>
                            )}
                        </div>
                        {!uncertain && permitted(purpose) && (
                            <label className="flex shrink-0 items-center gap-2">
                                <Checkbox aria-label={"验证" + purposeNames[purpose]} disabled={busy}
                                    checked={selected.includes(purpose)} onCheckedChange={(checked) => setSelected((prev) =>
                                        checked ? [...prev, purpose] : prev.filter((item) => item !== purpose))} />
                                验证
                            </label>
                        )}
                    </div>
                );
            })}
            {running ? <div className="flex flex-wrap items-center gap-2">
                <p role="status">正在验证：{purposeNames[running]}</p>
                <Button type="button" variant="outline" size="sm" disabled={stopping} onClick={() => {
                    stop.current = true;
                    setStopping(true);
                    setSelected([running]);
                }}>{stopping ? "不再验证后续用途" : "停止后续验证"}</Button>
            </div> : !uncertain && pending.length > 0 && (
                <Button type="button" size="sm" disabled={busy} onClick={() => void check()}>
                    逐项验证（{pending.length}）
                </Button>
            )}
            {error && <StatusBanner tone="error">{error}</StatusBanner>}
        </details>
    );
}
