import sharp from "sharp";
import { geminiRatios, imageRatios, isCustomImageSize, openAiImageSize } from "@shared/ai/image-studio.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { normalizeBaseUrl, openAIUsage } from "./client.ts";
import { geminiUsage } from "./native-client.ts";
import { geminiEndpoint } from "./native-request.ts";
import { geminiGenerateContentUrl, readResponseBytes } from "./images.ts";
import { providerFetch } from "./provider-fetch.ts";
import { fetchWithSafeLimit } from "../webapp-icons/fetcher.ts";
import { AiServiceError } from "./errors.ts";
import type { AttemptUsage } from "./task-executor.ts";

export const imageSizes = {
    openai: ["1024x1024", "1536x1024", "1024x1536", ...imageRatios],
    gemini: [...geminiRatios.slice(1), "auto"],
};

export function protocolImageSize(protocol: keyof typeof imageSizes, size: string) {
    if (size === "auto") return undefined;
    if (protocol === "openai") {
        const pixels = openAiImageSize(size);
        if (isCustomImageSize(pixels)) return pixels;
    } else if (geminiRatios.some((ratio) => ratio === size)) return size;
    throw new AiServiceError("模型不支持此图片尺寸");
}
export const maxImageBytes = 8 * 1024 * 1024;
export type Original = { bytes: Uint8Array<ArrayBuffer>; mimeType: string };
export async function validateOriginal(
    bytes: Uint8Array<ArrayBuffer>,
): Promise<Original> {
    if (!bytes.length || bytes.length > maxImageBytes)
        throw new AiServiceError("图片应在 8 MB 以内");
    const image = sharp(bytes, {
        limitInputPixels: 4096 ** 2,
        failOn: "error",
    });
    const meta = await image.metadata();
    if (!["png", "jpeg", "webp"].includes(meta.format) || (meta.pages ?? 1) > 1)
        throw new AiServiceError("仅支持静态 PNG、JPEG 或 WebP");
    await image.resize(1, 1).raw().toBuffer();
    return { bytes, mimeType: "image/" + meta.format };
}
export function requestOriginal(input: {
    baseUrl: string;
    apiKey: string;
    modelId: string;
    protocol: keyof typeof imageSizes;
    providerProtocol: ProviderProtocol;
    prompt: string;
    size: string;
    reference?: Original;
    signal: AbortSignal;
    fetchFn: typeof fetch;
}) {
    const {
        baseUrl,
        apiKey,
        modelId: model,
        protocol,
        prompt,
        reference,
        signal,
        fetchFn,
    } = input;
    signal.throwIfAborted();
    const native = input.providerProtocol === "gemini";
    if (input.providerProtocol !== "openai-compatible" && !(native && protocol === "gemini"))
        throw new AiServiceError("模型不支持此图片协议");
    if (!apiKey.trim()) throw new AiServiceError("请检查服务商的认证配置");
    const size = protocolImageSize(protocol, input.size);
    const headers = new Headers({ Authorization: "Bearer " + apiKey });
    let target: string, body: BodyInit;
    if (protocol === "gemini") {
        target = native ? geminiEndpoint(baseUrl, model, false) : geminiGenerateContentUrl(baseUrl, model);
        if (native || new URL(target).hostname === "generativelanguage.googleapis.com") {
            headers.delete("Authorization");
            headers.set("x-goog-api-key", apiKey);
        }
        const parts = reference
            ? [
                  {
                      inlineData: {
                          mimeType: reference.mimeType,
                          data: reference.bytes.toBase64(),
                      },
                  },
                  { text: prompt },
              ]
            : [{ text: prompt }];
        body = JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: {
                responseModalities: ["IMAGE"],
                imageConfig: size ? { aspectRatio: size } : undefined,
            },
        });
    } else {
        target =
            normalizeBaseUrl(baseUrl) +
            "/images/" +
            (reference ? "edits" : "generations");
        if (reference) {
            const form = new FormData();
            form.set("prompt", prompt);
            form.set("model", model);
            if (size) form.set("size", size);
            form.set("n", "1");
            form.set(
                "image",
                new Blob([reference.bytes], { type: reference.mimeType }),
                "reference." + reference.mimeType.split("/")[1],
            );
            body = form;
        } else body = JSON.stringify({ prompt, model, n: 1, size });
    }
    if (typeof body === "string")
        headers.set("Content-Type", "application/json");
    return providerFetch(fetchFn, target, {
        method: "POST",
        redirect: "error",
        headers,
        body,
        signal,
    });
}
function record(x: unknown): Record<string, unknown> {
    return x && typeof x === "object" ? (x as Record<string, unknown>) : {};
}
/** A receipt is not an image. Keep dispatches open until the outcome is known. */
export async function receiveOriginal(
    response: Response,
    fetchFn: typeof fetch,
    usage: AttemptUsage,
    accepted: (id: string) => Promise<void>,
    signal?: AbortSignal,
) {
    const header = response.headers.get("x-request-id")?.trim().slice(0, 200);
    if (!response.ok) {
        if (header) await accepted(header);
        await response.body?.cancel();
        if (response.status < 400 || response.status === 408 || response.status >= 500)
            throw new AiServiceError("上游执行状态未知，可能已执行，请勿重复提交", 502);
        usage.images = 0;
        return;
    }
    let json: Record<string, unknown>;
    try {
        json = record(
            JSON.parse(new TextDecoder().decode(await readResponseBytes(response, signal))),
        );
    } catch (error) {
        if (header) await accepted(header);
        throw error;
    }
    if (json.usageMetadata) Object.assign(usage, geminiUsage(json.usageMetadata));
    else if (json.usage) Object.assign(usage, openAIUsage({ usage: json.usage }));
    const receipt = inspectImages(json);
    const pending = response.status === 202 || receipt.active;
    const upstreamId = receipt.taskId || receipt.id || header || receiptId(json.responseId);
    if (upstreamId) await accepted(upstreamId);
    // Explicit work in progress wins even when the wrapper reports a failure.
    if (!pending && !receipt.separateTask && receipt.failed) {
        usage.images = 0;
        return;
    }
    if (!pending && !receipt.separateTask && !receipt.overflow) {
        let first: Original | undefined;
        let verified = 0;
        for (const candidate of receipt.candidates) {
            try {
                const original = await decodeOriginal(candidate, fetchFn, signal);
                first ??= original;
                verified++;
            } catch {
                signal?.throwIfAborted();
            }
        }
        if (first) {
            usage.images = verified;
            return first;
        }
    }
    throw new AiServiceError("上游执行结果未知，请勿重复提交", 502);
}

