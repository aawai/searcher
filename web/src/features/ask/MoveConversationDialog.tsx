import { useState } from "react";
import type { AiConversationDto } from "@shared/ai/types.ts";
import type { SpaceSummary } from "@shared/ai/spaces.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogTitle,
    DialogDescription,
    DialogHeader,
    DialogContent,
    DialogFooter,
} from "../../components/ui/dialog.tsx";
import { api, json } from "../../lib/api.ts";
import type { SpaceState } from "./SpaceNavigator.tsx";
import "./spaces.css";

interface MoveProps {
    state: SpaceState;
    conversation: AiConversationDto;
    onMoved: (conversation: AiConversationDto) => void;
    onClose: () => void;
}
export function MoveConversationDialog({
    state,
    conversation,
    onMoved,
    onClose,
}: MoveProps) {
    const [target, setTarget] = useState<SpaceSummary | null>();
    const [current, setCurrent] = useState(conversation);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const valid =
        target === null ||
        state.spaces.some(
            (space) =>
                space.id === target?.id && space.revision === target.revision,
        );
    async function move() {
        if (target === undefined || saving || !valid) return;
        const url = "/api/ai/conversations/" + encodeURIComponent(current.id);
        setSaving(true);
        setError("");
        let saved: AiConversationDto | undefined;
        try {
            let row = current;
            if (!current.historyEnabled) {
                row = await api<AiConversationDto>(
                    url,
                    json("PATCH", {
                        expectedRevision: current.revision ?? 0,
                        historyEnabled: true,
                    }),
                );
                saved = row;
                setCurrent(row);
            }
            const updated = await api<AiConversationDto>(
                url,
                json("PATCH", {
                    expectedRevision: row.revision ?? 0,
                    spaceId: target?.id ?? null,
                    expectedSpaceRevision: target?.revision,
                }),
            );
            state.refresh();
            onMoved(updated);
            onClose();
        } catch (e) {
            if (saved) onMoved(saved);
            state.refresh();
            setError(
                (saved ? "已保存为独立对话。" : "") +
                    (e instanceof Error ? e.message : "移动失败"),
            );
        } finally {
            setSaving(false);
        }
    }
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open && !saving) onClose();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>移动对话</DialogTitle>
                    <DialogDescription>
                        {current.title} ·{" "}
                        {current.spaceId
                            ? (state.spaces.find(
                                  (space) => space.id === current.spaceId,
                              )?.name ?? "原空间")
                            : current.historyEnabled
                              ? "独立对话"
                              : "临时对话"}
                    </DialogDescription>
                </DialogHeader>
                <div className="ask-spaces ask-space-stack">
                    {state.error && (
                        <Button onClick={state.refresh}>重试</Button>
                    )}
                    {state.loading && <small>加载中…</small>}
                    {current.spaceId && (
                        <Button
                            aria-pressed={target === null}
                            onClick={() => setTarget(null)}
                        >
                            移出，恢复独立对话
                        </Button>
                    )}
                    {state.spaces
                        .filter((space) => space.id !== current.spaceId)
                        .map((space) => (
                            <Button
                                variant={
                                    target?.id === space.id
                                        ? "default"
                                        : "outline"
                                }
                                key={space.id}
                                aria-pressed={target?.id === space.id}
                                onClick={() => setTarget(space)}
                            >
                                {space.name}
                            </Button>
                        ))}
                    {!state.loading && !state.error && !state.spaces.length && (
                        <p>请先新建空间。</p>
                    )}
                    {target !== undefined && (
                        <>
                            {!current.historyEnabled && (
                                <p>
                                    先保存到历史，再移入。移入失败时仍保留独立对话。
                                </p>
                            )}
                            {target && valid && (
                                <>
                                    <strong>下一轮：{target.name}</strong>
                                    <p>{target.instruction || "无空间说明"}</p>
                                    <small>
                                        {target.memoryCount} 条空间记忆 ·{" "}
                                        {target.sourceCount} 份可选资料 ·{" "}
                                        {target.historySearch
                                            ? "允许检索同空间历史"
                                            : "不检索其他对话"}{" "}
                                        ·{" "}
                                        {target.toolPreference === "off"
                                            ? "工具关闭"
                                            : "工具需授权"}
                                    </small>
                                </>
                            )}
                            {!valid && !state.loading && (
                                <p role="alert">目标空间已变更，请重新选择。</p>
                            )}
                            <p>
                                原消息和草稿保留。
                                {current.spaceId
                                    ? "不再继承原空间说明、资料和记忆。"
                                    : ""}
                                旧的排队授权会失效。
                            </p>
                        </>
                    )}
                    {error && <p role="alert">{error}</p>}
                </div>
                <DialogFooter>
                    <Button disabled={saving} onClick={onClose}>
                        取消
                    </Button>
                    <Button
                        variant="default"
                        disabled={target === undefined || saving || !valid}
                        data-ask-action="confirm-space-move"
                        onClick={move}
                    >
                        {!current.historyEnabled
                            ? "保存并移入"
                            : target === null
                              ? "移出"
                              : "移入"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
