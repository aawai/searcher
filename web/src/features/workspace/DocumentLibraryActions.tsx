import { type FormEvent, useId, useState } from "react";
import {
    ArrowDown,
    ArrowUp,
    FolderInput,
    MoreHorizontal,
    Pencil,
    Pin,
    Star,
    Trash2,
} from "lucide-react";
import {
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentDto,
    type DocumentNotebookDto,
    type DocumentSummaryDto,
} from "@shared/documents.ts";
import { api, json } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    ContextMenuItem,
    ContextMenuSeparator,
} from "../../components/ui/context-menu.tsx";
import {
    FormField,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { useAppState } from "../../app/state.tsx";
import { notifyTrashChange } from "../../app/trash-events.ts";
import {
    NotebookSelect,
    WorkspaceConfirmDialog,
    WorkspaceFormDialog,
} from "./workspace-dialogs.tsx";

export interface DocumentLibraryActionsProps {
    item: DocumentSummaryDto;
    notebooks: DocumentNotebookDto[];
    onChanged: () => void;
    onTrashed?: (id: string) => void;
    onError?: (message: string) => void;
    showReorderActions?: boolean;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
}

type DocumentModal =
    | { kind: "rename"; title: string }
    | { kind: "move"; notebookId: string | null }
    | { kind: "trash" };

const errMessage = (err: unknown) =>
    err instanceof Error ? err.message : String(err);

export function useDocumentActions({
    item,
    notebooks,
    onChanged,
    onTrashed,
    onError,
    showReorderActions,
    onMoveUp,
    onMoveDown,
}: DocumentLibraryActionsProps) {
    const { authSession } = useAppState();
    const [modal, setModal] = useState<DocumentModal | null>(null);
    const [pending, setPending] = useState(false);
    const [modalError, setModalError] = useState<string | null>(null);
    const [isBusy, setIsBusy] = useState(false);
    const [toggleError, setToggleError] = useState<string | null>(null);

    const renameTitleId = useId();
    const moveNotebookId = useId();

    const openModal = (next: DocumentModal) => {
        setModalError(null);
        setPending(false);
        setModal(next);
    };
    const closeModal = (open: boolean) => {
        if (!open && !pending) setModal(null);
    };

    const runModalAction = async (
        action: () => Promise<void>,
        afterSuccess?: () => void,
    ) => {
        if (pending) return;
        setPending(true);
        setModalError(null);
        try {
            await action();
            setModal(null);
            onChanged();
            afterSuccess?.();
        } catch (err) {
            setModalError(errMessage(err));
        } finally {
            setPending(false);
        }
    };

    const handleRenameSubmit = (event: FormEvent) => {
        event.preventDefault();
        if (modal?.kind !== "rename" || pending) return;
        if (modal.title.length > DOCUMENT_TITLE_MAX_LENGTH) {
            setModalError(
                `标题长度不能超过 ${DOCUMENT_TITLE_MAX_LENGTH} 个字符`,
            );
            return;
        }
        const title = modal.title.trim() || null;
        void runModalAction(async () => {
            const doc = await api<DocumentDto>(`/api/documents/${item.id}`);
            await api<DocumentDto>(
                `/api/documents/${item.id}`,
                json("PATCH", { version: doc.version, title }),
            );
        });
    };

    const handleMoveSubmit = (event: FormEvent) => {
        event.preventDefault();
        if (modal?.kind !== "move" || pending) return;
        const { notebookId } = modal;
        void runModalAction(async () => {
            await api(
                `/api/documents/${item.id}/position`,
                json("POST", { notebookId }),
            );
        });
    };

    const handleTrashConfirm = async () => {
        await runModalAction(async () => {
            const doc = await api<DocumentDto>(`/api/documents/${item.id}`);
            await api<null>(
                `/api/documents/${item.id}?version=${doc.version}`,
                { method: "DELETE" },
            );
            if (authSession.isCurrent() && authSession.userId) {
                notifyTrashChange({
                    userId: authSession.userId,
                    domain: "documents",
                    source: "desktop",
                });
            }
        }, () => onTrashed?.(item.id));
    };

    const toggleFlag = async (field: "isFavorite" | "isHomeFixed") => {
        if (isBusy) return;
        setIsBusy(true);
        setToggleError(null);
        try {
            const doc = await api<DocumentDto>(`/api/documents/${item.id}`);
            await api<DocumentDto>(
                `/api/documents/${item.id}`,
                json("PATCH", { version: doc.version, [field]: !item[field] }),
            );
            onChanged();
        } catch (err) {
            const msg = errMessage(err);
            if (onError) onError(`无法更新笔记：${msg}`);
            else setToggleError(msg);
        } finally {
            setIsBusy(false);
        }
    };

    const titleInput = modal?.kind === "rename" ? modal.title : "";

    const dialogs = (
        <>
            <WorkspaceFormDialog
                open={modal?.kind === "rename"}
                onOpenChange={closeModal}
                title="重命名笔记"
                description="留空将自动取正文首行作为标题。"
                error={modal?.kind === "rename" ? modalError : null}
                pending={pending}
                submitLabel="保存"
                pendingLabel="保存中…"
                submitDisabled={titleInput.length > DOCUMENT_TITLE_MAX_LENGTH}
                onSubmit={handleRenameSubmit}
            >
                <FormField
                    label="笔记标题"
                    labelFor={renameTitleId}
                    labelEnd={`${titleInput.length} / ${DOCUMENT_TITLE_MAX_LENGTH}`}
                >
                    <Input
                        id={renameTitleId}
                        value={titleInput}
                        onChange={(e) =>
                            setModal((cur) =>
                                cur?.kind === "rename"
                                    ? { ...cur, title: e.target.value }
                                    : cur
                            )}
                        maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                        disabled={pending}
                        placeholder="无标题笔记"
                        autoFocus
                    />
                </FormField>
            </WorkspaceFormDialog>

            <WorkspaceFormDialog
                open={modal?.kind === "move"}
                onOpenChange={closeModal}
                title="移动到笔记本"
                error={modal?.kind === "move" ? modalError : null}
                pending={pending}
                submitLabel="移动"
                pendingLabel="移动中…"
                onSubmit={handleMoveSubmit}
            >
                <FormField label="所属笔记本" labelFor={moveNotebookId}>
                    <NotebookSelect
                        id={moveNotebookId}
                        ariaLabel="所属笔记本"
                        emptyLabel="顶层"
                        notebooks={notebooks}
                        value={modal?.kind === "move"
                            ? (modal.notebookId ?? "")
                            : ""}
                        disabled={pending}
                        onValueChange={(next) =>
                            setModal((cur) =>
                                cur?.kind === "move"
                                    ? { ...cur, notebookId: next || null }
                                    : cur
                            )}
                    />
                </FormField>
            </WorkspaceFormDialog>

            <WorkspaceConfirmDialog
                open={modal?.kind === "trash"}
                onOpenChange={closeModal}
                title="移至回收站"
                description={`“${item.displayTitle}”可在回收站中恢复。`}
                error={modal?.kind === "trash" ? modalError : null}
                pending={pending}
                confirmLabel="移至回收站"
                pendingLabel="移入中…"
                agentConfirm="将该笔记移入回收站"
                onConfirm={handleTrashConfirm}
            />

            {/* Non-destructive action error fallback when no inline host handler is passed */}
            <Dialog
                open={toggleError !== null}
                onOpenChange={(open) => !open && setToggleError(null)}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>更新笔记失败</DialogTitle>
                    </DialogHeader>
                    <StatusBanner tone="error" density="compact">
                        {toggleError}
                    </StatusBanner>
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => setToggleError(null)}
                        >
                            关闭
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );

    return {
        item,
        isBusy,
        dialogs,
        rename: () => openModal({ kind: "rename", title: item.title ?? "" }),
        move: () =>
            openModal({ kind: "move", notebookId: item.notebookId ?? null }),
        showReorderActions,
        moveUp: onMoveUp,
        moveDown: onMoveDown,
        trash: () => openModal({ kind: "trash" }),
        toggleFavorite: () => void toggleFlag("isFavorite"),
        toggleHomeFixed: () => void toggleFlag("isHomeFixed"),
    };
}

