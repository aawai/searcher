import { useEffect, useMemo, useRef, useState } from "react";
import {
    ActionBarPrimitive,
    BranchPickerPrimitive,
    MessagePrimitive,
    useAui,
    useAuiState,
} from "@assistant-ui/react";
import {
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Copy,
    FileText,
    Pencil,
    X,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import type { AiMessageDto } from "./types.ts";
import {
    buildReferencedNotesMessage,
    type ParsedReferencedNote,
    parseReferencedNotesMessage,
} from "./referenced-notes.ts";

/** Non-editing user prompts taller than this threshold collapse by default. */
export const USER_PROMPT_COLLAPSE_HEIGHT = 240;

export function AskBranchPager({
    label,
    previousLabel,
    nextLabel,
}: {
    label: string;
    previousLabel: string;
    nextLabel: string;
}) {
    return (
        <BranchPickerPrimitive.Root
            className="ask-branch-pager"
            aria-label={label}
            hideWhenSingleBranch
        >
            <BranchPickerPrimitive.Previous asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="ask-branch-pager__btn"
                    aria-label={previousLabel}
                >
                    <ChevronLeft
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </Button>
            </BranchPickerPrimitive.Previous>
            <span className="ask-branch-pager__indicator">
                <BranchPickerPrimitive.Number /> /{" "}
                <BranchPickerPrimitive.Count />
            </span>
            <BranchPickerPrimitive.Next asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="ask-branch-pager__btn"
                    aria-label={nextLabel}
                >
                    <ChevronRight
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </Button>
            </BranchPickerPrimitive.Next>
        </BranchPickerPrimitive.Root>
    );
}

function UserMessageEditComposer({
    initialNotes,
    initialText,
}: {
    initialNotes: readonly ParsedReferencedNote[];
    initialText: string;
}) {
    const aui = useAui();
    const [editNotes, setEditNotes] = useState<ParsedReferencedNote[]>(() => [
        ...initialNotes,
    ]);
    const [editText, setEditText] = useState(initialText);

    const canSubmit = editText.trim().length > 0 || editNotes.length > 0;

    const handleSaveAndSend = () => {
        if (!canSubmit) return;
        const payload = buildReferencedNotesMessage(editNotes, editText);
        if (!payload) return;
        aui.composer.setText(payload);
        aui.composer.send();
    };

    return (
        <form
            className="ask-user-edit-wrap"
            onSubmit={(e) => {
                e.preventDefault();
                handleSaveAndSend();
            }}
        >
            {editNotes.length > 0 && (
                <div
                    className="ask-user-edit-notes"
                    aria-label="编辑时保留的引用笔记"
                >
                    {editNotes.map((note) => (
                        <span
                            key={note.id}
                            className="ask-user-ref-chip ask-user-ref-chip--editable"
                        >
                            <FileText
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span className="ask-user-ref-chip__title">
                                {note.title}
                            </span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="ask-user-ref-chip__remove"
                                aria-label={`移除引用笔记：${note.title}`}
                                onClick={() =>
                                    setEditNotes((prev) =>
                                        prev.filter((item) =>
                                            item.id !== note.id
                                        )
                                    )}
                            >
                                <X
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            </Button>
                        </span>
                    ))}
                </div>
            )}

            <Textarea
                aria-label="编辑提问内容"
                placeholder="编辑提问内容"
                className="ask-user-edit-textarea"
                rows={3}
                autoFocus
                value={editText}
                onValueChange={(next) => setEditText(next)}
                onKeyDown={(e) => {
                    if (e.key === "Escape") {
                        e.preventDefault();
                        aui.composer.cancel();
                    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        handleSaveAndSend();
                    }
                }}
            />

            <div className="ask-user-edit-actions">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => aui.composer.cancel()}
                >
                    取消
                </Button>
                <Button
                    type="submit"
                    variant="default"
                    size="sm"
                    disabled={!canSubmit}
                >
                    保存并发送
                </Button>
            </div>
        </form>
    );
}

