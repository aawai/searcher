import type { DatabaseStore } from "../../db/database.ts";
import type { DocumentSummaryDto } from "../../shared/documents.ts";
import { BookmarksService } from "../bookmarks/service.ts";
import { DocumentsService } from "../documents/service.ts";
import type {
    AiCapabilitiesDto,
    SourceCitation,
    ToolsConfig,
} from "./types.ts";
import {
    ALLOWED_IMAGE_MIME_TYPES,
    ALLOWED_TEXT_MIME_TYPES,
    MAX_ATTACHMENTS,
    MAX_IMAGE_SIZE,
    MAX_TEXT_SIZE,
} from "./attachments.ts";
import { fetchWebpage } from "./webpage-fetch.ts";

export const MAX_LOOKUP_DOCUMENTS = 5;
export const DOC_LOOKUP_PER_ITEM_MAX_CHARS = 1_500;
export const DOC_LOOKUP_TOTAL_MAX_CHARS = 8_000;
export const READ_DOCUMENT_DEFAULT_MAX_CHARS = 4_000;
export const READ_DOCUMENT_MAX_CHARS = 12_000;
const MAX_FALLBACK_SEARCH_TERMS = 12;

export type CanonicalToolName = "documents" | "apps" | "webSearch";

export interface ToolDefinition {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: {
            type: "object";
            properties: Record<string, unknown>;
            required?: string[];
        };
    };
}

export function resolveCanonicalToolName(
    callName: string,
): CanonicalToolName | null {
    if (
        callName === "lookup_documents" ||
        callName === "read_document" ||
        callName === "documents"
    ) {
        return "documents";
    }
    if (callName === "lookup_apps" || callName === "apps") {
        return "apps";
    }
    if (
        callName === "web_search" ||
        callName === "fetch_webpage" ||
        callName === "webSearch"
    ) {
        return "webSearch";
    }
    return null;
}

