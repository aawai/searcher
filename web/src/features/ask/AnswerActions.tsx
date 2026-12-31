import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiAccess, useAiScope } from "./ai-access.tsx";
import { createContext, isValidElement, useContext, useLayoutEffect, useMemo, useState } from "react";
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
} from "../../components/ui/dialog.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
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
import { ImageBatchProvider, useImageBatches } from "./ImageBatchStatus.tsx";
import { imageCells } from "./image-batch.ts";

interface Actions {
    history: boolean;
    comparisonAnswer?: string;
    epoch: number;
    spaceId: string | null;
    select: (
        action: Exclude<SelectionAction, "save">,
        message: AiMessageDto,
        selection?: AnswerSelection,
    ) => void;
    save: (kind: SaveKind, message: AiMessageDto, selection?: AnswerSelection) => void;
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
type SaveKind = "material" | "document" | "todo" | "snippet" | "memory" | "links";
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
function currentSave(session: AskSession, scope: number, item?: SelectionSave, retainUnloaded = false) {
    if (!item || item.scope !== scope || item.message.conversationId !== session.conversation?.id)
        return;
    const live = session.messages.find((message) => message.id === item.message.id);
    // A paginated placeholder is not a deletion. Retain the closed editor,
    // but never reopen it until the live message has been checked again.
    if (live?.unloaded) return retainUnloaded ? item : undefined;
    if (!live || !reusable(live) || live.content !== item.message.content) return;
    return live === item.message ? item : { ...item, message: live };
}
function SaveOptions({ message, actions, selection, anchor }: {
    message: AiMessageDto;
    actions: Actions;
    selection?: AnswerSelection;
    anchor?: DOMRect;
}) {
    const can = useAiAccess();
    const writable = can("artifacts", "write");
    const canImport = can("spaces", "write") && can("knowledge", "write");
    const exactSource = !selection || message.content.includes(selection.text);
    const choose = (kind: SaveKind) => actions.save(kind, message, selection);
    return (
        <DropdownMenuContent align="start" anchor={anchor && { x: anchor.left, y: anchor.bottom }} aria-label="保存到">
            <DropdownMenuItem data-ask-action="save-document" onSelect={() => choose("document")}>
                {writable ? "存为文档" : "成果预览"}
            </DropdownMenuItem>
            {writable && (
                <>
                    <DropdownMenuItem onSelect={() => choose("todo")}>提取待办</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => choose("snippet")}>存为片段</DropdownMenuItem>
                </>
            )}
            {canImport && (
                <DropdownMenuItem disabled={!exactSource} onSelect={() => choose("material")}>
                    加入资料
                </DropdownMenuItem>
            )}
            {canImport && !exactSource && (
                <DropdownMenuLabel>加入资料需选择连续原文</DropdownMenuLabel>
            )}
            {actions.history ? (
                <>
                    <DropdownMenuSeparator />
                    {can("chat", "write") && (
                        <DropdownMenuItem onSelect={() => actions.flag(message, { favorite: !message.favoriteAt })}>
                            {message.favoriteAt ? "取消收藏" : "收藏消息"}
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => choose("memory")}>记忆与决定</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => choose("links")}>关联成果与决策</DropdownMenuItem>
                </>
            ) : <DropdownMenuLabel>另存内容将长期保留，不关联临时对话</DropdownMenuLabel>}
        </DropdownMenuContent>
    );
}

export function SaveAnswerMenu({ message, trigger }: { message: AiMessageDto; trigger: React.ReactNode }) {
    const actions = useContext(ActionsContext);
    const [open, setOpen] = useState(false);
    if (!actions || !reusable(message) || !message.content.trim() || !isValidElement<Record<string, unknown>>(trigger)) return trigger;
    return (
        <DropdownMenu open={open} onOpenChange={setOpen}>
            <DropdownMenuTrigger render={trigger} />
            {open && <SaveOptions message={message} actions={actions} />}
        </DropdownMenu>
    );
}

