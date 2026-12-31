import { useState } from "react";
import type { ArtifactLink, ArtifactMark } from "@shared/ai/artifacts.ts";
import type { DocumentDto } from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import { api, json } from "../../lib/api.ts";
import { WorkspaceConfirmDialog } from "../workspace/workspace-dialogs.tsx";
import { useAiAccess } from "./ai-access.tsx";
import { ArtifactTarget } from "./ArtifactTarget.tsx";
import { useSpaceResource } from "./space-resource.ts";
import "./save-to-note-dialog.css";

interface ListProps {
    spaceId?: string;
    epoch?: number;
    messageId?: string;
    document?: Pick<DocumentDto, "id" | "displayTitle" | "version"> & { isLocked?: boolean };
    onOpenDocument?: (id: string) => void;
    onOpenMessage?: (conversationId: string, messageId: string) => void;
}
const labels = {
    artifact: "成果",
    decision: "决策",
    answer: "来自回答",
    reference: "对话引用",
};
export function ArtifactList(props: ListProps) {
    return (
        <Relations
            key={JSON.stringify([
                props.spaceId,
                props.messageId,
                props.document?.id,
                props.document?.version,
            ])}
            {...props}
        />
    );
}
function Relations({
    spaceId,
    epoch,
    messageId,
    document,
    onOpenDocument,
    onOpenMessage,
}: ListProps) {
    const can = useAiAccess();
    const canMark =
        can("artifacts", "write") && (!spaceId || can("spaces", "write"));
    const [target, setTarget] = useState(document);
    const [managedId, setManagedId] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [removing, setRemoving] = useState<ArtifactLink>();
    const [selecting, setSelecting] = useState(false);
    const documentId = document?.id;
    const query = new URLSearchParams();
    if (documentId) query.set("documentId", documentId);
    if (spaceId) query.set("spaceId", spaceId);
    if (messageId) query.set("messageId", messageId);
    const {
        data: rows,
        error: loadError,
        refresh,
        loading,
    } = useSpaceResource<ArtifactLink[]>(
        "/api/ai/artifacts?" + query,
        epoch ?? 0,
    );
    async function mutate(action: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await action();
        } catch (err) {
            setError(err instanceof Error ? err.message : "操作失败");
        } finally {
            setBusy(false);
        }
    }
    function mark(kind: ArtifactMark["kind"]) {
        if (!canMark || !target) return;
        void mutate(async () => {
            await api(
                "/api/ai/artifacts/mark",
                json("POST", {
                    documentId: target.id,
                    spaceId: spaceId ?? null,
                    kind,
                    expectedVersion: target.version,
                } satisfies ArtifactMark),
            );
            setSelecting(false);
            refresh();
        });
    }
    async function unlink() {
        if (!removing) return;
        await mutate(async () => {
            await api(
                "/api/ai/artifacts/" + encodeURIComponent(removing.id),
                json("DELETE", { expectedVersion: removing.currentVersion }),
            );
            setRemoving(undefined);
            refresh();
        });
    }
    const managed = messageId && managedId
        ? rows?.find((link) => link.id === managedId)
        : undefined;
    if (managed) {
        return (
            <>
                <Button variant="ghost" onClick={() => {
                    setManagedId(undefined);
                    refresh();
                }}>
                    返回关联文档
                </Button>
                <ArtifactList
                    document={{
                        id: managed.documentId,
                        displayTitle: managed.title,
                        version: managed.currentVersion,
                    }}
                    epoch={epoch}
                    onOpenMessage={onOpenMessage}
                />
            </>
        );
    }
    return (
        <section
            aria-label="成果与决策"
            className="flex min-w-0 flex-col gap-2"
        >
            <div className="flex flex-wrap gap-2">
                {canMark && !messageId && !document && (
                    <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                            setTarget(undefined);
                            setSelecting(!selecting);
                        }}
                    >
                        {selecting ? "取消" : "关联现有文档"}
                    </Button>
                )}
                <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => refresh()}
                >
                    刷新关联
                </Button>
            </div>
            {canMark && selecting && (
                <ArtifactTarget
                    disabled={busy}
                    value={target?.id ?? ""}
                    onChoose={(id) =>
                        void mutate(async () => {
                            setTarget(undefined);
                            setTarget(
                                await api<DocumentDto>(
                                    "/api/documents/" + encodeURIComponent(id),
                                ),
                            );
                        })
                    }
                />
            )}
            {canMark && (document || selecting) && target && (
                <div className="flex flex-wrap items-center gap-2">
                    <span>
                        {target.displayTitle} · v{target.version}
                    </span>
                    {(["artifact", "decision"] as const).map((kind) => (
                        <Button
                            key={kind}
                            variant="outline"
                            disabled={
                                busy ||
                                target.isLocked ||
                                rows?.some(
                                    (link) =>
                                        link.kind === kind &&
                                        link.documentId === target.id &&
                                        link.spaceId === (spaceId ?? null),
                                )
                            }
                            onClick={() => mark(kind)}
                        >
                            标记为{labels[kind]}
                        </Button>
                    ))}
                </div>
            )}
            {loading && <span role="status">加载中…</span>}
            {(error || loadError) && !removing && (
                <span role="alert">{error || loadError}</span>
            )}
            {rows && rows.length === 0 && (
                <span className="text-[var(--muted)]">暂无关联</span>
            )}
            <ul className="artifact-list m-0 list-none p-0">
                {rows?.map((link) => (
                    <li key={link.id}>
                        <span>
                            {labels[link.kind]} · v{link.version}
                            {link.currentVersion !== link.version
                                ? "（当前 v" + link.currentVersion + "）"
                                : ""}
                        </span>
                        {!document && onOpenDocument && (
                            <Button
                                variant="ghost"
                                className="max-w-full truncate"
                                onClick={() => onOpenDocument(link.documentId)}
                            >
                                {link.title}
                            </Button>
                        )}
                        {messageId && canMark && (
                            <Button variant="ghost" disabled={busy} onClick={() => setManagedId(link.id)}>
                                管理成果与决策
                            </Button>
                        )}
                        {!messageId &&
                            link.messageId &&
                            link.conversationId &&
                            onOpenMessage && (
                                <Button
                                    variant="ghost"
                                    className="max-w-full truncate"
                                    onClick={() =>
                                        onOpenMessage(
                                            link.conversationId!,
                                            link.messageId!,
                                        )
                                    }
                                >
                                    {link.kind === "answer"
                                        ? "返回原回答"
                                        : "打开引用"}
                                    ：{link.conversationTitle}
                                </Button>
                            )}
                        <Button
                            variant="ghost"
                            className="ml-auto"
                            disabled={busy}
                            onClick={() => {
                                setError("");
                                setRemoving(link);
                            }}
                        >
                            移除关联
                        </Button>
                    </li>
                ))}
            </ul>
            <WorkspaceConfirmDialog
                open={!!removing}
                title="移除关联？"
                description={
                    "只移除「" +
                    (removing?.title ?? "") +
                    "」的这条关联，不会删除文档、对话或收藏。"
                }
                pending={busy}
                error={error || null}
                confirmLabel="移除关联"
                pendingLabel="移除中…"
                agentConfirm="unlink-artifact"
                onOpenChange={(open) => {
                    if (!open) {
                        setRemoving(undefined);
                        setError("");
                    }
                }}
                onConfirm={unlink}
            />
        </section>
    );
}
