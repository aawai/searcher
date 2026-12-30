import { useAiPolicy } from "../ask/ai-access.tsx";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useState } from "react";
import type { AiModelDto } from "@shared/ai/types.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { purposes, requiresChat, type ModelPurpose } from "@shared/ai/capability.ts";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { errorMessage } from "../../app/state.tsx";
import { api, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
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
    const unavailable = !model.providerEnabled ? "请先启用服务商。"
        : !model.enabled ? "请先启用模型。"
        : !model.visibleToUsers ? "请先设为用户可见。"
        : !model.configurationId ? "缺少配置版本，请刷新模型后再验证。" : null;
    const canCheck = allowed && can("models", "send");
    const canCheckImages = can("images", "send");
    function permitted(purpose: ModelPurpose) {
        const state = model.capabilityStates?.[purpose];
        const hasTransport = requiresChat(purpose)
            ? purpose === "chat" || model.capabilityStates?.chat.effective
            : canCheckImages;
        return canCheck && !unavailable && hasTransport &&
            state?.declared && (state.effective || state.status === "failed");
    }
    const latest = useCommittedRef(permitted);
    const submissionSignal = useAiSubmission(canCheck ? model.configurationId : undefined);
    const [error, setError] = useState("");
    async function check(purpose: ModelPurpose) {
        if (!permitted(purpose) || busy) return;
        onBusy(true);
        setError("");
        const signal = submissionSignal();
        const extra = requiresChat(purpose) ? undefined : "images";
        const verifyAiPermission = async () => (await authorize("send", extra)) && !!latest.current(purpose);
        try {
            if (!(await verifyAiPermission()) || signal.aborted) return;
            const task = await api<TaskSnapshot>("/api/ai/capability-checks", {
                ...json("POST", {
                    purpose,
                    requestKey: createRandomId(),
                    modelPk: model.id,
                    configurationId: model.configurationId,
                }),
                signal,
                verifyAiPermission,
            });
            if (task.status !== "succeeded")
                setError(task.reason ?? "验证未完成，请在任务记录中核对用量。");
            await onRefresh();
            notifyAiModelsChanged();
        } catch (err) {
            if (!signal.aborted) setError(errorMessage(err));
        } finally {
            onBusy(false);
        }
    }
    return (
        <details>
            <summary className="cursor-pointer py-3 font-medium">
                {canCheck ? "逐项验证已保存的配置" : "能力验证记录"}
            </summary>
            {canCheck && !unavailable && (
                <p className="[overflow-wrap:anywhere]">
                    {recipient ?? model.providerName} · {model.modelId}。验证使用已保存的配置，不发送对话内容。
                </p>
            )}
            {canCheck && unavailable && <p>{unavailable}</p>}
            {canCheck && !unavailable && !canCheckImages && (
                <p>当前权限不允许验证生成或编辑图片。</p>
            )}
            {canCheck && !unavailable && !model.capabilityStates?.chat.effective &&
                purposes.some(p => p !== "chat" && requiresChat(p) && model.capabilityStates?.[p].declared) && (
                    <p>验证视觉、推理、工具或联网前，请先配置可用的流式对话。</p>
                )}
            {purposes.map((purpose) => {
                const state = model.capabilityStates?.[purpose];
                if (!state) return null;
                return (
                    <div
                        key={purpose}
                        className="flex gap-3 items-center justify-between min-h-11"
                    >
                        <div>
                            <span>
                                {purposeNames[purpose]} ·{" "}
                                {state.declared
                                    ? statusNames[state.status]
                                    : "未配置"}
                            </span>
                            {state.checkedAt !== undefined && (
                                <div className="text-xs">
                                    {new Date(state.checkedAt).toLocaleString()}
                                </div>
                            )}
                            {state.reason && (
                                <div className="text-xs">{state.reason}</div>
                            )}
                        </div>
                        {permitted(purpose) && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => void check(purpose)}
                                aria-label={"验证" + purposeNames[purpose]}
                            >
                                验证
                            </Button>
                        )}
                    </div>
                );
            })}
            {error && <StatusBanner tone="error">{error}</StatusBanner>}
        </details>
    );
}
