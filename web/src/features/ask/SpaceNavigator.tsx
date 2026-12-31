import { useCallback, useState } from "react";
import { useAiAccess } from "./ai-access.tsx";
import { ChevronDown, ChevronRight, FolderPlus } from "lucide-react";
import type {
    AiChange,
    AiSpace,
    SpaceConversation,
    SpaceSummary,
} from "@shared/ai/spaces.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogTitle,
    DialogDescription,
    DialogHeader,
    DialogContent,
    DialogFooter,
} from "../../components/ui/dialog.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import { api, json } from "../../lib/api.ts";
import { useAiEvents } from "./useAiEvents.ts";
import { spaceUrl, useSpaceResource } from "./space-resource.ts";
import { useConversationKeys, useVisibleConversations } from "./useVisibleConversations.tsx";
import { ConversationTime, useRepeatedTitles } from "./ConversationTime.tsx";
import "./spaces.css";

export function useSpaces(
    userId: string | null | undefined,
    onChange?: (event: AiChange) => void,
) {
    const [epoch, setEpoch] = useState(0);
    const [catalogEpoch, setCatalogEpoch] = useState(0);
    const refresh = useCallback(() => {
        setCatalogEpoch((n) => n + 1);
        setEpoch((n) => n + 1);
    }, []);
    useAiEvents(userId, (event) => {
        // Switching branches updates conversation lists, not space membership
        // or model defaults. A reset or a policy change still drops both.
        if (event.kind === "conversation") setEpoch((n) => n + 1);
        else if (event.kind !== "task") refresh();
        onChange?.(event);
    });
    const { data, error, loading, unavailable } = useSpaceResource<SpaceSummary[]>(
        userId ? "/api/ai/spaces" : null,
        catalogEpoch,
        userId ?? "",
        epoch, // Refresh counts without dropping authorized space metadata.
    );
    return {
        spaces: data ?? [], error, loading, refresh, epoch, catalogEpoch, userId,
        ...(unavailable && { unavailable }),
    };
}
export type SpaceState = Omit<ReturnType<typeof useSpaces>, "catalogEpoch">;
interface NavigatorProps {
    state: SpaceState;
    activeId: string | null;
    streamingConversationIds: ReadonlySet<string>;
    onOpenSpace: (id: string) => void;
    onOpenConversation: (id: string) => void;
}
export function SpaceNavigator(props: NavigatorProps) {
    return <AccountNavigator key={props.state.userId} {...props} />;
}
function AccountNavigator({
    state,
    activeId,
    streamingConversationIds,
    onOpenSpace,
    onOpenConversation,
}: NavigatorProps) {
    const can = useAiAccess();
    const canWrite = can("spaces", "write");
    const [open, setOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(false);
    const [expanded, setExpanded] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const list = useSpaceResource<SpaceConversation[]>(
        expanded && state.spaces.some((s) => s.id === expanded)
            ? spaceUrl(expanded) + "/conversations"
            : null,
        state.epoch,
    );
    const { items, boundary, expand } = useVisibleConversations(list.data, expanded, activeId);
    const onBoundaryKeyDown = useConversationKeys("[data-ask-space-conversation]", expand);
    const repeatedTitles = useRepeatedTitles(list.data);
    if (!state.userId) return null;
    return (
        <div className="ask-spaces ask-space-nav">
            <div className="ask-space-line">
                <Button
                    variant="ghost"
                    className="ask-space-toggle"
                    aria-expanded={!collapsed}
                    onClick={() => setCollapsed(!collapsed)}
                >
                    {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                    空间
                </Button>
                {canWrite && (
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label="新建空间"
                        title="新建空间"
                        onClick={() => {
                            setError("");
                            setOpen(true);
                        }}
                        data-ask-action="create-space"
                    >
                        <FolderPlus size={16} />
                    </Button>
                )}
            </div>
            {state.error && (
                <Button variant="ghost" onClick={state.refresh}>
                    空间加载失败，重试
                </Button>
            )}
            {!collapsed && state.spaces.map((space) => (
                <div key={space.id}>
                    <div className="ask-space-line">
                        <Button
                            size="icon"
                            variant="ghost"
                            aria-expanded={expanded === space.id}
                            data-ask-space-toggle={space.id}
                            aria-label={(expanded === space.id ? "收起对话：" : "展开对话：") + space.name}
                            onClick={() =>
                                setExpanded(
                                    expanded === space.id ? null : space.id,
                                )
                            }
                        >
                            {expanded === space.id ? (
                                <ChevronDown size={16} />
                            ) : (
                                <ChevronRight size={16} />
                            )}
                        </Button>
                        <Button
                            variant="ghost"
                            className="ask-space-grow"
                            data-ask-open-space={space.id}
                            onClick={() => onOpenSpace(space.id)}
                        >
                            <span>{space.name}</span>
                            <small>{space.conversationCount}</small>
                        </Button>
                    </div>
                    {expanded === space.id && (
                        <div className="ask-space-children" onKeyDown={onBoundaryKeyDown}>
                            {list.loading && <small>加载中…</small>}
                            {list.error && (
                                <Button onClick={list.refresh}>重试</Button>
                            )}
                            {list.data?.length === 0 && <small>暂无对话</small>}
                            {items?.map((item) => (
                                <div
                                    key={item.id}
                                    className={`ask-sidebar__item flex min-w-0 items-center rounded-[var(--control-radius)]${activeId === item.id ? " is-active" : ""}`}
                                    data-streaming={streamingConversationIds.has(item.id) || undefined}
                                >
                                    <Button
                                        variant="content"
                                        className="ask-sidebar__item-title"
                                        data-ask-space-conversation={item.id}
                                        data-hit-axis="y"
                                        aria-current={activeId === item.id ? "page" : undefined}
                                        title={item.title}
                                        onClick={() => onOpenConversation(item.id)}
                                    >
                                        <span className="ask-sidebar__item-text min-w-0">{item.title}</span>
                                        {repeatedTitles.has(item.title) && <ConversationTime value={item.updatedAt} />}
                                    </Button>
                                    {streamingConversationIds.has(item.id) && (
                                        <span
                                            className="ask-sidebar__streaming-dot"
                                            data-streaming="true"
                                            role="status"
                                            aria-label="正在生成"
                                        />
                                    )}
                                </div>
                            ))}
                            {boundary}
                            {expand && (
                                <Button variant="ghost" size="sm" onClick={expand}>
                                    显示更多对话
                                </Button>
                            )}
                        </div>
                    )}
                </div>
            ))}
            <Dialog
                open={canWrite && open}
                onOpenChange={(value) => {
                    if (!saving) setOpen(value);
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>新建空间</DialogTitle>
                        <DialogDescription>
                            需要复用说明和资料时再建空间。独立对话可直接提问，加入空间也不会自动开放其他对话的历史。
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="ask-spaces ask-space-stack"
                        onSubmit={async (event) => {
                            event.preventDefault();
                            if (!canWrite || saving) return;
                            const form = new FormData(event.currentTarget);
                            setSaving(true);
                            setError("");
                            try {
                                const space = await api<AiSpace>(
                                    "/api/ai/spaces",
                                    json("POST", {
                                        name: form.get("name"),
                                        instruction: form.get("instruction"),
                                    }),
                                );
                                state.refresh();
                                setOpen(false);
                                onOpenSpace(space.id);
                            } catch (e) {
                                setError(
                                    e instanceof Error ? e.message : "创建失败",
                                );
                            } finally {
                                setSaving(false);
                            }
                        }}
                    >
                        <label>
                            名称
                            <Input name="name" required maxLength={100} />
                        </label>
                        <label>
                            空间说明（可选，适用于空间内的对话）
                            <Textarea
                                name="instruction"
                                rows={3}
                                maxLength={8000}
                            />
                        </label>
                        {error && <p role="alert">{error}</p>}
                        <DialogFooter>
                            <Button
                                type="button"
                                disabled={saving}
                                onClick={() => setOpen(false)}
                            >
                                取消
                            </Button>
                            <Button
                                variant="default"
                                disabled={saving}
                                type="submit"
                            >
                                创建
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}
