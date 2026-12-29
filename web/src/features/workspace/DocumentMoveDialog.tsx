import { useEffect, useId, useRef, useState } from "react";
import {
    DOCUMENT_MOVE_MAX_ITEMS,
    type DocumentMoveResult,
    type DocumentNotebookDto,
    type DocumentSummaryDto,
    getDocumentPosition,
    getNotebookPath,
    type MoveDocumentsInput,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import { api, json } from "../../lib/api.ts";
import {
    errorText,
    NotebookSelect,
    WorkspaceFormDialog,
} from "./workspace-dialogs.tsx";

type Destination = { id: string | null; notebooks: DocumentNotebookDto[] };

function location({ id, notebooks }: Destination) {
    if (!id) return "顶层";
    const leaf = notebooks.find((n) => n.id === id);
    if (!leaf) return "文件夹已删除";
    const parent = notebooks.find((n) => n.id === leaf.parentId);
    return parent ? `${parent.name} / ${leaf.name}` : leaf.name;
}

function protectedReason(doc: DocumentSummaryDto) {
    return doc.kind === "inbox"
        ? "待办文档不能移动"
        : doc.locked
          ? "私密文档已锁定"
          : null;
}

export function DocumentMoveDialog(props: {
    items: DocumentSummaryDto[];
    notebooks: DocumentNotebookDto[];
    onClose: () => void;
    onChanged: () => void;
}) {
    const pickerId = useId();
    const [items, setItems] = useState(props.items);
    const [notebooks, setNotebooks] = useState(props.notebooks);
    const [selected, setSelected] = useState<string[]>([]);
    const [target, setTarget] = useState<string | null>(null);
    const [review, setReview] = useState<MoveDocumentsInput | null>(null);
    const [results, setResults] = useState<DocumentMoveResult[] | null>(null);
    const [unknown, setUnknown] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const controller = useRef<AbortController | null>(null);
    useEffect(() => () => controller.current?.abort(), []);

    const failed =
        results?.filter((r) => r.status === "failed").map((r) => r.id) ?? [];
    const chosen = items.filter((item) => selected.includes(item.id));
    const rows = review ? chosen : items;
    const submit = async () => {
        if (pending) return;
        setError(null);
        if (results && !failed.length) return props.onClose();
        if (!review) {
            try {
                setReview({
                    items: chosen.map((doc) => ({
                        id: doc.id,
                        source: getDocumentPosition(doc, notebooks),
                    })),
                    notebookId: target,
                    targetPath: getNotebookPath(notebooks, target),
                });
            } catch (cause) {
                setError(errorText(cause, "目录已变化，请重新选择"));
                props.onChanged();
            }
            return;
        }
        setPending(true);
        const request = new AbortController();
        controller.current = request;
        const { signal } = request;
        try {
            if (results || unknown) {
                const ids = unknown ? selected : failed;
                const [latest, folders] = await Promise.all([
                    api<DocumentSummaryDto[]>(
                        "/api/document-positions/preview",
                        { ...json("POST", { ids }), signal },
                    ),
                    api<DocumentNotebookDto[]>("/api/document-notebooks", {
                        signal,
                    }),
                ]);
                if (signal.aborted) return;
                const byId = new Map(latest.map((d) => [d.id, d]));
                const retry: DocumentSummaryDto[] = [];
                const checked = review.items.map(
                    ({ id, source }): DocumentMoveResult => {
                        const doc = byId.get(id);
                        if (!doc)
                            return {
                                id,
                                status: "skipped",
                                message: "文档不存在",
                            };
                        if (
                            unknown &&
                            doc.positionRevision !== source.positionRevision
                        ) {
                            return {
                                id,
                                status: "skipped",
                                message: `位置已变化，当前在${location({ id: doc.notebookId, notebooks: folders })}，未重复移动`,
                            };
                        }
                        const reason = protectedReason(doc);
                        if (reason)
                            return { id, status: "skipped", message: reason };
                        retry.push(doc);
                        return {
                            id,
                            status: "failed",
                            message: "位置未变化，可重试",
                        };
                    },
                );
                if (unknown) {
                    setResults(checked);
                    setUnknown(false);
                } else {
                    setItems(retry);
                    setNotebooks(folders);
                    setSelected(retry.map((d) => d.id));
                    setReview(null);
                    setResults(null);
                    if (target && !folders.some((n) => n.id === target)) {
                        setTarget(null);
                        setError("目标文件夹已删除，请重新选择位置");
                    } else if (!retry.length)
                        setError("失败项已删除或锁定，没有可重试的文档");
                }
                props.onChanged();
            } else {
                const outcome = await api<DocumentMoveResult[]>(
                    "/api/document-positions",
                    { ...json("POST", review), signal },
                );
                if (signal.aborted) return;
                setResults(outcome);
                props.onChanged();
            }
        } catch (cause) {
            if (signal.aborted) return;
            if (!results && !unknown) {
                setUnknown(true);
                setError("移动结果待核实。请先检查当前位置，避免重复移动。");
            } else setError(errorText(cause, "无法读取当前位置，请重试"));
        } finally {
            if (!signal.aborted) setPending(false);
        }
    };
    return (
        <WorkspaceFormDialog
            open
            onOpenChange={(open) => {
                if (!open && !pending) props.onClose();
            }}
            title={results ? "移动结果" : review ? "确认移动" : "批量移动"}
            description={
                review
                    ? `目标：${location({ id: target, notebooks })}，按下列顺序放在最前面。`
                    : `仅列出当前已加载的文档，可跨已加载页选择，最多 ${DOCUMENT_MOVE_MAX_ITEMS} 篇。`
            }
            pending={pending}
            error={error}
            pendingLabel={results || unknown ? "正在核对…" : "移动中…"}
            submitDisabled={!review && !chosen.length}
            submitLabel={
                unknown
                    ? "核实位置"
                    : results
                      ? failed.length
                          ? `重试失败项（${failed.length}）`
                          : "完成"
                      : review
                        ? `确认移动（${chosen.length}）`
                        : `预览移动（${chosen.length}）`
            }
            onSubmit={(event) => {
                event.preventDefault();
                void submit();
            }}
        >
            {!review && (
                <div className="grid min-w-0 gap-1">
                    <label htmlFor={pickerId}>移动到</label>
                    <NotebookSelect
                        id={pickerId}
                        ariaLabel="移动到"
                        emptyLabel="顶层"
                        notebooks={notebooks.map((n) => ({
                            ...n,
                            name: location({ id: n.id, notebooks }),
                        }))}
                        value={target ?? ""}
                        disabled={pending}
                        onValueChange={(value) => setTarget(value || null)}
                    />
                </div>
            )}
            {review && !results && !unknown && (
                <Button
                    type="button"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => setReview(null)}
                >
                    修改选择或位置
                </Button>
            )}
            <div
                className="max-h-[40dvh] min-w-0 overflow-y-auto"
                role="group"
                aria-label="待移动文档"
            >
                {rows.map((doc) => {
                    const reason = protectedReason(doc);
                    const result = results?.find((r) => r.id === doc.id);
                    const checked = selected.includes(doc.id);
                    return (
                        <label
                            key={doc.id}
                            data-move-id={doc.id}
                            data-move-result={result?.status}
                            className="flex min-w-0 items-start gap-2 py-2 text-sm"
                        >
                            {!review && (
                                <Checkbox
                                    className="mt-1"
                                    checked={checked}
                                    aria-label={doc.displayTitle}
                                    disabled={
                                        !!reason ||
                                        (!checked &&
                                            selected.length >=
                                                DOCUMENT_MOVE_MAX_ITEMS)
                                    }
                                    onCheckedChange={(next) =>
                                        setSelected(
                                            next
                                                ? [...selected, doc.id]
                                                : selected.filter(
                                                      (id) => id !== doc.id,
                                                  ),
                                        )
                                    }
                                />
                            )}
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                                {doc.displayTitle}
                                <span className="block text-[var(--muted)]">
                                    {location({
                                        id: doc.notebookId,
                                        notebooks,
                                    })}
                                </span>
                            </span>
                            {result ? (
                                <span className="max-w-[50%] [overflow-wrap:anywhere]">
                                    {result.status === "moved"
                                        ? "已移动"
                                        : `${result.status === "failed" ? "失败" : "未移动"}：${result.message}`}
                                </span>
                            ) : (
                                reason
                            )}
                        </label>
                    );
                })}
            </div>
        </WorkspaceFormDialog>
    );
}
