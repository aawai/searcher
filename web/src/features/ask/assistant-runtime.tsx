import {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import type { PendingAttachmentProcessing } from "./SearcherAttachmentAdapter.ts";

interface AttachmentErrorContextValue {
    attachmentError: string | null;
    setAttachmentError: (err: string | null) => void;
    clearAttachmentError: () => void;
    pendingAttachments: readonly PendingAttachmentProcessing[];
}

const AttachmentErrorContext = createContext<AttachmentErrorContextValue>({
    attachmentError: null,
    setAttachmentError: () => {},
    clearAttachmentError: () => {},
    pendingAttachments: [],
});

export function useAttachmentError() {
    return useContext(AttachmentErrorContext);
}
import {
    type AppendMessage,
    AssistantRuntimeProvider,
    ExportedMessageRepository,
    type ThreadMessage,
    type ThreadMessageLike,
    useExternalStoreRuntime,
} from "@assistant-ui/react";
import type { AskMessageDto, AttachmentInput } from "./types.ts";
import { convertAiMessageToThreadMessageLike } from "./assistant-message-adapter.ts";
import { SearcherAttachmentAdapter } from "./SearcherAttachmentAdapter.ts";

export interface ComposerDraftCommand {
    text: string;
    version: number;
}

interface CachedMessageEntry {
    readonly item: {
        message: ThreadMessageLike;
        parentId: string | null;
    };
    readonly contentLength: number;
    readonly content: string;
    readonly status: AskMessageDto["status"];
    readonly parentMessageId: string | null;
    readonly createdAt: number;
    readonly updatedAt: number | undefined;
    readonly parts: AskMessageDto["parts"];
    readonly failureReason: string | undefined;
    readonly modelId: string | null;
    readonly providerId: string | null;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly variantGroupId: string | null;
}

/**
 * Incrementally caches converted completed messages so streaming updates only
 * re-convert the active message instead of rebuilding the whole history array.
 */
export class MessageConversionCache {
    readonly #entries = new Map<string, CachedMessageEntry>();
    readonly #convert: (msg: AskMessageDto) => ThreadMessageLike;

    constructor(
        convert: (
            msg: AskMessageDto,
        ) => ThreadMessageLike = convertAiMessageToThreadMessageLike,
    ) {
        this.#convert = convert;
    }

    get size(): number {
        return this.#entries.size;
    }

    mapMessages(messages: readonly AskMessageDto[]): {
        message: ThreadMessageLike;
        parentId: string | null;
    }[] {
        const seen = new Set<string>();
        const items = messages.map((msg) => {
            seen.add(msg.id);
            const updatedAt = (msg as { updatedAt?: number }).updatedAt;
            const cached = this.#entries.get(msg.id);
            if (
                cached &&
                cached.contentLength === msg.content.length &&
                cached.content === msg.content &&
                cached.status === msg.status &&
                cached.parentMessageId === msg.parentMessageId &&
                cached.createdAt === msg.createdAt &&
                cached.updatedAt === updatedAt &&
                cached.parts === msg.parts &&
                cached.failureReason === msg.failureReason &&
                cached.modelId === msg.modelId &&
                cached.providerId === msg.providerId &&
                cached.inputTokens === msg.inputTokens &&
                cached.outputTokens === msg.outputTokens &&
                cached.variantGroupId === msg.variantGroupId
            ) {
                return cached.item;
            }
            const item = {
                message: this.#convert(msg),
                parentId: msg.parentMessageId,
            };
            this.#entries.set(msg.id, {
                item,
                contentLength: msg.content.length,
                content: msg.content,
                status: msg.status,
                parentMessageId: msg.parentMessageId,
                createdAt: msg.createdAt,
                updatedAt,
                parts: msg.parts,
                failureReason: msg.failureReason,
                modelId: msg.modelId,
                providerId: msg.providerId,
                inputTokens: msg.inputTokens,
                outputTokens: msg.outputTokens,
                variantGroupId: msg.variantGroupId,
            });
            return item;
        });

        if (this.#entries.size > seen.size) {
            for (const id of this.#entries.keys()) {
                if (!seen.has(id)) {
                    this.#entries.delete(id);
                }
            }
        }
        return items;
    }
}

interface SearcherAssistantRuntimeProps {
    children: React.ReactNode;
    isRunning: boolean;
    messages: AskMessageDto[];
    activeLeafMessageId?: string | null;
    supportsVision?: boolean;
    draftCommand: ComposerDraftCommand;
    draftKey: number;
    onDraftChange: (text: string) => void;
    onAttachmentCountChange?: (count: number) => void;
    onNewMessage: (
        text: string,
        attachments?: AttachmentInput[],
    ) => Promise<boolean>;
    onEditMessage?: (editMessageId: string, newText: string) => Promise<void>;
    onReloadMessage?: (messageId: string) => Promise<void>;
    onCancel?: () => Promise<void>;
    onBranchChange?: (targetHeadId: string) => void;
}

function extractAppendText(content: AppendMessage["content"]): string {
    return typeof content === "string" ? content : content
        .filter((c): c is { type: "text"; text: string } => c.type === "text")
        .map((c) => c.text)
        .join("\n");
}

