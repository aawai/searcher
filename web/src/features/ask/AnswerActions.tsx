import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiAccess } from "./ai-access.tsx";
import { createContext, useContext, useMemo, useState } from "react";
import { Ellipsis, Star, Quote } from "lucide-react";
import type { ContextReference, ContextSelection } from "@shared/ai/context.ts";
import type { SourceSelection } from "@shared/ai/sources.ts";
import type { AiMessageDto } from "./types.ts";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "../../components/ui/dialog.tsx";
import type { AskSession } from "./useAskSession.ts";
import { conversationUrl } from "./useConversationView.ts";
import {
    type AnswerSelection,
    SelectionActions,
    type SelectionAction,
} from "./SelectionActions.tsx";
import { WorkbenchAnswerActions } from "./WorkbenchActions.tsx";
import { SaveAnswerSource } from "./SpaceSources.tsx";
import { MemoryPanel } from "./MemoryPanel.tsx";
import { SaveToNoteDialog } from "./SaveToNoteDialog.tsx";
import { MessageEvidence } from "./MessageEvidence.tsx";
import { ArtifactList } from "./ArtifactList.tsx";
import { ImageMessage } from "./ImageStudio.tsx";

interface Actions {
    history: boolean;
    epoch: number;
    spaceId: string | null;
    select: (
        action: SelectionAction,
        message: AiMessageDto,
        selection?: AnswerSelection,
    ) => void;
    flag: (
        msg: AiMessageDto,
        change: { favorite?: boolean; excluded?: boolean },
    ) => void;
    open: (conversationId: string, messageId?: string) => void;
    openDocument: (id: string) => void;
    reanalyze: (selection: SourceSelection) => void;
}
const ActionsContext = createContext<Actions | null>(null);
const prompts = {
    ask: "请进一步说明所选内容：",
    side: "",
    explain: "请解释所选内容。",
    translate: "请翻译所选内容。",
    rewrite: "请改写所选内容。",
    verify: "请核实所选内容，列出依据与不确定之处。",
};
export function reusable(message: AiMessageDto) {
    return (
        message.status === "complete" &&
        (message.context?.mode !== "strict" ||
            message.context.verification === "verified")
    );
}
function referenceFor(
    message: AiMessageDto,
    selection?: AnswerSelection,
): ContextReference | null {
    const ref: ContextReference = {
        type: "message",
        id: message.id,
        policy: "once",
    };
    if (!selection) return ref;
    // Rendered offsets do not identify Markdown source positions.
    const { text, start, end } = selection;
    if (
        selection.prefix === undefined ||
        !message.content.startsWith(selection.prefix) ||
        message.content.indexOf(text) !== start ||
        message.content.lastIndexOf(text) !== start
    ) return null;
    return { ...ref, start, end };
}
function answerSources(message: AiMessageDto) {
    return message.parts?.flatMap((part) =>
        part.type === "sources" ? part.sources : [],
    );
}
interface SelectionSave {
    start?: number;
    end?: number;
    kind: "material" | "document" | "todo";
    message: AiMessageDto;
    text: string;
}
export function AnswerActions({
    session,
    children,
}: {
    session: AskSession;
    children: React.ReactNode;
}) {
    const [save, setSave] = useState<SelectionSave>();
    const [documentDraft, setDocumentDraft] = useState<SelectionSave>();
    const [documentOpen, setDocumentOpen] = useState(false);
    const current = useCommittedRef(session);
    const {
        spaceId,
        spaces: { epoch },
        historyEnabled,
        conversation,
    } = session;
    const actions = useMemo<Actions>(() => {
        const flag = async (
            message: AiMessageDto,
            change: { favorite?: boolean; excluded?: boolean },
        ) => {
            const s = current.current;
            if (!s.conversation) return;
            if (change.favorite !== undefined && !s.historyEnabled) {
                s.onError("请先保留对话，再收藏消息。");
                return;
            }
            try {
                await api(
                    conversationUrl(s.conversation.id) +
                        "/messages/" +
                        encodeURIComponent(message.id),
                    json("PATCH", {
                        ...change,
                        expectedRevision: s.conversation.revision,
                    }),
                );
                if (s.conversation.id === current.current.conversation?.id)
                    await current.current.view.refresh();
            } catch (error) {
                s.onError(errorMessage(error));
            }
        };
        return {
            history: historyEnabled,
            spaceId,
            epoch,
            flag,
            open: (id, mid) => current.current.open(id, mid),
            openDocument: (id) => current.current.openDocument(id),
            reanalyze: (source) => {
                const s = current.current;
                s.editor.update({
                    ...s.editor.selection,
                    sources: [source],
                    reading: "analyze",
                });
                s.view.setNotice("已选择全文分析。请核对资料和问题后发送。");
            },
            select: (action, message, selection) => {
                const s = current.current;
                if (action === "favorite") {
                    void flag(message, { favorite: true });
                    return;
                }
                if (
                    action === "document" ||
                    action === "material" ||
                    action === "todo"
                ) {
                    setDocumentOpen(action === "document");
                    const setSelection = action === "document" ? setDocumentDraft : setSave;
                    setSelection({
                        start: selection?.start,
                        end: selection?.end,
                        message,
                        text: selection?.text ?? message.content,
                        kind: action,
                    });
                    return;
                }
                const ref = referenceFor(message, selection);
                const side = action === "side";
                const value: ContextSelection = side ? {} : s.editor.selection;
                const next = ref
                    ? {
                          ...value,
                          references: [...(value.references ?? []), ref],
                      }
                    : {
                          ...value,
                          background: [value.background, selection?.text]
                              .filter(Boolean)
                              .join("\n"),
                      };
                const text = selection ? prompts[action] : "";
                if (side) {
                    if (s.view.side || s.streaming) {
                        s.onError("请先返回主线或等当前生成结束，再开旁支。");
                        return;
                    }
                    s.view.startSide(message.id);
                    s.setSideDraft({ selection: next, text });
                } else {
                    s.editor.replace(
                        [s.editor.draft.current?.text, text]
                            .filter(Boolean)
                            .join("\n"),
                        next,
                    );
                    s.view.setNotice(
                        ref
                            ? "已引用，可补充问题后发送。"
                            : "选区跨越排版标记，已仅将选中的文字放入本次背景。",
                    );
                }
            },
        };
    }, [epoch, spaceId, historyEnabled]);
    const close = () => setSave(undefined);
    const draft = documentDraft?.message.conversationId === conversation?.id
        ? documentDraft
        : undefined;
    const selected =
        save && conversation?.id === save.message.conversationId
            ? save
            : undefined;
    return (
        <ActionsContext.Provider value={actions}>
            {children}
            <SelectionActions
                includePrefix
                onAction={(action, selection) => {
                    const message = session.messages.find(
                        (m) => m.id === selection.messageId,
                    );
                    if (message && reusable(message))
                        actions.select(action, message, selection);
                }}
            />
            {draft && (
                <SaveToNoteDialog
                    key={JSON.stringify([draft.message.id, draft.start, draft.end, draft.text])}
                    open={documentOpen}
                    onOpenChange={setDocumentOpen}
                    sources={answerSources(draft.message)}
                    messageId={draft.message.id}
                    context={draft.message.context}
                    content={draft.message.content}
                    selectedText={draft.text}
                    onOpenDocument={session.openDocument}
                />
            )}
            {selected &&
                conversation &&
                (selected.kind === "material" ? (
                    <SaveAnswerSource
                        messageId={selected.message.id}
                        text={selected.text}
                        spaceId={spaceId}
                        onClose={close}
                    />
                ) : (
                    <WorkbenchAnswerActions
                        conversationId={conversation.id}
                        messageId={selected.message.id}
                        text={selected.text}
                        spaceId={spaceId}
                        context={selected.message.context}
                        initialAction="todo"
                        onClose={close}
                    />
                ))}
        </ActionsContext.Provider>
    );
}
export function AnswerEvidence({ message }: { message: AiMessageDto }) {
    const actions = useContext(ActionsContext);
    return (
        <>
            {message.parts?.map((part) =>
                part.type === "image-result" ||
                part.type === "image-proposal" ? (
                    <ImageMessage
                        key={
                            part.type === "image-result"
                                ? part.imageId
                                : part.prompt
                        }
                        part={part}
                    />
                ) : null,
            )}
            {actions && message.context && (
                <MessageEvidence
                    context={message.context}
                    onOpenMessage={actions.open}
                    onOpenDocument={actions.openDocument}
                    onReanalyze={actions.reanalyze}
                />
            )}
            {message.excluded && (
                <small className="ask-excluded">已从后续上下文排除</small>
            )}
        </>
    );
}
export function MessageActions({ message }: { message: AiMessageDto }) {
    const can = useAiAccess();
    const [open, setOpen] = useState(false);
    const actions = useContext(ActionsContext);
    if (!actions || message.status === "streaming") return null;
    const assistant = message.role === "assistant";
    const canUse = reusable(message) && !!message.content.trim();
    const id = message.conversationId;
    return (
        <>
            {canUse && can("chat", "send") && (
                <Button
                    variant="ghost"
                    size="icon"
                    className="ask-action-icon-btn"
                    aria-label="引用回复"
                    onClick={() => actions.select("ask", message)}
                >
                    <Quote size="1em" className="icon-sm" />
                </Button>
            )}
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger
                    render={
                        <Button
                            variant="ghost"
                            size="icon"
                            className="ask-action-icon-btn"
                            data-ask-action="message-menu"
                            aria-label={
                                assistant ? "更多回答操作" : "更多提问操作"
                            }
                        />
                    }
                >
                    {message.favoriteAt ? (
                        <Star
                            size="1em"
                            className="icon-sm"
                            fill="currentColor"
                        />
                    ) : (
                        <Ellipsis size="1em" className="icon-sm" />
                    )}
                </DialogTrigger>
                <DialogContent scrollable className="ask-message-menu">
                    <DialogHeader>
                        <DialogTitle>
                            {assistant ? "回答操作" : "提问操作"}
                        </DialogTitle>
                    </DialogHeader>
                    {open && (
                        <div className="ask-message-choices">
                            {actions.history && can("chat", "write") && (
                                <Button
                                    variant="ghost"
                                    onClick={() => {
                                        actions.flag(message, {
                                            favorite: !message.favoriteAt,
                                        });
                                        setOpen(false);
                                    }}
                                >
                                    {message.favoriteAt
                                        ? "取消收藏"
                                        : "收藏消息"}
                                </Button>
                            )}
                            {assistant && canUse && can("chat", "send") && (
                                <Button
                                    variant="ghost"
                                    data-ask-action="side"
                                    onClick={() => {
                                        setOpen(false);
                                        actions.select("side", message);
                                    }}
                                >
                                    旁支提问
                                </Button>
                            )}
                            <Button
                                variant="ghost"
                                disabled={!can("chat", "write")}
                                onClick={() => {
                                    actions.flag(message, {
                                        excluded: !message.excluded,
                                    });
                                    setOpen(false);
                                }}
                            >
                                {message.excluded
                                    ? "恢复到上下文"
                                    : "从上下文排除"}
                            </Button>
                            {assistant && canUse && (
                                <>
                                    <SaveAnswerSource
                                        messageId={message.id}
                                        spaceId={actions.spaceId}
                                    />
                                    <WorkbenchAnswerActions
                                        conversationId={id}
                                        messageId={message.id}
                                        text={message.content}
                                        spaceId={actions.spaceId}
                                        context={message.context}
                                        sources={answerSources(message)}
                                    />
                                    {actions.history && (
                                        <MemoryPanel
                                            conversationId={id}
                                            sourceMessageId={message.id}
                                            initialContent={message.content}
                                            spaceId={actions.spaceId}
                                            epoch={actions.epoch}
                                            onOpenConversation={actions.open}
                                        />
                                    )}
                                    <ArtifactList
                                        messageId={message.id}
                                        epoch={actions.epoch}
                                        onOpenMessage={actions.open}
                                        onOpenDocument={actions.openDocument}
                                    />
                                </>
                            )}
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