type MenuKind = "dropdown" | "context";

/** One item list for every note menu; the host picks the primitive family. */
export function DocumentActionMenuItems(
    { actions, menu }: {
        actions: ReturnType<typeof useDocumentActions>;
        menu: MenuKind;
    },
) {
    const Item = menu === "context" ? ContextMenuItem : DropdownMenuItem;
    const Separator = menu === "context"
        ? ContextMenuSeparator
        : DropdownMenuSeparator;
    const { item } = actions;
    return (
        <>
            <Item onClick={actions.rename}>
                <Pencil className="icon-md" />
                <span>重命名</span>
            </Item>
            <Item disabled={actions.isBusy} onClick={actions.toggleFavorite}>
                <Star
                    className={item.isFavorite
                        ? "icon-md documents-favorite-icon"
                        : "icon-md"}
                />
                <span>{item.isFavorite ? "取消收藏" : "收藏"}</span>
            </Item>
            <Item disabled={actions.isBusy} onClick={actions.toggleHomeFixed}>
                <Pin
                    className={item.isHomeFixed
                        ? "icon-md documents-pin-icon"
                        : "icon-md"}
                />
                <span>{item.isHomeFixed ? "取消固定" : "固定到首页"}</span>
            </Item>
            <Item onClick={actions.move}>
                <FolderInput className="icon-md" />
                <span>移动到笔记本</span>
            </Item>
            {actions.showReorderActions && (
                <>
                    <Item disabled={!actions.moveUp} onClick={actions.moveUp}>
                        <ArrowUp className="icon-md" />
                        <span>上移</span>
                    </Item>
                    <Item
                        disabled={!actions.moveDown}
                        onClick={actions.moveDown}
                    >
                        <ArrowDown className="icon-md" />
                        <span>下移</span>
                    </Item>
                </>
            )}
            <Separator />
            <Item variant="destructive" onClick={actions.trash}>
                <Trash2 className="icon-md" />
                <span>移至回收站</span>
            </Item>
        </>
    );
}

/** The visible ⋯ trigger of a list row. */
export function DocumentLibraryActions(props: DocumentLibraryActionsProps) {
    const actions = useDocumentActions(props);
    const label = `笔记操作：${props.item.displayTitle}`;
    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="documents-row-action"
                            aria-label={label}
                            title={label}
                        >
                            <MoreHorizontal className="icon-md" />
                        </Button>
                    }
                    aria-label={label}
                />
                <DropdownMenuContent sideOffset={4}>
                    <DocumentActionMenuItems
                        actions={actions}
                        menu="dropdown"
                    />
                </DropdownMenuContent>
            </DropdownMenu>
            {actions.dialogs}
        </>
    );
}
