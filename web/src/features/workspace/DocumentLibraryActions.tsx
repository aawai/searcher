import { useState } from "react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import {
    ArrowDown,
    ArrowUp,
    Check,
    FolderInput,
    Lock,
    Pencil,
    Pin,
    Star,
    Trash2,
    Unlock,
} from "lucide-react";
import {
    DOCUMENT_TITLE_MAX_LENGTH,
    getDocumentPosition,
    getNotebookPath,
    type DocumentDto,
    type DocumentNotebookDto,
    type DocumentSummaryDto,
} from "@shared/documents.ts";
import { api, json } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
} from "../../components/ui/context-menu.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { useAppState } from "../../app/state.tsx";
import {
    captureDocumentWrite,
    useDocumentReadOnly,
} from "../documents/document-readonly.ts";
import { prepareTitleWrite } from "../documents/document-title-write.ts";
import { notifyTrashChange } from "../../app/trash-events.ts";
import { WorkspaceConfirmDialog } from "./workspace-dialogs.tsx";
import {
    DocumentLockDialog,
    type DocumentLockDialogMode,
} from "../documents/DocumentLockDialog.tsx";

export interface DocumentLibraryActionsProps {
    item: DocumentSummaryDto;
    notebooks: DocumentNotebookDto[];
    onChanged: () => void;
    onTrashed?: (id: string) => void;
    onError?: (message: string) => void;
    onStartRename?: () => void;
    showReorderActions?: boolean;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
}

const errMessage = (err: unknown) =>
    err instanceof Error ? err.message : String(err);

