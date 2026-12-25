import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
    ActionBarPrimitive,
    BranchPickerPrimitive,
    MessagePrimitive,
    useAui,
    useAuiState,
} from "@assistant-ui/react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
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
import {
    ImagePreviewDialog,
    type ImagePreviewItem,
} from "./ImagePreviewDialog.tsx";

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
            className="ask-branch-pager inline-flex items-center gap-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums"
            aria-label={label}
            hideWhenSingleBranch
        >
            <BranchPickerPrimitive.Previous asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="ask-branch-pager__btn text-[var(--muted)]"
                    aria-label={previousLabel}
                >
                    <ChromeIcon
                        name="chevron-left"
                        fallback={ChevronLeft}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </Button>
            </BranchPickerPrimitive.Previous>
            <span className="ask-branch-pager__indicator px-1">
                <BranchPickerPrimitive.Number /> /{" "}
                <BranchPickerPrimitive.Count />
            </span>
            <BranchPickerPrimitive.Next asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="ask-branch-pager__btn text-[var(--muted)]"
                    aria-label={nextLabel}
                >
                    <ChromeIcon
                        name="chevron-right"
                        fallback={ChevronRight}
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
            className="ask-user-edit-wrap flex w-full min-w-0 flex-col gap-2"
            onSubmit={(e) => {
                e.preventDefault();
                handleSaveAndSend();
            }}
        >
            {editNotes.length > 0 && (
                <div
                    className="ask-user-edit-notes inline-flex min-w-0 flex-wrap items-center gap-1"
                    aria-label="编辑时保留的引用文档"
                >
                    {editNotes.map((note) => (
                        <span
                            key={note.id}
                            className="ask-user-ref-chip ask-user-ref-chip--editable inline-flex min-h-[var(--control-compact-height)] max-w-[220px] items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--border)] bg-[var(--surface)] pr-[3px] pl-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--foreground)]"
                        >
                            <ChromeIcon
                                name="file-text"
                                fallback={FileText}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span className="ask-user-ref-chip__title min-w-0 truncate">
                                {note.title}
                            </span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="ask-user-ref-chip__remove h-5 min-h-5 w-5 min-w-5 shrink-0 rounded-[var(--radius-pill)] text-[var(--muted)]"
                                aria-label={`移除引用文档：${note.title}`}
                                onClick={() =>
                                    setEditNotes((prev) =>
                                        prev.filter((item) =>
                                            item.id !== note.id
                                        )
                                    )}
                            >
                                <ChromeIcon
                                    name="close"
                                    fallback={X}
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
                placeholder="输入问题…"
                className="ask-user-edit-textarea resize-y"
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

            <div className="ask-user-edit-actions flex justify-end gap-2">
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
                    发送
                </Button>
            </div>
        </form>
    );
}

export const SearcherUserMessage = memo(function SearcherUserMessage() {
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
    const [previewIndex, setPreviewIndex] = useState<number | null>(null);
    const textRef = useRef<HTMLDivElement | null>(null);

    // Reset local UI disclosure when switching to a different message ID.
    useEffect(() => {
        setNotesExpanded(false);
        setPromptExpanded(false);
        setPreviewIndex(null);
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
    const attachmentParts = useMemo(
        () => (rawMessage?.parts ?? []).filter((p) => p.type === "attachment"),
        [rawMessage?.parts],
    );
    const imageAttachments = useMemo<ImagePreviewItem[]>(
        () =>
            attachmentParts.flatMap((part) => {
                if (part.type !== "attachment") return [];
                const src = part.data || part.url;
                if (!part.mimeType.startsWith("image/") || !src) return [];
                return [{ id: part.id, src, name: part.name }];
            }),
        [attachmentParts],
    );

    const isCollapsed = !editing && isPromptOverflowing && !promptExpanded;
    const showTextBlock = !parsed.hasReferencedNotes ||
        parsed.userText.trim().length > 0;
    const showBubble = editing || attachmentParts.length > 0 || showTextBlock;

    return (
        <MessagePrimitive.Root
            className="ask-user-msg-container relative mx-auto flex w-full flex-col items-end"
            data-message-id={rawMessage?.id}
            aria-label="用户提问"
        >
            {/* Collapsible referenced notes chips right-aligned above the bubble in read mode */}
            {!editing && parsed.hasReferencedNotes && (
                <div className="ask-user-ref-notes mb-1.5 flex min-w-0 flex-col items-end gap-2">
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ask-user-ref-notes__toggle"
                        aria-expanded={notesExpanded}
                        onClick={() => setNotesExpanded((prev) => !prev)}
                    >
                        <ChromeIcon
                            name="file-text"
                            fallback={FileText}
                            size="1em"
                            className="icon-sm ask-user-ref-notes__icon shrink-0 text-[var(--muted)]"
                            aria-hidden="true"
                        />
                        <span className="ask-user-ref-notes__summary shrink-0 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--foreground)]">
                            引用 {parsed.notes.length} 篇文档
                        </span>
                        <span className="ask-user-ref-notes__titles inline-flex min-w-0 flex-wrap items-center gap-1">
                            {parsed.notes.map((note) => (
                                <span
                                    key={note.id}
                                    className="ask-user-ref-chip inline-flex max-w-[220px] items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--surface-chip)] px-[7px] py-px text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--foreground)]"
                                >
                                    <span className="ask-user-ref-chip__title min-w-0 truncate">
                                        {note.title}
                                    </span>
                                </span>
                            ))}
                        </span>
                        <ChromeIcon
                            name="chevron-down"
                            fallback={ChevronDown}
                            size="1em"
                            className={`icon-sm ask-user-ref-notes__chevron ml-0.5 shrink-0 text-[var(--muted)] ${
                                notesExpanded ? "is-open" : ""
                            }`}
                            aria-hidden="true"
                        />
                    </Button>

                    {notesExpanded && (
                        <div className="ask-user-ref-notes__list flex w-full flex-col gap-2 rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2.5 text-left">
                            {parsed.notes.map((note) => (
                                <div
                                    key={note.id}
                                    className="ask-user-ref-note-preview flex min-w-0 flex-col gap-1"
                                >
                                    <div className="ask-user-ref-note-preview__head flex min-w-0 items-center gap-1.5 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                        <span className="ask-user-ref-note-preview__index inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--surface-chip)] px-1 font-mono text-[var(--muted)] tabular-nums">
                                            {note.index}
                                        </span>
                                        <span className="ask-user-ref-note-preview__title min-w-0 truncate font-medium text-[var(--foreground)]">
                                            {note.title}
                                        </span>
                                        {note.truncated && (
                                            <span className="ask-user-ref-note-preview__badge shrink-0 rounded-[var(--radius-pill)] bg-[var(--surface-chip)] px-1.5 text-[var(--muted)]">
                                                已截断
                                            </span>
                                        )}
                                    </div>
                                    <p className="ask-user-ref-note-preview__body m-0 max-h-[120px] overflow-y-auto text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] [overflow-wrap:anywhere] whitespace-pre-wrap text-[var(--muted)]">
                                        {note.body}
                                    </p>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {showBubble && (
                <div
                    className={`ask-user-msg-bubble ${
                        editing ? "is-editing" : ""
                    }`}
                >
                    {/* Render attachments preview if present */}
                    {attachmentParts.length > 0 && (
                        <div className="ask-user-attachments flex flex-wrap gap-2">
                            {attachmentParts.map((part) => {
                                if (part.type !== "attachment") return null;
                                const src = part.data || part.url;
                                const isImg = part.mimeType.startsWith(
                                    "image/",
                                );
                                if (isImg && src) {
                                    const imageIdx = imageAttachments.findIndex(
                                        (item) => item.id === part.id,
                                    );
                                    return (
                                        <button
                                            key={part.id}
                                            type="button"
                                            className="ask-user-attachment-chip ask-user-attachment-chip--image inline-flex max-w-full items-center gap-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                            aria-label={`预览图片：${part.name}`}
                                            onClick={() =>
                                                setPreviewIndex(
                                                    imageIdx >= 0
                                                        ? imageIdx
                                                        : 0,
                                                )}
                                        >
                                            <img
                                                src={src}
                                                alt={part.name}
                                                width={20}
                                                height={20}
                                                className="ask-user-attachment-img h-[var(--icon-lg)] w-[var(--icon-lg)] shrink-0 rounded-[var(--radius-inline-code)] object-cover"
                                            />
                                            <span className="ask-user-attachment-name min-w-0 truncate">
                                                {part.name}
                                            </span>
                                        </button>
                                    );
                                }
                                return (
                                    <div
                                        key={part.id}
                                        className="ask-user-attachment-chip inline-flex max-w-full items-center gap-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                    >
                                        <ChromeIcon
                                            name="file-text"
                                            fallback={FileText}
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span className="ask-user-attachment-name min-w-0 truncate">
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
                                    className={`ask-user-text-wrap relative min-w-0 ${
                                        isCollapsed ? "is-collapsed" : ""
                                    }`}
                                >
                                    <div className="ask-user-text text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-normal [overflow-wrap:anywhere] whitespace-pre-wrap select-text">
                                        {parsed.hasReferencedNotes
                                            ? parsed.userText
                                            : <MessagePrimitive.Content />}
                                    </div>
                                </div>
                                {isPromptOverflowing && (
                                    <div className="ask-user-expand-row mt-1 flex items-center">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="ask-user-expand-btn -ml-2 min-h-[var(--control-compact-height)] px-2 text-[length:var(--font-metadata-size)] font-medium text-[var(--muted)]"
                                            aria-expanded={promptExpanded}
                                            onClick={() =>
                                                setPromptExpanded((prev) =>
                                                    !prev
                                                )}
                                        >
                                            {promptExpanded ? "收起" : "展开"}
                                        </Button>
                                    </div>
                                )}
                            </>
                        )}
                </div>
            )}

            {/* User message action bar & branch navigation below bubble, right-aligned */}
            <div className="ask-user-footer mt-1 flex min-h-[var(--control-compact-height)] items-center justify-end gap-2">
                <AskBranchPager
                    label="提问版本切换"
                    previousLabel="上一个提问版本"
                    nextLabel="下一个提问版本"
                />

                <ActionBarPrimitive.Root className="ask-user-actions flex items-center gap-1">
                    <ActionBarPrimitive.Copy asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="ask-action-icon-btn text-[var(--muted)]"
                            aria-label={copied ? "已复制" : "复制"}
                        >
                            <ChromeIcon
                                name={copied ? "check" : "copy"}
                                fallback={CopyIcon}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                    </ActionBarPrimitive.Copy>

                    {!editing && (
                        <ActionBarPrimitive.Edit asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="ask-action-icon-btn text-[var(--muted)]"
                                aria-label="编辑提问"
                            >
                                <ChromeIcon
                                    name="pencil"
                                    fallback={Pencil}
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            </Button>
                        </ActionBarPrimitive.Edit>
                    )}
                </ActionBarPrimitive.Root>
            </div>
            {imageAttachments.length > 0 && (
                <ImagePreviewDialog
                    open={previewIndex !== null}
                    onOpenChange={(nextOpen) => {
                        if (!nextOpen) setPreviewIndex(null);
                    }}
                    images={imageAttachments}
                    initialIndex={previewIndex ?? 0}
                />
            )}
        </MessagePrimitive.Root>
    );
});