function* envelopes(value: unknown) {
    if (Array.isArray(value)) {
        for (const item of value) yield record(item);
    } else if (value && typeof value === "object") yield record(value);
}

function receiptId(value: unknown) {
    return typeof value === "string" || typeof value === "number"
        ? String(value).trim().slice(0, 200)
        : "";
}

type ImageCandidate = { encoded?: string; url?: string };

// One dispatch requests one image. Traverse only the supported envelope shapes,
// so a receipt cannot be counted as an image or settle an unrelated sibling.
function inspectImages(json: Record<string, unknown>) {
    type Kind = "root" | "candidate" | "content" | "part" | "image" | "inline" | "receipt";
    const candidates: ImageCandidate[] = [];
    let overflow = false;
    let active = false, activeId = "", fallback = "", failedId = "";
    let activeTask = "", otherTask = "", imageTask = "", failedTask = "";

    function visit(
        item: Record<string, unknown>, kind: Kind, parentTask = "", parentFailed = false,
    ): boolean {
        const before = candidates.length;
        const task = receiptId(item.task_id) || receiptId(item.taskId) ||
            receiptId(item.job_id) || receiptId(item.jobId);
        const sameJob = !task || !parentTask || task === parentTask;
        const id = receiptId(item.id);
        const states = [item.status, item.state];
        if (item.accepted === true || item.queued === true || states.some((value) =>
            typeof value === "string" &&
            /^(queued|pending|accepted|submitted|running|processing|in[_ -]?progress|waiting)$/i.test(value.trim()),
        )) {
            active = true;
            activeTask ||= task || parentTask;
            activeId ||= id;
        }
        const blockReason = record(item.promptFeedback).blockReason;
        const blocked = (typeof blockReason === "string" &&
            /^(SAFETY|BLOCKLIST|PROHIBITED_CONTENT|IMAGE_SAFETY|OTHER)$/.test(blockReason)) ||
            (typeof item.finishReason === "string" &&
                /^(SAFETY|RECITATION|BLOCKLIST|PROHIBITED_CONTENT|SPII|IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT|IMAGE_RECITATION|NO_IMAGE)$/.test(item.finishReason));
        const failed = (parentFailed && sameJob) || blocked || states.some((value) =>
            typeof value === "string" && /^(failed|rejected|cancelled|canceled|error|blocked)$/i.test(value.trim()));
        if (failed) failedId ||= id;
        else fallback ||= id;
        let hasChildren = false, allFailed = true;
        function descend(value: unknown, childKind: Kind) {
            for (const child of envelopes(value)) {
                hasChildren = true;
                if (!visit(child, childKind, task || parentTask, failed)) allFailed = false;
            }
        }
        if (kind === "root") {
            if (Array.isArray(item)) descend(item, "receipt");
            descend(item.data, Array.isArray(item.data) ? "image" : "receipt");
            descend(item.candidates, "candidate");
        } else if (kind === "candidate") descend(item.content, "content");
        else if (kind === "content") descend(item.parts, "part");
        else if (kind === "part") {
            descend(item.inlineData ?? item.inline_data, item.thought === true ? "receipt" : "inline");
        } else if (!failed && (kind === "image" || kind === "inline")) {
            const bytes = kind === "inline" ? item.data : item.b64_json;
            const link = kind === "image" ? item.url : undefined;
            const body = typeof bytes === "string" && bytes ? bytes : undefined;
            const address = typeof link === "string" && link ? link : undefined;
            if (body || address) {
                // Bound unsolicited downloads and decoding to one Images batch.
                if (candidates.length >= 10) overflow = true;
                else candidates.push({ encoded: body, url: address });
            }
        }
        const rejected = failed || (hasChildren && allFailed);
        if (task && task !== parentTask) {
            if (rejected) failedTask ||= task;
            else if (sameJob && before === 0 && candidates.length > 0) imageTask ||= task;
            else otherTask ||= task;
        } else if (!task && id && !rejected && before === candidates.length) {
            otherTask ||= id;
        }
        return sameJob && rejected;
    }
    const failed = visit(json, "root");
    return {
        active, failed, separateTask: !!otherTask, candidates, overflow,
        taskId: activeTask || activeId || otherTask || imageTask || (failed ? failedTask : ""),
        id: fallback || (failed ? failedId : ""),
    };
}
async function decodeOriginal(
    output: ImageCandidate,
    fetchFn: typeof fetch,
    signal?: AbortSignal,
) {
    signal?.throwIfAborted();
    const { encoded, url } = output;
    if (typeof encoded === "string")
        return validateOriginal(Uint8Array.fromBase64(encoded));
    if (typeof url === "string") {
        const { bytes } = await fetchWithSafeLimit(url, {
            fetchFn: signal ? (input, init) => {
                signal.throwIfAborted();
                return fetchFn(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
            } : fetchFn,
            maxBytes: maxImageBytes,
        });
        return validateOriginal(
            bytes.buffer instanceof ArrayBuffer
                ? new Uint8Array(
                      bytes.buffer,
                      bytes.byteOffset,
                      bytes.byteLength,
                  )
                : new Uint8Array(bytes),
        );
    }
    throw new AiServiceError("未返回可用图片");
}
