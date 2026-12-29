import { useState } from "react";
import { useOptionalAppState } from "../../app/state.tsx";
import { draftGeneration, ownerPrefix } from "../../app/session-drafts.ts";
import { mutateLocal } from "../../lib/local.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { captureDocumentWrite, READ_ONLY_MESSAGE, runDocumentWrite } from "../documents/document-readonly.ts";
import { isDocumentDirty } from "../documents/local-drafts.ts";
import { readingFingerprint } from "../documents/document-section.ts";
import type { DocumentPageDto, DocumentSummaryDto } from "@shared/documents.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import type { ArtifactWrite, ArtifactReceipt } from "@shared/ai/artifacts.ts";
import { orderSources } from "../inline-ai/inline-answer.ts";
import type { SourceCitation } from "./types.ts";

export type SaveToNoteMode = ArtifactWrite["target"]["mode"];

const DEFAULT_NOTE_TITLE = "AI 问答文档";
const SUGGESTED_TITLE_MAX_LENGTH = 80;

function normalizeSingleLine(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

function truncateTitle(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function stripMarkdownLine(line: string): string {
    return line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, "")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/(\*\*|__|\*|_)(.*?)\1/g, "$2")
        .replace(/~~(.*?)~~/g, "$1")
        .replace(/#+$/, "")
        .trim();
}

/**
 * Derives a readable default title from an explicit preferred title (e.g. user
 * question) or the first meaningful line of the assistant Markdown response.
 */
export function deriveSuggestedNoteTitle(
    content: string,
    preferredTitle?: string,
): string {
    const preferred = normalizeSingleLine(preferredTitle ?? "");
    if (preferred.length > 0) {
        return truncateTitle(preferred, SUGGESTED_TITLE_MAX_LENGTH);
    }

    let inFence = false;
    for (const rawLine of content.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
            inFence = !inFence;
            continue;
        }
        if (inFence || trimmed.length === 0) continue;
        if (/^[-*_]{3,}$/.test(trimmed)) continue;

        const cleaned = normalizeSingleLine(stripMarkdownLine(trimmed));
        if (cleaned.length > 0) {
            return truncateTitle(cleaned, SUGGESTED_TITLE_MAX_LENGTH);
        }
    }

    return DEFAULT_NOTE_TITLE;
}

function escapeMarkdownLinkLabel(label: string): string {
    return label.replace(/([[\]\\])/g, "\\$1");
}

function formatSourceLine(source: SourceCitation): string | null {
    if (source.type === "document") {
        const title = normalizeSingleLine(source.title) || "无标题文档";
        const range =
            source.start !== undefined && source.end !== undefined
                ? " · 字符 " + (source.start + 1) + "–" + source.end
                : "";
        const version =
            source.version === undefined ? "" : " · v" + source.version;
        return (
            "- 文档：" +
            escapeMarkdownLinkLabel(title) +
            "（" +
            encodeURIComponent(source.documentId) +
            version +
            range +
            "）"
        );
    }
    const url = source.url.trim();
    const title = normalizeSingleLine(source.title);
    if (URL.canParse(url) && /^https?:\/\//i.test(url)) {
        const label = escapeMarkdownLinkLabel(title || url);
        return `- [${label}](${url.replace(/[()\s\\]/g, (c) => "%" + c.charCodeAt(0).toString(16))})`;
    }
    if (title.length > 0) {
        return "- " + escapeMarkdownLinkLabel(title);
    }
    return null;
}

/**
 * Builds the Markdown body for a saved AI answer, automatically appending a
 * deduplicated "参考来源" section when citations are present.
 */
export function buildNoteMarkdown(
    content: string,
    sources: readonly SourceCitation[] = [],
    context?: MessageContext,
): string {
    const body = content.trimEnd();
    const seen = new Set<string>();
    const sourceLines: string[] = [];
    for (const source of orderSources(sources)) {
        const key =
            source.type === "document"
                ? JSON.stringify([
                      source.documentId,
                      source.version,
                      source.start,
                      source.end,
                  ])
                : source.url;
        if (seen.has(key)) continue;
        seen.add(key);
        const line = formatSourceLine(source);
        if (line) sourceLines.push(line);
    }
    for (const ref of context?.references ?? []) {
        if (
            ref.type === "source" &&
            ref.versionId &&
            !context?.citations?.some(
                (a) => a.sourceId === ref.id && a.versionId === ref.versionId,
            )
        ) {
            sourceLines.push(
                "- 资料：" +
                    escapeMarkdownLinkLabel(normalizeSingleLine(ref.title)) +
                    "（" +
                    encodeURIComponent(ref.id) +
                    "/" +
                    encodeURIComponent(ref.versionId) +
                    "）",
            );
        }
        if (ref.type !== "document") continue;
        const key = JSON.stringify([ref.id, ref.version, ref.start, ref.end]);
        if (seen.has(key)) continue;
        seen.add(key);
        const line = formatSourceLine({
            type: "document",
            documentId: ref.id,
            title: ref.title,
            version: ref.version,
            start: ref.start,
            end: ref.end,
        });
        if (line) sourceLines.push(line);
    }
    for (const a of context?.citations ?? []) {
        const label = escapeMarkdownLinkLabel(normalizeSingleLine(a.title));
        const location = escapeMarkdownLinkLabel(
            normalizeSingleLine(a.location),
        );
        sourceLines.push(
            `- [${a.key}] ${label} · v${a.version} · ${location} · 字符 ${a.start + 1}–${a.end}（${[a.sourceId, a.versionId, a.chunkId].map(encodeURIComponent).join("/")}）`,
        );
    }

    if (sourceLines.length === 0) {
        return body;
    }

    const referencesSection = `## 参考来源\n\n${sourceLines.join("\n")}`;
    if (body.length === 0) {
        return referencesSection;
    }
    return `${body}\n\n${referencesSection}`;
}

