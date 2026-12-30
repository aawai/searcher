import { unknownPriceNotice } from "@shared/ai/confirmation.ts";
import { useSyncExternalStore } from "react";
import { currentAiConfirmation, subscribeAiConfirmation } from "../lib/ai-confirmation.ts";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "../components/ui/alert-dialog.tsx";

export function AiCostDialog() {
    const pending = useSyncExternalStore(subscribeAiConfirmation, currentAiConfirmation);
    const details = pending?.details;
    return (
        <AlertDialog open={!!pending} onOpenChange={(open) => { if (!open) pending?.decide(false); }}>
            <AlertDialogContent data-dialog="ai-cost-confirmation">
                <AlertDialogHeader>
                    <AlertDialogTitle>确认 AI 调用</AlertDialogTitle>
                    <AlertDialogDescription className="max-h-[55dvh] overflow-y-auto [overflow-wrap:anywhere] text-left leading-relaxed">
                        {details && <>
                            <span className="block whitespace-pre-line">{details.scope}</span>
                            <span className="block my-2 tabular-nums">
                                最多调用 {details.maximumCalls} 次
                                {details.images > 0 && `，最多生成 ${details.images} 张图片`}。
                            </span>
                            {details.recipients.map(({ provider, model, price }) => (
                                <span key={`${provider}:${model}`} className="block mb-2">
                                    <strong className="block"><bdi>{provider}</bdi> · <bdi>{model}</bdi></strong>
                                    {price?.trim() || unknownPriceNotice}
                                </span>
                            ))}
                            <span className="block mt-2">
                                {details.eachTime
                                    ? "本次确认仅对这一次请求有效。"
                                    : "本账户下，接收方、发送范围和计费条件不变时，普通对话不再重复提示。"}
                            </span>
                        </>}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel data-ask-action="decline-cost">取消</AlertDialogCancel>
                    <AlertDialogAction
                        variant="default"
                        data-ask-action="approve-cost"
                        data-agent-confirm="将上述内容发送给所列服务商，可能产生费用"
                        onClick={() => pending?.decide(true)}
                    >
                        确认并发送
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
