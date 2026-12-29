import { createRandomId } from "../../lib/random-id.ts";
import { appendToNoteMarkdown } from "@shared/ai/artifacts.ts";
import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentDto,
} from "@shared/documents.ts";
import type { ArtifactReceipt, ArtifactWrite } from "@shared/ai/artifacts.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "../../components/ui/dialog.tsx";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import { api, ApiError, json } from "../../lib/api.ts";
import type { SourceCitation } from "./types.ts";
import {
    buildNoteMarkdown,
    deriveSuggestedNoteTitle,
    formatSaveToNoteError,
    saveAnswer,
    type SaveToNoteMode,
} from "./save-to-note.ts";
import { useAiAccess } from "./ai-access.tsx";
import { ArtifactTarget } from "./ArtifactTarget.tsx";
import { useAiModelsState } from "../omnibox/useAiModels.ts";
import { computeTextDiff } from "../documents/editor-ai-helpers.ts";
import "./save-to-note-dialog.css";

const LinkedDocuments = lazy(async () => ({
    default: (await import("./ArtifactList.tsx")).ArtifactList,
}));
const Preview = lazy(() => import("./ArtifactPreview.tsx"));
const Rewrite = lazy(async () => ({
    default: (await import("../documents/EditorAiAssist.tsx"))
        .EditorAiAssistPanel,
}));
export interface SaveToNoteDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    messageId: string;
    context?: MessageContext;
    content: string;
    selectedText?: string;
    sources?: readonly SourceCitation[];
    suggestedTitle?: string;
    onOpenDocument: (documentId: string) => void;
}

export function SaveToNoteDialog(props: SaveToNoteDialogProps) {
    const [opened, setOpened] = useState(props.open);
    if (props.open && !opened) setOpened(true);
    return opened ? <SaveEditor key={props.messageId} {...props} /> : null;
}

