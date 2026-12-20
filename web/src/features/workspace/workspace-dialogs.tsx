import type { FormEvent, ReactNode } from "react";
import type { DocumentNotebookDto } from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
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
import { StatusBanner } from "../../components/searcher/semantic.tsx";

export const errorText = (cause: unknown, fallback: string) =>
    cause instanceof Error ? cause.message : fallback;

interface NotebookSelectProps {
    id: string;
    ariaLabel: string;
    emptyLabel: string;
    notebooks: readonly DocumentNotebookDto[];
    value: string;
    disabled: boolean;
    onValueChange: (value: string) => void;
}

export function NotebookSelect(p: NotebookSelectProps) {
    const items = [
        { value: "", label: p.emptyLabel },
        ...p.notebooks.map((nb) => ({ value: nb.id, label: nb.name })),
    ];
    return (
        <Select
            items={items}
            value={p.value}
            onValueChange={(next) => {
                if (next !== null) p.onValueChange(next);
            }}
            disabled={p.disabled}
        >
            <SelectTrigger id={p.id} aria-label={p.ariaLabel}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {items.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                        {item.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

interface WorkspaceFormDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description?: string;
    error: string | null;
    pending: boolean;
    submitLabel: string;
    pendingLabel: string;
    submitDisabled?: boolean;
    onSubmit: (event: FormEvent) => void;
    children: ReactNode;
}

export function WorkspaceFormDialog(p: WorkspaceFormDialogProps) {
    return (
        <Dialog open={p.open} onOpenChange={p.onOpenChange}>
            <DialogContent>
                <form
                    className="documents-dialog-form grid gap-[var(--space-4)]"
                    onSubmit={p.onSubmit}
                >
                    <DialogHeader>
                        <DialogTitle>{p.title}</DialogTitle>
                        {p.description && (
                            <DialogDescription>
                                {p.description}
                            </DialogDescription>
                        )}
                    </DialogHeader>
                    {p.children}
                    {p.error && (
                        <StatusBanner tone="error" density="compact">
                            {p.error}
                        </StatusBanner>
                    )}
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={p.pending}
                            onClick={() => p.onOpenChange(false)}
                        >
                            取消
                        </Button>
                        <Button
                            type="submit"
                            variant="default"
                            disabled={p.pending || p.submitDisabled}
                        >
                            {p.pending ? p.pendingLabel : p.submitLabel}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

interface WorkspaceConfirmDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description: ReactNode;
    error: string | null;
    pending: boolean;
    confirmLabel: string;
    pendingLabel: string;
    agentConfirm: string;
    onConfirm: () => Promise<void>;
}

export function WorkspaceConfirmDialog(p: WorkspaceConfirmDialogProps) {
    return (
        <AlertDialog open={p.open} onOpenChange={p.onOpenChange}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{p.title}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {p.description}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {p.error && (
                    <StatusBanner tone="error" density="compact">
                        {p.error}
                    </StatusBanner>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel
                        disabled={p.pending}
                        onClick={() => p.onOpenChange(false)}
                    >
                        取消
                    </AlertDialogCancel>
                    <AlertDialogAction
                        variant="destructive"
                        disabled={p.pending}
                        data-agent-confirm={p.agentConfirm}
                        onClick={(event) => {
                            event.preventDefault();
                            void p.onConfirm();
                        }}
                    >
                        {p.pending ? p.pendingLabel : p.confirmLabel}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
