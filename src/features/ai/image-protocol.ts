import sharp from "sharp";
import { normalizeBaseUrl } from "./client.ts";
import { geminiGenerateContentUrl, readResponseBytes } from "./images.ts";
import { providerFetch } from "./provider-fetch.ts";
import { fetchWithSafeLimit } from "../webapp-icons/fetcher.ts";
import { AiServiceError } from "./errors.ts";
import type { AttemptUsage } from "./task-executor.ts";

export const imageSizes = {
    openai: ["1024x1024", "1536x1024", "1024x1536"],
    gemini: ["1:1", "4:3", "3:4", "16:9", "9:16"],
};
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
        size,
        reference,
        signal,
        fetchFn,
    } = input;
    const headers = new Headers({ Authorization: "Bearer " + apiKey });
    let target: string, body: BodyInit;
    if (protocol === "gemini") {
        target = geminiGenerateContentUrl(baseUrl, model);
        if (new URL(target).hostname === "generativelanguage.googleapis.com") {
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
                imageConfig: { aspectRatio: size },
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
            form.set("size", size);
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
function tokens(x: unknown) {
    return typeof x === "number" && Number.isSafeInteger(x) && x >= 0
        ? x
        : undefined;
}
/** A receipt is not an image. Keep dispatches open until the outcome is known. */
export async function receiveOriginal(
    response: Response,
    fetchFn: typeof fetch,
    usage: AttemptUsage,
    accepted: (id: string) => Promise<void>,
) {
    const header = response.headers.get("x-request-id")?.trim().slice(0, 200);
    if (!response.ok) {
        if (header) await accepted(header);
        await response.body?.cancel();
        if (response.status < 400 || response.status === 408 || response.status >= 500)
            throw new AiServiceError("上游执行状态未知，请核对费用", 502);
        usage.images = 0;
        return;
    }
    let json: Record<string, unknown>;
    try {
        json = record(
            JSON.parse(new TextDecoder().decode(await readResponseBytes(response))),
        );
    } catch (error) {
        if (header) await accepted(header);
        throw error;
    }
    const counters = record(json.usage ?? json.usageMetadata);
    usage.inputTokens = tokens(
        counters.input_tokens ?? counters.promptTokenCount,
    );
    usage.outputTokens = tokens(
        counters.output_tokens ?? counters.candidatesTokenCount,
    );
    const output = imageOutput(json);
    const receipt = inspectReceipt(json, output.owners);
    const pending = response.status === 202 || receipt.active;
    const upstreamId = receipt.taskId || (pending && receipt.id) || header;
    if (upstreamId) await accepted(upstreamId);
    // Explicit work in progress wins even when the wrapper reports a failure.
    if (!pending && !receipt.separateTask && receipt.failed) {
        usage.images = 0;
        return;
    }
    if (!pending && !receipt.separateTask) {
        try {
            usage.images = output.count;
            return await decodeOriginal(output, fetchFn);
        } catch {
            // A job identifier without a verified result is not a terminal failure.
            if (!receipt.taskId) return;
        }
    }
    throw new AiServiceError("上游已受理，请核对结果和费用", 502);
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

// One dispatch requests one image. Only a decoded result can resolve a job
// on its own envelope path, never an unrelated sibling's receipt.
function imageOutput(json: Record<string, unknown>) {
    const data = Array.isArray(json.data) ? json.data : [];
    const first = record(data[0]);
    if (typeof first.b64_json === "string" || typeof first.url === "string")
        return { count: data.length, owners: [json, first], encoded: first.b64_json, url: first.url };
    let count = 0;
    let encoded: string | undefined;
    let owners = [json];
    for (const candidate of envelopes(json.candidates)) {
        const content = record(candidate.content);
        for (const part of envelopes(content.parts)) {
            if (part.thought === true) continue;
            const inline = record(part.inlineData ?? part.inline_data);
            if (typeof inline.data !== "string") continue;
            if (count === 0) {
                owners = [json, candidate, content, part, inline];
                encoded = inline.data;
            }
            count++;
        }
    }
    return { count: count || data.length, owners, encoded, url: undefined };
}

// Only follow the supported OpenAI and Gemini envelope shapes. A failure may
// cover its descendants (or a single job's whole result), never a sibling job.
function inspectReceipt(json: Record<string, unknown>, owners: Record<string, unknown>[]) {
    type Kind = "root" | "candidate" | "content" | "part" | "leaf";
    let active = false, failedImage = false;
    let activeTask = "", otherTask = "", imageTask = "", failedTask = "";
    let activeId = "", fallback = "";

    function visit(
        item: Record<string, unknown>, kind: Kind, parentTask = "", parentFailed = false,
    ): boolean {
        const task = receiptId(item.task_id) || receiptId(item.taskId) ||
            receiptId(item.job_id) || receiptId(item.jobId);
        const sameJob = !task || !parentTask || task === parentTask;
        const id = receiptId(item.id);
        fallback ||= id;
        const states = [item.status, item.state];
        if (item.accepted === true || item.queued === true || states.some((value) =>
            typeof value === "string" &&
            /^(queued|pending|accepted|submitted|running|processing|in[_ -]?progress|waiting)$/i.test(value.trim()),
        )) {
            active = true;
            activeTask ||= task || parentTask;
            activeId ||= id;
        }
        const failed = (parentFailed && sameJob) || states.some((value) =>
            typeof value === "string" && /^(failed|rejected|cancelled|canceled|error)$/i.test(value.trim()));
        let hasChildren = false, allFailed = true;
        function descend(value: unknown, childKind: Kind) {
            for (const child of envelopes(value)) {
                hasChildren = true;
                if (!visit(child, childKind, task || parentTask, failed)) allFailed = false;
            }
        }
        if (kind === "root") {
            if (Array.isArray(item)) descend(item, "leaf");
            descend(item.data, "leaf");
            descend(item.candidates, "candidate");
        } else if (kind === "candidate") descend(item.content, "content");
        else if (kind === "content") descend(item.parts, "part");
        else if (kind === "part") descend(item.inlineData ?? item.inline_data, "leaf");

        const rejected = failed || (hasChildren && allFailed);
        const selected = owners.includes(item);
        if (rejected && selected) failedImage = true;
        if (task && task !== parentTask) {
            if (rejected) failedTask ||= task;
            else if (selected) imageTask ||= task;
            else otherTask ||= task;
        }
        return sameJob && rejected;
    }
    visit(json, "root");
    return {
        active, failed: failedImage, separateTask: !!otherTask,
        taskId: activeTask || otherTask || imageTask || failedTask,
        id: activeId || fallback,
    };
}
async function decodeOriginal(
    output: ReturnType<typeof imageOutput>,
    fetchFn: typeof fetch,
) {
    const { encoded, url } = output;
    if (typeof encoded === "string")
        return validateOriginal(Uint8Array.fromBase64(encoded));
    if (typeof url === "string") {
        const { bytes } = await fetchWithSafeLimit(url, {
            fetchFn,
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
