import {
    type ReactNode,
    useEffect,
    useState,
    useSyncExternalStore,
} from "react";
import { ChevronDown } from "lucide-react";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import { MEDIA_QUERIES } from "../../design-system/breakpoints.ts";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../ui/alert-dialog.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../ui/dialog.tsx";
import { Button } from "../ui/button.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs.tsx";
import { StatusBanner } from "./semantic.tsx";

export interface ConflictDialogProps {
    open: boolean;
    serverVersion:
        | { title?: string | null; body: string; version: number }
        | null;
    localTitle: string;
    localBody: string;
    onResolve: (choice: "server" | "local" | "new") => Promise<void>;
    /** 暂不处理：关闭弹窗并保留编辑状态，冲突仍待解决。 */
    onDismiss: () => void;
    mergeContent?: ReactNode;
    onMerge?: () => Promise<void>;
}

type ConflictChoice = "server" | "local" | "new";

type ConfirmKind = "server" | "local" | "merge";

const DESTRUCTIVE_CONFIRM: Record<ConfirmKind, string> = {
    server: "丢弃本地修改并采用云端版本，无法撤销。",
    local: "用本地修改覆盖云端，其他设备的更新将被替换。",
    merge: "用合并内容覆盖云端版本，无法撤销。",
};

function ConflictSnapshot({
    title,
    body,
}: {
    title?: string | null;
    body?: string;
}) {
    return (
        <>
            <div className="conflict-field">
                <p className="conflict-value">{title || "无标题文档"}</p>
            </div>
            <div className="conflict-field">
                <pre className="conflict-preview">{body || "无正文"}</pre>
            </div>
        </>
    );
}

function useIsNarrowCompare(): boolean {
    return useSyncExternalStore(
        (onChange) => {
            if (typeof globalThis.matchMedia !== "function") return () => {};
            const media = globalThis.matchMedia(MEDIA_QUERIES.belowMedium);
            media.addEventListener("change", onChange);
            return () => media.removeEventListener("change", onChange);
        },
        () =>
            typeof globalThis.matchMedia === "function"
                ? globalThis.matchMedia(MEDIA_QUERIES.belowMedium).matches
                : false,
        () => false,
    );
}

