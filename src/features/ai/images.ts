import sharp from "sharp";
import {
    buildIconPrompt,
    DEFAULT_ICON_STYLE_ID,
    resolveIconStyle,
} from "@shared/icon-prompts.ts";
import { normalizeBaseUrl, OpenAIClientError } from "./client.ts";

import type { LogoStyle } from "./types.ts";

export interface LogoCandidate {
    dataUrl: string;
    style: LogoStyle;
}

export interface GenerateLogoResult {
    images: LogoCandidate[];
    promptUsed: string;
    usedReference: boolean;
}

const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;


export function buildLogoPrompt(input: {
    siteName: string;
    siteDomain?: string;
    description?: string;
    style?: LogoStyle;
    stylePrompt?: string;
    hasReference?: boolean;
    template?: string;
    candidateIndex?: number;
    candidateCount?: number;
}): string {
    const resolvedStylePrompt = input.stylePrompt ??
        resolveIconStyle(input.style ?? DEFAULT_ICON_STYLE_ID)?.prompt ??
        resolveIconStyle(DEFAULT_ICON_STYLE_ID)!.prompt;
    return buildIconPrompt({
        siteName: input.siteName,
        siteDomain: input.siteDomain,
        description: input.description,
        stylePrompt: resolvedStylePrompt,
        hasReference: Boolean(input.hasReference),
        template: input.template,
        candidateIndex: input.candidateIndex,
        candidateCount: input.candidateCount,
    });
}

export async function prepareReferenceImageForAi(
    bytes: Uint8Array,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: "image/png" }> {
    const pngBytes = await sharp(bytes, {
        limitInputPixels: 4096 * 4096,
        density: 192,
    })
        .resize(512, 512, {
            fit: "contain",
            background: { r: 255, g: 255, b: 255, alpha: 0 },
        })
        .png()
        .toBuffer();
    return {
        bytes: new Uint8Array(pngBytes),
        mimeType: "image/png",
    };
}

export function geminiGenerateContentUrl(baseUrl: string, modelId: string): string {
    const url = new URL(normalizeBaseUrl(baseUrl));
    const basePath = url.pathname.replace(/\/+$/, "").replace(
        /\/v1(?:beta)?(?:\/openai)?$/i,
        "",
    );
    url.pathname = `${basePath}/v1beta/models/${
        encodeURIComponent(modelId.trim().replace(/^models\//i, ""))
    }:generateContent`;
    return url.toString();
}

export async function readResponseBytes(response: Response, signal?: AbortSignal): Promise<Uint8Array> {
    if (!response.body) {
        signal?.throwIfAborted();
        return new Uint8Array();
    }

    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener("abort", cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
        signal?.throwIfAborted();
        while (true) {
            const { done, value } = await reader.read();
            signal?.throwIfAborted();
            if (done) break;
            length += value.byteLength;
            if (length > MAX_RESPONSE_BYTES) {
                throw new OpenAIClientError("图像生成响应超过大小限制");
            }
            chunks.push(value);
        }
    } catch (error) {
        cancel();
        throw error;
    } finally {
        signal?.removeEventListener("abort", cancel);
        reader.releaseLock();
    }

    const payload = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        payload.set(chunk, offset);
        offset += chunk.length;
    }
    return payload;
}

const CANDIDATE_PREVIEW_SIZE = 256;

async function compressCandidateImage(
    bytes: Uint8Array,
): Promise<Uint8Array> {
    try {
        const webp = await sharp(bytes, {
            limitInputPixels: 4096 * 4096,
            density: 192,
        })
            .resize(CANDIDATE_PREVIEW_SIZE, CANDIDATE_PREVIEW_SIZE, {
                fit: "cover",
                withoutEnlargement: true,
            })
            .webp({ quality: 88, effort: 4 })
            .toBuffer();
        return new Uint8Array(webp);
    } catch {
        throw new OpenAIClientError("图像候选格式无效");
    }
}

/** The shared image protocol has already validated the original. */
export async function logoPreview(bytes: Uint8Array, style: LogoStyle): Promise<LogoCandidate> {
    const compressed = await compressCandidateImage(bytes);
    return {
        dataUrl: `data:image/webp;base64,${compressed.toBase64()}`,
        style,
    };
}