export function SearcherUserMessage() {
    const rawMessage = useAuiState(
        (s) =>
            s.message?.metadata?.custom?.rawMessage as AiMessageDto | undefined,
    );
    const contentText = useAuiState((s) => {
        const content = s.message?.content;
        if (typeof content === "string") return content;
        if (Array.isArray(content)) {
            return content
                .filter((c: { type: string; text?: string }) =>
                    c.type === "text" && typeof c.text === "string"
                )
                .map((c: { text: string }) => c.text)
                .join("\n");
        }
        return "";
    });

    const editing = useAuiState((s) => s.message.composer.isEditing);
    const copied = useAuiState((s) => s.message.isCopied);
    const CopyIcon = copied ? Check : Copy;

    const messageText = rawMessage?.content ?? contentText;
    const parsed = useMemo(
        () => parseReferencedNotesMessage(messageText),
        [messageText],
    );

    const [notesExpanded, setNotesExpanded] = useState(false);
    const [promptExpanded, setPromptExpanded] = useState(false);
    const [isPromptOverflowing, setIsPromptOverflowing] = useState(false);
    const textRef = useRef<HTMLDivElement | null>(null);

    // Reset local UI disclosure when switching to a different message ID.
    useEffect(() => {
        setNotesExpanded(false);
        setPromptExpanded(false);
    }, [rawMessage?.id]);

    // Auto-expand collapsed prompt when entering edit mode.
    useEffect(() => {
        if (editing) {
            setPromptExpanded(true);
        }
    }, [editing]);

    // Measure non-editing prompt height to fold prompts taller than 240px.
    useEffect(() => {
        if (editing) return;
        const el = textRef.current;
        if (!el) {
            setIsPromptOverflowing(false);
            return;
        }
        const measure = () => {
            setIsPromptOverflowing(
                el.scrollHeight > USER_PROMPT_COLLAPSE_HEIGHT,
            );
        };
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [editing, parsed.userText]);

    // Extract attachments from parts if available
    const attachmentParts = (rawMessage?.parts ?? []).filter(
        (p) => p.type === "attachment",
    );

    const isCollapsed = !editing && isPromptOverflowing && !promptExpanded;
    const showTextBlock = !parsed.hasReferencedNotes ||
        parsed.userText.trim().length > 0;

    return (
        <MessagePrimitive.Root
            className="ask-user-msg-container"
            data-message-id={rawMessage?.id}
            aria-label="用户提问"
        >
            <div
                className={`ask-user-msg-bubble ${editing ? "is-editing" : ""}`}
            >
                <div className="ask-user-msg-bubble__layout">
                    <div className="ask-user-msg-bubble__main">
                        {/* Collapsible referenced notes header in read mode */}
                        {!editing && parsed.hasReferencedNotes && (
                            <div className="ask-user-ref-notes">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="ask-user-ref-notes__toggle"
                                    aria-expanded={notesExpanded}
                                    onClick={() =>
                                        setNotesExpanded((prev) => !prev)}
                                >
                                    <FileText
                                        size="1em"
                                        className="icon-sm ask-user-ref-notes__icon"
                                        aria-hidden="true"
                                    />
                                    <span className="ask-user-ref-notes__summary">
                                        引用了 {parsed.notes.length} 篇笔记
                                    </span>
                                    <span className="ask-user-ref-notes__titles">
                                        {parsed.notes.map((note) => (
                                            <span
                                                key={note.id}
                                                className="ask-user-ref-chip"
                                            >
                                                <span className="ask-user-ref-chip__title">
                                                    {note.title}
                                                </span>
                                            </span>
                                        ))}
                                    </span>
                                    <ChevronDown
                                        size="1em"
                                        className={`icon-sm ask-user-ref-notes__chevron ${
                                            notesExpanded ? "is-open" : ""
                                        }`}
                                        aria-hidden="true"
                                    />
                                </Button>

                                {notesExpanded && (
                                    <div className="ask-user-ref-notes__list">
                                        {parsed.notes.map((note) => (
                                            <div
                                                key={note.id}
                                                className="ask-user-ref-note-preview"
                                            >
                                                <div className="ask-user-ref-note-preview__head">
                                                    <span className="ask-user-ref-note-preview__index">
                                                        {note.index}
                                                    </span>
                                                    <span className="ask-user-ref-note-preview__title">
                                                        {note.title}
                                                    </span>
                                                    {note.truncated && (
                                                        <span className="ask-user-ref-note-preview__badge">
                                                            已截断
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="ask-user-ref-note-preview__body">
                                                    {note.body}
                                                </p>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Render attachments preview if present */}
                        {attachmentParts.length > 0 && (
                            <div className="ask-user-attachments">
                                {attachmentParts.map((part) => {
                                    if (part.type !== "attachment") return null;
                                    const isImg = part.mimeType.startsWith(
                                        "image/",
                                    );
                                    return (
                                        <div
                                            key={part.id}
                                            className="ask-user-attachment-chip"
                                        >
                                            {isImg && (part.data || part.url)
                                                ? (
                                                    <img
                                                        src={part.data ||
                                                            part.url}
                                                        alt={part.name}
                                                        width={20}
                                                        height={20}
                                                        className="ask-user-attachment-img"
                                                    />
                                                )
                                                : (
                                                    <FileText
                                                        size="1em"
                                                        className="icon-sm"
                                                        aria-hidden="true"
                                                    />
                                                )}
                                            <span className="ask-user-attachment-name">
                                                {part.name}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {editing
                            ? (
                                <UserMessageEditComposer
                                    initialNotes={parsed.notes}
                                    initialText={parsed.userText}
                                />
                            )
                            : showTextBlock && (
                                <>
                                    <div
                                        ref={textRef}
                                        className={`ask-user-text-wrap ${
                                            isCollapsed ? "is-collapsed" : ""
                                        }`}
                                    >
                                        <div className="ask-user-text">
                                            {parsed.hasReferencedNotes
                                                ? parsed.userText
                                                : <MessagePrimitive.Content />}
                                        </div>
                                    </div>
                                    {isPromptOverflowing && (
                                        <div className="ask-user-expand-row">
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                className="ask-user-expand-btn"
                                                aria-expanded={promptExpanded}
                                                onClick={() =>
                                                    setPromptExpanded((prev) =>
                                                        !prev
                                                    )}
                                            >
                                                {promptExpanded
                                                    ? "收起提问"
                                                    : "展开完整提问"}
                                            </Button>
                                        </div>
                                    )}
                                </>
                            )}
                    </div>

                    {/* Top-right isolated user action bar & branch navigation */}
                    {!editing && (
                        <div className="ask-user-footer">
                            <AskBranchPager
                                label="提问版本切换"
                                previousLabel="上一个提问版本"
                                nextLabel="下一个提问版本"
                            />

                            <ActionBarPrimitive.Root className="ask-user-actions">
                                <ActionBarPrimitive.Copy asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="ask-action-icon-btn"
                                        aria-label={copied ? "已复制" : "复制"}
                                    >
                                        <CopyIcon
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                    </Button>
                                </ActionBarPrimitive.Copy>

                                <ActionBarPrimitive.Edit asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="ask-action-icon-btn"
                                        aria-label="编辑提问"
                                    >
                                        <Pencil
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                    </Button>
                                </ActionBarPrimitive.Edit>
                            </ActionBarPrimitive.Root>
                        </div>
                    )}
                </div>
            </div>
        </MessagePrimitive.Root>
    );
}
