import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    createContext,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import type { PendingAttachmentProcessing } from "./SearcherAttachmentAdapter.ts";

interface AttachmentErrorContextValue {
    attachmentError: string | null;
    clearAttachmentError: () => void;
    pendingAttachments: readonly PendingAttachmentProcessing[];
    restoringAttachments: boolean;
}

const AttachmentErrorContext = createContext<AttachmentErrorContextValue>({
    attachmentError: null,
    clearAttachmentError: () => {},
    pendingAttachments: [],
    restoringAttachments: false,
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
import { getActiveBranchMessages } from "./tree-utils.ts";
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
    readonly context: AskMessageDto["context"];
    readonly favoriteAt: AskMessageDto["favoriteAt"];
    readonly excluded: AskMessageDto["excluded"];
    readonly sideThreadId: AskMessageDto["sideThreadId"];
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
                cached.context === msg.context &&
                cached.favoriteAt === msg.favoriteAt &&
                cached.excluded === msg.excluded &&
                cached.sideThreadId === msg.sideThreadId &&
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
                context: msg.context,
                favoriteAt: msg.favoriteAt,
                excluded: msg.excluded,
                sideThreadId: msg.sideThreadId,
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

export type ComposerSend = (
    text: string,
    attachments: AttachmentInput[] | undefined,
    submission: { ownsComposer: () => boolean },
) => Promise<boolean>;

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
    onNewMessage: ComposerSend;
    onEditMessage?: (editMessageId: string, newText: string) => Promise<void>;
    onReloadMessage?: (messageId: string) => Promise<void>;
    onCancel?: () => Promise<void>;
    onBranchChange?: (targetHeadId: string) => void;
}

function extractAppendText(content: AppendMessage["content"]): string {
    return typeof content === "string"
        ? content
        : content
              .filter(
                  (c): c is { type: "text"; text: string } => c.type === "text",
              )
              .map((c) => c.text)
              .join("\n");
}

export function toAttachmentInputs(
    attachments: readonly {
        id: string;
        name: string;
        type: string;
        contentType?: string;
        content?: unknown;
    }[],
): AttachmentInput[] {
    return attachments.map((att) => {
        let data = "";
        let mimeType = att.contentType ?? "application/octet-stream";
        for (const part of Array.isArray(att.content) ? att.content : []) {
            if (part.type === "image" && "image" in part) {
                data = (part as { image: string }).image;
                const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,/.exec(
                    data,
                );
                mimeType = match?.[1] ?? att.contentType ?? "image/png";
            } else if (part.type === "file" && "data" in part) {
                data = (part as { data: string }).data;
                if (
                    "mimeType" in part &&
                    (part as { mimeType: string }).mimeType
                ) {
                    mimeType = (part as { mimeType: string }).mimeType;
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
    });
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
    const attachmentAdapter = useMemo(() => new SearcherAttachmentAdapter(setAttachmentError), []);
    attachmentAdapter.setOnProcessingCallbacks(
        (item) => setPendingAttachments((prev) => [...prev, item]),
        (id) =>
            setPendingAttachments((prev) =>
                prev.filter((item) => item.id !== id),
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

    const scope = useRef(0);
    const [restoringAttachments, setRestoringAttachments] = useState(false);
    const submitting = useRef<false | "sent" | "edited">(false);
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
            const attachments = toAttachmentInputs(msg.attachments ?? []);
            const ticket = scope.current;
            submitting.current = "sent";
            // Files added after this point belong to the next revision.
            attachmentAdapter.reset();
            setAttachmentError(null);
            const succeeded = await onNewMessage(text, attachments, {
                // The adapter counts a new file before FileReader can publish the next revision.
                ownsComposer: () => scope.current === ticket && submitting.current === "sent" && !attachmentAdapter.count,
            });
            if (scope.current !== ticket || !submitting.current) return;
            submitting.current = false;
            if (!succeeded && !runtime.thread.composer.getState().text && !attachmentAdapter.count) {
                runtime.thread.composer.setText(text);
                if (!msg.attachments?.length) return;
                // Adapter callbacks cover individual reads, not the gaps between them.
                setRestoringAttachments(true);
                try {
                    for (const attachment of msg.attachments) {
                        if (scope.current !== ticket) return;
                        try {
                            await runtime.thread.composer.addAttachment(
                                attachment.file ?? attachment,
                            );
                        } catch {
                            // The draft keeps its re-selection warning when restoration fails.
                        }
                    }
                } finally {
                    if (scope.current === ticket) setRestoringAttachments(false);
                }
            }
        },
        onEdit: async (msg: AppendMessage) => {
            if (!onEditMessage) return;
            const editMessageId =
                msg.sourceId || (msg as { parentId?: string }).parentId || "";
            await onEditMessage(editMessageId, extractAppendText(msg.content));
        },
        onReload: async (parentId: string | null) => {
            if (!onReloadMessage || !parentId) return;
            const target = getActiveBranchMessages(
                messages,
                activeLeafMessageId,
            ).find(
                (m) => m.role === "assistant" && m.parentMessageId === parentId,
            );
            if (target) await onReloadMessage(target.id);
        },
        onCancel: async () => {
            if (onCancel) await onCancel();
        },
    });

    const resetting = useRef(false);
    useLayoutEffect(() => () => {
        scope.current++;
        submitting.current = false;
        attachmentAdapter.reset();
        if (runtime.thread.composer.getState().submission) {
            resetting.current = true;
            void runtime.thread.composer.reset();
            resetting.current = false;
        }
    }, [runtime, attachmentAdapter]);
    const lastAppliedDraftKeyRef = useRef(draftKey);
    useLayoutEffect(() => {
        if (draftKey === lastAppliedDraftKeyRef.current) return;
        lastAppliedDraftKeyRef.current = draftKey;
        scope.current++;
        setRestoringAttachments(false);
        submitting.current = false;
        setAttachmentError(null);
        setPendingAttachments([]);
        resetting.current = true;
        attachmentAdapter.reset();
        const composer = runtime.thread.composer;
        // clearAttachments deliberately keeps a detached submission alive.
        if (composer.getState().submission) {
            void composer.reset();
            composer.setText(draftCommand.text);
        } else void composer.clearAttachments();
        resetting.current = false;
    }, [runtime, attachmentAdapter, draftKey, draftCommand.text]);

    const lastAppliedDraftVersionRef = useRef(0);
    useEffect(() => {
        if (draftCommand.version === lastAppliedDraftVersionRef.current) return;
        lastAppliedDraftVersionRef.current = draftCommand.version;
        if (runtime.thread.composer.getState().text !== draftCommand.text) {
            // Restored text can arrive one render before draftKey. Don't
            // publish the previous composer's attachments into the new draft.
            resetting.current = true;
            runtime.thread.composer.setText(draftCommand.text);
            resetting.current = false;
        }
    }, [runtime, draftCommand]);

    const onDraftChangeRef = useCommittedRef(onDraftChange);
    const onAttachmentCountChangeRef = useCommittedRef(onAttachmentCountChange);

    useEffect(
        () =>
            runtime.thread.composer.subscribe(() => {
                if (resetting.current) return;
                const state = runtime.thread.composer.getState();
                // Attachment preparation detaches the draft before onNew runs.
                if (state.submission) return;
                const ticket = scope.current;
                // The runtime clears its composer before it calls onNew. Only an accepted
                // request may remove the persisted revision, including pending attachments.
                function publish() {
                    if (
                        ticket !== scope.current ||
                        runtime.thread.composer.getState().text !== state.text ||
                        runtime.thread.composer.getState().attachments.length !==
                            state.attachments.length
                    )
                        return;
                    if (
                        submitting.current === "sent" &&
                        !state.text &&
                        !state.attachments.length
                    )
                        return;
                    if (submitting.current) submitting.current = "edited";
                    onDraftChangeRef.current(state.text);
                    onAttachmentCountChangeRef.current?.(
                        state.attachments.length,
                    );
                }
                if (!state.text && !state.attachments.length)
                    queueMicrotask(publish);
                else publish();
            }),
        [runtime],
    );

    const errorContextValue = useMemo(
        () => ({
            attachmentError,
            clearAttachmentError: () => attachmentAdapter.clearErrors(),
            pendingAttachments,
            restoringAttachments,
        }),
        [attachmentAdapter, attachmentError, pendingAttachments, restoringAttachments],
    );

    return (
        <AttachmentErrorContext.Provider value={errorContextValue}>
            <AssistantRuntimeProvider runtime={runtime}>
                {children}
            </AssistantRuntimeProvider>
        </AttachmentErrorContext.Provider>
    );
}