function SavedItems({ save, actions, onClose }: {
    save: SelectionSave;
    actions: Actions;
    onClose: () => void;
}) {
    const { message, kind, text } = save;
    const memory = kind === "memory";
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent scrollable>
                <DialogHeader>
                    <DialogTitle>{memory ? "记忆与决定" : "关联成果与决策"}</DialogTitle>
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
                ) : (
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
    const [menu, setMenu] = useState<{ message: AiMessageDto; selection: AnswerSelection; anchor: DOMRect }>();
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
        setMenu(undefined);
        setSave(undefined);
        setDocumentOpen(undefined);
        setDocumentDrafts((drafts) => drafts.length ? [] : drafts);
    }, [scope, conversation?.id]);
    const comparisonAnswer = session.view.comparisonAnswer;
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
            comparisonAnswer,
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
            save: (kind, message, selection) => {
                const item = { scope, message, kind, start: selection?.start, end: selection?.end,
                    text: selection?.text ?? message.content };
                if (kind !== "document") {
                    setSave(item);
                    return;
                }
                const key = documentKey(item);
                setDocumentDrafts((drafts) => [
                    ...drafts.filter((draft) => documentKey(draft) !== key && currentSave(current.current, scope, draft, true)),
                    item,
                ]);
                setDocumentOpen(key);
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
    }, [scope, epoch, spaceId, historyEnabled, comparisonAnswer]);
    const close = () => setSave(undefined);
    const selected = currentSave(session, scope, save);
    const source = menu && session.messages.find((m) => m.id === menu.message.id);
    return (
        <ActionsContext.Provider value={actions}>
            <ImageBatchProvider session={session}>{children}</ImageBatchProvider>
            <SelectionActions
                includePrefix
                onAction={(action, selection, anchor) => {
                    const message = session.messages.find(
                        (m) => m.id === selection.messageId,
                    );
                    if (!message || !reusable(message)) return;
                    if (action === "save") {
                        if (anchor) setMenu({ message, selection, anchor });
                    } else actions.select(action, message, selection);
                }}
            />
            {menu && source && reusable(source) && source.content === menu.message.content && (
                <DropdownMenu open onOpenChange={(open) => { if (!open) setMenu(undefined); }}>
                    <SaveOptions message={source} actions={actions} selection={menu.selection} anchor={menu.anchor} />
                </DropdownMenu>
            )}
            {documentDrafts.map((item) => {
                const draft = currentSave(session, scope, item, true);
                if (!draft) return null;
                const key = documentKey(draft);
                return (
                    <SaveToNoteDialog
                        key={key}
                        open={documentOpen === key && !!currentSave(session, scope, item)}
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
                    <SavedItems save={selected} actions={actions} onClose={close} />
                ))}
        </ActionsContext.Provider>
    );
}
export function AnswerEvidence({ message }: { message: AiMessageDto }) {
    const actions = useContext(ActionsContext);
    const batches = useImageBatches();
    const live = batches?.byId.get(message.id);
    const images = live?.cells.length ? live.cells : imageCells(message);
    if (images?.length && (batches?.revoked.has(message.id) || images.some(part =>
        part.type !== "image-deleted" && batches?.revoked.has(part.taskId)))) return <p>图片已不可用。</p>;
    return (
        <>
            {!!images?.length && (
                <div className="image-message-grid">
                    {images.map((part, index) => part.type === "image-deleted" ? (
                        <span key={part.position ?? index + 1} className="image-progress" data-ask-image-state="deleted"
                            data-ask-position={part.position ?? index + 1}>{part.position ?? index + 1} · 图片已删除</span>
                    ) : <ImageMessage key={part.position} part={part} />)}
                </div>
            )}
            {message.parts?.map((part, index) => {
                if (part.type !== "image-proposal") return null;
                if (batches && message.createdAt <= batches.blockProposalsThrough)
                    return <p key={index}>建议已收起，避免重复提交。</p>;
                const proposalId = message.id + ":" + index;
                if (batches && message.createdAt <= batches.checkProposalsThrough) {
                    const busy = batches.historyState === "checking";
                    return <p key={proposalId} role="status">
                        {batches.historyState === "failed" ? "未能核实历史图片任务。" : "需先核实历史图片任务，避免重复提交。"}
                        <Button size="sm" variant="link" disabled={busy} onClick={() => batches.checkHistory(message.createdAt)}
                            data-ask-action="check-image-history">{busy ? "正在核实" : "核实历史任务"}</Button>
                    </p>;
                }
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
    const canUse = reusable(message) && !!message.content.trim() && !message.parts?.some((part) =>
        part.type === "image-result" || part.type === "image-deleted" ||
        part.type === "image-pending" || part.type === "image-failed");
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
            <DropdownMenu open={open} onOpenChange={setOpen}>
                <DropdownMenuTrigger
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
                </DropdownMenuTrigger>
                {open && (
                    <DropdownMenuContent align="end">
                        {assistant && canUse && can("chat", "send") && (
                            <DropdownMenuItem data-ask-action="side" onSelect={() => actions.select("side", message)}>
                                单独讨论
                            </DropdownMenuItem>
                        )}
                        {(!assistant || !canUse) && actions.history && can("chat", "write") && (
                            <DropdownMenuItem onSelect={() => actions.flag(message, { favorite: !message.favoriteAt })}>
                                {message.favoriteAt ? "取消收藏" : "收藏消息"}
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuItem disabled={!can("chat", "write")}
                            onSelect={() => actions.flag(message, { excluded: !message.excluded })}>
                            {message.excluded ? "恢复用于后续回答" : "不再用于后续回答"}
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                )}
            </DropdownMenu>
        </>
    );
}
