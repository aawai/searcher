import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiAccess, useAiScope } from "./ai-access.tsx";
import { createContext, useContext, useLayoutEffect, useMemo, useState } from "react";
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
type SaveKind = "choose" | "material" | "document" | "todo" | "snippet" | "memory" | "links";
interface SelectionSave {
    scope: number;
    start?: number;
    end?: number;
    kind: SaveKind;
    message: AiMessageDto;
    text: string;
}
function documentKey(item: SelectionSave) {
    return JSON.stringify([item.message.id, item.start, item.end]);
}
function SaveDestinations({
    save,
    actions,
    onChoose,
    onClose,
}: {
    save: SelectionSave;
    actions: Actions;
    onChoose: (kind: SaveKind) => void;
    onClose: () => void;
}) {
    const can = useAiAccess();
    const { message, kind, text, start } = save;
    const writable = can("artifacts", "write");
    const canImport = can("spaces", "write") && can("knowledge", "write");
    const exactSource = start === undefined || message.content.includes(text);
    const memory = kind === "memory" && actions.history;
    const links = kind === "links";
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent scrollable className="ask-message-menu">
                <DialogHeader>
                    <DialogTitle>
                        {memory ? "记忆与决定" : links ? "关联成果与决策" : "保存到"}
                    </DialogTitle>
                </DialogHeader>
                {memory ? (
                    <MemoryPanel
                        conversationId={message.conversationId}
                        sourceMessageId={message.id}
                        initialContent={text}
                        spaceId={actions.spaceId}
                        epoch={actions.epoch}
                        onOpenConversation={(id, mid) => {
                            onClose();
                            actions.open(id, mid);
                        }}
                    />
                ) : links ? (
                    <>
                        <p className="m-0 text-[var(--muted)]">
                            管理已关联的文档，标记为成果或决策，无需复制正文。
                        </p>
                        <ArtifactList
                            messageId={message.id}
                            epoch={actions.epoch}
                            onOpenMessage={(id, mid) => {
                                onClose();
                                actions.open(id, mid);
                            }}
                            onOpenDocument={(id) => {
                                onClose();
                                actions.openDocument(id);
                            }}
                        />
                    </>
                ) : (
                    <>
                        {start !== undefined && (
                            <blockquote className="m-0 max-h-[20dvh] overflow-auto whitespace-pre-wrap text-[var(--muted)] [overflow-wrap:anywhere]">
                                {text}
                            </blockquote>
                        )}
                        <div className="ask-message-choices">
                            <Button variant="ghost" data-ask-action="save-document" onClick={() => onChoose("document")}>
                                {writable ? "存为文档" : "成果预览"}
                            </Button>
                            {writable && (
                                <>
                                    <Button variant="ghost" onClick={() => onChoose("todo")}>提取待办</Button>
                                    <Button variant="ghost" onClick={() => onChoose("snippet")}>存为片段</Button>
                                </>
                            )}
                            {canImport && (
                                <Button variant="ghost" disabled={!exactSource} onClick={() => onChoose("material")}>
                                    加入资料
                                </Button>
                            )}
                            {actions.history && (
                                <Button variant="ghost" onClick={() => onChoose("memory")}>记忆与决定</Button>
                            )}
                            {actions.history && can("chat", "write") && (
                                <Button variant="ghost" onClick={() => {
                                    actions.flag(message, { favorite: !message.favoriteAt });
                                    onClose();
                                }}>
                                    {message.favoriteAt ? "取消收藏" : "收藏消息"}
                                </Button>
                            )}
                            {actions.history && (
                                <Button variant="ghost" onClick={() => onChoose("links")}>关联成果与决策</Button>
                            )}
                            {canImport && !exactSource && (
                                <p>所选文字跨越排版标记，无法核对原文。加入资料前，请重新选择连续原文。</p>
                            )}
                            <p>{actions.history
                                ? "文档可新建、追加或更新。收藏和关联针对整条消息。"
                                : "临时对话不会保留反向链接。另存的内容会长期保留。"}</p>
                        </div>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}

export function useAnswerActions() {
    return useContext(ActionsContext);
}
export function AnswerActions({
    session,
    children,
}: {
    session: AskSession;
    children: React.ReactNode;
}) {
    const scope = useAiScope();
    const [save, setSave] = useState<SelectionSave>();
    const [documentDrafts, setDocumentDrafts] = useState<SelectionSave[]>([]);
    const [documentOpen, setDocumentOpen] = useState<string>();
    const current = useCommittedRef(session);
    const {
        spaceId,
        spaces: { epoch },
        historyEnabled,
        conversation,
    } = session;
    useLayoutEffect(() => {
        setSave(undefined);
        setDocumentOpen(undefined);
        setDocumentDrafts((drafts) => drafts.length ? [] : drafts);
    }, [scope, conversation?.id]);
    const actions = useMemo<Actions>(() => {
        const flag = async (
            message: AiMessageDto,
            change: { favorite?: boolean; excluded?: boolean },
        ) => {
            const s = current.current;
            if (s.conversation?.id !== message.conversationId) return;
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
            select: async (action, message, selection) => {
                const s = current.current;
                if (action === "copy") {
                    if (!selection) return;
                    try {
                        await navigator.clipboard.writeText(selection.text);
                        if (s.conversation?.id === current.current.conversation?.id)
                            s.view.setNotice("已复制选区。");
                    } catch {
                        s.onError("复制失败，请重新选择文字并手动复制。");
                    }
                    return;
                }
                if (action === "save") {
                    setSave({
                        scope,
                        start: selection?.start,
                        end: selection?.end,
                        message,
                        text: selection?.text ?? message.content,
                        kind: "choose",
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
                          excerptMessageIds: Array.from(new Set([
                              ...(value.excerptMessageIds ?? []),
                              message.id,
                          ])),
                          excerptBackground: [value.excerptBackground, selection?.text]
                              .filter(Boolean)
                              .join("\n"),
                      };
                const text = selection ? prompts[action] : "";
                if (side) {
                    if (s.view.side || s.streaming) {
                        s.onError("请先返回主线或等当前生成结束，再单独讨论。");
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
    }, [scope, epoch, spaceId, historyEnabled]);
    const close = () => setSave(undefined);
    function currentSave(item?: SelectionSave, retainUnloaded = false) {
        if (!item || item.scope !== scope || item.message.conversationId !== conversation?.id)
            return;
        const live = session.messages.find((message) => message.id === item.message.id);
        // A paginated placeholder is not a deletion. Retain the closed editor,
        // but never reopen it until the live message has been checked again.
        if (live?.unloaded) return retainUnloaded ? item : undefined;
        if (!live || !reusable(live) || live.content !== item.message.content) return;
        return live === item.message ? item : { ...item, message: live };
    }
    const selected = currentSave(save);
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
            {documentDrafts.map((item) => {
                const draft = currentSave(item, true);
                if (!draft) return null;
                const key = documentKey(draft);
                return (
                    <SaveToNoteDialog
                        key={key}
                        open={documentOpen === key && !!currentSave(item)}
                        onOpenChange={(open) => setDocumentOpen(open ? key : undefined)}
                        onRelease={() => setDocumentDrafts((drafts) => drafts.filter((entry) => entry !== item))}
                        sources={answerSources(draft.message)}
                        messageId={draft.message.id}
                        context={draft.message.context}
                        content={draft.message.content}
                        selectedText={draft.text}
                        onOpenDocument={session.openDocument}
                    />
                );
            })}
            {selected &&
                conversation &&
                (selected.kind === "material" ? (
                    <SaveAnswerSource
                        messageId={selected.message.id}
                        text={selected.start === undefined ? undefined : selected.text}
                        spaceId={spaceId}
                        onClose={close}
                    />
                ) : selected.kind === "todo" || selected.kind === "snippet" ? (
                    <WorkbenchAnswerActions
                        conversationId={conversation.id}
                        messageId={selected.message.id}
                        text={selected.text}
                        spaceId={spaceId}
                        context={selected.message.context}
                        sources={answerSources(selected.message)}
                        initialAction={selected.kind}
                        onClose={close}
                    />
                ) : (
                    <SaveDestinations
                        save={selected}
                        actions={actions}
                        onClose={close}
                        onChoose={(kind) => {
                            if (kind === "document") {
                                const key = documentKey(selected);
                                setDocumentDrafts((drafts) => [
                                    ...drafts.filter((item) => documentKey(item) !== key && currentSave(item, true)),
                                    selected,
                                ]);
                                setDocumentOpen(key);
                                close();
                            } else setSave({ ...selected, kind });
                        }}
                    />
                ))}
        </ActionsContext.Provider>
    );
}
export function AnswerEvidence({ message }: { message: AiMessageDto }) {
    const actions = useContext(ActionsContext);
    return (
        <>
            {message.parts?.map((part, index) => {
                if (part.type === "image-result")
                    return <ImageMessage key={part.imageId} part={part} />;
                if (part.type !== "image-proposal") return null;
                const proposalId = message.id + ":" + index;
                return <ImageMessage key={proposalId} proposalId={proposalId} part={part} />;
            })}
            {actions && message.context && (
                <MessageEvidence
                    context={message.context}
                    parts={message.parts}
                    onOpenMessage={actions.open}
                    onOpenDocument={actions.openDocument}
                    onReanalyze={actions.reanalyze}
                />
            )}
            {message.excluded && (
                <small className="ask-excluded">不再用于后续回答，可恢复。原消息仍保留，已发送的内容无法收回。</small>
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
                            {(!assistant || !canUse) && actions.history && can("chat", "write") && (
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
                                    单独讨论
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
                                    ? "恢复用于后续回答"
                                    : "不再用于后续回答"}
                            </Button>
                            <p>排除后，后续提问不再使用这条消息。历史记录不会删除，已发送的内容无法收回。</p>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
