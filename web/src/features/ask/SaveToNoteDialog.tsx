import { captureDocumentWrite, hasPendingDocumentWrite, READ_ONLY_MESSAGE, runDocumentWrite, useDocumentReadOnly } from "../documents/document-readonly.ts";
import { getLocal } from "../../lib/local.ts";
import { documentDraftEpoch, isDocumentDirty, withDraftGuard } from "../documents/local-drafts.ts";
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
    useArtifactSave,
    useArtifactSession,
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
    onRelease?: () => void;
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
    const session = useArtifactSession();
    return opened && session !== null ? (
        <SaveEditor key={JSON.stringify([session?.generation, session?.userId, props.messageId])}
            {...props} session={session} />
    ) : null;
}

function SaveEditor({
    open,
    onOpenChange,
    onRelease,
    messageId,
    context,
    content,
    selectedText,
    sources,
    suggestedTitle,
    onOpenDocument,
    session,
}: SaveToNoteDialogProps & { session: Exclude<ReturnType<typeof useArtifactSession>, null> }) {
    const expectedUserId = session?.userId ?? undefined;
    const { attempt, saveAnswer, checkReceipt, matchesAttempt, forget } = useArtifactSave(session, messageId, "answer");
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
    const [mode, setMode] = useState<SaveToNoteMode>(attempt?.target.mode ?? "create");
    const [target, setTarget] = useState<DocumentDto>();
    const [targetId, setTargetId] = useState(attempt && attempt.target.mode !== "create" ? attempt.target.documentId : "");
    const [targetEpoch, setTargetEpoch] = useState(0);
    const [refresh, setRefresh] = useState(0);
    const diffPanel = useRef<HTMLDivElement>(null);
    const refreshButton = useRef<HTMLButtonElement>(null);
    const [replaceSelection, setReplaceSelection] = useState(!!attempt?.selectionFingerprint);
    const [view, setView] = useState<"edit" | "preview" | "diff">("edit");
    const [saved, setSaved] = useState<ArtifactReceipt>();
    const [checked, setChecked] = useState<ArtifactReceipt>();
    const [conflict, setConflict] = useState("");
    const [saving, setBusy] = useState(false);
    const [loadingTarget, setLoadingTarget] = useState(false);
    const busy = saving || loadingTarget;
    const [error, setError] = useState("");
    const [mixed, setMixed] = useState(false);
    const [undoDraft, setUndoDraft] = useState<{ body: string; mixed: boolean }>();
    const targetGeneration = useRef(0);
    const [selection, setSelection] = useState<{
        start: number;
        end: number;
        text: string;
    }>();
    const [rewrite, setRewrite] = useState(false);
    const [showLinks, setShowLinks] = useState(false);
    const modelState = useAiModelsState(open && canRewrite && rewrite, expectedUserId);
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
    const readOnly = useDocumentReadOnly(expectedUserId ?? "", saved?.documentId ?? (mode === "create" ? "" : targetId));
    const current = useCallback(() => !session || session.isCurrent(), [session]);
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
    const reconciling = attempt && attempt.target.mode !== "create" && target &&
        attempt.target.mode === mode && attempt.target.documentId === target.id &&
        target.version > attempt.target.expectedVersion;
    const useRange = mode === "replace" && replaceSelection;
    const selectedUpdate =
        useRange && exactSelection
            ? original.slice(0, exactSelection.start) +
              body +
              original.slice(exactSelection.end) +
              markdown.slice(body.trimEnd().length)
            : undefined;
    const staleRange = useRange && !exactSelection;
    const updated =
        mode === "append"
            ? appendToNoteMarkdown(original, markdown)
            : staleRange ? original : (selectedUpdate ?? markdown);
    const writing = selectedUpdate ?? markdown;
    const diff = useMemo(() => {
        if (!open || view !== "diff" || !writable) return [];
        if (mode !== "append" || original === updated) return computeTextDiff(original, updated);
        // Appending changes only the trimmed suffix. Keep long documents out of the LCS fallback.
        const prefix = original.trimEnd();
        return [
            { type: "equal", text: prefix },
            ...computeTextDiff(original.slice(prefix.length), updated.slice(prefix.length)),
        ];
    }, [open, view, writable, mode, original, updated]);
    useLayoutEffect(() => {
        if (!open || loadingTarget) return;
        if (conflict) refreshButton.current?.focus();
        else if (view === "diff" && target) {
            const panel = diffPanel.current;
            panel?.focus({ preventScroll: true });
            const change = panel?.querySelector("ins, del") ?? panel;
            change?.scrollIntoView?.({ block: "start" });
        }
    }, [open, loadingTarget, conflict, view, target]);
    function edit(next: string, manual = mixed) {
        const normalized = next.replace(/\r\n?/g, "\n");
        setMixed(manual && normalized !== initial);
        setDraft(normalized);
        setRewrite(false);
        setSelection(undefined);
    }
    function changeMode(next: unknown) {
        if (
            busy ||
            (next !== "create" && next !== "append" && next !== "replace")
        )
            return;
        if (next === mode) return;
        setMode(next);
        setConflict("");
        setError("");
    }
    function choose(id: string) {
        if (busy || !current()) return;
        if (id !== targetId) {
            setReplaceSelection(false);
            setConflict("");
        }
        setTargetId(id);
        setRefresh((n) => n + 1);
    }
    function clearRevokedTarget(err: unknown) {
        if (err instanceof ApiError && [401, 403, 404, 423].includes(err.code)) {
            targetGeneration.current++;
            setTargetEpoch((n) => n + 1);
            setTarget(undefined);
            setTargetId("");
            setConflict("");
            setView("edit");
            return true;
        }
        return false;
    }
    useLayoutEffect(() => {
        setLoadingTarget(false);
        if (!open || !writable || mode === "create" || !targetId) {
            setTarget(undefined);
            setConflict("");
            return;
        }
        setTarget((previous) => previous?.id === targetId ? previous : undefined);
        const controller = new AbortController();
        const { signal } = controller;
        setLoadingTarget(true);
        setError("");
        api<DocumentDto>("/api/documents/" + encodeURIComponent(targetId), { signal, expectedUserId })
            .then((latest) => {
                if (signal.aborted || !current()) return;
                if (latest.id !== targetId || latest.isLocked || latest.locked || latest.kind !== "doc")
                    throw new ApiError(423, "此文档无法写入，请重选。");
                setTarget(latest);
                setView("diff");
                setConflict("");
            })
            .catch((err) => {
                if (signal.aborted || !current()) return;
                if (attempt) {
                    clearRevokedTarget(err);
                    setError("加载目标文档失败，请先核对上次提交。");
                } else if (!clearRevokedTarget(err)) {
                    setConflict("加载失败，本地编辑已保留。请重试。");
                } else setError(formatSaveToNoteError(err, mode));
            })
            .finally(() => {
                if (!signal.aborted) setLoadingTarget(false);
            });
        return () => controller.abort();
    }, [open, writable, mode, targetId, refresh, expectedUserId, current]);
    useLayoutEffect(() => {
        return () => { targetGeneration.current++; };
    }, [open, session, targetId, writable, mode]);
    useLayoutEffect(() => {
        const events = session?.documentEvents;
        if (!open || !events) return;
        function invalidate(id?: string) {
            setTargetEpoch((n) => n + 1);
            if (id && id !== targetId && id !== saved?.documentId) return;
            targetGeneration.current++;
            setTargetId("");
            setTarget(undefined);
            setConflict("");
            setView("edit");
        }
        const unlock = events.subscribeLock(({ documentId }) => invalidate(documentId));
        const unsubscribe = events.subscribeAll(({ documentId, restricted }) => {
            if (restricted) invalidate(documentId);
        });
        return () => { unlock(); unsubscribe(); };
    }, [open, session, targetId, saved?.documentId]);
    function submission() {
        const destination: ArtifactWrite["target"] = mode === "create" ? { mode, title } : {
            mode, documentId: target!.id, expectedVersion: target!.version,
        };
        return {
            body: writing, target: destination,
            source: mixed ? "mixed" as const : undefined,
            selectionDraft: useRange ? body + markdown.slice(body.trimEnd().length) : undefined,
        };
    }
    async function reconcile() {
        if (!attempt || busy || !current()) return;
        setRewrite(false);
        setBusy(true);
        setError("");
        try {
            const receipt = await checkReceipt();
            if (!current()) return;
            setChecked(receipt);
            const unchanged = (mode === "create" || target) && matchesAttempt(submission());
            if (!unchanged && (draft !== undefined || customTitle !== undefined || mode !== attempt.target.mode ||
                (mode !== "create" && targetId !== receipt.documentId))) {
                setView("edit");
                return;
            }
            setSaved(receipt);
        } catch (err) {
            if (!current()) return;
            clearRevokedTarget(err);
            setError(formatSaveToNoteError(err, mode));
        } finally {
            setBusy(false);
        }
    }
    const canSubmit = writable && !attempt && !readOnly && !busy && !blocked &&
        !!body.trim() && !staleRange && !conflict &&
        (mode === "create" || (!!target && target.id === targetId));
    async function submit() {
        if (!canSubmit || !current()) return;
        if (mode !== "create" && view !== "diff") {
            setView("diff");
            return;
        }
        const generation = targetGeneration.current;
        setRewrite(false);
        setChecked(undefined);
        setBusy(true);
        setError("");
        try {
            const receipt = await saveAnswer(submission());
            if (current() && generation === targetGeneration.current) setSaved(receipt);
        } catch (err) {
            if (!current() || generation !== targetGeneration.current) return;
            clearRevokedTarget(err);
            if (
                err instanceof ApiError &&
                err.code === 409 &&
                !err.message.includes("本次提交") &&
                mode !== "create"
            )
                setConflict(formatSaveToNoteError(err, mode));
            else setError(formatSaveToNoteError(err, mode));
        } finally {
            setBusy(false);
        }
    }
    async function undo() {
        if (!saved || busy || !current() || !writable || readOnly) return;
        setBusy(true);
        setError("");
        try {
            const id = saved.documentId;
            const generation = targetGeneration.current;
            const send = () => mode === "create"
                ? api<void>("/api/documents/" + encodeURIComponent(id) + "?version=" + saved.version, {
                    method: "DELETE", expectedUserId, signal: AbortSignal.timeout(30_000),
                })
                : api<DocumentDto>("/api/ai/artifacts/undo", {
                    ...json("POST", { receiptId: saved.receiptId, expectedVersion: saved.version }),
                    expectedUserId, signal: AbortSignal.timeout(30_000),
                });
            async function guardedUndo(userId: string) {
                const writableNow = captureDocumentWrite(userId, id);
                const epoch = documentDraftEpoch(userId, id);
                if (isDocumentDirty(userId, id) || hasPendingDocumentWrite(userId, id))
                    throw new Error("请先保存目标文档的本机修改");
                return withDraftGuard(userId, id, async () => {
                    if (await getLocal(`text:document:draft:${userId}:${id}`) ||
                        epoch !== documentDraftEpoch(userId, id) || isDocumentDirty(userId, id) ||
                        hasPendingDocumentWrite(userId, id))
                        throw new Error("请先保存目标文档的本机修改");
                    if (!current() || generation !== targetGeneration.current)
                        throw new Error("文档状态已变化，请重新核对。");
                    if (!writableNow()) throw new Error(READ_ONLY_MESSAGE);
                    return runDocumentWrite<DocumentDto | void>(userId, id, send);
                }, mode === "create");
            }
            const doc = await (expectedUserId ? guardedUndo(expectedUserId) : send());
            if (!current()) return;
            const visible = !!doc && mode !== "create" && targetId === id && doc.id === id &&
                generation === targetGeneration.current && !doc.isLocked && !doc.locked;
            if (visible) setTarget(doc);
            setView(visible ? "diff" : "edit");
            setSaved(undefined);
            setChecked(undefined);
        } catch (err) {
            if (!current()) return;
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
    function close(discarded = false) {
        if (busy) return;
        setShowLinks(false);
        setRewrite(false);
        onOpenChange(false);
        if (discarded || (draft === undefined && customTitle === undefined &&
            mode === "create" && !attempt && !saved)) onRelease?.();
    }
    function discard() {
        setChecked(undefined);
        setDraft(undefined);
        setMixed(false);
        setUndoDraft(undefined);
        setCustomTitle(undefined);
        setTarget(undefined);
        setTargetId("");
        setReplaceSelection(false);
        setSelection(undefined);
        setConflict("");
        setError("");
        setSaved(undefined);
        setMode("create");
        setView("edit");
        void forget();
        scroll.current = 0;
        cursor.current = { start: 0, end: 0, scroll: 0 };
        close(true);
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
                        <div className="artifact-scroll" data-ask-document-scroll="">
                            <div
                                className="ask-save-note-dialog__success rounded p-3"
                                role="status"
                            >
                                {checked ? "已核对上次提交" : mode === "create"
                                    ? "已存为新文档"
                                    : mode === "append"
                                      ? "已追加到文档"
                                      : "已更新文档"}{" "}
                                {!checked && <>· {mode === "create" ? title : target?.displayTitle}{" "}</>}
                                · v{saved.version}
                            </div>
                            {(error || readOnly) && <p role="alert">{readOnly ? READ_ONLY_MESSAGE : error}</p>}
                        </div>
                        <DialogFooter bordered>
                            <Button
                                disabled={busy || readOnly || !writable}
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
                                variant="default"
                                disabled={busy}
                                onClick={() => {
                                    if (!current()) return;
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
                            data-ask-document-scroll=""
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
                                                    if (!current()) return;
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
                                        <TabsList aria-label="写入方式" className="ask-save-note-dialog__tabs-list">
                                            <TabsTrigger value="create">
                                                新建文档
                                            </TabsTrigger>
                                            <TabsTrigger
                                                value="append"
                                                data-ask-action="append-document"
                                            >
                                                追加到文档
                                            </TabsTrigger>
                                            <TabsTrigger value="replace" data-ask-action="replace-document">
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
                                                value={targetId}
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
                                        <TabsList aria-label="正文视图">
                                            <TabsTrigger value="edit" data-ask-action="edit-document">
                                                编辑
                                            </TabsTrigger>
                                            <TabsTrigger
                                                value="preview"
                                                data-ask-action="preview-document"
                                            >
                                                预览
                                            </TabsTrigger>
                                            <TabsTrigger value="diff" data-ask-action="diff-document">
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
                                        data-ask-document-body=""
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
                                            edit(value, true);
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
                                                disabled={busy}
                                                variant="ghost"
                                                onClick={() => {
                                                    edit(undoDraft.body, undoDraft.mixed);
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
                                                    setUndoDraft({ body, mixed });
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
                                                    userId={expectedUserId}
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
                                                        setUndoDraft({ body, mixed });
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
                                                        setUndoDraft({ body, mixed });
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
                                    role="region"
                                    aria-label="文档改动"
                                    data-ask-document-diff={target?.id ?? ""}
                                    data-ask-document-version={target?.version}
                                    ref={diffPanel}
                                    tabIndex={0}
                                >
                                    {staleRange && target && <p>以下仅为最新正文，未替换选区。</p>}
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
                            {checked && (
                                <p role="status">已核对上次提交（v{checked.version}）。当前草稿未提交，可继续编辑。</p>
                            )}
                            {attempt && writable && (
                                <Button
                                    variant="ghost"
                                    disabled={busy}
                                    data-ask-action="discard-document"
                                    onClick={discard}
                                >
                                    放弃核对并丢弃草稿
                                </Button>
                            )}
                        </div>
                        <DialogFooter bordered>
                            {(blocked || error || readOnly || attempt || conflict) && (
                                <div className="artifact-feedback">
                                    {attempt && (
                                        <p role="status">{reconciling
                                            ? "目标版本已变化。仅核对上次提交，不会写入当前草稿。"
                                            : "保存结果待核实。请核对上次提交或检查已关联的文档。"}放弃核对不会撤销已完成的写入。</p>
                                    )}
                                    {(blocked || readOnly || error) && (
                                        <p role="alert" className="ask-save-note-dialog__error rounded p-2">
                                            {blocked ? "回答尚未核验，无法写入。" : readOnly ? READ_ONLY_MESSAGE : error}
                                        </p>
                                    )}
                                    {conflict && (
                                        <div className="artifact-conflict" data-ask-document-conflict={targetId}>
                                            <p role="alert">{conflict}</p>
                                            <Button
                                                ref={refreshButton}
                                                variant="default"
                                                data-ask-action="refresh-document"
                                                onClick={() => choose(targetId)}
                                                disabled={busy}
                                            >
                                                {loadingTarget ? "加载中…" : "加载新版并比较"}
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            )}
                            {writable && !attempt && (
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
                                variant={writable || attempt ? "outline" : "default"}
                                disabled={busy}
                                onClick={() => close()}
                            >
                                返回对话
                            </Button>
                            {attempt ? (
                                <Button
                                    variant="default"
                                    data-ask-action="check-document-receipt"
                                    disabled={busy}
                                    onClick={() => void reconcile()}
                                >
                                    {saving ? "核对中…" : "核对上次提交"}
                                </Button>
                            ) : writable && !conflict && (
                                <Button
                                    type="submit"
                                    variant="default"
                                    data-ask-action="submit-document"
                                    disabled={!canSubmit}
                                    onClick={() => void submit()}
                                >
                                    {saving ? "保存中…"
                                        : loadingTarget ? "加载中…"
                                        : mode === "create" ? "创建"
                                        : view !== "diff" ? "比较改动"
                                        : mode === "append" ? "接受并追加" : "接受并更新"}
                                </Button>
                            )}
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
