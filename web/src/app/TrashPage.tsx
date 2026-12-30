import { PageShell } from "../components/searcher/PageShell.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { Lock, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { ChromeIcon } from "../components/ui/retro-pixel-icons.tsx";
import { api } from "../lib/api.ts";
import { type PageHost, usePagePresenter } from "./page-host.tsx";
import { cn } from "../lib/utils.ts";
import { errorMessage, useAppState } from "./state.tsx";
import { Button } from "../components/ui/button.tsx";
import { PageHeader } from "../components/searcher/PageHeader.tsx";
import { authPath } from "./routes.ts";
import { notifyTrashChange, subscribeTrashChanges } from "./trash-events.ts";
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from "../components/ui/tabs.tsx";
import {
    EmptyState,
    LoadingState,
    ManagementTable,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import {
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "../components/ui/table.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../components/ui/alert-dialog.tsx";
import { focusContainer } from "../components/ui/focus-recovery.ts";
import "./trash.css";

interface TrashWebApp {
    id: string;
    userId: string;
    name: string;
    url: string;
    groupId: string | null;
    sortOrder: number;
    openMode: "global" | "current" | "new_tab";
    deletedAt?: number | null;
    createdAt: number;
    updatedAt: number;
}

interface TrashDocument {
    id: string;
    displayTitle: string;
    snippet: string;
    isLocked?: boolean;
    updatedAt: number;
}

interface TrashRowData {
    id: string;
    title: string;
    detail: string;
    isLocked?: boolean;
    deletedAt?: number | null;
    disabled: boolean;
    onRestore: () => void;
    onPurge: () => void;
}

function formatDate(ts?: number | null) {
    if (!ts) return "-";
    return new Date(ts).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function TrashRowActions(
    { row, layout }: { row: TrashRowData; layout: "table" | "card" },
) {
    return (
        <>
            <Button
                type="button"
                variant={layout === "table" ? "ghost" : "outline"}
                size="sm"
                onClick={row.onRestore}
                disabled={row.disabled}
            >
                <ChromeIcon
                    name="rotate-ccw"
                    fallback={RotateCcw}
                    size="1em"
                    className="icon-sm"
                />
                <span>恢复</span>
            </Button>
            <Button
                type="button"
                variant="ghost-danger"
                size="sm"
                onClick={row.onPurge}
                disabled={row.disabled}
            >
                <ChromeIcon
                    name="trash"
                    fallback={Trash2}
                    size="1em"
                    className="icon-sm"
                />
                <span>彻底删除</span>
            </Button>
        </>
    );
}

function TrashSection(
    { label, emptyTitle, columnTitle, rows, loading }: {
        label: string;
        emptyTitle: string;
        columnTitle: string;
        rows: TrashRowData[];
        loading: boolean;
    },
) {
    if (rows.length === 0) {
        return (
            <section
                className="trash-section"
                aria-label={label}
                {...focusContainer}
            >
                {loading ? <LoadingState /> : (
                    <EmptyState
                        illustration="empty-trash"
                        className="trash-empty-state items-center text-center"
                        title={emptyTitle}
                    />
                )}
            </section>
        );
    }
    return (
        <section
            className="trash-section"
            aria-label={label}
            {...focusContainer}
        >
            <div className="trash-table-view">
                <ManagementTable caption={label}>
                    <TableHeader>
                        <TableRow>
                            <TableHead scope="col">{columnTitle}</TableHead>
                            <TableHead scope="col">删除时间</TableHead>
                            <TableHead scope="col" className="trash-cell-end whitespace-nowrap text-end">
                                <span className="sr-only">操作</span>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map((row) => (
                            <TableRow key={row.id}>
                                <TableCell>
                                    <div className="trash-item-name min-w-0 font-medium [overflow-wrap:anywhere]">
                                        <span>{row.title}</span>
                                        {row.isLocked && (
                                            <Lock
                                                className="icon-sm ml-1.5 inline-block align-[-0.125em] text-[var(--muted)]"
                                                data-doc-locked="true"
                                                aria-label="已锁定"
                                            />
                                        )}
                                    </div>
                                    {row.detail && (
                                        <div className="trash-item-sub overflow-hidden text-[var(--muted)] [overflow-wrap:anywhere]">
                                            {row.detail}
                                        </div>
                                    )}
                                </TableCell>
                                <TableCell className="trash-item-date text-[var(--muted)] tabular-nums whitespace-nowrap">
                                    {formatDate(row.deletedAt)}
                                </TableCell>
                                <TableCell className="trash-cell-end whitespace-nowrap text-end">
                                    <div className="trash-item-actions flex items-center justify-end gap-2">
                                        <TrashRowActions
                                            row={row}
                                            layout="table"
                                        />
                                    </div>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </ManagementTable>
            </div>
            <div className="trash-mobile-list px-4">
                {rows.map((row) => (
                    <div key={row.id} className="trash-mobile-card grid gap-1 py-3">
                        <div className="trash-item-name min-w-0 font-medium [overflow-wrap:anywhere]">
                            <span>{row.title}</span>
                            {row.isLocked && (
                                <Lock
                                    className="icon-sm ml-1.5 inline-block align-[-0.125em] text-[var(--muted)]"
                                    data-doc-locked="true"
                                    aria-label="已锁定"
                                />
                            )}
                        </div>
                        {row.detail && (
                            <div className="trash-item-sub overflow-hidden text-[var(--muted)] [overflow-wrap:anywhere]">
                                {row.detail}
                            </div>
                        )}
                        <div className="trash-item-date text-[var(--muted)] tabular-nums whitespace-nowrap">
                            删除时间：{formatDate(row.deletedAt)}
                        </div>
                        <div className="trash-card-actions flex flex-wrap gap-2 mt-2">
                            <TrashRowActions row={row} layout="card" />
                        </div>
                    </div>
                ))}
            </div>
        </section>
    );
}

export function TrashPage() {
    return <TrashContent host={usePagePresenter()} />;
}

export function TrashContent({ host }: { host: PageHost }) {
    const { authSession } = useAppState();
    return <TrashSessionContent key={authSession.generation} host={host} />;
}

function TrashSessionContent({ host }: { host: PageHost }) {
    const { user, authSession } = useAppState();
    const { location, Link } = host;
    const [tab, setTab] = useState<"webapps" | "documents">("webapps");
    const [webapps, setWebapps] = useState<TrashWebApp[]>([]);
    const [documents, setDocuments] = useState<TrashDocument[]>([]);
    const [loading, setLoading] = useState(false);
    const [initialized, setInitialized] = useState(false);
    const [error, setError] = useState("");
    const [status, setStatus] = useState("");
    const [actionId, setActionId] = useState<string | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<
        | { type: "webapp"; id: string; name: string }
        | { type: "document"; id: string; title: string }
        | null
    >(null);
    const [deleting, setDeleting] = useState(false);
    const userId = user?.id;
    type TrashSession = { generation: number; isCurrent: () => boolean };
    const session = useRef<TrashSession | null>(null);

    const loadTrash = useCallback(async () => {
        const currentSession = session.current;
        if (!userId || !currentSession?.isCurrent()) return;
        const generation = ++currentSession.generation;
        setLoading(true);
        setError("");
        try {
            const [waList, docPage] = await Promise.all([
                api<TrashWebApp[]>("/api/webapps/trash"),
                api<{ items: TrashDocument[] }>("/api/documents/trash"),
            ]);
            if (!currentSession.isCurrent() || generation !== currentSession.generation) {
                return;
            }
            setWebapps(waList);
            setDocuments(docPage.items);
        } catch (e) {
            if (currentSession.isCurrent() && generation === currentSession.generation) {
                setError(errorMessage(e));
            }
        } finally {
            if (currentSession.isCurrent() && generation === currentSession.generation) {
                setLoading(false);
                setInitialized(true);
            }
        }
    }, [userId]);

    useEffect(() => {
        const active: TrashSession = {
            generation: 0,
            isCurrent: () => session.current === active && authSession.isCurrent(),
        };
        session.current = active;
        void loadTrash();
        const unsubscribe = subscribeTrashChanges((change) => {
            if (
                authSession.isCurrent() && change.source === "desktop" &&
                change.userId === authSession.userId
            ) {
                void loadTrash();
            }
        });
        return () => {
            session.current = null;
            unsubscribe();
        };
    }, [authSession, loadTrash]);

    async function restoreWebApp(id: string) {
        const currentSession = session.current;
        if (!currentSession?.isCurrent()) return;
        setActionId(id);
        setError("");
        setStatus("");
        try {
            await api(`/api/webapps/${encodeURIComponent(id)}/restore`, {
                method: "POST",
            });
            if (!currentSession.isCurrent()) return;
            ++currentSession.generation;
            setLoading(false);
            notifyTrashChange({
                userId: user!.id,
                domain: "webapps",
                source: "trash",
                itemId: id,
            });
            setStatus("应用已恢复");
            setWebapps((prev) => prev.filter((item) => item.id !== id));
            void loadTrash();
        } catch (e) {
            if (currentSession.isCurrent()) setError(errorMessage(e));
        } finally {
            if (currentSession.isCurrent()) setActionId(null);
        }
    }

    async function handleConfirmDelete() {
        const currentSession = session.current;
        if (!deleteTarget || !currentSession?.isCurrent()) return;
        setDeleting(true);
        setActionId(deleteTarget.id);
        setError("");
        setStatus("");
        try {
            if (deleteTarget.type === "webapp") {
                await api(
                    `/api/webapps/${
                        encodeURIComponent(deleteTarget.id)
                    }/permanent`,
                    {
                        method: "DELETE",
                    },
                );
                if (!currentSession.isCurrent()) return;
                ++currentSession.generation;
                setLoading(false);
                notifyTrashChange({
                    userId: user!.id,
                    domain: "webapps",
                    source: "trash",
                    itemId: deleteTarget.id,
                });
                setStatus("应用已彻底删除");
                setWebapps((prev) =>
                    prev.filter((item) => item.id !== deleteTarget.id)
                );
            } else {
                await api(
                    `/api/documents/${
                        encodeURIComponent(deleteTarget.id)
                    }/permanent`,
                    {
                        method: "DELETE",
                    },
                );
                if (!currentSession.isCurrent()) return;
                ++currentSession.generation;
                setLoading(false);
                notifyTrashChange({
                    userId: user!.id,
                    domain: "documents",
                    source: "trash",
                    itemId: deleteTarget.id,
                });
                setStatus("文档已彻底删除");
                setDocuments((prev) =>
                    prev.filter((item) => item.id !== deleteTarget.id)
                );
            }
            setDeleteTarget(null);
            void loadTrash();
        } catch (e) {
            if (currentSession.isCurrent()) {
                setError(errorMessage(e));
                setDeleteTarget(null);
            }
        } finally {
            if (currentSession.isCurrent()) {
                setDeleting(false);
                setActionId(null);
            }
        }
    }
    async function restoreDocument(id: string) {
        const currentSession = session.current;
        if (!currentSession?.isCurrent()) return;
        setActionId(id);
        setError("");
        setStatus("");
        try {
            await api(`/api/documents/${encodeURIComponent(id)}/restore`, {
                method: "POST",
            });
            if (!currentSession.isCurrent()) return;
            ++currentSession.generation;
            setLoading(false);
            notifyTrashChange({
                userId: user!.id,
                domain: "documents",
                source: "trash",
                itemId: id,
            });
            setStatus("文档已恢复");
            setDocuments((prev) => prev.filter((item) => item.id !== id));
            void loadTrash();
        } catch (e) {
            if (currentSession.isCurrent()) setError(errorMessage(e));
        } finally {
            if (currentSession.isCurrent()) setActionId(null);
        }
    }

    if (!user) {
        return (
            <PageShell
                archetype="management"
                className="trash-page"
                data-host-narrow={host.narrow ? "true" : undefined}
            >
                <PageHeader title="回收站" />
                <EmptyState
                    illustration="auth-required"
                    className="trash-empty-state items-center text-center"
                    title="未登录"
                    action={
                        <Button
                            variant="default"
                            render={<Link to={authPath("login", location)} />}
                        >
                            登录
                        </Button>
                    }
                />
            </PageShell>
        );
    }

    const webappRows: TrashRowData[] = webapps.map((item) => ({
        id: item.id,
        title: item.name,
        detail: item.url,
        deletedAt: item.deletedAt,
        disabled: actionId === item.id || deleting,
        onRestore: () => void restoreWebApp(item.id),
        onPurge: () =>
            setDeleteTarget({
                type: "webapp",
                id: item.id,
                name: item.name,
            }),
    }));
    const documentRows: TrashRowData[] = documents.map((document) => ({
        id: document.id,
        title: document.displayTitle,
        detail: document.isLocked ? "" : document.snippet,
        isLocked: Boolean(document.isLocked),
        deletedAt: document.updatedAt,
        disabled: actionId === document.id || deleting,
        onRestore: () => void restoreDocument(document.id),
        onPurge: () =>
            setDeleteTarget({
                type: "document",
                id: document.id,
                title: document.displayTitle,
            }),
    }));
    const pending = !initialized || loading;

    const refreshButton = (
        <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadTrash()}
            disabled={loading}
        >
            <ChromeIcon
                name="refresh"
                fallback={RefreshCw}
                size="1em"
                className={cn(
                    "icon-sm",
                    loading && "animate-spin",
                )}
            />
            <span>{loading ? "刷新中…" : "刷新"}</span>
        </Button>
    );

    return (
        <PageShell
            as={host.inWindow ? "section" : "main"}
            archetype="management"
            className="trash-page"
            data-host-narrow={host.narrow ? "true" : undefined}
        >
            {host.inWindow
                ? <h1 className="sr-only">回收站</h1>
                : <PageHeader title="回收站" actions={refreshButton} />}
            <Tabs
                value={tab}
                onValueChange={(val) => setTab(val as "webapps" | "documents")}
                className="trash-tabs m-0 gap-0"
            >
                <div className="trash-toolbar ui-toolbar gap-3 mb-4">
                    <TabsList>
                        <TabsTrigger value="webapps">
                            应用 {webapps.length}
                        </TabsTrigger>
                        <TabsTrigger value="documents">
                            文档 {documents.length}
                        </TabsTrigger>
                    </TabsList>
                    {host.inWindow && refreshButton}
                </div>
                {status && (
                    <StatusBanner tone="success" className="trash-status mb-4">
                        {status}
                    </StatusBanner>
                )}
                {error && (
                    <StatusBanner tone="error" className="trash-status mb-4">
                        {error}
                    </StatusBanner>
                )}
                <TabsContent value="webapps">
                    <TrashSection
                        label="已删除的应用"
                        emptyTitle="暂无应用"
                        columnTitle="应用"
                        rows={webappRows}
                        loading={pending}
                    />
                </TabsContent>
                <TabsContent value="documents">
                    <TrashSection
                        label="已删除的文档"
                        emptyTitle="暂无文档"
                        columnTitle="文档"
                        rows={documentRows}
                        loading={pending}
                    />
                </TabsContent>
            </Tabs>

            <AlertDialog
                open={deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open && !deleting) setDeleteTarget(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>彻底删除</AlertDialogTitle>
                        <AlertDialogDescription>
                            {deleteTarget?.type === "webapp"
                                ? `永久删除“${deleteTarget.name}”？删除后无法恢复。`
                                : `永久删除“${deleteTarget?.title}”？删除后无法恢复。`}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={deleting}>
                            取消
                        </AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={deleting}
                            data-agent-confirm="永久删除该回收站项目，删除后无法恢复"
                            onClick={handleConfirmDelete}
                        >
                            {deleting ? "删除中…" : "彻底删除"}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </PageShell>
    );
}