export function formatSaveToNoteError(
    error: unknown,
    mode: SaveToNoteMode,
): string {
    if (error instanceof ApiError) {
        if (error.code === 409) {
            if (error.message.includes("本次提交")) return error.message + "。请先核对已关联的文档。";
            return mode === "create"
                ? "来源或提交状态已变化，未创建文档。请重新核对。"
                : "文档或来源已被修改。草稿仍在，请加载新版并比较。";
        }
        if (error.code === 404) {
            return "文档不存在或已删除，请重选";
        }
        if (error.message) {
            return error.message;
        }
    }
    if (error instanceof Error && error.message) {
        return error.message;
    }
    if (mode === "create") return "创建失败，请重试";
    return mode === "replace" ? "更新失败，请重试" : "追加失败，请重试";
}

export function fetchRecentNotes(
    query: string,
    signal: AbortSignal,
): Promise<DocumentSummaryDto[]>;
export function fetchRecentNotes(
    query: string,
    signal: AbortSignal,
    cursor: string | null,
    expectedUserId?: string,
): Promise<DocumentPageDto>;
export async function fetchRecentNotes(
    query: string,
    signal: AbortSignal,
    cursor?: string | null,
    expectedUserId?: string,
): Promise<DocumentSummaryDto[] | DocumentPageDto> {
    const paged = cursor !== undefined;
    const path = query.trim()
        ? "/api/documents/search?q=" + encodeURIComponent(query.trim()) + "&limit=30"
        : "/api/documents?scope=recent&limit=30";
    for (;;) {
        const page = await api<DocumentPageDto>(
            cursor ? path + "&cursor=" + encodeURIComponent(cursor) : path,
            { signal, expectedUserId },
        );
        signal.throwIfAborted();
        const items = page.items.filter((item) => !item.isLocked && !item.locked && item.kind === "doc");
        cursor = page.nextCursor;
        if (items.length || !cursor)
            return paged ? { items, nextCursor: cursor } : items;
    }
}
export function useArtifactSession() {
    const state = useOptionalAppState();
    if (!state) return undefined; // Embedded host, without the app's account provider.
    const session = state.authSession;
    return state.authConfirmed && session.userId && session.userId === state.user?.id && session.isCurrent()
        ? session : null;
}

type Session = NonNullable<ReturnType<typeof useArtifactSession>>;
type ArtifactSubmission = Omit<ArtifactWrite, "requestId" | "messageId"> & { selectionDraft?: string };
type Attempt = {
    requestId: string;
    fingerprint: string;
    selectionFingerprint?: string;
    target: { mode: "create" } | Exclude<ArtifactWrite["target"], { mode: "create" }>;
};
function submissionFingerprint(messageId: string, { target, body, source }: ArtifactSubmission) {
    return readingFingerprint(JSON.stringify([
        messageId, target, body, ...(source === "mixed" ? [source] : []),
    ]));
}

// The only durable state is the receipt identity, destination version and digest.
// Never persist a selection replacement: it contains the entire destination.
function journal(session: Session | undefined, messageId: string, kind: string) {
    const key = session?.userId && ownerPrefix(session.userId) + "data:artifact:" +
        encodeURIComponent(messageId) + ":" + kind + ":" + draftGeneration(session.draftEpoch);
    function read(): Attempt | undefined {
        if (!key) return;
        const raw = window.localStorage.getItem(key);
        if (raw === null) return;
        const value: Attempt = JSON.parse(raw);
        if (typeof value?.requestId === "string" && typeof value.fingerprint === "string" &&
            (value.target?.mode === "create" || ((value.target?.mode === "append" || value.target?.mode === "replace") &&
                typeof value.target.documentId === "string" && Number.isInteger(value.target.expectedVersion)))) return value;
        throw new Error("请求记录损坏");
    }
    // Serialize only the local compare-and-set, never the network request. On
    // origins without Web Locks, an IndexedDB writer provides exclusion.
    async function exchange(expected?: Attempt, next?: Attempt) {
        if (!key) return true;
        let matched = false;
        function update() {
            if (!session?.isCurrent() || read()?.requestId !== expected?.requestId) return;
            if (!next) window.localStorage.removeItem(key!);
            else if (!expected) window.localStorage.setItem(key!, JSON.stringify(next));
            matched = read()?.requestId === next?.requestId;
        }
        if (navigator.locks) await navigator.locks.request(key, update);
        else await mutateLocal("mutex:" + key, () => {
            update();
            return {};
        });
        return matched;
    }
    return { read, exchange };
}

