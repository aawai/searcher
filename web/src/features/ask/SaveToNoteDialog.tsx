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
    DialogDescription,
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
            if (mode === "create") {
                const document = await createNoteFromAiAnswer({
                    title,
                    content,
                    sources,
                });
                setSavedResult({ document, mode: "create" });
            } else {
                const document = await appendAiAnswerToNote({
                    documentId: selectedDocumentId,
                    content,
                    sources,
                });
                setSavedResult({ document, mode: "append" });
            }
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
                    <DialogDescription>
                        {savedResult
                            ? "AI 回复已保存到笔记库。"
                            : "将当前 AI 回复保存为新笔记，或追加到最近编辑的笔记末尾。"}
                    </DialogDescription>
                </DialogHeader>

                {savedResult
                    ? (
                        <>
                            <div
                                className="ask-save-note-dialog__success"
                                role="status"
                                aria-live="polite"
                            >
                                <CheckCircle2
                                    size="1em"
                                    className="icon-md ask-save-note-dialog__success-icon"
                                    aria-hidden="true"
                                />
                                <div className="ask-save-note-dialog__success-body">
                                    <p className="ask-save-note-dialog__success-title">
                                        {savedResult.mode === "create"
                                            ? "已存为新笔记"
                                            : "已追加到笔记"}
                                    </p>
                                    <p
                                        className="ask-save-note-dialog__success-doc"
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
                            className="ask-save-note-dialog__form"
                            onSubmit={handleSubmit}
                        >
                            <Tabs
                                value={mode}
                                onValueChange={handleModeChange}
                                className="ask-save-note-dialog__tabs"
                            >
                                <TabsList className="ask-save-note-dialog__tabs-list">
                                    <TabsTrigger value="create">
                                        新建笔记
                                    </TabsTrigger>
                                    <TabsTrigger value="append">
                                        追加到已有笔记
                                    </TabsTrigger>
                                </TabsList>

                                <TabsContent value="create">
                                    <div className="ask-save-note-dialog__field">
                                        <label
                                            htmlFor={titleInputId}
                                            className="ask-save-note-dialog__label"
                                        >
                                            笔记标题
                                        </label>
                                        <Input
                                            id={titleInputId}
                                            value={title}
                                            onChange={(e) =>
                                                setTitle(e.target.value)}
                                            maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                                            placeholder="输入笔记标题…"
                                            disabled={submitting}
                                            autoFocus
                                        />
                                        <p className="ask-save-note-dialog__hint">
                                            {sourceCount > 0
                                                ? `将保存回复正文，并在文末附加 ${sourceCount} 条参考来源。`
                                                : "将保存当前 AI 回复的 Markdown 正文。"}
                                        </p>
                                    </div>
                                </TabsContent>

                                <TabsContent value="append">
                                    <div className="ask-save-note-dialog__field">
                                        <span className="ask-save-note-dialog__label">
                                            选择最近笔记
                                        </span>

                                        {loadingRecent
                                            ? (
                                                <div
                                                    className="ask-save-note-dialog__state"
                                                    role="status"
                                                >
                                                    正在加载最近笔记…
                                                </div>
                                            )
                                            : recentError
                                            ? (
                                                <div className="ask-save-note-dialog__state">
                                                    <span>{recentError}</span>
                                                    <Button
                                                        type="button"
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() =>
                                                            void loadRecentNotes()}
                                                    >
                                                        重试加载
                                                    </Button>
                                                </div>
                                            )
                                            : recentNotes.length === 0
                                            ? (
                                                <div className="ask-save-note-dialog__state">
                                                    暂无最近笔记，可先切换到「新建笔记」。
                                                </div>
                                            )
                                            : (
                                                <div className="ask-save-note-dialog__recent-wrap">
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
                                                        {recentNotes.map(
                                                            (doc) => (
                                                                <RadioGroupItem
                                                                    key={doc.id}
                                                                    value={doc
                                                                        .id}
                                                                    className="ask-save-note-dialog__recent-item"
                                                                >
                                                                    <span className="ask-save-note-dialog__recent-meta">
                                                                        <span
                                                                            className="ask-save-note-dialog__recent-title"
                                                                            title={doc
                                                                                .displayTitle}
                                                                        >
                                                                            {doc
                                                                                .displayTitle}
                                                                        </span>
                                                                        {(doc
                                                                            .notebookName ||
                                                                            doc
                                                                                .snippet) &&
                                                                            (
                                                                                <span className="ask-save-note-dialog__recent-snippet">
                                                                                    {doc
                                                                                            .notebookName
                                                                                        ? `${doc.notebookName}${
                                                                                            doc.snippet
                                                                                                ? ` · ${doc.snippet}`
                                                                                                : ""
                                                                                        }`
                                                                                        : doc
                                                                                            .snippet}
                                                                                </span>
                                                                            )}
                                                                    </span>
                                                                </RadioGroupItem>
                                                            ),
                                                        )}
                                                    </RadioGroup>
                                                </div>
                                            )}

                                        <p className="ask-save-note-dialog__hint">
                                            {sourceCount > 0
                                                ? `将以分隔线（---）追加到所选笔记末尾，并附加 ${sourceCount} 条参考来源。`
                                                : "将以分隔线（---）追加到所选笔记末尾。"}
                                        </p>
                                    </div>
                                </TabsContent>
                            </Tabs>

                            {error && (
                                <p
                                    className="ask-save-note-dialog__error"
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
                                        ? "存为新笔记"
                                        : "追加到笔记"}
                                </Button>
                            </DialogFooter>
                        </form>
                    )}
            </DialogContent>
        </Dialog>
    );
}
