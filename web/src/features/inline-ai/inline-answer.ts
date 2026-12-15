import { sanitizeFailureReason } from "../ask/assistant-message-adapter.ts";
import { getActiveBranchMessages } from "../ask/tree-utils.ts";
import type { ConversationFullData, SourceCitation } from "../ask/types.ts";

/** Router state the expanded view reads so its first frame already shows the answer. */
export interface ExpandedAnswerState {
    conversation: ConversationFullData;
}

export type InlineAnswerStatus =
    | "pending"
    | "streaming"
    | "done"
    | "interrupted"
    | "failed";

export interface InlineAnswerView {
    status: InlineAnswerStatus;
    question: string;
    answer: string;
    /** Personal notes first, then web sources; no repeats. */
    sources: SourceCitation[];
    /** Known once the server accepted the question; the expanded view opens it. */
    conversationId: string | null;
    failureReason: string | undefined;
}

function sourceKey(source: SourceCitation): string {
    return source.type === "document"
        ? `document:${source.documentId}`
        : `web:${source.url}`;
}

/**
 * Personal notes are cited before the web. Both groups keep the order the
 * model used them in, and a note or URL cited twice is listed once.
 */
export function orderSources(
    sources: readonly SourceCitation[],
): SourceCitation[] {
    const seen = new Set<string>();
    const unique = sources.filter((source) => {
        const key = sourceKey(source);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    return [
        ...unique.filter((source) => source.type === "document"),
        ...unique.filter((source) => source.type !== "document"),
    ];
}

/** Reads the card state off the same conversation snapshot the Ask page renders. */
export function deriveInlineAnswer(params: {
    question: string;
    conversation: ConversationFullData | null;
    isStreaming: boolean;
    error: string | null;
}): InlineAnswerView {
    const { question, conversation, isStreaming, error } = params;
    const conversationId = conversation?.conversation.id ?? null;
    const assistantId = conversation
        ? getActiveBranchMessages(
            conversation.messages,
            conversation.conversation.activeLeafMessageId,
        ).findLast((message) => message.role === "assistant")?.id
        : undefined;
    const assistant = conversation?.messages.find((message) =>
        message.id === assistantId
    );

    if (!assistant) {
        return {
            status: !isStreaming && error ? "failed" : "pending",
            question,
            answer: "",
            sources: [],
            conversationId,
            failureReason: !isStreaming && error
                ? sanitizeFailureReason(error)
                : undefined,
        };
    }

    const sources = orderSources(
        (assistant.parts ?? []).flatMap((part) =>
            part.type === "sources" ? part.sources : []
        ),
    );
    let status: InlineAnswerStatus;
    switch (assistant.status) {
        case "complete":
            status = "done";
            break;
        case "failed":
            status = "failed";
            break;
        case "interrupted":
            status = "interrupted";
            break;
        case "streaming":
            // A persisted "streaming" that nobody is producing was cut off.
            status = isStreaming ? "streaming" : "interrupted";
            break;
    }
    return {
        status,
        question,
        answer: assistant.content,
        sources,
        conversationId,
        failureReason: status === "failed"
            ? sanitizeFailureReason(assistant.failureReason ?? error)
            : undefined,
    };
}

/**
 * Expansion is available as soon as `meta` has assigned a conversationId,
 * including while the inline answer is still streaming.
 */
export function canExpandInlineAnswer(params: {
    view: Pick<InlineAnswerView, "conversationId">;
    conversation: ConversationFullData | null;
    expanding?: boolean;
}): boolean {
    return params.view.conversationId !== null &&
        params.conversation !== null &&
        !params.expanding;
}

export function canCopyInlineAnswer(
    view: Pick<InlineAnswerView, "answer">,
): boolean {
    return view.answer.trim().length > 0;
}

export function canSaveInlineAnswerToNote(
    view: Pick<InlineAnswerView, "answer">,
): boolean {
    return view.answer.trim().length > 0;
}

export interface InlineAnswerLiveEvent {
    conversationId: string;
    conversation: ConversationFullData;
    isStreaming: boolean;
    stop?: () => void;
}

type InlineAnswerLiveListener = (event: InlineAnswerLiveEvent) => void;

const activeLiveStreams = new Map<string, InlineAnswerLiveEvent>();
const liveListeners = new Map<string, Set<InlineAnswerLiveListener>>();

/**
 * Publishes live snapshots from an active inline answer stream so an expanded
 * `/ask/:id` view can seamlessly continue receiving tokens and final state.
 */
export function publishInlineAnswerLive(event: InlineAnswerLiveEvent): void {
    if (event.isStreaming) {
        activeLiveStreams.set(event.conversationId, event);
    } else {
        activeLiveStreams.delete(event.conversationId);
    }
    const listeners = liveListeners.get(event.conversationId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
        listener(event);
    }
}

export function getInlineAnswerLive(
    conversationId: string,
): InlineAnswerLiveEvent | null {
    return activeLiveStreams.get(conversationId) ?? null;
}

export function clearInlineAnswerLive(conversationId: string): void {
    activeLiveStreams.delete(conversationId);
}

export function subscribeInlineAnswerLive(
    conversationId: string,
    listener: InlineAnswerLiveListener,
): () => void {
    let listeners = liveListeners.get(conversationId);
    if (!listeners) {
        listeners = new Set();
        liveListeners.set(conversationId, listeners);
    }
    listeners.add(listener);
    const active = activeLiveStreams.get(conversationId);
    if (active) {
        listener(active);
    }
    return () => {
        const set = liveListeners.get(conversationId);
        if (!set) return;
        set.delete(listener);
        if (set.size === 0) liveListeners.delete(conversationId);
    };
}
