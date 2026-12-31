import { outputTokenLimit } from "@shared/ai/model-capabilities.ts";
import type { PreparedChat } from "./chat-plan.ts";
import { backgroundMessage, batchHeading, roundTokens, sharedTokenReservation } from "./chat-plan.ts";
import {
    analysisPrefix,
    analysisOutputLimit,
    checkedBatch,
} from "./evidence.ts";
import { AiServiceError } from "./errors.ts";
import type { TaskContext } from "./task-executor.ts";
import {
    streamUsage,
    isProviderRejection,
    outputIncomplete,
} from "./client.ts";
import { streamProviderChat } from "./provider-chat.ts";

/** Each section is a separate billable attempt. Failed sections never become successful coverage. */
export async function analyzeBatches(
    plan: PreparedChat,
    apiKey: string,
    fetchFn: typeof fetch,
    task: TaskContext,
    progress: (step: string) => Promise<void>,
    recordUsage: (usage: { inputTokens?: number; outputTokens?: number }) => void,
) {
    const { evidence, manifest, target } = plan;
    const coverage = new Map(manifest.coverage.map((c) => [c.versionId, c]));
    const sections: string[] = [];
    manifest.batchInputTokens = 0;
    for (const [index, batch] of evidence.batches.entries()) {
        if (task.signal.aborted) break;
        await progress(`全文分析 ${index + 1}/${evidence.batches.length}`);
        const input = roundTokens(batch.messages);
        const outputLimit = analysisOutputLimit(manifest.reservedTokens);
        const attempt = await task.reserve({
            billingScope: target.provider.scope === "user" ? "personal" : "shared",
            ...(target.provider.scope === "system"
                ? { reservedTokens: sharedTokenReservation(target.provider, target.model.modelId, batch.messages, outputLimit) }
                : {}),
        });
        await task.dispatch(attempt);
        manifest.batchInputTokens += input;
        manifest.estimatedTokens += input;
        let result = "",
            ok = false;
        for await (const event of streamProviderChat(
            target.provider,
            apiKey,
            {
                model: target.model.modelId,
                messages: batch.messages,
                ...outputTokenLimit(
                    target.model.modelId,
                    outputLimit,
                    target.dto.isReasoningStrict,
                ),
            },
            fetchFn,
            task.signal,
        )) {
            if (event.type === "token") result += event.token ?? "";
            if (event.type === "error" && event.upstreamId)
                await task.accepted(attempt, event.upstreamId);
            if (
                event.type === "done" ||
                event.type === "tool_calls" ||
                isProviderRejection(event)
            ) {
                recordUsage(event);
                await task.settle(attempt, streamUsage(event));
                ok =
                    event.type === "done" &&
                    !outputIncomplete(event) &&
                    Boolean(result.trim());
            } else if (event.type === "error") {
                throw new AiServiceError(
                    "本批次的计费结果未知，请先对账。",
                    409,
                );
            }
        }
        const records = ok ? checkedBatch(batch, result) : undefined;
        for (const [i, chunk] of batch.chunks.entries()) {
            const row = coverage.get(chunk.versionId)!;
            if (records?.has(i)) row.processed++;
            else row.failed.push(chunk.index);
        }
        if (records?.size)
            sections.push(
                batchHeading(index) + [...records.values()].join("\n"),
            );
    }
    const text = analysisPrefix + sections.join("\n\n");
    const synthesisInput = plan.synthesisBaseTokens +
        roundTokens(backgroundMessage(plan.contextText, text));
    if (
        synthesisInput + manifest.reservedTokens >
        (manifest.capacity ?? 128000)
    )
        throw new AiServiceError(
            "分批记录超过综合容量，请缩小范围后分别核对。",
            409,
        );
    return text;
}
