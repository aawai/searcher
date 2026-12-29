import { useEffect, useId, useRef, useState } from "react";
import type { DocumentNotebookDto } from "@shared/documents.ts";
import { useAuthState } from "../../app/state.tsx";
import { api } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import { documentNotebookTree } from "../workspace/document-notebooks.ts";
import {
    NotebookSelect,
    WorkspaceConfirmDialog,
    WorkspaceFormDialog,
} from "../workspace/workspace-dialogs.tsx";
import type {
    DocumentLocalDraft,
    DocumentSession,
    DocumentSessionSnapshot,
} from "./document-session-types.ts";
import { discardNewDraft, listNewDrafts } from "./local-drafts.ts";
import { checkDraftAccess, type DraftAccess } from "./draft-access.ts";
import type { DocumentEventSubscriptions } from "./document-event-subscriptions.ts";

function CopyDraft({ text }: { text: string }) {
    const [state, setState] = useState("");
    return (
        <>
            <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={async () => {
                    try {
                        await navigator.clipboard.writeText(text);
                        setState("已复制");
                    } catch {
                        setState("无法复制，请选择下方文字手动复制");
                    }
                }}
            >
                复制
            </Button>
            <span role="status">{state}</span>
            {state.startsWith("无法") && (
                <textarea
                    className="w-full"
                    readOnly
                    aria-label="待复制内容"
                    value={text}
                    onFocus={(e) => e.target.select()}
                />
            )}
        </>
    );
}

function fullText(draft: { title: string; body: string }) {
    return draft.title ? `${draft.title}\n\n${draft.body}` : draft.body;
}

export function DraftWarning({
    snapshot,
    session,
    resumed,
}: {
    snapshot: DocumentSessionSnapshot;
    session: DocumentSession;
    resumed: boolean;
}) {
    const rejected = snapshot.rejectedInput;
    const failed =
        !!snapshot.localDraftError && snapshot.saveStatus !== "saved";
    if (
        !rejected &&
        !failed &&
        !(resumed && !snapshot.document && snapshot.saveStatus === "dirty")
    )
        return null;
    return (
        <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center gap-[var(--space-2)] bg-[var(--warning-soft)] px-[var(--space-4)] py-2"
        >
            <span className="min-w-0 flex-1">
                {rejected
                    ? "内容超出上限，未应用本次输入。请复制后精简。"
                    : failed
                      ? "无法保存在本机，关闭前请复制或重试。"
                      : "草稿仅在本机，保存时将核对原操作。"}
            </span>
            <CopyDraft text={rejected ?? fullText(snapshot)} />
            {rejected ? (
                <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => session.clearRejectedInput()}
                >
                    关闭
                </Button>
            ) : (
                !snapshot.error && (
                    <Button
                        type="button"
                        size="sm"
                        disabled={snapshot.saveStatus === "saving"}
                        data-draft-save=""
                        onClick={() => void session.save("manual")}
                    >
                        {failed ? "重试" : "保存"}
                    </Button>
                )
            )}
        </div>
    );
}

type RecoveryProps = {
    userId: string;
    onResume: (
        draft: DocumentLocalDraft,
        documentId: string | undefined,
        valid: () => boolean,
    ) => Promise<boolean>;
};

export function DocumentDraftRecovery(props: RecoveryProps) {
    const { authConfirmed, authSession } = useAuthState();
    if (
        !authConfirmed ||
        !authSession.isCurrent() ||
        authSession.userId !== props.userId
    )
        return null;
    return (
        <ConfirmedRecovery
            key={props.userId}
            {...props}
            isCurrent={authSession.isCurrent}
            events={authSession.documentEvents}
        />
    );
}

function selectionKey(row: DocumentLocalDraft) {
    return JSON.stringify([
        row.draftId, row.writer, row.revision, row.updatedAt, row.operation?.input.requestId,
    ]);
}

