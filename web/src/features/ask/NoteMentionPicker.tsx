import { useEffect, useId, useRef, useState } from "react";
import {
    Listbox,
    ListboxItem,
    ListboxItemIndicator,
} from "@ui-sdk/react/listbox";
import { AtSign, Check, FileText, Search } from "lucide-react";
import type {
    DocumentDto,
    DocumentPageDto,
    DocumentSummaryDto,
} from "@shared/documents.ts";
import { api } from "../../lib/api.ts";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "../../components/ui/popover.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";

// Exception (Bundler-only asset):
void import("./note-mention-picker.css");

/** Maximum number of notes that can be referenced in a single message. */
export const MAX_MENTIONED_NOTES = 3;

/** Maximum characters included from each referenced note body. */
export const MAX_MENTION_NOTE_CHARS = 6_000;

export interface MentionedNoteItem {
    id: string;
    displayTitle: string;
    snippet?: string;
}

export interface AskNoteHandoffState {
    noteHandoff: {
        id: number;
        note: MentionedNoteItem;
        draft?: string;
    };
}

export interface ResolvedNoteMention {
    id: string;
    title: string;
    body: string;
    truncated: boolean;
}

export type NoteMentionFetcher = <T>(path: string) => Promise<T>;

const defaultFetcher: NoteMentionFetcher = <T,>(path: string) => api<T>(path);

/**
 * Truncates a note body to a safe character budget so referenced notes
 * do not blow up the prompt context window.
 */
export function truncateNoteBody(
    body: string,
    maxChars = MAX_MENTION_NOTE_CHARS,
): { text: string; truncated: boolean } {
    if (body.length <= maxChars) {
        return { text: body, truncated: false };
    }
    return {
        text: body.slice(0, maxChars),
        truncated: true,
    };
}

/**
 * Formats resolved notes and the user's question into a single structured message.
 */
export function formatMentionedNotesMessage(
    notes: readonly ResolvedNoteMention[],
    userMessage: string,
): string {
    const trimmedMessage = userMessage.trim();
    if (notes.length === 0) return trimmedMessage;

    const blocks = notes.map((note, idx) => {
        const header = `[引用笔记 ${idx + 1}] ${note.title}`;
        const body = note.body.trim();
        const suffix = note.truncated
            ? `\n[内容已截断，仅包含前 ${MAX_MENTION_NOTE_CHARS} 字符]`
            : "";
        return `${header}\n${body || "（空笔记）"}${suffix}`;
    });

    const contextBlock = `<referenced_notes>\n${
        blocks.join("\n\n---\n\n")
    }\n</referenced_notes>`;

    return trimmedMessage ? `${contextBlock}\n\n${trimmedMessage}` : contextBlock;
}

/**
 * Fetches full bodies for the selected notes (capped at MAX_MENTIONED_NOTES)
 * and truncates each body to MAX_MENTION_NOTE_CHARS.
 */
export async function fetchMentionedNoteBodies(
    notes: readonly MentionedNoteItem[],
    fetcher: NoteMentionFetcher = defaultFetcher,
    maxChars = MAX_MENTION_NOTE_CHARS,
): Promise<ResolvedNoteMention[]> {
    const capped = notes.slice(0, MAX_MENTIONED_NOTES);
    const results = await Promise.all(
        capped.map(async (note) => {
            const detail = await fetcher<DocumentDto>(
                `/api/documents/${encodeURIComponent(note.id)}`,
            );
            const { text, truncated } = truncateNoteBody(
                detail.body ?? "",
                maxChars,
            );
            return {
                id: detail.id,
                title: detail.displayTitle || note.displayTitle || "无标题文档",
                body: text,
                truncated,
            };
        }),
    );
    return results;
}

export interface NoteMentionPickerProps {
    selectedNotes: readonly MentionedNoteItem[];
    onToggleNote: (note: MentionedNoteItem) => void;
    disabled?: boolean;
    maxNotes?: number;
    defaultOpen?: boolean;
    popoverAnchor?: HTMLElement | null;
    fetcher?: NoteMentionFetcher;
}