export function ConflictDialog({
    open,
    serverVersion,
    localTitle,
    localBody,
    onResolve,
    onDismiss,
    mergeContent,
    onMerge,
}: ConflictDialogProps) {
    const [submittingChoice, setSubmittingChoice] = useState<
        ConflictChoice | null
    >(null);
    const [confirming, setConfirming] = useState<ConfirmKind | null>(null);
    const [mergeExpanded, setMergeExpanded] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!open) setMergeExpanded(false);
    }, [open]);

    const handleChoice = async (choice: ConflictChoice | "merge") => {
        setError("");
        setConfirming(null);
        try {
            setSubmittingChoice(choice === "merge" ? "local" : choice);
            if (choice === "merge") await onMerge?.();
            else await onResolve(choice);
        } catch (err) {
            const reason = err instanceof Error && err.message
                ? err.message
                : "未知错误";
            setError(
                `处理失败：${reason}（本地修改已保留）`,
            );
        } finally {
            setSubmittingChoice(null);
        }
    };

    const busy = submittingChoice !== null;
    const isServerConfirm = confirming === "server";
    const narrowCompare = useIsNarrowCompare();
    const localPanel = (
        <>
            <div className="conflict-panel-heading">本地修改</div>
            <ConflictSnapshot title={localTitle} body={localBody} />
        </>
    );
    const serverPanel = (
        <>
            <div className="conflict-panel-heading">云端版本</div>
            <ConflictSnapshot
                title={serverVersion?.title}
                body={serverVersion?.body}
            />
        </>
    );

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next || busy) return;
                setConfirming(null);
                onDismiss();
            }}
        >
            <DialogContent
                className="conflict-dialog"
                data-dialog="conflict"
                size="wide"
                scrollable
            >
                <DialogHeader>
                    <DialogTitle>版本冲突</DialogTitle>
                </DialogHeader>

                <div className="conflict-body">
                    {narrowCompare
                        ? (
                            <Tabs
                                defaultValue="local"
                                className="conflict-tabs"
                            >
                                <TabsList className="conflict-tabs-list">
                                    <TabsTrigger value="local">
                                        本地修改
                                    </TabsTrigger>
                                    <TabsTrigger value="server">
                                        云端版本
                                    </TabsTrigger>
                                </TabsList>

                                <div className="conflict-compare-grid">
                                    <TabsContent
                                        value="local"
                                        keepMounted
                                        className="conflict-panel conflict-panel--local"
                                    >
                                        {localPanel}
                                    </TabsContent>

                                    <TabsContent
                                        value="server"
                                        keepMounted
                                        className="conflict-panel conflict-panel--server"
                                    >
                                        {serverPanel}
                                    </TabsContent>
                                </div>
                            </Tabs>
                        )
                        : (
                            <div className="conflict-compare-grid">
                                <section className="conflict-panel conflict-panel--local">
                                    {localPanel}
                                </section>
                                <section className="conflict-panel conflict-panel--server">
                                    {serverPanel}
                                </section>
                            </div>
                        )}
                    {mergeContent && (
                        <div
                            className="conflict-merge"
                            data-expanded={String(mergeExpanded)}
                        >
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="conflict-merge-toggle"
                                aria-expanded={mergeExpanded}
                                onClick={() =>
                                    setMergeExpanded((prev) => !prev)}
                            >
                                <span>
                                    {mergeExpanded ? "收起合并" : "手动合并"}
                                </span>
                                <ChromeIcon
                                    name="chevron-down"
                                    fallback={ChevronDown}
                                    size="1em"
                                    className="icon-sm conflict-merge-chevron"
                                    aria-hidden="true"
                                />
                            </Button>
                            {mergeExpanded && (
                                <div className="conflict-merge-body">
                                    {mergeContent}
                                    {onMerge && (
                                        <div className="conflict-merge-actions">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                data-conflict-action="merge"
                                                disabled={busy}
                                                onClick={() =>
                                                    setConfirming("merge")}
                                            >
                                                保存合并
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {error && (
                    <StatusBanner tone="error" density="compact">
                        {error}
                    </StatusBanner>
                )}

                <DialogFooter bordered className="conflict-actions">
                    <Button
                        type="button"
                        variant="ghost"
                        data-conflict-action="dismiss"
                        disabled={busy}
                        onClick={() => {
                            if (!busy) onDismiss();
                        }}
                    >
                        暂不处理
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        data-conflict-action="server"
                        disabled={busy}
                        onClick={() => setConfirming("server")}
                    >
                        用云端版本
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        data-conflict-action="local"
                        disabled={busy}
                        onClick={() => setConfirming("local")}
                    >
                        用本地修改
                    </Button>
                    <Button
                        type="button"
                        variant="default"
                        className="conflict-action-primary"
                        data-conflict-action="new"
                        disabled={busy}
                        onClick={() => void handleChoice("new")}
                    >
                        {submittingChoice === "new" ? "创建中…" : "另存副本"}
                    </Button>
                </DialogFooter>
            </DialogContent>
            <AlertDialog
                open={confirming !== null}
                onOpenChange={(next) => {
                    if (!next && !busy) setConfirming(null);
                }}
            >
                <AlertDialogContent>
                    {confirming && (
                        <>
                            <AlertDialogHeader>
                                <AlertDialogTitle>
                                    {isServerConfirm
                                        ? "用云端版本？"
                                        : "覆盖云端版本？"}
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                    {DESTRUCTIVE_CONFIRM[confirming]}
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel>返回</AlertDialogCancel>
                                <AlertDialogAction
                                    type="button"
                                    data-conflict-action="confirm"
                                    disabled={busy}
                                    data-agent-confirm={isServerConfirm
                                        ? "使用云端版本并覆盖当前本地修改"
                                        : "覆盖云端版本"}
                                    onClick={() =>
                                        void handleChoice(confirming)}
                                >
                                    {isServerConfirm ? "采用云端" : "覆盖云端"}
                                </AlertDialogAction>
                            </AlertDialogFooter>
                        </>
                    )}
                </AlertDialogContent>
            </AlertDialog>
        </Dialog>
    );
}