function ConfirmedRecovery({
    userId,
    onResume,
    isCurrent,
    events,
}: RecoveryProps & { isCurrent: () => boolean; events: DocumentEventSubscriptions }) {
    const epoch = useRef(0);
    const [accessError, setAccessError] = useState<string>();
    const [drafts, setDrafts] = useState<DocumentLocalDraft[]>([]);
    // Keep only identity while permission checks hide the sensitive row.
    const [selection, select] = useState<string>();
    const selected = selection === undefined ? undefined : drafts.find(
        (row) => selectionKey(row) === selection,
    );
    const [notebooks, setNotebooks] = useState<DocumentNotebookDto[]>();
    const [folder, setFolder] = useState("");
    const [pending, setPending] = useState(false);
    const [discard, setDiscard] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [retry, setRetry] = useState(0);
    const id = useId();
    useEffect(() => {
        let timer: number;
        const linked = new Map<string, string>();
        const revoked = new Set<string>();
        const load = async () => {
            const token = ++epoch.current;
            const valid = () => token === epoch.current && isCurrent();
            setDrafts((rows) => rows.filter((row) => !row.operation));
            let rows: DocumentLocalDraft[];
            try {
                rows = await listNewDrafts(userId);
            } catch {
                if (valid()) setAccessError("无法读取本机草稿");
                return;
            }
            if (!valid()) return;
            const visible = rows.filter((row) => !row.operation);
            setDrafts(visible);
            const checks = new Map<string, DraftAccess>();
            let issue: string | undefined;
            for (const row of rows) {
                if (!row.operation || !row.draftId || checks.has(row.draftId)) continue;
                const requestId = row.operation.input.requestId;
                const access = await checkDraftAccess(row, {
                    restricted: revoked.has(requestId),
                    onReceipt: (id) => {
                        if (valid()) linked.set(requestId, id);
                    },
                });
                if (!valid()) return;
                checks.set(row.draftId, access);
                if (!access.allowed && access.error) issue = access.error;
            }
            const allowed = checks.size ? rows.filter((row) =>
                !row.operation || checks.get(row.draftId!)?.allowed
            ) : visible;
            if (checks.size) setDrafts(allowed);
            select((previous) => previous && allowed.some((row) =>
                selectionKey(row) === previous
            ) ? previous : undefined);
            setAccessError(issue);
        };
        const reloadNow = () => void load();
        const refresh = () => {
            clearTimeout(timer);
            timer = window.setTimeout(reloadNow, 300);
        };
        const channel = typeof window.BroadcastChannel === "undefined"
            ? null : new window.BroadcastChannel("document-draft-change");
        channel?.addEventListener("message", reloadNow);
        const unsubscribe = events?.subscribeAll(({ restricted, documentId }) => {
            if (!restricted) return;
            for (const [requestId, id] of linked) {
                if (id === documentId) revoked.add(requestId);
            }
            reloadNow();
        });
        reloadNow();
        window.addEventListener("focus", reloadNow);
        window.addEventListener("pageshow", reloadNow);
        window.addEventListener("document-draft-change", refresh);
        return () => {
            epoch.current++;
            unsubscribe?.();
            channel?.removeEventListener("message", reloadNow);
            channel?.close();
            clearTimeout(timer);
            window.removeEventListener("focus", reloadNow);
            window.removeEventListener("pageshow", reloadNow);
            window.removeEventListener("document-draft-change", refresh);
        };
    }, [userId, retry, isCurrent, events]);
    useEffect(() => {
        if (!selected) return;
        const controller = new AbortController();
        void api<DocumentNotebookDto[]>("/api/document-notebooks", {
            signal: controller.signal,
            expectedUserId: userId,
        }).then(
            (rows) => {
                if (controller.signal.aborted) return;
                setNotebooks(
                    documentNotebookTree(rows).nodes.map(
                        ({ notebook, parentName }) =>
                            parentName
                                ? {
                                      ...notebook,
                                      name: `${parentName} / ${notebook.name}`,
                                  }
                                : notebook,
                    ),
                );
            },
            () => {
                if (!controller.signal.aborted)
                    setError("暂时无法核对文件夹，请联网后重试");
            },
        );
        return () => controller.abort();
    }, [selected, retry, userId]);
    const missing =
        !!folder && !!notebooks && !notebooks.some((row) => row.id === folder);
    const close = () => {
        select(undefined);
        setError(null);
        setDiscard(false);
    };
    const reload = () => {
        setError(null);
        setRetry((n) => n + 1);
    };
    if (!drafts.length && !selected && !error && !accessError) return null;
    return (
        <div className="max-h-[30%] shrink-0 overflow-auto px-[var(--space-3)]">
            {!selected && (accessError || error) && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={reload}
                >
                    {accessError || error}，重试
                </Button>
            )}
            {drafts.map((row) => (
                <Button
                    key={`${row.draftId}:${row.writer}`}
                    type="button"
                    variant="ghost"
                    data-draft-open=""
                    className="w-full justify-start"
                    onClick={() => {
                        setDiscard(false);
                        setFolder(row.target?.notebookId ?? "");
                        setNotebooks(undefined);
                        setError(null);
                        select(selectionKey(row));
                    }}
                >
                    <span className="truncate">
                        未同步：{row.title || row.body.slice(0, 40)}
                    </span>
                </Button>
            ))}
            {selected && !discard && (
                <WorkspaceFormDialog
                    open
                    onOpenChange={(open) => {
                        if (!open && !pending) close();
                    }}
                    title="未同步草稿"
                    description={`${new Date(selected.updatedAt).toLocaleString("zh-CN")} · ${selected.operation ? "保存结果待核实" : "仅在本机"}`}
                    error={error}
                    pending={pending}
                    submitLabel="继续编辑"
                    pendingLabel="正在打开…"
                    submitDisabled={missing || (!!folder && !notebooks)}
                    onSubmit={async (event) => {
                        event.preventDefault();
                        if (
                            !isCurrent() ||
                            pending ||
                            !selected.target ||
                            missing
                        )
                            return;
                        setPending(true);
                        try {
                            const token = epoch.current;
                            const valid = () => token === epoch.current && isCurrent();
                            const access = await checkDraftAccess(selected);
                            if (!valid()) return;
                            if (!access.allowed) {
                                close();
                                setDrafts((rows) => rows.filter((row) => row.draftId !== selected.draftId));
                                setAccessError(access.error);
                                return;
                            }
                            if (
                                await onResume({
                                    ...selected,
                                    target: {
                                        ...selected.target,
                                        notebookId: folder || null,
                                    },
                                }, access.documentId, valid)
                            )
                                close();
                        } catch {
                            setError("无法打开草稿，请重试");
                        } finally {
                            setPending(false);
                        }
                    }}
                >
                    <div className="min-w-0">
                        <strong className="block truncate">
                            {selected.title || "无标题"}
                        </strong>
                        <p className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
                            {selected.body.slice(0, 300)}
                        </p>
                    </div>
                    {missing && (
                        <p role="alert">原文件夹已删除，请重新选择保存位置。</p>
                    )}
                    {notebooks && (
                        <NotebookSelect
                            id={id}
                            ariaLabel="保存位置"
                            emptyLabel="根目录"
                            notebooks={notebooks}
                            value={folder}
                            disabled={pending}
                            onValueChange={setFolder}
                        />
                    )}
                    <div className="flex flex-wrap items-center gap-[var(--space-2)]">
                        <CopyDraft text={fullText(selected)} />
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={pending}
                            onClick={() => {
                                setError(null);
                                setDiscard(true);
                            }}
                        >
                            放弃
                        </Button>
                        {error && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={reload}
                            >
                                重试
                            </Button>
                        )}
                    </div>
                </WorkspaceFormDialog>
            )}
            {selected && discard && (
                <WorkspaceConfirmDialog
                    open
                    onOpenChange={(open) => {
                        if (!open) setDiscard(false);
                    }}
                    title="放弃这份本机草稿？"
                    description="未同步的内容将无法找回。已保存的文档不受影响。"
                    error={error}
                    pending={pending}
                    confirmLabel="放弃草稿"
                    pendingLabel="正在放弃…"
                    agentConfirm="discard-document-draft"
                    onConfirm={async () => {
                        if (!isCurrent()) return;
                        setPending(true);
                        try {
                            await discardNewDraft(selected);
                            close();
                            reload();
                        } catch {
                            setError("无法放弃草稿，请重试");
                        } finally {
                            setPending(false);
                        }
                    }}
                />
            )}
        </div>
    );
}
