import {
    isPrivateOrRestrictedIp,
    validateUrlForSafeFetch,
} from "../webapp-icons/ssrf.ts";

export const WEBPAGE_FETCH_TIMEOUT_MS = 10_000;
export const WEBPAGE_FETCH_MAX_BYTES = 1024 * 1024; // 1 MiB
export const WEBPAGE_FETCH_MAX_CHARS = 6_000;
export const WEBPAGE_FETCH_MAX_REDIRECTS = 3;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const EXTRA_BLOCKED_HOSTNAMES = [
    /^metadata\.google\.internal$/i,
    /^metadata\.goog$/i,
    /^metadata$/i,
    /^instance-data$/i,
];

export type SuspendPageTimer = (wait: () => Promise<void>) => Promise<void>;

export interface FetchWebpageOptions {
    /** Match exact origins before DNS on every hop. */
    allowedOrigins?: ReadonlySet<string>;
    timeoutMs?: number;
    maxBytes?: number;
    maxChars?: number;
    maxRedirects?: number;
    allowDnsLookup?: boolean;
    fetchFn?: (input: Parameters<typeof fetch>[0], init: RequestInit, suspendTimer: SuspendPageTimer) => Promise<Response>;
    signal?: AbortSignal;
}

export interface FetchedWebpage {
    url: string;
    title: string;
    content: string;
    charCount: number;
    truncated: boolean;
    contentType: string;
}

function parseHexIpv4MappedIpv6(bareHost: string): string | null {
    const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bareHost);
    if (!match) return null;
    const hi = Number.parseInt(match[1], 16);
    const lo = Number.parseInt(match[2], 16);
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export async function validateWebpageUrl(
    rawUrl: string,
    options?: { allowDnsLookup?: boolean },
): Promise<URL> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new Error("无效的 URL 格式");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("仅支持 HTTP / HTTPS 协议");
    }

    if (parsed.username || parsed.password) {
        throw new Error("URL 禁止携带用户名密码");
    }

    const hostname = parsed.hostname.toLowerCase();
    const bareHost = hostname.replace(/^\[|\]$/g, "");

    if (EXTRA_BLOCKED_HOSTNAMES.some((pat) => pat.test(bareHost))) {
        throw new Error("禁止访问本地或元数据地址");
    }

    const mappedV4 = parseHexIpv4MappedIpv6(bareHost);
    if (
        isPrivateOrRestrictedIp(bareHost) ||
        (mappedV4 && isPrivateOrRestrictedIp(mappedV4))
    ) {
        throw new Error("禁止访问私有或保留 IP 范围");
    }

    const isIpLiteral = hostname.startsWith("[") ||
        /^\d{1,3}(\.\d{1,3}){3}$/.test(bareHost);

    return await validateUrlForSafeFetch(parsed.toString(), {
        allowDnsLookup: isIpLiteral ? false : options?.allowDnsLookup,
    });
}

const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    copy: "©",
};

function decodeHtmlEntities(input: string): string {
    return input.replace(
        /&(#x[\da-f]+|#\d+|[a-z]+);/gi,
        (full, entity: string) => {
            if (entity.startsWith("#")) {
                const codePoint = entity[1]?.toLowerCase() === "x"
                    ? Number.parseInt(entity.slice(2), 16)
                    : Number.parseInt(entity.slice(1), 10);
                if (
                    Number.isFinite(codePoint) &&
                    codePoint > 0 &&
                    codePoint <= 0x10ffff &&
                    !(codePoint >= 0xd800 && codePoint <= 0xdfff)
                ) {
                    return String.fromCodePoint(codePoint);
                }
                return "";
            }
            return HTML_NAMED_ENTITIES[entity.toLowerCase()] ?? full;
        },
    );
}

function normalizeReadableText(raw: string): string {
    const lines = raw
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim());

    const compact: string[] = [];
    let blankCount = 0;
    for (const line of lines) {
        if (line.length === 0) {
            blankCount++;
            if (blankCount <= 1 && compact.length > 0) {
                compact.push("");
            }
            continue;
        }
        blankCount = 0;
        compact.push(line);
    }

    return compact.join("\n").trim();
}

export function extractReadableTextFromHtml(
    html: string,
): { title: string | null; text: string } {
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const rawTitle = titleMatch
        ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim()
        : "";
    const title = rawTitle ? rawTitle.slice(0, 200) : null;

    // Strip non-content elements and HTML comments before removing tags.
    let cleaned = html
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(
            /<(script|style|noscript|svg|template|iframe|object|embed|canvas|head)\b[^>]*>[\s\S]*?<\/\1>/gi,
            "\n",
        );

    // Preserve paragraph / heading / list line breaks.
    cleaned = cleaned
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<hr\s*\/?>/gi, "\n")
        .replace(
            /<\/(p|div|section|article|main|aside|header|footer|nav|h[1-6]|li|ul|ol|tr|td|th|blockquote|pre|figcaption|dl|dt|dd)>/gi,
            "\n",
        )
        .replace(/<[^>]+>/g, " ");

    const decoded = decodeHtmlEntities(cleaned);
    const text = normalizeReadableText(decoded);

    return { title, text };
}