export function useDocumentActions({
    item,
    notebooks,
    onChanged,
    onTrashed,
    onError,
    onStartRename,
    showReorderActions,
    onMoveUp,
    onMoveDown,
}: DocumentLibraryActionsProps) {
    const { authSession } = useAppState();
    const readOnly = useDocumentReadOnly(authSession.userId ?? "", item.id);
    const canRename = !readOnly && !item.locked && !!authSession.userId;
    const [trashOpen, setTrashOpen] = useState(false);
    const [lockDialogMode, setLockDialogMode] = useState<
        DocumentLockDialogMode | null
    >(null);
    const [pending, setPending] = useState(false);
    const [modalError, setModalError] = useState<string | null>(null);
    const [isBusy, setIsBusy] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);

    const reportError = (msg: string) => {
        if (onError) onError(msg);
        else setActionError(msg);
    };

    const renameCommit = async (rawTitle: string) => {
        if (rawTitle.length > DOCUMENT_TITLE_MAX_LENGTH) {
            throw new Error(`标题不能超过 ${DOCUMENT_TITLE_MAX_LENGTH} 字`);
        }
        const title = rawTitle.trim() || null;
        const write = prepareTitleWrite(authSession, item.id);
        const doc = await api<DocumentDto>(`/api/documents/${item.id}`);
        await write(() =>
            api<DocumentDto>(
                `/api/documents/${item.id}`,
                json("PATCH", { version: doc.version, title }),
            ),
        );
        onChanged();
    };

    const moveTo = async (notebookId: string | null) => {
        if (isBusy || notebookId === (item.notebookId ?? null)) return;
        setIsBusy(true);
        setActionError(null);
        try {
            await api(
                `/api/documents/${item.id}/position`,
                json("POST", {
                    source: getDocumentPosition(item, notebooks),
                    notebookId,
                    targetPath: getNotebookPath(notebooks, notebookId),
                }),
            );
            onChanged();
        } catch (err) {
            reportError(`移动失败：${errMessage(err)}`);
        } finally {
            setIsBusy(false);
        }
    };

    const handleTrashConfirm = async () => {
        if (pending) return;
        setPending(true);
        setModalError(null);
        try {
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
            setTrashOpen(false);
            onChanged();
            onTrashed?.(item.id);
        } catch (err) {
            setModalError(errMessage(err));
        } finally {
            setPending(false);
        }
    };

    const toggleFlag = async (field: "isFavorite" | "isHomeFixed") => {
        if (isBusy) return;
        setIsBusy(true);
        setActionError(null);
        try {
            const doc = await api<DocumentDto>(`/api/documents/${item.id}`);
            await api<DocumentDto>(
                `/api/documents/${item.id}`,
                json("PATCH", { version: doc.version, [field]: !item[field] }),
            );
            onChanged();
        } catch (err) {
            reportError(`更新失败：${errMessage(err)}`);
        } finally {
            setIsBusy(false);
        }
    };

    const dialogs = (
        <>
            <WorkspaceConfirmDialog
                open={trashOpen}
                onOpenChange={(open) => {
                    if (!open && !pending) setTrashOpen(false);
                }}
                title="移至回收站"
                description={`“${item.displayTitle}”可在回收站中恢复。`}
                error={modalError}
                pending={pending}
                confirmLabel="移至回收站"
                pendingLabel="移入中…"
                agentConfirm="将该文档移入回收站"
                onConfirm={handleTrashConfirm}
            />
            {lockDialogMode && (
                <DocumentLockDialog
                    open={lockDialogMode !== null}
                    onOpenChange={(open) => {
                        if (!open) setLockDialogMode(null);
                    }}
                    mode={lockDialogMode}
                    documentId={item.id}
                    currentTitle={item.title}
                    onCompleted={() => onChanged()}
                />
            )}
            {actionError && !onError && (
                <StatusBanner
                    tone="error"
                    presentation="floating"
                    density="compact"
                    open
                >
                    <span>{actionError}</span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setActionError(null)}
                    >
                        关闭
                    </Button>
                </StatusBanner>
            )}
        </>
    );

    return {
        item,
        notebooks,
        isBusy,
        dialogs,
        canRename,
        rename: () => {
            if (
                canRename &&
                authSession.isCurrent() &&
                authSession.userId &&
                captureDocumentWrite(authSession.userId, item.id)()
            )
                onStartRename?.();
        },
        renameCommit,
        moveTo,
        showReorderActions,
        moveUp: onMoveUp,
        moveDown: onMoveDown,
        trash: () => {
            setModalError(null);
            setPending(false);
            setTrashOpen(true);
        },
        toggleFavorite: () => void toggleFlag("isFavorite"),
        toggleHomeFixed: () => void toggleFlag("isHomeFixed"),
        openLockDialog: () =>
            setLockDialogMode(item.isLocked ? "unlock-permanent" : "lock"),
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
    const isContext = menu === "context";
    const Item = isContext ? ContextMenuItem : DropdownMenuItem;
    const Separator = isContext ? ContextMenuSeparator : DropdownMenuSeparator;
    const Sub = isContext ? ContextMenuSub : DropdownMenuSub;
    const SubTrigger = isContext
        ? ContextMenuSubTrigger
        : DropdownMenuSubTrigger;
    const SubContent = isContext
        ? ContextMenuSubContent
        : DropdownMenuSubContent;
    const { item, notebooks } = actions;
    const isInbox = item.kind === "inbox";
    const currentNotebookId = item.notebookId ?? null;
    return (
        <>
            <Item
                data-notes-action="favorite"
                disabled={actions.isBusy || Boolean(item.isLocked && item.locked)}
                onClick={actions.toggleFavorite}
            >
                <ChromeIcon
                    name="star"
                    fallback={Star}
                    className={item.isFavorite
                        ? "icon-md documents-favorite-icon"
                        : "icon-md"}
                />
                <span>{item.isFavorite ? "取消收藏" : "收藏"}</span>
            </Item>
            {!item.isLocked && (
                <Item
                    data-notes-action="pin"
                    disabled={actions.isBusy}
                    onClick={actions.toggleHomeFixed}
                >
                    <ChromeIcon
                        name="pin"
                        fallback={Pin}
                        className={item.isHomeFixed
                            ? "icon-md documents-pin-icon"
                            : "icon-md"}
                    />
                    <span>{item.isHomeFixed ? "取消固定" : "固定到首页"}</span>
                </Item>
            )}
            {!isInbox && (
                <Item
                    data-doc-action={item.isLocked
                        ? "unlock-permanent"
                        : "lock"}
                    disabled={actions.isBusy}
                    onClick={actions.openLockDialog}
                >
                    {item.isLocked
                        ? <Unlock className="icon-md" aria-hidden="true" />
                        : <Lock className="icon-md" aria-hidden="true" />}
                    <span>{item.isLocked ? "取消锁定" : "锁定文档"}</span>
                </Item>
            )}
            <Separator />
            <Item
                data-notes-action="rename"
                disabled={!actions.canRename}
                onClick={actions.rename}
            >
                <ChromeIcon name="pencil" fallback={Pencil} className="icon-md" />
                <span>重命名</span>
            </Item>
            {!isInbox && !item.locked && (
                <Sub>
                    <SubTrigger data-notes-action="move">
                        <FolderInput className="icon-md" />
                        <span>移动到</span>
                    </SubTrigger>
                    <SubContent
                        aria-label="移动到文件夹"
                        className="max-h-[280px] overflow-y-auto"
                    >
                        <Item
                            disabled={currentNotebookId === null ||
                                actions.isBusy}
                            onClick={() => void actions.moveTo(null)}
                        >
                            {currentNotebookId === null && (
                                <ChromeIcon name="check" fallback={Check} className="icon-sm" aria-hidden="true" />
                            )}
                            <span>顶层</span>
                        </Item>
                        {notebooks.map((nb) => {
                            const isCurrent = currentNotebookId === nb.id;
                            return (
                                <Item
                                    key={nb.id}
                                    disabled={isCurrent || actions.isBusy}
                                    onClick={() => void actions.moveTo(nb.id)}
                                >
                                    {isCurrent && (
                                        <ChromeIcon
                                            name="check"
                                            fallback={Check}
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                    )}
                                    <span>{nb.name}</span>
                                </Item>
                            );
                        })}
                    </SubContent>
                </Sub>
            )}
            {actions.showReorderActions && !isInbox && !item.locked && (
                <>
                    <Item
                        data-notes-action="move-up"
                        disabled={!actions.moveUp}
                        onClick={actions.moveUp}
                    >
                        <ChromeIcon name="arrow-up" fallback={ArrowUp} className="icon-md" />
                        <span>上移</span>
                    </Item>
                    <Item
                        data-notes-action="move-down"
                        disabled={!actions.moveDown}
                        onClick={actions.moveDown}
                    >
                        <ChromeIcon name="arrow-down" fallback={ArrowDown} className="icon-md" />
                        <span>下移</span>
                    </Item>
                </>
            )}
            {!isInbox && (
                <>
                    <Separator />
                    <Item
                        variant="destructive"
                        data-notes-action="trash"
                        disabled={Boolean(item.isLocked && item.locked)}
                        onClick={actions.trash}
                    >
                        <ChromeIcon name="trash" fallback={Trash2} className="icon-md" />
                        <span>移至回收站</span>
                    </Item>
                </>
            )}
        </>
    );
}
