import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
    DOCUMENT_VERSION_PAGE_SIZE,
    type DocumentCleanupPreview,
    type DocumentDto,
    type DocumentRestorePreview,
    type DocumentVersionDetail,
    type DocumentVersionDto,
} from "@shared/documents.ts";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    LoadingState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { ApiError } from "../../lib/api.ts";
import { useDocumentReadOnly } from "./document-readonly.ts";
import type { DocumentSession } from "./document-session-types.ts";
import { DocumentDifference } from "./DocumentDifference.tsx";

interface HistoryProps {
    session: DocumentSession;
    userId: string;
    current: DocumentDto;
    revision: number;
    onOpenChange: (open: boolean) => void;
    onChanged?: () => void;
}

const REASONS = {
    manual: "手动保存",
    snapshot: "自动快照",
    conflict_resolution: "处理冲突",
    restore: "版本恢复",
    system: "系统保存",
};
const SOURCES = { manual: "人工", ai: "AI", mixed: "人工与 AI" };

export function DocumentHistoryDialog({
    session,
    userId,
    current,
    revision,
    onOpenChange,
    onChanged,
}: HistoryProps) {
    const readOnly = useDocumentReadOnly(userId, current.id);
    const [versions, setVersions] = useState<DocumentVersionDto[]>([]);
    const [cursor, setCursor] = useState<number>();
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [selected, setSelected] = useState<DocumentVersionDetail>();
    const [baseline, setBaseline] = useState<DocumentVersionDetail>();
    const [pending, setPending] = useState<number>();
    const [plan, setPlan] = useState<
        DocumentRestorePreview | DocumentCleanupPreview
    >();
    const [original, setOriginal] = useState(false);
    const selection = useRef(0);
    const listRequest = useRef(0);
    const previewRequest = useRef(0);
    const owner = useRef(0);
    const active = useCommittedRef({ session, onOpenChange });
    const compare = baseline ?? current;
    const fail = useCallback(
        (err: unknown) => {
            if (
                err instanceof ApiError &&
                [401, 403, 404, 423].includes(err.code)
            ) {
                active.current.onOpenChange(false);
                return;
            }
            setPlan(undefined);
            setError(
                err instanceof Error ? err.message : "读取版本失败，请重试",
            );
        },
        [active],
    );

    const load = useCallback(
        async (before?: number) => {
            const request = ++listRequest.current;
            setLoading(true);
            setError("");
            try {
                const list = await session.listVersions(before);
                if (request !== listRequest.current) return;
                setVersions((prev) => (before ? [...prev, ...list] : list));
                setCursor(
                    list.length === DOCUMENT_VERSION_PAGE_SIZE
                        ? list.at(-1)?.version
                        : undefined,
                );
            } catch (err) {
                if (request === listRequest.current) fail(err);
            } finally {
                if (request === listRequest.current) setLoading(false);
            }
        },
        [session, fail],
    );
    useLayoutEffect(() => {
        setVersions((rows) => rows.length ? [] : rows);
        setCursor(undefined);
        setSelected(undefined);
        setBaseline(undefined);
        setPending(undefined);
        setBusy(false);
        setNotice("");
        setError("");
        setLoading(true);
        return () => {
            owner.current++;
            selection.current++;
            listRequest.current++;
        };
    }, [session]);
    useEffect(() => { void load(); }, [load]);
    useLayoutEffect(() => {
        setPlan(undefined);
        return () => { previewRequest.current++; };
    }, [readOnly, session]);

    const select = async (row: DocumentVersionDto) => {
        const request = ++selection.current;
        setError("");
        setNotice("");
        setPlan(undefined);
        setOriginal(false);
        setPending(row.version);
        try {
            const detail =
                row.id === selected?.id
                    ? selected
                    : row.id === baseline?.id
                      ? baseline
                      : await session.versionDetail(row.version);
            if (request !== selection.current) return;
            setSelected(detail);
            if (detail.id === baseline?.id) setBaseline(undefined);
        } catch (err) {
            if (request === selection.current) fail(err);
        } finally {
            if (request === selection.current) setPending(undefined);
        }
    };
    const prepare = async (cleanup: boolean) => {
        if (!selected || busy || readOnly) return;
        const generation = owner.current;
        const request = ++previewRequest.current;
        setBusy(true);
        setError("");
        setNotice("");
        setOriginal(false);
        try {
            const preview = cleanup
                ? await session.previewCleanup(
                      selected.version,
                      current.version,
                  )
                : await session.previewRestore(
                      selected.version,
                      current.version,
                  );
            if (request === previewRequest.current) setPlan(preview);
        } catch (err) {
            if (request === previewRequest.current) fail(err);
        } finally {
            if (generation === owner.current) setBusy(false);
        }
    };
    const applyVersionPlan = async () => {
        if (!plan || busy || readOnly) return;
        const request = owner.current;
        setBusy(true);
        try {
            if ("files" in plan) {
                await session.cleanupVersion(plan, revision);
                if (request !== owner.current) return;
                setVersions((rows) =>
                    rows.filter((row) => row.version !== plan.targetVersion),
                );
                setSelected(undefined);
                setPlan(undefined);
                setNotice(
                    `已清理 #${plan.targetVersion}，实际释放空间以存储用量为准`,
                );
            } else if (await session.restoreVersion(plan, revision)) {
                // A successful restore can remount the editor's version-keyed dialog.
                if (active.current.session === session) onChanged?.();
                if (request === owner.current) active.current.onOpenChange(false);
            } else {
                throw new Error(
                    session.getSnapshot().error || "当前文档已变化，请重新比较",
                );
            }
        } catch (err) {
            if (request === owner.current) fail(err);
        } finally {
            if (request === owner.current) setBusy(false);
        }
    };
    const copy = async (text: string) => {
        const request = owner.current;
        try {
            await navigator.clipboard.writeText(text);
            if (request === owner.current) setNotice("已复制原文");
        } catch {
            if (request === owner.current) setError("无法访问剪贴板，请查看原文并手动复制");
        }
    };
    const blocked =
        plan &&
        "missing" in plan &&
        (plan.overLimit || plan.missing.length > 0);
    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent className="document-history-dialog flex h-[75dvh] flex-col gap-3 overflow-hidden">
                <DialogHeader>
                    <DialogTitle>历史版本</DialogTitle>
                </DialogHeader>
                <p className="m-0 text-[var(--muted)]">
                    普通编辑最多每 10 分钟自动留一份，不逐键记录。恢复前会保护当前版本。
                </p>
                {error && (
                    <StatusBanner tone="error" density="compact">
                        {error}
                    </StatusBanner>
                )}
                {notice && <div role="status">{notice}</div>}
                <div className="document-history-body flex min-h-0 flex-1 flex-col gap-3">
                    <div className="document-history-list-pane flex min-h-0 flex-col">
                        <div className="document-history-versions flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1">
                            {versions.map((row) => (
                                <Button
                                    type="button"
                                    key={row.id}
                                    className="document-history-version h-auto shrink-0 flex-col items-stretch gap-0 py-2 text-start"
                                    variant={
                                        (pending ?? selected?.version) ===
                                        row.version
                                            ? "outline"
                                            : "ghost"
                                    }
                                    aria-pressed={
                                        (pending ?? selected?.version) ===
                                        row.version
                                    }
                                    disabled={busy}
                                    onClick={() => void select(row)}
                                >
                                    <span>
                                        #{row.version} · {REASONS[row.reason]}
                                        {row.protected && " · 已保护"}
                                    </span>
                                    <span className="font-normal text-[var(--muted)] tabular-nums">
                                        {new Date(row.createdAt).toLocaleString(
                                            "zh-CN",
                                            {
                                                dateStyle: "short",
                                                timeStyle: "short",
                                            },
                                        )}
                                    </span>
                                    <span className="font-normal">
                                        {row.source
                                            ? SOURCES[row.source]
                                            : "来源未知"}
                                    </span>
                                </Button>
                            ))}
                            {loading ? (
                                <LoadingState density="compact">
                                    加载中…
                                </LoadingState>
                            ) : cursor ? (
                                <Button
                                    variant="ghost"
                                    onClick={() => void load(cursor)}
                                >
                                    加载更早版本
                                </Button>
                            ) : (
                                !versions.length &&
                                (error ? (
                                    <Button
                                        variant="outline"
                                        onClick={() => void load()}
                                    >
                                        重试
                                    </Button>
                                ) : (
                                    "暂无版本"
                                ))
                            )}
                        </div>
                    </div>
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto wrap-anywhere">
                        {pending ? (
                            <LoadingState density="compact">
                                正在读取 #{pending}…
                            </LoadingState>
                        ) : selected ? (
                            <>
                                <div className="flex flex-wrap items-center gap-2">
                                    <strong>
                                        {original
                                            ? `#${selected.version} 原文`
                                            : `${baseline ? "历史" : "当前"} #${compare.version} 与 #${selected.version}`}
                                    </strong>
                                    {!plan && (
                                        <>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() =>
                                                    setOriginal(!original)
                                                }
                                            >
                                                {original
                                                    ? "查看差异"
                                                    : "查看原文"}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() =>
                                                    void copy(selected.body)
                                                }
                                            >
                                                复制正文
                                            </Button>
                                            {selected.title && (
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    onClick={() =>
                                                        void copy(
                                                            selected.title!,
                                                        )
                                                    }
                                                >
                                                    复制标题
                                                </Button>
                                            )}
                                        </>
                                    )}
                                </div>
                                {!plan && (
                                    <div className="flex flex-wrap gap-2">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => {
                                                setBaseline(
                                                    baseline
                                                        ? undefined
                                                        : selected,
                                                );
                                                setOriginal(false);
                                            }}
                                        >
                                            {baseline
                                                ? "与当前版本比较"
                                                : "与另一份历史比较"}
                                        </Button>
                                        {baseline &&
                                            baseline.id !== selected.id && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    onClick={() => {
                                                        setSelected(baseline);
                                                        setBaseline(selected);
                                                    }}
                                                >
                                                    交换版本
                                                </Button>
                                            )}
                                    </div>
                                )}
                                {baseline?.id === selected.id ? (
                                    <p>
                                        请选择另一份历史版本，与 #
                                        {baseline.version} 比较。
                                    </p>
                                ) : plan && "files" in plan ? (
                                    <div className="space-y-2" role="status">
                                        <p>
                                            仅历史附件占用{" "}
                                            {plan.historyBytes.toLocaleString()}{" "}
                                            字节，预计释放{" "}
                                            {plan.releaseBytes.toLocaleString()}{" "}
                                            字节。
                                        </p>
                                        <p>
                                            永久删除 #{plan.targetVersion}
                                            {plan.protected && " 保护点"}
                                            ，将无法再恢复此版本。此操作不可撤销。
                                        </p>
                                        {plan.files.length > 0 && (
                                            <>
                                                <strong>
                                                    同时删除以下附件
                                                </strong>
                                                <ul>
                                                    {plan.files.map((file) => (
                                                        <li key={file.assetId}>
                                                            {file.originalName}
                                                            （
                                                            {file.byteSize.toLocaleString()}{" "}
                                                            字节）
                                                        </li>
                                                    ))}
                                                </ul>
                                            </>
                                        )}
                                    </div>
                                ) : (
                                    <>
                                        {plan && (
                                            <div role="status">
                                                {plan.overLimit && (
                                                    <p>
                                                        恢复后附件数量超限，请先整理附件。
                                                    </p>
                                                )}
                                                {plan.missing.length > 0 && (
                                                    <>
                                                        <strong>
                                                            无法读取以下附件，不能完整恢复
                                                        </strong>
                                                        <ul>
                                                            {plan.missing.map(
                                                                (name) => (
                                                                    <li
                                                                        key={
                                                                            name
                                                                        }
                                                                    >
                                                                        {name}
                                                                    </li>
                                                                ),
                                                            )}
                                                        </ul>
                                                    </>
                                                )}
                                                {!blocked &&
                                                    `将用 #${plan.targetVersion} 替换当前标题和正文，保留 #${plan.version} 供反悔。`}
                                            </div>
                                        )}
                                        {original ? (
                                            <div className="whitespace-pre-wrap">
                                                <strong>
                                                    {selected.title || "无标题"}
                                                </strong>
                                                <p>
                                                    {selected.body || "无正文"}
                                                </p>
                                            </div>
                                        ) : (
                                            <div className="space-y-2">
                                                <p className="text-[var(--muted)]">
                                                    <del>删除</del> ·{" "}
                                                    <ins>新增</ins>
                                                </p>
                                                <strong>标题</strong>
                                                <DocumentDifference
                                                    from={compare.title ?? ""}
                                                    to={selected.title ?? ""}
                                                />
                                                <strong>正文</strong>
                                                <DocumentDifference
                                                    from={compare.body}
                                                    to={selected.body}
                                                />
                                            </div>
                                        )}
                                    </>
                                )}
                            </>
                        ) : (
                            <p>选择历史版本，查看标题和正文的差异。</p>
                        )}
                    </div>
                </div>
                <DialogFooter>
                    {plan && !readOnly ? (
                        <>
                            <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => setPlan(undefined)}
                            >
                                取消
                            </Button>
                            {!blocked && (
                                <Button
                                    disabled={busy}
                                    onClick={() => void applyVersionPlan()}
                                >
                                    {"files" in plan
                                        ? "永久清理此版本"
                                        : "确认恢复"}
                                </Button>
                            )}
                        </>
                    ) : (
                        <>
                            <DialogClose
                                render={
                                    <Button type="button" variant="outline" />
                                }
                            >
                                关闭
                            </DialogClose>
                            {!readOnly && selected && !pending && !baseline && (
                                <>
                                    <Button
                                        variant="ghost"
                                        disabled={busy}
                                        onClick={() => void prepare(true)}
                                    >
                                        占用与清理
                                    </Button>
                                    <Button
                                        disabled={
                                            busy ||
                                            current.version === selected.version
                                        }
                                        onClick={() => void prepare(false)}
                                    >
                                        恢复
                                    </Button>
                                </>
                            )}
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