export function useArtifactSave(session: Session | undefined, messageId: string, kind: "answer" | "snippet" | "todo") {
    const [store] = useState(() => journal(session, messageId, kind));
    const [attempt, setAttempt] = useState(() => {
        try { return store.read(); }
        catch { return undefined; } // The claim must still succeed before sending.
    });
    async function forget(value = attempt) {
        if (!value) return;
        try {
            await store.exchange(value);
            setAttempt(undefined);
        } catch {
            // Leave the original ticket available for reconciliation on reopen.
            setAttempt(value);
        }
    }
    async function checkReceipt() {
        if (!attempt) throw new Error("没有待核对的请求。");
        if (session && !session.isCurrent()) throw new ApiError(401, "账户已变更");
        const receipt = await api<ArtifactReceipt | null>("/api/ai/artifacts/receipt", {
            ...json("POST", { requestId: attempt.requestId }),
            expectedUserId: session?.userId ?? undefined, signal: AbortSignal.timeout(30_000),
        });
        if (session && !session.isCurrent()) throw new ApiError(401, "账户已变更");
        if (!receipt?.receiptId || !receipt.documentId || !Number.isInteger(receipt.version) ||
            (attempt.target.mode !== "create" && receipt.documentId !== attempt.target.documentId))
            throw new Error("尚未找到上次提交的回执，请稍后核对或用原内容重试。");
        await forget(attempt);
        return receipt;
    }
    function matchesAttempt(input: ArtifactSubmission) {
        if (!attempt) return false;
        const target = attempt.target;
        if (target.mode === "create") return attempt.fingerprint === submissionFingerprint(messageId, input);
        if (input.target.mode !== target.mode || input.target.documentId !== target.documentId) return false;
        // Compare the submitted draft on its original version. After a selection
        // write the new document cannot reproduce the old surrounding text.
        if (attempt.selectionFingerprint && input.target.expectedVersion !== target.expectedVersion)
            return input.selectionDraft !== undefined && attempt.selectionFingerprint ===
                submissionFingerprint(messageId, { ...input, target, body: input.selectionDraft });
        return attempt.fingerprint === submissionFingerprint(messageId, { ...input, target });
    }
    async function saveAnswer(input: ArtifactSubmission) {
        const expectedUserId = session?.userId ?? undefined;
        const { target, body, source } = input;
        const id = target.mode === "create" ? undefined : target.documentId;
        const previous = attempt;
        const writable = id && expectedUserId ? captureDocumentWrite(expectedUserId, id) : undefined;
        const fingerprint = submissionFingerprint(messageId, input);
        if (session && !session.isCurrent()) throw new ApiError(401, "账户已变更");
        if (previous && previous.fingerprint !== fingerprint)
            throw new Error("上次保存结果待核实。请恢复原提交内容，或核对已保存的文档后放弃上次提交。");
        const value = previous ?? {
            requestId: createRandomId(), fingerprint,
            selectionFingerprint: input.selectionDraft === undefined ? undefined :
                submissionFingerprint(messageId, { ...input, body: input.selectionDraft }),
            target: target.mode === "create" ? { mode: "create" } as const : target,
        };
        let claimed: boolean;
        try {
            claimed = await store.exchange(previous, value);
        } catch {
            throw new Error("无法在本机保存请求记录，尚未提交。请检查本机存储后重试。");
        }
        if (session && !session.isCurrent()) throw new ApiError(401, "账户已变更");
        if (!claimed && !previous)
            throw new Error("另一窗口已有保存请求，请重新打开并核对结果。");
        // A stale window can only reconcile its own unchanged request.
        if (!claimed) return checkReceipt();
        let sent = false;
        const send = () => {
            if (writable && !writable()) throw new Error(READ_ONLY_MESSAGE);
            if (id && expectedUserId && isDocumentDirty(expectedUserId, id))
                throw new Error("请先保存目标文档的本机修改，再重新比较");
            sent = true;
            return api<ArtifactReceipt>("/api/ai/artifacts", {
                ...json("POST", { requestId: value.requestId, messageId, body, target, source }),
                expectedUserId, signal: AbortSignal.timeout(30_000),
            });
        };
        try {
            const receipt = await (id && expectedUserId ? runDocumentWrite(expectedUserId, id, send) : send());
            if (session && !session.isCurrent()) throw new ApiError(401, "账户已变更");
            if (!receipt?.documentId || !Number.isInteger(receipt.version) || (id && receipt.documentId !== id))
                throw new Error("未收到保存回执，请核对后重试。");
            await forget(value);
            return receipt;
        } catch (error) {
            if (session && !session.isCurrent()) throw error;
            if (!previous && (!sent || (error instanceof ApiError && error.code >= 400 && error.code < 500 &&
                error.code !== 408 && !error.message.includes("本次提交")))) await forget(value);
            else setAttempt(value);
            throw error;
        }
    }
    return { attempt, saveAnswer, checkReceipt, matchesAttempt, forget };
}
