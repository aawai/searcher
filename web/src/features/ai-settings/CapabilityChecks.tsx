import { useAiAccess } from "../ask/ai-access.tsx";
import { useState } from "react";
import type { AiModelDto } from "@shared/ai/types.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { purposes, type ModelPurpose } from "@shared/ai/capability.ts";
import { ConfirmAlertDialog } from "../../app/shared-ui.tsx";
import { errorMessage } from "../../app/state.tsx";
import { api, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { Button } from "../../components/ui/button.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import {
    notifyAiCapabilitiesChanged,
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
    recipient,
    busy,
    onBusy,
    onRefresh,
}: {
    model: AiModelDto;
    recipient?: string;
    busy: boolean;
    onBusy: (busy: boolean) => void;
    onRefresh: () => Promise<void>;
}) {
    const can = useAiAccess();
    const canCheck = can("models", "send");
    const [selection, setSelection] = useState<{
        purpose: ModelPurpose;
        requestKey: string;
    }>();
    const [error, setError] = useState("");
    async function check() {
        if (!canCheck || !selection || busy) return;
        onBusy(true);
        setError("");
        try {
            const task = await api<TaskSnapshot>(
                "/api/ai/capability-checks",
                json("POST", {
                    ...selection,
                    modelPk: model.id,
                    configurationId: model.configurationId,
                    confirmCall: true,
                }),
            );
            setSelection(undefined);
            if (task.status !== "succeeded")
                setError(task.reason ?? "验证未完成，请在任务记录中核对用量。");
            await onRefresh();
            notifyAiModelsChanged();
            notifyAiCapabilitiesChanged();
        } catch (err) {
            setSelection(undefined);
            setError(errorMessage(err));
        } finally {
            onBusy(false);
        }
    }
    return (
        <details>
            <summary className="cursor-pointer py-3 font-medium">
                {canCheck ? "逐项验证已保存的配置" : "能力验证记录"}
            </summary>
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
                        {canCheck && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={
                                    busy ||
                                    !model.enabled ||
                                    !model.providerEnabled ||
                                    !model.visibleToUsers ||
                                    !state.declared ||
                                    (!state.effective && state.status !== "failed")
                                }
                                onClick={() =>
                                    setSelection({
                                        purpose,
                                        requestKey: createRandomId(),
                                    })
                                }
                                aria-label={"验证" + purposeNames[purpose]}
                            >
                                验证
                            </Button>
                        )}
                    </div>
                );
            })}
            {error && <StatusBanner tone="error">{error}</StatusBanner>}
            <ConfirmAlertDialog
                open={canCheck && !!selection}
                busy={busy}
                confirmVariant="default"
                agentConfirm="发送一次实际测试请求，可能产生费用"
                onOpenChange={(open) => {
                    if (!open && !busy) setSelection(undefined);
                }}
                title={
                    "验证" +
                    (selection ? purposeNames[selection.purpose] : "模型") +
                    "？"
                }
                description={
                    "将使用已保存的配置，向 " +
                    (recipient ?? model.providerName) +
                    "（" +
                    model.modelId +
                    "）发送一次测试请求，不发送对话内容。" +
                    (selection?.purpose === "imageGeneration" ||
                    selection?.purpose === "imageEditing"
                        ? "将实际生成一张图片。"
                        : selection?.purpose === "nativeWebSearch"
                          ? "将实际联网检索 example.com。"
                          : "") +
                    "费用未知，可能产生实际扣费。"
                }
                confirmLabel={busy ? "验证中…" : "确认调用"}
                onConfirm={() => void check()}
            />
        </details>
    );
}