export function NoteMentionPicker({
    selectedNotes,
    onToggleNote,
    disabled = false,
    maxNotes = MAX_MENTIONED_NOTES,
    defaultOpen = false,
    popoverAnchor = null,
    fetcher = defaultFetcher,
}: NoteMentionPickerProps) {
    const [open, setOpen] = useState(defaultOpen);
    const [query, setQuery] = useState("");
    const [items, setItems] = useState<DocumentSummaryDto[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const searchInputId = useId();
    const requestSeqRef = useRef(0);

    const selectedIds = new Set(selectedNotes.map((n) => n.id));
    const atLimit = selectedNotes.length >= maxNotes;

    useEffect(() => {
        if (!open) return;

        const trimmed = query.trim();
        const seq = ++requestSeqRef.current;
        const delay = trimmed ? 200 : 0;

        const timer = setTimeout(() => {
            setLoading(true);
            setError(null);
            const endpoint = trimmed
                ? `/api/documents/search?q=${encodeURIComponent(trimmed)}&limit=10`
                : "/api/documents?scope=recent&limit=8";

            void fetcher<DocumentPageDto>(endpoint)
                .then((page) => {
                    if (requestSeqRef.current !== seq) return;
                    setItems((page.items ?? []).filter((item) => !item.isLocked));
                    setLoading(false);
                })
                .catch((err: unknown) => {
                    if (requestSeqRef.current !== seq) return;
                    setItems([]);
                    setError(
                        err instanceof Error ? err.message : "加载文档列表失败",
                    );
                    setLoading(false);
                });
        }, delay);

        return () => {
            clearTimeout(timer);
        };
    }, [open, query, fetcher]);

    const handleOpenChange = (nextOpen: boolean) => {
        setOpen(nextOpen);
        if (!nextOpen) {
            setQuery("");
            setError(null);
        }
    };

    return (
        <Popover open={open} onOpenChange={handleOpenChange}>
            <Tooltip>
                <TooltipTrigger
                    render={
                        <PopoverTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    disabled={disabled}
                                    className="ask-composer__icon-btn"
                                    aria-label="引用文档"
                                />
                            }
                        />
                    }
                >
                    <ChromeIcon
                        name="at-sign"
                        fallback={AtSign}
                        size="1em"
                        className="icon-md"
                        aria-hidden="true"
                    />
                </TooltipTrigger>
                <TooltipContent>引用文档</TooltipContent>
            </Tooltip>

            <PopoverContent
                side="top"
                align="start"
                sideOffset={8}
                collisionPadding={12}
                anchor={popoverAnchor ?? undefined}
                className="note-mention-popover flex flex-col gap-2 p-2"
                aria-label="选择要引用的文档"
            >
                <div className="note-mention-popover__header flex items-center justify-between gap-2 px-1">
                    <span className="note-mention-popover__count text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums">
                        {selectedNotes.length}/{maxNotes}
                    </span>
                </div>

                <div className="note-mention-popover__search relative flex items-center">
                    <Search
                        size="1em"
                        className="icon-sm note-mention-popover__search-icon pointer-events-none absolute left-2 text-[var(--muted)]"
                        aria-hidden="true"
                    />
                    <label className="sr-only" htmlFor={searchInputId}>
                        搜索文档
                    </label>
                    <Input
                        id={searchInputId}
                        type="search"
                        variant="search"
                        value={query}
                        onValueChange={setQuery}
                        placeholder="搜索文档…"
                        className="note-mention-popover__search-input w-full"
                        autoFocus
                    />
                </div>

                {loading && (
                    <div
                        className="note-mention-popover__status px-2 py-4 text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                        role="status"
                    >
                        加载中…
                    </div>
                )}

                {!loading && error && (
                    <div
                        className="note-mention-popover__status is-error px-2 py-4 text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--danger)]"
                        role="alert"
                    >
                        {error}
                    </div>
                )}

                {!loading && !error && items.length === 0 && (
                    <div className="note-mention-popover__status px-2 py-4 text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                        {query.trim() ? "无匹配文档" : "暂无文档"}
                    </div>
                )}

                {!loading && !error && items.length > 0 && (
                    <Listbox
                        multiple
                        className="note-mention-popover__list flex max-h-[240px] flex-col gap-0.5 overflow-y-auto"
                        aria-label="文档列表"
                        value={items
                            .filter((doc) => selectedIds.has(doc.id))
                            .map((doc) => doc.id)}
                        onValueChange={(nextIds) => {
                            const nextSet = new Set(nextIds);
                            const byId = new Map(
                                items.map((doc) => [doc.id, doc]),
                            );
                            let remainingSlots = maxNotes -
                                selectedNotes.length;
                            for (const doc of items) {
                                const wasSelected = selectedIds.has(doc.id);
                                const isNowSelected = nextSet.has(doc.id);
                                if (wasSelected && !isNowSelected) {
                                    remainingSlots += 1;
                                    onToggleNote({
                                        id: doc.id,
                                        displayTitle: doc.displayTitle ||
                                            "无标题文档",
                                        snippet: doc.snippet,
                                    });
                                }
                            }
                            for (const id of nextIds) {
                                if (selectedIds.has(id)) continue;
                                if (remainingSlots <= 0) break;
                                const doc = byId.get(id);
                                if (!doc) continue;
                                remainingSlots -= 1;
                                onToggleNote({
                                    id: doc.id,
                                    displayTitle: doc.displayTitle ||
                                        "无标题文档",
                                    snippet: doc.snippet,
                                });
                            }
                        }}
                    >
                        {items.map((doc) => {
                            const isSelected = selectedIds.has(doc.id);
                            const itemDisabled = !isSelected && atLimit;
                            return (
                                <ListboxItem
                                    key={doc.id}
                                    value={doc.id}
                                    disabled={itemDisabled}
                                    className={`note-mention-popover__item flex w-full cursor-pointer items-start gap-2 border-0 bg-transparent p-2 text-left ${
                                        isSelected ? "is-selected" : ""
                                    }`}
                                >
                                    <FileText
                                        size="1em"
                                        className="icon-sm note-mention-popover__item-icon mt-0.5 shrink-0 text-[var(--muted)]"
                                        aria-hidden="true"
                                    />
                                    <span className="note-mention-popover__item-body flex min-w-0 flex-1 flex-col gap-0.5">
                                        <span className="note-mention-popover__item-title truncate text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium">
                                            {doc.displayTitle || "无标题文档"}
                                        </span>
                                        {doc.snippet && (
                                            <span className="note-mention-popover__item-snippet truncate text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                {doc.snippet}
                                            </span>
                                        )}
                                    </span>
                                    <ListboxItemIndicator className="note-mention-popover__item-check mt-0.5 shrink-0 text-[var(--accent)]">
                                        <Check
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                    </ListboxItemIndicator>
                                </ListboxItem>
                            );
                        })}
                    </Listbox>
                )}
            </PopoverContent>
        </Popover>
    );
}
