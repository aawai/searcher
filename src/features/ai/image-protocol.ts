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
function list(x: unknown) {
    return Array.isArray(x) ? x.map(record) : [];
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
    const nested = record(json.data);
    const task = json.task_id ?? json.taskId ?? json.job_id ?? json.jobId ??
        nested.task_id ?? nested.taskId ?? nested.job_id ?? nested.jobId;
    const isPending = (value: unknown) => typeof value === "string" &&
        /^(queued|pending|accepted|submitted|running|processing|in[_ -]?progress|waiting)$/i.test(value.trim());
    const nestedPending = nested.accepted === true || nested.queued === true ||
        isPending(nested.status) || isPending(nested.state);
    const id = task ?? (nestedPending ? nested.id : undefined) ?? json.id ?? nested.id;
    const receipt = typeof id === "string" || typeof id === "number"
        ? String(id).trim().slice(0, 200)
        : "";
    const pending = response.status === 202 || json.accepted === true || json.queued === true ||
        nestedPending || isPending(json.status) || isPending(json.state) ||
        (task != null && ![json.status, json.state, nested.status, nested.state].some(
            (value) => typeof value === "string" && /^(failed|rejected|cancelled|canceled|error)$/i.test(value.trim()),
        ));
    const upstreamId = pending && receipt ? receipt : header;
    if (upstreamId) await accepted(upstreamId);
    try {
        return await decodeOriginal(json, fetchFn, usage);
    } catch {
        if (pending)
            throw new AiServiceError("上游已受理，请核对结果和费用", 502);
    }
}
async function decodeOriginal(
    json: Record<string, unknown>,
    fetchFn: typeof fetch,
    usage: AttemptUsage,
) {
    const counters = record(json.usage ?? json.usageMetadata);
    usage.inputTokens = tokens(
        counters.input_tokens ?? counters.promptTokenCount,
    );
    usage.outputTokens = tokens(
        counters.output_tokens ?? counters.candidatesTokenCount,
    );
    const candidates = list(json.candidates)
        .flatMap((c) => list(record(c.content).parts))
        .filter((p) => p.thought !== true)
        .map((p) => record(p.inlineData ?? p.inline_data))
        .filter((p) => typeof p.data === "string");
    const data = list(json.data);
    usage.images = data.length || candidates.length;
    const encoded = data[0]?.b64_json ?? candidates[0]?.data;
    if (typeof encoded === "string")
        return validateOriginal(Uint8Array.fromBase64(encoded));
    if (typeof data[0]?.url === "string") {
        const { bytes } = await fetchWithSafeLimit(data[0].url, {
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
