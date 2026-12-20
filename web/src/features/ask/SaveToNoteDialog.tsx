import { useCallback, useEffect, useId, useState } from "react";
import { CheckCircle2, FileText } from "lucide-react";
import {
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentDto,
    type DocumentSummaryDto,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from "../../components/ui/tabs.tsx";
import type { SourceCitation } from "./types.ts";
import {
    appendAiAnswerToNote,
    createNoteFromAiAnswer,
    deriveSuggestedNoteTitle,
    fetchRecentNotes,
    formatSaveToNoteError,
    type SaveToNoteMode,
} from "./save-to-note.ts";

export interface SaveToNoteDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    content: string;
    sources?: readonly SourceCitation[];
    suggestedTitle?: string;
    onOpenDocument: (documentId: string) => void;
}

interface SavedNoteResult {
    document: DocumentDto;
    mode: SaveToNoteMode;
}

export function SaveToNoteDialog({
    open,
    onOpenChange,
    content,
    sources = [],
    suggestedTitle,
    onOpenDocument,
}: SaveToNoteDialogProps) {
    const titleInputId = useId();
    const [mode, setMode] = useState<SaveToNoteMode>("create");
    const [title, setTitle] = useState("");
    const [recentNotes, setRecentNotes] = useState<DocumentSummaryDto[]>([]);
    const [recentLoaded, setRecentLoaded] = useState(false);
    const [loadingRecent, setLoadingRecent] = useState(false);
    const [recentError, setRecentError] = useState<string | null>(null);
    const [selectedDocumentId, setSelectedDocumentId] = useState<string>("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [savedResult, setSavedResult] = useState<SavedNoteResult | null>(
        null,
    );

    const loadRecentNotes = useCallback(async () => {
        setLoadingRecent(true);
        setRecentError(null);
        try {
            const items = await fetchRecentNotes(30);
            setRecentNotes(items);
            setRecentLoaded(true);
            setSelectedDocumentId((prev) =>
                prev && items.some((doc) => doc.id === prev)
                    ? prev
                    : (items[0]?.id ?? "")
            );
        } catch (err) {
            setRecentError(
                err instanceof Error && err.message
                    ? err.message
                    : "加载最近笔记失败，请重试。",
            );
        } finally {
            setLoadingRecent(false);
        }
    }, []);

    useEffect(() => {
        if (!open) return;
        setMode("create");
        setTitle(deriveSuggestedNoteTitle(content, suggestedTitle));
        setRecentLoaded(false);
        setRecentError(null);
        setError(null);
        setSavedResult(null);
        setSubmitting(false);
    }, [open, content, suggestedTitle]);

    useEffect(() => {
        if (!open || mode !== "append" || recentLoaded || loadingRecent) return;
        void loadRecentNotes();
    }, [open, mode, recentLoaded, loadingRecent, loadRecentNotes]);

    const hasContent = content.trim().length > 0;
    const sourceCount = sources.length;
    const canSubmit = !submitting && hasContent &&
        (mode === "create" || selectedDocumentId.length > 0);

    function handleModeChange(nextValue: unknown) {
        if (nextValue !== "create" && nextValue !== "append") return;
        setMode(nextValue);
        setError(null);
    }

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (!canSubmit) return;
        setSubmitting(true);
        setError(null);
        try {
            const document = mode === "create"
                ? await createNoteFromAiAnswer({ title, content, sources })
                : await appendAiAnswerToNote({
                    documentId: selectedDocumentId,
                    content,
                    sources,
                });
            setSavedResult({ document, mode });
        } catch (err) {
            setError(formatSaveToNoteError(err, mode));
        } finally {
            setSubmitting(false);
        }
    }

    function handleOpenSavedNote() {
        if (!savedResult) return;
        const documentId = savedResult.document.id;
        onOpenChange(false);
        onOpenDocument(documentId);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="ask-save-note-dialog">
                <DialogHeader>
                    <DialogTitle>存为笔记</DialogTitle>
                </DialogHeader>

                {savedResult
                    ? (
                        <>
                            <div
                                className="ask-save-note-dialog__success flex items-start gap-3 rounded bg-[var(--surface-soft)] px-4 py-3"
                                role="status"
                                aria-live="polite"
                            >
                                <CheckCircle2
                                    size="1em"
                                    className="icon-md ask-save-note-dialog__success-icon mt-0.5 shrink-0 text-[var(--accent)]"
                                    aria-hidden="true"
                                />
                                <div className="ask-save-note-dialog__success-body flex min-w-0 flex-col gap-1">
                                    <p className="ask-save-note-dialog__success-title m-0 text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium text-[var(--foreground)]">
                                        {savedResult.mode === "create"
                                            ? "已存为新笔记"
                                            : "已追加到笔记"}
                                    </p>
                                    <p
                                        className="ask-save-note-dialog__success-doc m-0 truncate text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                        title={savedResult.document
                                            .displayTitle}
                                    >
                                        {savedResult.document.displayTitle}
                                    </p>
                                </div>
                            </div>

                            <DialogFooter>
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => onOpenChange(false)}
                                >
                                    关闭
                                </Button>
                                <Button
                                    type="button"
                                    variant="default"
                                    onClick={handleOpenSavedNote}
                                >
                                    <FileText size="1em" className="icon-sm" />
                                    打开笔记
                                </Button>
                            </DialogFooter>
                        </>
                    )
                    : (
                        <form
                            className="ask-save-note-dialog__form flex flex-col gap-3"
                            onSubmit={handleSubmit}
                        >
                            <Tabs
                                value={mode}
                                onValueChange={handleModeChange}
                                className="ask-save-note-dialog__tabs w-full"
                            >
                                <TabsList className="ask-save-note-dialog__tabs-list w-full">
                                    <TabsTrigger value="create">
                                        新建笔记
                                    </TabsTrigger>
                                    <TabsTrigger value="append">
                                        追加到笔记
                                    </TabsTrigger>
                                </TabsList>

                                <TabsContent value="create">
                                    <div className="ask-save-note-dialog__field flex flex-col gap-2 pt-2">
                                        <label
                                            htmlFor={titleInputId}
                                            className="ask-save-note-dialog__label text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--foreground)]"
                                        >
                                            标题
                                        </label>
                                        <Input
                                            id={titleInputId}
                                            value={title}
                                            onChange={(e) =>
                                                setTitle(e.target.value)}
                                            maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                                            placeholder="标题"
                                            disabled={submitting}
                                            autoFocus
                                        />
                                        {sourceCount > 0 && (
                                            <p className="ask-save-note-dialog__hint m-0 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                {`将附带 ${sourceCount} 条参考来源`}
                                            </p>
                                        )}
                                    </div>
                                </TabsContent>

                                <TabsContent value="append">
                                    <div className="ask-save-note-dialog__field flex flex-col gap-2 pt-2">
                                        {loadingRecent
                                            ? (
                                                <div
                                                    className="ask-save-note-dialog__state flex flex-col items-center gap-2 rounded bg-[var(--surface-soft)] px-3 py-5 text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                                    role="status"
                                                >
                                                    加载中…
                                                </div>
                                            )
                                            : recentError
                                            ? (
                                                <div className="ask-save-note-dialog__state flex flex-col items-center gap-2 rounded bg-[var(--surface-soft)] px-3 py-5 text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                    <span>{recentError}</span>
                                                    <Button
                                                        type="button"
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() =>
                                                            void loadRecentNotes()}
                                                    >
                                                        重试
                                                    </Button>
                                                </div>
                                            )
                                            : recentNotes.length === 0
                                            ? (
                                                <div className="ask-save-note-dialog__state flex flex-col items-center gap-2 rounded bg-[var(--surface-soft)] px-3 py-5 text-center text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                    暂无笔记
                                                </div>
                                            )
                                            : (
                                                <div className="ask-save-note-dialog__recent-wrap max-h-[min(240px,40dvh)] overflow-y-auto p-0.5">
                                                    <RadioGroup
                                                        variant="rows"
                                                        aria-label="选择目标笔记"
                                                        value={selectedDocumentId}
                                                        onValueChange={(
                                                            val,
                                                        ) => {
                                                            if (
                                                                typeof val ===
                                                                    "string"
                                                            ) {
                                                                setSelectedDocumentId(
                                                                    val,
                                                                );
                                                                setError(null);
                                                            }
                                                        }}
                                                    >
                                                        {recentNotes.map((
                                                            doc,
                                                        ) => {
                                                            const meta = [
                                                                doc
                                                                    .notebookName,
                                                                doc.snippet,
                                                            ].filter(Boolean)
                                                                .join(" · ");
                                                            return (
                                                                <RadioGroupItem
                                                                    key={doc.id}
                                                                    value={doc
                                                                        .id}
                                                                    className="ask-save-note-dialog__recent-item flex w-full items-start gap-2 text-left"
                                                                >
                                                                    <span className="ask-save-note-dialog__recent-meta flex min-w-0 flex-1 flex-col gap-0.5">
                                                                        <span
                                                                            className="ask-save-note-dialog__recent-title truncate text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium text-[var(--foreground)]"
                                                                            title={doc
                                                                                .displayTitle}
                                                                        >
                                                                            {doc
                                                                                .displayTitle}
                                                                        </span>
                                                                        {meta &&
                                                                            (
                                                                                <span className="ask-save-note-dialog__recent-snippet truncate text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                                                    {meta}
                                                                                </span>
                                                                            )}
                                                                    </span>
                                                                </RadioGroupItem>
                                                            );
                                                        })}
                                                    </RadioGroup>
                                                </div>
                                            )}

                                        {sourceCount > 0 && (
                                            <p className="ask-save-note-dialog__hint m-0 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                {`追加至文末并附带 ${sourceCount} 条参考来源`}
                                            </p>
                                        )}
                                    </div>
                                </TabsContent>
                            </Tabs>

                            {error && (
                                <p
                                    className="ask-save-note-dialog__error m-0 rounded px-3 py-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--danger)]"
                                    role="alert"
                                >
                                    {error}
                                </p>
                            )}

                            <DialogFooter>
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => onOpenChange(false)}
                                    disabled={submitting}
                                >
                                    取消
                                </Button>
                                <Button
                                    type="submit"
                                    variant="default"
                                    disabled={!canSubmit}
                                >
                                    {submitting
                                        ? "保存中…"
                                        : mode === "create"
                                        ? "创建"
                                        : "追加"}
                                </Button>
                            </DialogFooter>
                        </form>
                    )}
            </DialogContent>
        </Dialog>
    );
}
