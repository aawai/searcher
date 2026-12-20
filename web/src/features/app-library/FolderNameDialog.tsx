import { useEffect, useState } from "react";
import {
    Dialog,
    DialogBackdrop,
    DialogFooter,
    DialogPopup,
    DialogPortal,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    FormField,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import type { LauncherGroup } from "../../components/searcher/launcherTiles.ts";

export interface FolderNameDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    mode: "create" | "rename";
    initialName?: string;
    onSubmit: (name: string) => Promise<void>;
}

function useDialogSubmission(open: boolean) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        if (open) {
            setError("");
            setBusy(false);
        }
    }, [open]);
    const run = async (task: () => Promise<void>, close: () => void) => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await task();
            close();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy(false);
        }
    };
    return { busy, error, run };
}

export function FolderNameDialog({
    open,
    onOpenChange,
    mode,
    initialName = "",
    onSubmit,
}: FolderNameDialogProps) {
    const [name, setName] = useState(initialName);
    const { busy: isSubmitting, error, run } = useDialogSubmission(open);

    useEffect(() => {
        if (open) setName(initialName);
    }, [open, initialName]);

    const trimmed = name.trim();
    const isCreate = mode === "create";
    const handleSubmit = (e: React.SyntheticEvent) => {
        e.preventDefault();
        if (!trimmed) return;
        void run(() => onSubmit(trimmed), () => onOpenChange(false));
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogPortal>
                <DialogBackdrop />
                <DialogPopup className="launcher-folder-dialog">
                    <DialogTitle>
                        {isCreate ? "新建文件夹" : "重命名文件夹"}
                    </DialogTitle>
                    <form
                        onSubmit={handleSubmit}
                        className="launcher-folder-dialog-form flex flex-col gap-[var(--space-4)] mt-[var(--space-3)]"
                    >
                        <FormField
                            label="名称"
                            labelFor="folder-name-input"
                        >
                            <Input
                                id="folder-name-input"
                                autoFocus
                                placeholder="例如：常用工具"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                disabled={isSubmitting}
                                maxLength={50}
                            />
                        </FormField>

                        {error && (
                            <StatusBanner tone="error">{error}</StatusBanner>
                        )}

                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={isSubmitting}
                                onClick={() => onOpenChange(false)}
                            >
                                取消
                            </Button>
                            <Button
                                type="submit"
                                variant="default"
                                disabled={!trimmed || isSubmitting}
                            >
                                {isSubmitting
                                    ? (isCreate ? "创建中…" : "保存中…")
                                    : (isCreate ? "创建" : "保存")}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogPopup>
            </DialogPortal>
        </Dialog>
    );
}

export interface FolderDeleteDialogProps {
    group: LauncherGroup | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: (group: LauncherGroup) => Promise<void>;
}

export function FolderDeleteDialog({
    group,
    open,
    onOpenChange,
    onConfirm,
}: FolderDeleteDialogProps) {
    const { busy: isDeleting, error, run } = useDialogSubmission(open);

    return (
        <AlertDialog open={open} onOpenChange={onOpenChange}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>删除文件夹</AlertDialogTitle>
                    <AlertDialogDescription>
                        删除“{group?.name}”后，其中的应用将移出并保留。
                    </AlertDialogDescription>
                </AlertDialogHeader>

                {error && <p role="alert" className="error m-0">{error}</p>}

                <AlertDialogFooter>
                    <AlertDialogCancel disabled={isDeleting}>
                        取消
                    </AlertDialogCancel>
                    <AlertDialogAction
                        variant="destructive"
                        disabled={isDeleting}
                        data-agent-confirm="删除该应用文件夹"
                        onClick={(e) => {
                            e.preventDefault();
                            if (group) {
                                void run(
                                    () => onConfirm(group),
                                    () => onOpenChange(false),
                                );
                            }
                        }}
                    >
                        {isDeleting ? "删除中…" : "删除"}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