export function SearcherAssistantRuntimeProvider({
    children,
    isRunning,
    messages,
    activeLeafMessageId = null,
    supportsVision = true,
    draftCommand,
    draftKey,
    onDraftChange,
    onAttachmentCountChange,
    onNewMessage,
    onEditMessage,
    onReloadMessage,
    onCancel,
    onBranchChange,
}: SearcherAssistantRuntimeProps) {
    const [attachmentError, setAttachmentError] = useState<string | null>(null);
    const [pendingAttachments, setPendingAttachments] = useState<
        PendingAttachmentProcessing[]
    >([]);
    const attachmentAdapter = useMemo(
        () =>
            new SearcherAttachmentAdapter(
                (err) => setAttachmentError(err),
                () => setAttachmentError(null),
            ),
        [],
    );
    attachmentAdapter.setOnError((err) => setAttachmentError(err));
    attachmentAdapter.setOnClearError(() => setAttachmentError(null));
    attachmentAdapter.setOnProcessingCallbacks(
        (item) => setPendingAttachments((prev) => [...prev, item]),
        (id) =>
            setPendingAttachments((prev) =>
                prev.filter((item) => item.id !== id)
            ),
    );
    attachmentAdapter.updateState(supportsVision);

    // Build true branchable message repository with parent pointers, caching
    // unchanged historical messages across streaming frames.
    const messageCache = useMemo(() => new MessageConversionCache(), []);
    const messageRepository = useMemo(() => {
        const items = messageCache.mapMessages(messages);
        return ExportedMessageRepository.fromBranchableArray(items, {
            headId: activeLeafMessageId ?? null,
        });
    }, [messageCache, messages, activeLeafMessageId]);

    const runtime = useExternalStoreRuntime<ThreadMessage>({
        isRunning,
        messageRepository,

        setMessages: (selectedMessages) => {
            const leafId = selectedMessages.at(-1)?.id;
            if (leafId) onBranchChange?.(leafId);
        },
        adapters: {
            attachments: attachmentAdapter,
        },
        onNew: async (msg: AppendMessage) => {
            const text = extractAppendText(msg.content);
            const attachments: AttachmentInput[] = (msg.attachments ?? []).map(
                (att) => {
                    let data = "";
                    let mimeType = att.contentType ??
                        "application/octet-stream";
                    for (
                        const part of Array.isArray(att.content)
                            ? att.content
                            : []
                    ) {
                        if (part.type === "image" && "image" in part) {
                            data = (part as { image: string }).image;
                            const match =
                                /^data:(image\/[a-zA-Z0-9.+-]+);base64,/.exec(
                                    data,
                                );
                            mimeType = match?.[1] ?? att.contentType ??
                                "image/png";
                        } else if (part.type === "file" && "data" in part) {
                            data = (part as { data: string }).data;
                            if (
                                "mimeType" in part &&
                                (part as { mimeType: string }).mimeType
                            ) {
                                mimeType =
                                    (part as { mimeType: string }).mimeType;
                            }
                        }
                    }
                    return {
                        id: att.id,
                        name: att.name,
                        type: att.type === "image" ? "image" : "text",
                        mimeType,
                        data,
                    };
                },
            );

            setAttachmentError(null);
            const succeeded = await onNewMessage(text, attachments);
            attachmentAdapter.reset();
            if (!succeeded) {
                runtime.thread.composer.setText(text);
                for (const attachment of msg.attachments ?? []) {
                    try {
                        await runtime.thread.composer.addAttachment(
                            attachment.file ?? attachment,
                        );
                    } catch {
                        // Prevent uncaught promise rejection crashing runtime on rollback
                    }
                }
            }
        },
        onEdit: async (msg: AppendMessage) => {
            if (!onEditMessage) return;
            const editMessageId = msg.sourceId ||
                (msg as { parentId?: string }).parentId || "";
            await onEditMessage(editMessageId, extractAppendText(msg.content));
        },
        onReload: async (parentId: string | null) => {
            if (!onReloadMessage || !parentId) return;
            // parentId is the parent user message of the assistant message being reloaded
            const targetAssistant = messages.find(
                (m) => m.role === "assistant" && m.parentMessageId === parentId,
            );
            await onReloadMessage(targetAssistant?.id ?? parentId);
        },
        onCancel: async () => {
            if (onCancel) await onCancel();
        },
    });

    const lastAppliedDraftKeyRef = useRef(draftKey);
    useEffect(() => {
        if (draftKey === lastAppliedDraftKeyRef.current) return;
        lastAppliedDraftKeyRef.current = draftKey;
        setAttachmentError(null);
        setPendingAttachments([]);
        void runtime.thread.composer.clearAttachments();
        attachmentAdapter.reset();
    }, [runtime, attachmentAdapter, draftKey]);

    const lastAppliedDraftVersionRef = useRef(0);
    useEffect(() => {
        if (draftCommand.version === lastAppliedDraftVersionRef.current) return;
        lastAppliedDraftVersionRef.current = draftCommand.version;
        if (runtime.thread.composer.getState().text !== draftCommand.text) {
            runtime.thread.composer.setText(draftCommand.text);
        }
    }, [runtime, draftCommand]);

    const onDraftChangeRef = useRef(onDraftChange);
    onDraftChangeRef.current = onDraftChange;
    const onAttachmentCountChangeRef = useRef(onAttachmentCountChange);
    onAttachmentCountChangeRef.current = onAttachmentCountChange;

    useEffect(() =>
        runtime.thread.composer.subscribe(() => {
            const state = runtime.thread.composer.getState();
            onDraftChangeRef.current(state.text);
            onAttachmentCountChangeRef.current?.(state.attachments.length);
        }), [runtime]);

    const errorContextValue = useMemo(() => ({
        attachmentError,
        setAttachmentError,
        clearAttachmentError: () => setAttachmentError(null),
        pendingAttachments,
    }), [attachmentError, pendingAttachments]);

    return (
        <AttachmentErrorContext.Provider value={errorContextValue}>
            <AssistantRuntimeProvider runtime={runtime}>
                {children}
            </AssistantRuntimeProvider>
        </AttachmentErrorContext.Provider>
    );
}