function parseMimeType(contentType: string): string {
    return contentType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function isSupportedTextContentType(contentType: string): boolean {
    const mime = parseMimeType(contentType);
    return !mime ||
        mime.startsWith("text/") ||
        mime === "application/xhtml+xml" ||
        mime === "application/xml" ||
        mime === "application/json" ||
        mime.endsWith("+xml") ||
        mime.endsWith("+json");
}

function isHtmlContentType(contentType: string): boolean {
    const mime = parseMimeType(contentType);
    return mime === "" || mime === "text/html" ||
        mime === "application/xhtml+xml";
}

function combineSignals(
    timeoutMs: number,
    externalSignal?: AbortSignal,
) {
    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => {
        controller.abort(externalSignal?.reason);
    };

    if (externalSignal) {
        if (externalSignal.aborted) {
            controller.abort(externalSignal.reason);
        } else {
            externalSignal.addEventListener("abort", onExternalAbort, {
                once: true,
            });
        }
    }

    let remaining = timeoutMs;
    let started = performance.now();
    const expire = () => {
        timedOut = true;
        controller.abort(new Error("网页读取超时"));
    };
    let timer = setTimeout(expire, remaining);

    return {
        signal: controller.signal,
        isTimedOut: () => timedOut,
        async suspendTimer(wait: () => Promise<void>) {
            controller.signal.throwIfAborted();
            clearTimeout(timer);
            remaining -= performance.now() - started;
            if (remaining <= 0) {
                expire();
                controller.signal.throwIfAborted();
            }
            try {
                await wait();
            } finally {
                if (!controller.signal.aborted) {
                    started = performance.now();
                    timer = setTimeout(expire, remaining);
                }
            }
        },
        cleanup: () => {
            clearTimeout(timer);
            externalSignal?.removeEventListener("abort", onExternalAbort);
        },
    };
}

export async function fetchWebpage(
    rawUrl: string,
    options: FetchWebpageOptions = {},
): Promise<FetchedWebpage> {
    const {
        timeoutMs = WEBPAGE_FETCH_TIMEOUT_MS,
        maxBytes = WEBPAGE_FETCH_MAX_BYTES,
        maxChars = WEBPAGE_FETCH_MAX_CHARS,
        maxRedirects = WEBPAGE_FETCH_MAX_REDIRECTS,
        allowDnsLookup = true,
        fetchFn = fetch,
        signal: externalSignal,
    } = options;

    const { signal, cleanup, isTimedOut, suspendTimer } = combineSignals(
        timeoutMs,
        externalSignal,
    );

    let currentUrl = rawUrl.trim();
    try {
        for (let redirects = 0;; redirects++) {
            if (options.allowedOrigins && !options.allowedOrigins.has(new URL(currentUrl).origin)) {
                throw new Error('网页地址超出允许站点');
            }
            const validated = await validateWebpageUrl(currentUrl, {
                allowDnsLookup,
            });
            currentUrl = validated.toString();

            const response = await fetchFn(currentUrl, {
                method: "GET",
                signal,
                redirect: "manual",
                headers: {
                    "Accept":
                        "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5",
                    "User-Agent": "Searcher-AI/1.0",
                },
            }, suspendTimer);

            if (REDIRECT_STATUSES.has(response.status)) {
                await response.body?.cancel();
                if (redirects >= maxRedirects) {
                    throw new Error("网页重定向次数超过限制");
                }
                const location = response.headers.get("location");
                if (!location) {
                    throw new Error("网页重定向缺少目标地址");
                }
                try {
                    currentUrl = new URL(location, currentUrl).toString();
                } catch {
                    throw new Error("网页重定向目标地址无效");
                }
                continue;
            }

            if (!response.ok) {
                await response.body?.cancel();
                throw new Error(`网页读取失败（状态码 ${response.status}）`);
            }

            const contentType = response.headers.get("content-type") ?? "";
            if (!isSupportedTextContentType(contentType)) {
                await response.body?.cancel();
                throw new Error(`不支持读取该内容类型：${contentType}`);
            }

            const contentLength = Number(
                response.headers.get("content-length") || 0,
            );
            if (Number.isFinite(contentLength) && contentLength > maxBytes) {
                await response.body?.cancel();
                throw new Error("网页响应体超过 1 MiB 大小限制");
            }

            if (!response.body) {
                throw new Error("网页响应缺少正文内容");
            }

            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let totalBytes = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    totalBytes += value.byteLength;
                    if (totalBytes > maxBytes) {
                        throw new Error("网页响应体超过 1 MiB 大小限制");
                    }
                    chunks.push(value);
                }
            } catch (error) {
                await reader.cancel().catch(() => {});
                throw error;
            } finally {
                reader.releaseLock();
            }

            const bytes = new Uint8Array(totalBytes);
            let offset = 0;
            for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.length;
            }

            const rawText = new TextDecoder("utf-8", { fatal: false }).decode(
                bytes,
            );

            const parsed = isHtmlContentType(contentType)
                ? extractReadableTextFromHtml(rawText)
                : { title: null, text: normalizeReadableText(rawText) };
            const title = parsed.title ?? new URL(currentUrl).hostname;
            const extractedText = parsed.text;

            const charCount = extractedText.length;
            const cappedMaxChars = Math.max(1, Math.floor(maxChars));
            const content = extractedText.slice(0, cappedMaxChars);
            const truncated = charCount > content.length;

            return {
                url: currentUrl,
                title,
                content,
                charCount,
                truncated,
                contentType: contentType || "text/html",
            };
        }
    } catch (error) {
        if (isTimedOut()) {
            throw new Error("网页读取超时（超过 10 秒）");
        }
        throw error;
    } finally {
        cleanup();
    }
}