function SaveEditor({
    open,
    onOpenChange,
    messageId,
    context,
    content,
    selectedText,
    sources,
    suggestedTitle,
    onOpenDocument,
}: SaveToNoteDialogProps) {
    const can = useAiAccess();
    const writable = can("artifacts", "write");
    const canRewrite = can("artifacts", "send") && can("chat", "send");
    const initial = useMemo(
        () => (selectedText || content).replace(/\r\n?/g, "\n"),
        [selectedText, content],
    );
    const [draft, setDraft] = useState<string>();
    const body = draft ?? initial;
    const [customTitle, setCustomTitle] = useState<string>();
    const title =
        customTitle ??
        (open ? deriveSuggestedNoteTitle(initial, suggestedTitle) : "");
    const [mode, setMode] = useState<SaveToNoteMode>("create");
    const [target, setTarget] = useState<DocumentDto>();
    const [targetId, setTargetId] = useState("");
    const [targetEpoch, setTargetEpoch] = useState(0);
    const [refresh, setRefresh] = useState(0);
    const [replaceSelection, setReplaceSelection] = useState(false);
    const [view, setView] = useState<"edit" | "preview" | "diff">("edit");
    const [saved, setSaved] = useState<ArtifactReceipt>();
    const [conflict, setConflict] = useState(false);
    const [saving, setBusy] = useState(false);
    const [loadingTarget, setLoadingTarget] = useState(false);
    const busy = saving || loadingTarget;
    const [error, setError] = useState("");
    const [undoDraft, setUndoDraft] = useState<string>();
    const [selection, setSelection] = useState<{
        start: number;
        end: number;
        text: string;
    }>();
    const [rewrite, setRewrite] = useState(false);
    const [showLinks, setShowLinks] = useState(false);
    const modelState = useAiModelsState(open && canRewrite && rewrite);
    const anchor = useRef<HTMLButtonElement>(null);

    const cursor = useRef({ start: 0, end: 0, scroll: 0 });
    const scroll = useRef(0);
    const restoreCursor = useCallback((node: HTMLTextAreaElement | null) => {
        if (node) {
            node.setSelectionRange(cursor.current.start, cursor.current.end);
            node.scrollTop = cursor.current.scroll;
        }
    }, []);
    const restoreScroll = useCallback((node: HTMLDivElement | null) => {
        if (node) node.scrollTop = scroll.current;
    }, []);
    const request = useRef<{
        requestId: string;
        markdown: string;
        destination: string;
    } | null>(null);
    const blocked =
        !messageId ||
        (context?.mode === "strict" && context.verification !== "verified");
    const markdown = useMemo(
        () => (open ? buildNoteMarkdown(body, sources, context) : ""),
        [open, body, sources, context],
    );
    const original = mode === "create" ? "" : (target?.body ?? "");
    const anchored = context?.references?.find(
        (ref) =>
            ref.type === "document" &&
            ref.origin === "selection" &&
            ref.id === target?.id &&
            ref.start !== undefined &&
            ref.end !== undefined,
    );
    const exactSelection =
        target &&
        anchored &&
        anchored.version === target.version &&
        anchored.start !== undefined &&
        anchored.end !== undefined &&
        anchored.start >= 0 &&
        anchored.end > anchored.start &&
        anchored.end <= target.body.length
            ? { start: anchored.start, end: anchored.end }
            : undefined;
    const useRange = mode === "replace" && replaceSelection;
    const selectedUpdate =
        useRange && exactSelection
            ? original.slice(0, exactSelection.start) +
              body +
              original.slice(exactSelection.end) +
              markdown.slice(body.trimEnd().length)
            : undefined;
    const updated =
        mode === "append"
            ? appendToNoteMarkdown(original, markdown)
            : (selectedUpdate ?? markdown);
    const writing = selectedUpdate ?? markdown;
    const diff = useMemo(
        () =>
            open && view === "diff" ? computeTextDiff(original, updated) : [],
        [open, view, original, updated],
    );
    function edit(next: string) {
        setDraft(next.replace(/\r\n?/g, "\n"));
        setRewrite(false);
        setSelection(undefined);
    }
    function changeMode(next: unknown) {
        if (
            busy ||
            (next !== "create" && next !== "append" && next !== "replace")
        )
            return;
        setMode(next);
        setError("");
    }
    function choose(id: string) {
        if (id !== targetId) setReplaceSelection(false);
        setTargetId(id);
        setRefresh((n) => n + 1);
    }
    function clearRevokedTarget(err: unknown) {
        if (err instanceof ApiError && [401, 403, 404, 423].includes(err.code)) {
            setTargetEpoch((n) => n + 1);
            setTarget(undefined);
            setTargetId("");
            setView("edit");
        }
    }
    useLayoutEffect(() => {
        setTarget(undefined);
        setLoadingTarget(false);
        if (!open || !writable || mode === "create" || !targetId) return;
        const controller = new AbortController();
        const { signal } = controller;
        setLoadingTarget(true);
        setError("");
        api<DocumentDto>("/api/documents/" + encodeURIComponent(targetId), { signal })
            .then((latest) => {
                if (signal.aborted) return;
                if (latest.isLocked || latest.kind !== "doc") {
                    setTargetEpoch((n) => n + 1);
                    throw new Error("此文档无法写入");
                }
                setTarget(latest);
                setView("diff");
                setConflict(false);
            })
            .catch((err) => {
                if (signal.aborted) return;
                clearRevokedTarget(err);
                setTargetId("");
                setView("edit");
                setError(formatSaveToNoteError(err, mode));
            })
            .finally(() => {
                if (!signal.aborted) setLoadingTarget(false);
            });
        return () => controller.abort();
    }, [open, writable, mode, targetId, refresh]);
    async function submit() {
        if (
            !writable ||
            busy ||
            blocked ||
            !body.trim() ||
            (mode !== "create" && (!target || conflict)) ||
            (useRange && !exactSelection)
        )
            return;
        const destination: ArtifactWrite["target"] =
            mode === "create"
                ? { mode, title }
                : {
                      mode,
                      documentId: target!.id,
                      expectedVersion: target!.version,
                  };
        // Retain the retry identity, never the original document in a range write.
        const identity = JSON.stringify([
            destination,
            useRange && exactSelection,
            useRange && body.length,
        ]);
        if (
            request.current?.markdown !== markdown ||
            request.current.destination !== identity
        ) {
            request.current = {
                requestId: createRandomId(),
                markdown,
                destination: identity,
            };
        }
        setBusy(true);
        setError("");
        try {
            setSaved(await saveAnswer({
                requestId: request.current.requestId,
                messageId,
                body: writing,
                target: destination,
            }));
        } catch (err) {
            clearRevokedTarget(err);
            setError(formatSaveToNoteError(err, mode));
            if (
                err instanceof ApiError &&
                err.code === 409 &&
                mode !== "create"
            )
                setConflict(true);
        } finally {
            setBusy(false);
        }
    }
    async function undo() {
        if (!saved || busy) return;
        setBusy(true);
        setError("");
        try {
            const path =
                "/api/documents/" + encodeURIComponent(saved.documentId);
            if (mode === "create") {
                await api(path + "?version=" + saved.version, {
                    method: "DELETE",
                });
                setView("edit");
            } else {
                const doc = await api<DocumentDto>(
                    "/api/ai/artifacts/undo",
                    json("POST", {
                        receiptId: saved.receiptId,
                        expectedVersion: saved.version,
                    }),
                );
                setTarget(doc);
                setView("diff");
            }
            setSaved(undefined);
            request.current = null;
        } catch (err) {
            clearRevokedTarget(err);
            setError(
                err instanceof ApiError && err.code === 409
                    ? "文档已被修改，未撤销。请打开文档核对最新版本。"
                    : formatSaveToNoteError(err, mode),
            );
        } finally {
            setBusy(false);
        }
    }
    function close() {
        if (busy) return;
        setShowLinks(false);
        setRewrite(false);
        onOpenChange(false);
    }
    function discard() {
        setDraft(undefined);
        setUndoDraft(undefined);
        setCustomTitle(undefined);
        setTarget(undefined);
        setTargetId("");
        setReplaceSelection(false);
        setSelection(undefined);
        setConflict(false);
        setError("");
        setSaved(undefined);
        setMode("create");
        setView("edit");
        request.current = null;
        scroll.current = 0;
        cursor.current = { start: 0, end: 0, scroll: 0 };
        close();
    }
    return (
        <Dialog
            open={open}
            onOpenChange={(value) => {
                if (!value) close();
            }}
        >
            <DialogContent className="ask-save-note-dialog" scrollable>
                <DialogHeader>
                    <DialogTitle>
                        {writable || saved ? "存为文档" : "成果预览"}
                    </DialogTitle>
                </DialogHeader>
                {saved ? (
                    <>
                        <div
                            className="ask-save-note-dialog__success rounded p-3"
                            role="status"
                        >
                            {mode === "create"
                                ? "已存为新文档"
                                : mode === "append"
                                  ? "已追加到文档"
                                  : "已更新文档"}{" "}
                            · {mode === "create" ? title : target?.displayTitle}{" "}
                            · v{saved.version}
                        </div>
                        {error && <p role="alert">{error}</p>}
                        <DialogFooter>
                            <Button
                                disabled={busy}
                                variant="outline"
                                data-ask-action="undo-document"
                                onClick={() => void undo()}
                            >
                                {mode === "create"
                                    ? "撤销创建并移入回收站"
                                    : "撤销写入"}
                            </Button>
                            <Button
                                disabled={busy}
                                variant="outline"
                                onClick={discard}
                            >
                                关闭
                            </Button>
                            <Button
                                disabled={busy}
                                onClick={() => {
                                    discard();
                                    onOpenDocument(saved.documentId);
                                }}
                            >
                                打开文档
                            </Button>
                        </DialogFooter>
                    </>
                ) : (
                    <>
                        <div
                            className="artifact-scroll"
                            ref={restoreScroll}
                            onScroll={(e) =>
                                (scroll.current = e.currentTarget.scrollTop)
                            }
                        >
                            {!blocked && (
                                <details
                                    onToggle={(event) =>
                                        setShowLinks(event.currentTarget.open)
                                    }
                                >
                                    <summary>已关联的文档</summary>
                                    {showLinks && (
                                        <Suspense
                                            fallback={
                                                <span role="status">
                                                    加载中…
                                                </span>
                                            }
                                        >
                                            <LinkedDocuments
                                                messageId={messageId}
                                                onOpenDocument={(id) => {
                                                    close();
                                                    onOpenDocument(id);
                                                }}
                                            />
                                        </Suspense>
                                    )}
                                </details>
                            )}
                            {writable && (
                                <>
                                    <Tabs
                                        value={mode}
                                        onValueChange={changeMode}
                                    >
                                        <TabsList className="ask-save-note-dialog__tabs-list w-full">
                                            <TabsTrigger value="create">
                                                新建文档
                                            </TabsTrigger>
                                            <TabsTrigger
                                                value="append"
                                                data-ask-action="append-document"
                                            >
                                                追加到文档
                                            </TabsTrigger>
                                            <TabsTrigger value="replace">
                                                更新正文
                                            </TabsTrigger>
                                        </TabsList>
                                    </Tabs>
                                    {mode === "create" ? (
                                        <Input
                                            value={title}
                                            placeholder="标题"
                                            aria-label="标题"
                                            maxLength={
                                                DOCUMENT_TITLE_MAX_LENGTH
                                            }
                                            disabled={busy}
                                            onValueChange={setCustomTitle}
                                        />
                                    ) : (
                                        <>
                                            <ArtifactTarget
                                                key={targetEpoch}
                                                onChoose={choose}
                                                value={target?.id ?? ""}
                                                disabled={busy}
                                            />
                                            {target && (
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <strong>
                                                        {mode === "replace"
                                                            ? useRange
                                                                ? "替换原选区"
                                                                : "替换全部正文"
                                                            : "追加至文末"}
                                                        ：{target.displayTitle}{" "}
                                                        · v{target.version}
                                                    </strong>
                                                    {mode === "replace" &&
                                                        anchored && (
                                                            <div className="flex flex-wrap items-center gap-2">
                                                                <Button
                                                                    type="button"
                                                                    variant="outline"
                                                                    aria-pressed={
                                                                        useRange
                                                                    }
                                                                    disabled={
                                                                        busy ||
                                                                        (!useRange &&
                                                                            !exactSelection)
                                                                    }
                                                                    onClick={() =>
                                                                        setReplaceSelection(
                                                                            !replaceSelection,
                                                                        )
                                                                    }
                                                                >
                                                                    {useRange
                                                                        ? "改为替换全文"
                                                                        : "仅替换原选区"}
                                                                </Button>
                                                                {!exactSelection && (
                                                                    <span role="alert">
                                                                        原选区版本不匹配，不能按旧位置写入。
                                                                    </span>
                                                                )}
                                                            </div>
                                                        )}
                                                    {conflict && (
                                                        <Button
                                                            variant="outline"
                                                            data-ask-action="refresh-document"
                                                            onClick={() =>
                                                                choose(
                                                                    target.id,
                                                                )
                                                            }
                                                            disabled={busy}
                                                        >
                                                            加载新版并比较
                                                        </Button>
                                                    )}
                                                </div>
                                            )}
                                        </>
                                    )}
                                    <Tabs
                                        value={view}
                                        onValueChange={(v) => {
                                            if (
                                                v === "edit" ||
                                                v === "preview" ||
                                                v === "diff"
                                            )
                                                setView(v);
                                        }}
                                    >
                                        <TabsList>
                                            <TabsTrigger value="edit">
                                                编辑
                                            </TabsTrigger>
                                            <TabsTrigger
                                                value="preview"
                                                data-ask-action="preview-document"
                                            >
                                                预览
                                            </TabsTrigger>
                                            <TabsTrigger value="diff">
                                                差异
                                            </TabsTrigger>
                                        </TabsList>
                                    </Tabs>
                                </>
                            )}
                            {writable && view === "edit" ? (
                                <>
                                    <Textarea
                                        aria-label="成果正文"
                                        className="artifact-body"
                                        ref={restoreCursor}
                                        value={body}
                                        disabled={busy}
                                        onScroll={(event) =>
                                            (cursor.current.scroll =
                                                event.currentTarget.scrollTop)
                                        }
                                        onSelect={(event) => {
                                            const {
                                                selectionStart: start,
                                                selectionEnd: end,
                                            } = event.currentTarget;
                                            cursor.current = {
                                                ...cursor.current,
                                                start,
                                                end,
                                            };
                                            if (!rewrite)
                                                setSelection(
                                                    end > start
                                                        ? {
                                                              start,
                                                              end,
                                                              text: body.slice(
                                                                  start,
                                                                  end,
                                                              ),
                                                          }
                                                        : undefined,
                                                );
                                        }}
                                        onValueChange={(value) => {
                                            setUndoDraft(undefined);
                                            edit(value);
                                        }}
                                    />
                                    <div className="flex flex-wrap gap-2">
                                        {canRewrite && (
                                            <Button
                                                ref={anchor}
                                                type="button"
                                                variant="outline"
                                                disabled={
                                                    !selection ||
                                                    busy ||
                                                    blocked
                                                }
                                                onClick={() =>
                                                    setRewrite((v) => !v)
                                                }
                                            >
                                                改写选区
                                            </Button>
                                        )}
                                        {undoDraft !== undefined && (
                                            <Button
                                                variant="ghost"
                                                onClick={() => {
                                                    edit(undoDraft);
                                                    setUndoDraft(undefined);
                                                }}
                                            >
                                                撤销改写
                                            </Button>
                                        )}
                                        {body !== initial && (
                                            <Button
                                                disabled={busy}
                                                variant="ghost"
                                                onClick={() => {
                                                    setUndoDraft(body);
                                                    edit(initial);
                                                }}
                                            >
                                                恢复原回答
                                            </Button>
                                        )}
                                    </div>
                                    {canRewrite &&
                                        rewrite &&
                                        selection &&
                                        modelState.loaded &&
                                        !modelState.models.length && (
                                            <span role="alert">
                                                暂无可用模型，请先在设置中配置。
                                            </span>
                                        )}
                                    {canRewrite &&
                                        rewrite &&
                                        selection &&
                                        modelState.models.length > 0 && (
                                            <Suspense
                                                fallback={
                                                    <span role="status">
                                                        加载中…
                                                    </span>
                                                }
                                            >
                                                <Rewrite
                                                    open
                                                    modelsOverride={
                                                        modelState.models
                                                    }
                                                    anchorRef={anchor}
                                                    onClose={() =>
                                                        setRewrite(false)
                                                    }
                                                    context={{
                                                        selectedText:
                                                            selection.text,
                                                        noteBody:
                                                            selection.text,
                                                        noteTitle: title,
                                                    }}
                                                    onReplaceSelection={(
                                                        value,
                                                    ) => {
                                                        setUndoDraft(body);
                                                        edit(
                                                            body.slice(
                                                                0,
                                                                selection.start,
                                                            ) +
                                                                value +
                                                                body.slice(
                                                                    selection.end,
                                                                ),
                                                        );
                                                    }}
                                                    onAppendToEnd={(value) => {
                                                        setUndoDraft(body);
                                                        edit(
                                                            appendToNoteMarkdown(
                                                                body,
                                                                value,
                                                            ),
                                                        );
                                                    }}
                                                />
                                            </Suspense>
                                        )}
                                    {markdown !== body.trimEnd() && (
                                        <details>
                                            <summary>
                                                随文档保存的参考来源
                                            </summary>
                                            <pre>
                                                {markdown
                                                    .slice(
                                                        body.trimEnd().length,
                                                    )
                                                    .trim()}
                                            </pre>
                                        </details>
                                    )}
                                </>
                            ) : !writable || view === "preview" ? (
                                <Suspense
                                    fallback={
                                        <span role="status">加载中…</span>
                                    }
                                >
                                    <Preview
                                        body={writable ? updated : markdown}
                                    />
                                </Suspense>
                            ) : (
                                <div
                                    className="artifact-diff"
                                    aria-label="文档改动"
                                >
                                    {diff.map((s, i) =>
                                        s.type === "delete" ? (
                                            <del key={i}>{s.text}</del>
                                        ) : s.type === "insert" ? (
                                            <ins key={i}>{s.text}</ins>
                                        ) : (
                                            s.text
                                        ),
                                    )}
                                </div>
                            )}
                        </div>
                        {(blocked || error) && (
                            <span
                                role="alert"
                                className="ask-save-note-dialog__error rounded p-2"
                            >
                                {blocked ? "回答尚未核验，无法写入。" : error}
                            </span>
                        )}
                        <DialogFooter>
                            {writable && (
                                <Button
                                    variant="ghost"
                                    disabled={busy}
                                    data-ask-action="discard-document"
                                    onClick={discard}
                                >
                                    拒绝
                                </Button>
                            )}
                            <Button
                                variant="outline"
                                disabled={busy}
                                onClick={close}
                            >
                                返回对话
                            </Button>
                            {writable && (
                                <Button
                                    type="submit"
                                    disabled={
                                        busy ||
                                        blocked ||
                                        !body.trim() ||
                                        (mode !== "create" &&
                                            (!target || conflict)) ||
                                        (useRange && !exactSelection)
                                    }
                                    onClick={() => {
                                        if (
                                            mode !== "create" &&
                                            view !== "diff"
                                        )
                                            setView("diff");
                                        else void submit();
                                    }}
                                >
                                    {mode === "create"
                                        ? "创建"
                                        : view !== "diff"
                                          ? "比较改动"
                                          : mode === "append"
                                            ? "接受并追加"
                                            : "接受并更新"}
                                </Button>
                            )}
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
