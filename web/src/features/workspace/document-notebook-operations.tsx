import { type FormEvent, useMemo, useState } from "react";
import type { DocumentNotebookDto } from "@shared/documents.ts";
import {
    type DocumentNotebookNode,
    documentNotebookTree,
} from "./document-notebooks.ts";
import { api, json } from "../../lib/api.ts";
import { Input } from "../../components/ui/input.tsx";
import {
    FormField,
    FormFields,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import {
    errorText,
    NotebookSelect,
    WorkspaceConfirmDialog,
    WorkspaceFormDialog,
} from "./workspace-dialogs.tsx";

export interface DocumentNotebookOperationsProps {
    notebooks: DocumentNotebookDto[];
    onChanged: () => void;
    /** A notebook was deleted; its notes stay and its children move up. */
    onNotebookDeleted?: (id: string) => void;
    /** A notebook was created under `parentId` (null for a root). */
    onNotebookCreated?: (parentId: string | null) => void;
}

type NotebookModal =
    | { kind: "create"; name: string; parentId: string }
    | { kind: "rename"; target: DocumentNotebookDto; name: string }
    | { kind: "move"; target: DocumentNotebookDto; parentId: string }
    | { kind: "delete"; target: DocumentNotebookDto };

const isValidName = (name: string) => {
    const trimmed = name.trim();
    return trimmed.length > 0 && trimmed.length <= 100;
};

/** Notebook management shared by every tree entry point: operations plus their dialogs. */
export function useDocumentNotebookOperations({
    notebooks,
    onChanged,
    onNotebookDeleted,
    onNotebookCreated,
}: DocumentNotebookOperationsProps) {
    const [modal, setModal] = useState<NotebookModal | null>(null);
    const [pending, setPending] = useState(false);
    const [modalError, setModalError] = useState<string | null>(null);
    const [reorderingId, setReorderingId] = useState<string | null>(null);
    const [reorderError, setReorderError] = useState<string | null>(null);

    const isPending = pending || reorderingId !== null;
    // Notebooks are at most two levels deep; the tree owns order and labels.
    const { roots: rootNotebooks } = useMemo(
        () => documentNotebookTree(notebooks),
        [notebooks],
    );

    const openModal = (next: NotebookModal) => {
        setModalError(null);
        setModal(next);
    };
    const closeModal = (open: boolean) => {
        if (!open && !pending) setModal(null);
    };

    const runModalAction = async (
        fallback: string,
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
            setModalError(errorText(err, fallback));
        } finally {
            setPending(false);
        }
    };

    const handleFormSubmit = (event: FormEvent) => {
        event.preventDefault();
        if (!modal || pending) return;
        if (modal.kind === "create") {
            if (!isValidName(modal.name)) return;
            const parentId = modal.parentId || null;
            void runModalAction(
                "创建笔记本失败",
                () =>
                    api(
                        "/api/document-notebooks",
                        json("POST", { name: modal.name.trim(), parentId }),
                    ),
                () => onNotebookCreated?.(parentId),
            );
        } else if (modal.kind === "rename") {
            if (!isValidName(modal.name)) return;
            void runModalAction(
                "重命名笔记本失败",
                () =>
                    api(
                        `/api/document-notebooks/${modal.target.id}`,
                        json("PATCH", { name: modal.name.trim() }),
                    ),
            );
        } else if (modal.kind === "move") {
            void runModalAction(
                "移动笔记本失败",
                () =>
                    api(
                        `/api/document-notebooks/${modal.target.id}/move`,
                        json("POST", { parentId: modal.parentId || null }),
                    ),
            );
        }
    };

    const handleDeleteConfirm = async () => {
        if (modal?.kind !== "delete") return;
        const { id } = modal.target;
        await runModalAction(
            "删除笔记本失败",
            () => api(`/api/document-notebooks/${id}`, { method: "DELETE" }),
            () => onNotebookDeleted?.(id),
        );
    };

    const handleReorder = async (
        item: DocumentNotebookNode,
        direction: "up" | "down",
    ) => {
        if (isPending) return;
        const { siblings, siblingIndex } = item;
        const targetIndex = siblingIndex + (direction === "up" ? -1 : 1);
        if (targetIndex < 0 || targetIndex >= siblings.length) return;

        const newIds = siblings.map((s) => s.id);
        [newIds[targetIndex], newIds[siblingIndex]] = [
            newIds[siblingIndex],
            newIds[targetIndex],
        ];

        setReorderingId(item.notebook.id);
        setReorderError(null);
        try {
            await api(
                "/api/document-notebooks/reorder",
                json("PUT", {
                    parentId: item.notebook.parentId,
                    ids: newIds,
                }),
            );
            onChanged();
        } catch (err) {
            setReorderError(errorText(err, "笔记本排序失败"));
        } finally {
            setReorderingId(null);
        }
    };

    const moveTarget = modal?.kind === "move" ? modal.target : null;
    const moveTargetHasChildren = moveTarget !== null &&
        notebooks.some((n) => n.parentId === moveTarget.id);
    const availableMoveParents = useMemo(() => {
        if (!moveTarget || moveTargetHasChildren) return [];
        return rootNotebooks.filter((r) => r.id !== moveTarget.id);
    }, [moveTarget, moveTargetHasChildren, rootNotebooks]);

    const dialogs = (
        <>
            {reorderError && (
                <StatusBanner tone="error" density="compact">
                    {reorderError}
                </StatusBanner>
            )}

            <WorkspaceFormDialog
                open={modal?.kind === "create"}
                onOpenChange={closeModal}
                title={modal?.kind === "create" && modal.parentId
                    ? "新建子笔记本"
                    : "新建笔记本"}
                error={modal?.kind === "create" ? modalError : null}
                pending={pending}
                submitLabel="创建"
                pendingLabel="创建中…"
                submitDisabled={modal?.kind !== "create" ||
                    !isValidName(modal.name)}
                onSubmit={handleFormSubmit}
            >
                <FormFields>
                    <FormField
                        label="笔记本名称"
                        labelFor="create-notebook-name"
                    >
                        <Input
                            id="create-notebook-name"
                            autoFocus
                            value={modal?.kind === "create" ? modal.name : ""}
                            onChange={(e) =>
                                setModal((cur) =>
                                    cur?.kind === "create"
                                        ? { ...cur, name: e.target.value }
                                        : cur
                                )}
                            disabled={pending}
                            maxLength={100}
                        />
                    </FormField>
                    <FormField
                        label="上级笔记本"
                        labelFor="create-notebook-parent"
                    >
                        <NotebookSelect
                            id="create-notebook-parent"
                            ariaLabel="上级笔记本"
                            emptyLabel="无（顶层）"
                            notebooks={rootNotebooks}
                            value={modal?.kind === "create"
                                ? modal.parentId
                                : ""}
                            disabled={pending}
                            onValueChange={(parentId) =>
                                setModal((cur) => cur?.kind === "create"
                                    ? { ...cur, parentId }
                                    : cur
                                )}
                        />
                    </FormField>
                </FormFields>
            </WorkspaceFormDialog>

            <WorkspaceFormDialog
                open={modal?.kind === "rename"}
                onOpenChange={closeModal}
                title="重命名笔记本"
                error={modal?.kind === "rename" ? modalError : null}
                pending={pending}
                submitLabel="保存"
                pendingLabel="保存中…"
                submitDisabled={modal?.kind !== "rename" ||
                    !isValidName(modal.name)}
                onSubmit={handleFormSubmit}
            >
                <FormField label="笔记本名称" labelFor="rename-notebook-name">
                    <Input
                        id="rename-notebook-name"
                        autoFocus
                        value={modal?.kind === "rename" ? modal.name : ""}
                        onChange={(e) =>
                            setModal((cur) =>
                                cur?.kind === "rename"
                                    ? { ...cur, name: e.target.value }
                                    : cur
                            )}
                        disabled={pending}
                        maxLength={100}
                    />
                </FormField>
            </WorkspaceFormDialog>

            <WorkspaceFormDialog
                open={modal?.kind === "move"}
                onOpenChange={closeModal}
                title="移动笔记本"
                error={modal?.kind === "move" ? modalError : null}
                pending={pending}
                submitLabel="移动"
                pendingLabel="移动中…"
                submitDisabled={moveTargetHasChildren}
                onSubmit={handleFormSubmit}
            >
                <FormField
                    label="上级笔记本"
                    labelFor={moveTargetHasChildren
                        ? undefined
                        : "move-notebook-parent"}
                    hint={moveTargetHasChildren
                        ? "包含子笔记本时，无法移至其他笔记本下。"
                        : undefined}
                >
                    {!moveTargetHasChildren && (
                        <NotebookSelect
                            id="move-notebook-parent"
                            ariaLabel="上级笔记本"
                            emptyLabel="无（顶层）"
                            notebooks={availableMoveParents}
                            value={modal?.kind === "move" ? modal.parentId : ""}
                            disabled={pending}
                            onValueChange={(parentId) =>
                                setModal((cur) =>
                                    cur?.kind === "move"
                                        ? { ...cur, parentId }
                                        : cur
                                )}
                        />
                    )}
                </FormField>
            </WorkspaceFormDialog>

            <WorkspaceConfirmDialog
                open={modal?.kind === "delete"}
                onOpenChange={closeModal}
                title="删除笔记本"
                description={
                    <>
                        删除后，“{modal?.kind === "delete"
                            ? modal.target.name
                            : undefined}”中的笔记和子笔记本将移至顶层，不会被删除。
                    </>
                }
                error={modal?.kind === "delete" ? modalError : null}
                pending={pending}
                confirmLabel="确认删除"
                pendingLabel="删除中…"
                agentConfirm="删除该笔记本并将其中笔记移入回收站"
                onConfirm={handleDeleteConfirm}
            />
        </>
    );

    return {
        isPending,
        dialogs,
        createNotebook: (parentId: string) =>
            openModal({ kind: "create", name: "", parentId }),
        rename: (target: DocumentNotebookDto) =>
            openModal({ kind: "rename", target, name: target.name }),
        move: (target: DocumentNotebookDto) =>
            openModal({
                kind: "move",
                target,
                parentId: target.parentId ?? "",
            }),
        remove: (target: DocumentNotebookDto) =>
            openModal({ kind: "delete", target }),
        reorder: (node: DocumentNotebookNode, direction: "up" | "down") =>
            void handleReorder(node, direction),
    };
}
