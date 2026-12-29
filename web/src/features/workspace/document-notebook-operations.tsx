import { type FormEvent, useMemo, useState } from "react";
import {
    type DocumentNotebookDto,
    getNotebookPath,
} from "@shared/documents.ts";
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
    | { kind: "delete"; target: DocumentNotebookDto };

const isValidName = (name: string) => {
    const trimmed = name.trim();
    return trimmed.length > 0 && trimmed.length <= 100;
};

/** Notebook management shared by every tree entry point: operations plus create/delete dialogs. */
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
    const [opError, setOpError] = useState<string | null>(null);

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
        if (!modal || pending || modal.kind !== "create") return;
        if (!isValidName(modal.name)) return;
        const parentId = modal.parentId || null;
        void runModalAction(
            "创建文件夹失败",
            () =>
                api(
                    "/api/document-notebooks",
                    json("POST", { name: modal.name.trim(), parentId }),
                ),
            () => onNotebookCreated?.(parentId),
        );
    };

    const renameCommit = async (
        target: DocumentNotebookDto,
        nextName: string,
    ) => {
        if (!isValidName(nextName)) {
            throw new Error("文件夹名称须为 1-100 字");
        }
        await api(
            `/api/document-notebooks/${target.id}`,
            json("PATCH", { name: nextName.trim() }),
        );
        onChanged();
    };

    const moveTo = async (
        target: DocumentNotebookDto,
        parentId: string | null,
    ) => {
        if (isPending || (target.parentId ?? null) === parentId) return;
        setReorderingId(target.id);
        setOpError(null);
        try {
            await api(
                `/api/document-notebooks/${target.id}/move`,
                json("POST", {
                    parentId,
                    sourcePath: getNotebookPath(notebooks, target.id),
                    targetPath: getNotebookPath(notebooks, parentId),
                }),
            );
            onChanged();
        } catch (err) {
            setOpError(errorText(err, "移动文件夹失败"));
        } finally {
            setReorderingId(null);
        }
    };

    const handleDeleteConfirm = async () => {
        if (modal?.kind !== "delete") return;
        const { id } = modal.target;
        await runModalAction(
            "删除文件夹失败",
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
        setOpError(null);
        try {
            await api(
                "/api/document-notebooks/reorder",
                json("PUT", {
                    parentId: item.notebook.parentId,
                    ids: newIds,
                    targetPath: getNotebookPath(
                        notebooks,
                        item.notebook.parentId,
                    ),
                    revisions: siblings.map(({ id, hierarchyRevision }) => ({
                        id,
                        hierarchyRevision,
                    })),
                }),
            );
            onChanged();
        } catch (err) {
            setOpError(errorText(err, "文件夹排序失败"));
        } finally {
            setReorderingId(null);
        }
    };

    const dialogs = (
        <>
            {opError && (
                <StatusBanner tone="error" density="compact">
                    {opError}
                </StatusBanner>
            )}

            <WorkspaceFormDialog
                open={modal?.kind === "create"}
                onOpenChange={closeModal}
                title={modal?.kind === "create" && modal.parentId
                    ? "新建子文件夹"
                    : "新建文件夹"}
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
                        label="名称"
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
                        label="上级"
                        labelFor="create-notebook-parent"
                    >
                        <NotebookSelect
                            id="create-notebook-parent"
                            ariaLabel="上级文件夹"
                            emptyLabel="顶层"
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

            <WorkspaceConfirmDialog
                open={modal?.kind === "delete"}
                onOpenChange={closeModal}
                title="删除文件夹"
                description={
                    <>
                        “{modal?.kind === "delete"
                            ? modal.target.name
                            : undefined}”内的文档和子文件夹将移至顶层，不会被删除。
                    </>
                }
                error={modal?.kind === "delete" ? modalError : null}
                pending={pending}
                confirmLabel="删除"
                pendingLabel="删除中…"
                agentConfirm="删除该文件夹（其中文档和子文件夹将移至顶层）"
                onConfirm={handleDeleteConfirm}
            />
        </>
    );

    return {
        isPending,
        rootNotebooks,
        dialogs,
        createNotebook: (parentId: string) =>
            openModal({ kind: "create", name: "", parentId }),
        renameCommit,
        moveTo,
        remove: (target: DocumentNotebookDto) =>
            openModal({ kind: "delete", target }),
        reorder: (node: DocumentNotebookNode, direction: "up" | "down") =>
            void handleReorder(node, direction),
    };
}