export function isValidHttpUrl(rawUrl: string | undefined): rawUrl is string {
    if (!rawUrl || !rawUrl.trim()) return false;
    try {
        const parsed = new URL(rawUrl.trim());
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
}

export function isWebSearchEnabled(): boolean {
    return isValidHttpUrl(Deno.env.get("SEARXNG_URL"));
}

export function getAiCapabilities(): AiCapabilitiesDto {
    return {
        tools: {
            documents: true,
            apps: true,
            webSearch: isWebSearchEnabled(),
        },
        attachments: {
            maxFiles: MAX_ATTACHMENTS,
            maxImageSize: MAX_IMAGE_SIZE,
            maxTextSize: MAX_TEXT_SIZE,
            allowedImageMimeTypes: ALLOWED_IMAGE_MIME_TYPES,
            allowedTextMimeTypes: ALLOWED_TEXT_MIME_TYPES,
        },
    };
}

export function buildToolDefinitions(
    tools?: ToolsConfig,
    supportsTools = true,
): ToolDefinition[] {
    if (!supportsTools || !tools) return [];

    const defs: ToolDefinition[] = [];

    if (tools.documents) {
        defs.push({
            type: "function",
            function: {
                name: "lookup_documents",
                description:
                    "Search all the user's notes, including short home-fixed papers and long-form documents. Returns compact previews (id, title, snippet, preview, charCount, truncated, updatedAt). If a note is truncated or you need more detail, call read_document with its id. Read-only; searches only the current user's undeleted notes.",
                parameters: {
                    type: "object",
                    properties: {
                        query: {
                            type: "string",
                            description:
                                "Search keywords for any of the user's notes",
                        },
                    },
                    required: ["query"],
                },
            },
        });
        defs.push({
            type: "function",
            function: {
                name: "read_document",
                description:
                    "Read a single user note by documentId in character-range pages. Use this after lookup_documents when a note preview is truncated or you need the full text. Read-only; accesses only the current user's undeleted notes.",
                parameters: {
                    type: "object",
                    properties: {
                        documentId: {
                            type: "string",
                            description: "The ID of the note to read",
                        },
                        offset: {
                            type: "integer",
                            description:
                                "Zero-based character offset to start reading from (default 0)",
                        },
                        maxChars: {
                            type: "integer",
                            description:
                                "Maximum number of characters to return (default 4000, max 12000)",
                        },
                    },
                    required: ["documentId"],
                },
            },
        });
    }

    if (tools.apps) {
        defs.push({
            type: "function",
            function: {
                name: "lookup_apps",
                description:
                    "Search or list user's saved web applications and shortcuts (read-only)",
                parameters: {
                    type: "object",
                    properties: {
                        query: {
                            type: "string",
                            description:
                                "Optional search query to filter apps by name or URL",
                        },
                    },
                },
            },
        });
    }

    if (tools.webSearch && isWebSearchEnabled()) {
        defs.push({
            type: "function",
            function: {
                name: "web_search",
                description:
                    "Search the web using SearXNG for current or external information (read-only)",
                parameters: {
                    type: "object",
                    properties: {
                        query: {
                            type: "string",
                            description: "The web search query string",
                        },
                    },
                    required: ["query"],
                },
            },
        });
        defs.push({
            type: "function",
            function: {
                name: "fetch_webpage",
                description:
                    "Fetch and extract readable plain text from a public HTTP/HTTPS webpage URL (read-only, truncated to 6000 characters). Use after web_search when snippets are insufficient.",
                parameters: {
                    type: "object",
                    properties: {
                        url: {
                            type: "string",
                            description:
                                "The public HTTP or HTTPS webpage URL to read",
                        },
                    },
                    required: ["url"],
                },
            },
        });
    }

    return defs;
}

const ENGLISH_STOP_WORDS = new Set([
    "a",
    "an",
    "the",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "what",
    "how",
    "where",
    "when",
    "who",
    "why",
    "which",
    "my",
    "your",
    "our",
    "in",
    "on",
    "at",
    "of",
    "to",
    "for",
    "from",
    "by",
    "and",
    "or",
    "with",
    "about",
    "find",
    "search",
    "show",
    "me",
    "please",
    "note",
    "notes",
    "doc",
    "docs",
    "document",
    "documents",
    "can",
    "you",
    "do",
    "does",
    "did",
    "this",
    "that",
]);

const CJK_STOP_PHRASE_PATTERN =
    /请问|帮我|告诉我|有没有|在哪里|在哪|哪里|怎么|如何|什么|哪些|关于|我的|一下|笔记|文档|里面|内容|查询|查找|搜索|找到|[的了吗呢啊吧嘛呀哦]/g;

const CJK_EDGE_STOP_CHARS = new Set([
    "我",
    "你",
    "他",
    "它",
    "这",
    "那",
    "在",
    "是",
    "有",
    "和",
    "与",
    "或",
    "请",
    "问",
    "查",
    "找",
    "看",
    "写",
    "做",
    "用",
    "给",
    "把",
    "被",
    "让",
    "从",
    "到",
    "很",
    "都",
    "也",
    "还",
    "就",
    "要",
    "会",
    "能",
    "里",
    "中",
    "上",
    "下",
]);

function trimCjkEdgeStopChars(chunk: string): string {
    const chars = [...chunk];
    let start = 0;
    let end = chars.length;
    while (start < end && CJK_EDGE_STOP_CHARS.has(chars[start])) {
        start++;
    }
    while (end > start && CJK_EDGE_STOP_CHARS.has(chars[end - 1])) {
        end--;
    }
    return chars.slice(start, end).join("");
}

export function extractFallbackSearchTerms(query: string): string[] {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) return [];

    const candidates: string[] = [];
    const seen = new Set<string>([normalizedQuery.toLowerCase()]);

    const pushTerm = (term: string) => {
        const clean = term.trim();
        if (!clean) return;
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push(clean);
    };

    const segments = normalizedQuery
        .split(/[\s,，。！？!?、；;：:（）()【】\[\]"'“”‘’《》<>·/\\|+—\-]+/)
        .filter((s) => s.length > 0);

    const longCjkChunks: string[] = [];

    for (const segment of segments) {
        const latinMatches = segment.match(/[a-z0-9][a-z0-9._-]*/gi) ?? [];
        for (const word of latinMatches) {
            if (word.length < 2) continue;
            if (ENGLISH_STOP_WORDS.has(word.toLowerCase())) continue;
            pushTerm(word);
        }

        const cjkRuns = segment.match(/[\u4e00-\u9fff]+/g) ?? [];
        for (const run of cjkRuns) {
            const subChunks = run
                .split(CJK_STOP_PHRASE_PATTERN)
                .map(trimCjkEdgeStopChars)
                .filter((chunk) => [...chunk].length >= 2);

            for (const chunk of subChunks) {
                const len = [...chunk].length;
                if (len <= 6) {
                    pushTerm(chunk);
                }
                if (len >= 4) {
                    longCjkChunks.push(chunk);
                }
            }
        }
    }

    // Add 2-char and 3-char subterms for longer Chinese phrases to improve recall.
    for (const chunk of longCjkChunks) {
        const chars = [...chunk];
        for (let i = 0; i <= chars.length - 2; i++) {
            pushTerm(chars.slice(i, i + 2).join(""));
        }
        for (let i = 0; i <= chars.length - 3; i++) {
            pushTerm(chars.slice(i, i + 3).join(""));
        }
    }

    return candidates.slice(0, MAX_FALLBACK_SEARCH_TERMS);
}

export interface LookupDocumentItem {
    id: string;
    title: string;
    snippet: string;
    preview: string;
    charCount: number;
    truncated: boolean;
    updatedAt: number;
}

export interface ReadDocumentResult {
    id: string;
    title: string;
    content: string;
    offset: number;
    nextOffset: number;
    totalChars: number;
    hasMore: boolean;
}

export interface ToolExecutionContext {
    userId: string;
    store: DatabaseStore;
    allowedTools?: ToolsConfig;
    searxngUrl?: string;
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
    allowDnsLookup?: boolean;
}

export interface ToolExecutionResult {
    toolName: CanonicalToolName;
    result: unknown;
    sources?: SourceCitation[];
    error?: string;
}

async function searchDocumentsWithFallback(
    documentsService: DocumentsService,
    userId: string,
    query: string,
): Promise<DocumentSummaryDto[]> {
    const exactPage = await documentsService.search(userId, query, {
        limit: MAX_LOOKUP_DOCUMENTS,
    });
    if (exactPage.items.length > 0) {
        return exactPage.items;
    }

    const fallbackTerms = extractFallbackSearchTerms(query);
    if (fallbackTerms.length === 0) {
        return [];
    }

    const scored = new Map<
        string,
        {
            item: DocumentSummaryDto;
            hitCount: number;
            titleHitCount: number;
        }
    >();

    for (const term of fallbackTerms) {
        const subPage = await documentsService.search(userId, term, {
            limit: MAX_LOOKUP_DOCUMENTS,
        });
        const lowerTerm = term.toLowerCase();
        for (const item of subPage.items) {
            const titleMatched = item.displayTitle
                .toLowerCase()
                .includes(lowerTerm);
            const existing = scored.get(item.id);
            if (existing) {
                existing.hitCount += 1;
                if (titleMatched) existing.titleHitCount += 1;
            } else {
                scored.set(item.id, {
                    item,
                    hitCount: 1,
                    titleHitCount: titleMatched ? 1 : 0,
                });
            }
        }
    }

    return [...scored.values()]
        .sort((a, b) => {
            if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
            if (b.titleHitCount !== a.titleHitCount) {
                return b.titleHitCount - a.titleHitCount;
            }
            if (b.item.updatedAt !== a.item.updatedAt) {
                return b.item.updatedAt - a.item.updatedAt;
            }
            return b.item.id.localeCompare(a.item.id);
        })
        .slice(0, MAX_LOOKUP_DOCUMENTS)
        .map((entry) => entry.item);
}

export async function executeToolCall(
    callName: string,
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
): Promise<ToolExecutionResult> {
    const canonicalName = resolveCanonicalToolName(callName);
    if (!canonicalName) {
        return {
            toolName: "documents",
            result: null,
            error: `不支持的工具调用：${callName}`,
        };
    }

    const toolLabels: Record<CanonicalToolName, string> = {
        documents: "搜索笔记",
        apps: "搜索应用",
        webSearch: "联网搜索",
    };

    if (canonicalName === "documents") {
        if (!ctx.allowedTools?.documents) {
            return {
                toolName: canonicalName,
                result: null,
                error: `“${toolLabels[canonicalName]}”工具未在当前对话中启用`,
            };
        }
    } else if (ctx.allowedTools) {
        const isOptedIn = canonicalName === "apps"
            ? Boolean(ctx.allowedTools.apps)
            : Boolean(ctx.allowedTools.webSearch);
        if (!isOptedIn) {
            return {
                toolName: canonicalName,
                result: null,
                error: `“${toolLabels[canonicalName]}”工具未在当前对话中启用`,
            };
        }
    }

    try {
        if (callName === "read_document") {
            const documentsService = new DocumentsService(ctx.store);
            const documentId = typeof args.documentId === "string"
                ? args.documentId.trim()
                : "";
            if (!documentId) {
                return {
                    toolName: "documents",
                    result: null,
                    error: "缺少有效的笔记 ID",
                };
            }

            const rawOffset = typeof args.offset === "number" &&
                    Number.isFinite(args.offset)
                ? Math.floor(args.offset)
                : 0;
            const rawMaxChars = typeof args.maxChars === "number" &&
                    Number.isFinite(args.maxChars)
                ? Math.floor(args.maxChars)
                : READ_DOCUMENT_DEFAULT_MAX_CHARS;

            const document = await documentsService.get(ctx.userId, documentId);
            const totalChars = document.body.length;
            const safeOffset = Math.min(Math.max(0, rawOffset), totalChars);
            const safeMaxChars = Math.min(
                READ_DOCUMENT_MAX_CHARS,
                Math.max(1, rawMaxChars),
            );
            const content = document.body.slice(
                safeOffset,
                safeOffset + safeMaxChars,
            );
            const nextOffset = safeOffset + content.length;
            const hasMore = nextOffset < totalChars;

            const readResult: ReadDocumentResult = {
                id: document.id,
                title: document.displayTitle,
                content,
                offset: safeOffset,
                nextOffset,
                totalChars,
                hasMore,
            };

            return {
                toolName: "documents",
                result: readResult,
                sources: [{
                    type: "document",
                    documentId: document.id,
                    title: document.displayTitle,
                    snippet: content.slice(0, 200),
                }],
            };
        }

        if (canonicalName === "documents") {
            const documentsService = new DocumentsService(ctx.store);
            const query = typeof args.query === "string"
                ? args.query.trim()
                : "";
            if (!query) {
                return {
                    toolName: "documents",
                    result: [],
                    sources: [],
                };
            }

            const matchedItems = await searchDocumentsWithFallback(
                documentsService,
                ctx.userId,
                query,
            );
            const results: LookupDocumentItem[] = [];
            const sources: SourceCitation[] = [];
            let remainingBudget = DOC_LOOKUP_TOTAL_MAX_CHARS;

            for (const item of matchedItems) {
                const document = await documentsService.get(
                    ctx.userId,
                    item.id,
                );
                const title = document.displayTitle;
                const snippet = item.snippet;
                const overhead = title.length + snippet.length;
                const allowedPreview = Math.max(
                    0,
                    Math.min(
                        DOC_LOOKUP_PER_ITEM_MAX_CHARS,
                        remainingBudget - overhead,
                    ),
                );
                const preview = document.body.slice(0, allowedPreview);
                const charCount = document.body.length;
                const truncated = preview.length < charCount;
                remainingBudget = Math.max(
                    0,
                    remainingBudget - (overhead + preview.length),
                );

                results.push({
                    id: document.id,
                    title,
                    snippet,
                    preview,
                    charCount,
                    truncated,
                    updatedAt: document.updatedAt,
                });
                sources.push({
                    type: "document",
                    documentId: document.id,
                    title,
                    snippet,
                });
            }

            return {
                toolName: "documents",
                result: results,
                sources,
            };
        }

        if (canonicalName === "apps") {
            const bookmarksService = new BookmarksService(ctx.store);
            const apps = await bookmarksService.listWebApps(ctx.userId, {
                includeDeleted: false,
            });
            const query = typeof args.query === "string"
                ? args.query.trim().toLowerCase()
                : "";
            const filtered = query
                ? apps.filter((a) =>
                    a.name.toLowerCase().includes(query) ||
                    a.url.toLowerCase().includes(query)
                )
                : apps;
            const summary = filtered.slice(0, 20).map((a) => ({
                id: a.id,
                name: a.name,
                url: a.url,
            }));
            return { toolName: "apps", result: summary };
        }

        if (callName === "fetch_webpage") {
            const searxngBase = ctx.searxngUrl ?? Deno.env.get("SEARXNG_URL");
            if (!isValidHttpUrl(searxngBase)) {
                return {
                    toolName: "webSearch",
                    result: null,
                    error: "当前服务器未配置或未启用联网搜索服务",
                };
            }

            const url = typeof args.url === "string" ? args.url.trim() : "";
            if (!url) {
                return {
                    toolName: "webSearch",
                    result: null,
                    error: "缺少有效的网页 URL",
                };
            }

            const fetched = await fetchWebpage(url, {
                signal: ctx.signal,
                fetchFn: ctx.fetchFn,
                allowDnsLookup: ctx.allowDnsLookup,
            });

            return {
                toolName: "webSearch",
                result: {
                    url: fetched.url,
                    title: fetched.title,
                    content: fetched.content,
                    charCount: fetched.charCount,
                    truncated: fetched.truncated,
                },
                sources: [{
                    type: "web",
                    title: fetched.title,
                    url: fetched.url,
                    snippet: fetched.content.slice(0, 200),
                }],
            };
        }

        if (canonicalName === "webSearch") {
            const searxngBase = ctx.searxngUrl ?? Deno.env.get("SEARXNG_URL");
            if (!isValidHttpUrl(searxngBase)) {
                return {
                    toolName: "webSearch",
                    result: null,
                    error: "当前服务器未配置或未启用联网搜索服务",
                };
            }

            const query = typeof args.query === "string"
                ? args.query.trim()
                : "";
            if (!query) {
                return {
                    toolName: "webSearch",
                    result: [],
                    sources: [],
                };
            }

            const searchUrl = new URL("/search", searxngBase.trim());
            searchUrl.searchParams.set("q", query);
            searchUrl.searchParams.set("format", "json");

            const fetchImpl = ctx.fetchFn ?? fetch;
            const resp = await fetchImpl(searchUrl.toString(), {
                method: "GET",
                headers: {
                    "Accept": "application/json",
                    "User-Agent": "Searcher-AI/1.0",
                },
                signal: ctx.signal,
            });

            if (!resp.ok) {
                return {
                    toolName: "webSearch",
                    result: null,
                    error: `联网搜索请求失败（状态码 ${resp.status}）`,
                };
            }

            const data = await resp.json();
            const rawResults = Array.isArray(data.results) ? data.results : [];
            const results: Array<
                { title: string; url: string; content: string }
            > = rawResults
                .slice(0, 8)
                .map((item: unknown) => {
                    const record = item && typeof item === "object"
                        ? (item as Record<string, unknown>)
                        : {};
                    return {
                        title: typeof record.title === "string"
                            ? record.title
                            : "无标题网页",
                        url: typeof record.url === "string" ? record.url : "",
                        content: typeof record.content === "string"
                            ? record.content
                            : typeof record.snippet === "string"
                            ? record.snippet
                            : "",
                    };
                })
                .filter((r: { title: string; url: string; content: string }) =>
                    r.url.length > 0
                );

            const sources: SourceCitation[] = results.map((
                r: { title: string; url: string; content: string },
            ) => ({
                title: r.title,
                url: r.url,
                snippet: r.content.slice(0, 200),
            }));

            return {
                toolName: "webSearch",
                result: results,
                sources,
            };
        }

        return {
            toolName: canonicalName,
            result: null,
            error: "不支持的工具调用",
        };
    } catch (err: unknown) {
        return {
            toolName: canonicalName,
            result: null,
            error: err instanceof Error ? err.message : String(err),
        };
    }
}
