import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAiAccess } from "./ai-access.tsx";
import { memoryTopicKey, type AiMemory, type MemoryScope } from "@shared/ai/spaces.ts";
import { useSourceEpoch } from "./SourcePicker.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogCancel,
    AlertDialogAction,
    AlertDialogFooter,
} from "../../components/ui/alert-dialog.tsx";
import { api, json } from "../../lib/api.ts";
import { spaceUrl, useSpaceResource } from "./space-resource.ts";
import "./spaces.css";

const labels = {
    global: "所有对话",
    space: "本空间",
    conversation: "本对话",
};
const scopeHelp = {
    global: "全局记忆可用于所有普通对话，包括其他空间。临时对话不使用。",
    space: "空间记忆仅供本空间内的对话使用，移出后不再继承。",
    conversation: "对话决定只用于本对话，不共享给同空间的其他对话。",
};
const status = {
    expired: "已到期",
    disabled: "已停用",
    active: "启用中",
    unavailable: "来源失效",
};
function url(spaceId?: string | null) {
    return (spaceId ? spaceUrl(spaceId) : "/api/ai") + "/memories";
}
function dateInput(time: number | null) {
    if (!time) return "";
    const date = new Date(time);
    return new Date(time - date.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
}
function date(time: number) {
    return new Date(time).toLocaleString();
}
interface MemoryProps {
    spaceId?: string | null;
    conversationId?: string | null;
    sourceMessageId?: string | null;
    initialContent?: string;
    background?: string;
    onBackgroundChange?: (background: string) => void;
    epoch: number;
    excludedIds?: string[];
    onExcludedChange?: (ids: string[]) => void;
    onOpenConversation?: (id: string, messageId?: string) => void;
}
export function MemoryPanel(props: MemoryProps) {
    return (
        <ScopedMemoryPanel
            key={JSON.stringify([
                props.spaceId,
                props.conversationId,
                props.sourceMessageId,
            ])}
            {...props}
        />
    );
}
function ScopedMemoryPanel({
    spaceId,
    conversationId,
    sourceMessageId,
    initialContent = "",
    background = "",
    onBackgroundChange,
    epoch,
    excludedIds = [],
    onExcludedChange,
    onOpenConversation,
}: MemoryProps) {
    const can = useAiAccess();
    const canWrite = can("spaces", "write");
    const defaultScope = conversationId ? "conversation" : spaceId ? "space" : "global";
    const [scope, setScope] = useState<MemoryScope>(defaultScope);
    const [once, setOnce] = useState(!!onBackgroundChange);
    const temporary = !!onBackgroundChange && (once || !canWrite);
    const [topic, setTopic] = useState("");
    const [content, setContent] = useState(initialContent);
    const [expires, setExpires] = useState("");
    const [expiresOpen, setExpiresOpen] = useState(false);
    const [editing, setEditing] = useState<{
        id: string;
        revision: number;
    } | null>(null);
    const editingId = editing?.id;
    useEffect(() => {
        setExpiresOpen(!!editingId && !!expires);
    }, [editingId]);
    const [reviewed, setReviewed] = useState<{
        key: string;
        hidden?: Pick<AiMemory, "id" | "revision">;
    }>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [deleting, setDeleting] = useState<Pick<
        AiMemory,
        "id" | "revision" | "spaceId"
    > | null>(null);
    const sourceEpoch = useSourceEpoch();
    const list = useSpaceResource<AiMemory[]>(
        url(spaceId) +
            (conversationId
                ? "?conversationId=" + encodeURIComponent(conversationId)
                : ""),
        epoch,
        String(sourceEpoch),
    );
    const { data, refresh } = list;
    const currentKey = useRef<string | null>(null);
    useLayoutEffect(() => {
        currentKey.current = canWrite ? list.key : null;
        return () => { currentKey.current = null; };
    }, [list.key, canWrite]);
    const liveEdit = editing && data?.find((item) => item.id === editing.id);
    const editConflict = !!liveEdit && liveEdit.revision !== editing?.revision;
    const preview = !!data && list.key === reviewed?.key;
    useEffect(() => {
        if (!data) return;
        let next = Infinity;
        for (const item of data)
            if (item.status === "active" && item.expiresAt)
                next = Math.min(next, item.expiresAt);
        if (!Number.isFinite(next)) return;
        const timer = window.setTimeout(
            refresh,
            Math.min(2147483647, Math.max(0, next - Date.now())),
        );
        return () => window.clearTimeout(timer);
    }, [data, refresh]);
    useEffect(() => {
        if (!data || !editing) return;
        if (!liveEdit || liveEdit.status === "unavailable") {
            setEditing(null);
            setTopic("");
            setContent("");
            setExpires("");
            setReviewed(undefined);
            setError("记忆已被移除或来源已失效，请重新检查。");
        }
    }, [data, editing, liveEdit]);
    const normalized = memoryTopicKey(topic);
    const matches =
        data?.filter(
            (item) =>
                item.id !== editing?.id &&
                item.status === "active" &&
                memoryTopicKey(item.topic) === normalized,
        ) ?? [];
    const visibleConflict = matches.find((item) => item.scope === scope);
    const conflict = visibleConflict ?? (preview ? reviewed?.hidden : undefined);
    const root = url(scope === "space" ? spaceId : null);
    const target = {
        scope,
        topic,
        conversationId: scope === "conversation" ? conversationId : null,
    };
    async function review() {
        if (busy || !data || editConflict || preview || !normalized || !content.trim()) return;
        const key = list.key;
        if (editing || visibleConflict) {
            setReviewed({ key });
            return;
        }
        const hidden = data.filter((item) =>
            item.scope === scope && item.status === "unavailable" && item.enabled,
        );
        if (!hidden.length) return save();
        setBusy(true);
        setError("");
        try {
            const result = await api<{
                conflict: Pick<AiMemory, "id" | "revision"> | null;
            }>(root, json("POST", { ...target, preview: true }));
            if (currentKey.current !== key) return;
            const match = result.conflict;
            if (match && !hidden.some((item) =>
                item.id === match.id && item.revision === match.revision,
            )) {
                setError("记忆已更新，请重新核对。");
                refresh();
                return;
            }
            if (match) {
                setReviewed({ key, hidden: match });
                return;
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "核对失败，请重试");
            return;
        } finally {
            setBusy(false);
        }
        return save();
    }
    function reset() {
        setScope(defaultScope);
        setOnce(!!onBackgroundChange);
        setEditing(null);
        setReviewed(undefined);
        setContent("");
        setTopic("");
        setExpires("");
    }
    async function mutate(
        path: string,
        method: string,
        body: object,
        clear = false,
    ) {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await api(path, json(method, body));
            if (clear) reset();
            refresh();
        } catch (e) {
            setError(e instanceof Error ? e.message : "操作失败");
            setReviewed(undefined);
            refresh();
        } finally {
            setBusy(false);
        }
    }
    function save() {
        const expiresAt = expires ? new Date(expires).getTime() : null;
        if (editing)
            return mutate(
                root + "/" + editing.id,
                "PATCH",
                { expectedRevision: editing.revision, content, expiresAt },
                true,
            );
        return mutate(
            root,
            "POST",
            {
                ...target,
                content,
                expiresAt,
                sourceMessageId,
                replace: conflict
                    ? { id: conflict.id, revision: conflict.revision }
                    : undefined,
            },
            true,
        );
    }
    return (
        <section className="ask-spaces ask-space-stack" aria-label="记忆与决定">
            {(canWrite || onBackgroundChange) && (
                <div className="ask-space-actions" role="group" aria-label="使用范围">
                    {onBackgroundChange && (
                        <Button
                            type="button"
                            disabled={busy || !!editing}
                            variant={temporary ? "default" : "ghost"}
                            aria-pressed={temporary}
                            onClick={() => {
                                setOnce(true);
                                setReviewed(undefined);
                            }}
                        >
                            仅本次
                        </Button>
                    )}
                    {canWrite && (["conversation", "space", "global"] as const)
                            .filter(
                                (key) =>
                                    key === "global" ||
                                    (key === "space" ? spaceId : conversationId),
                            )
                            .map((key) => (
                                <Button
                                    type="button"
                                    key={key}
                                    disabled={busy || !!editing}
                                    variant={!temporary && key === scope ? "default" : "ghost"}
                                    aria-pressed={!temporary && key === scope}
                                    onClick={() => {
                                        setOnce(false);
                                        setScope(key);
                                        setReviewed(undefined);
                                    }}
                                >
                                    {labels[key]}
                                </Button>
                            ))}
                </div>
            )}
            {temporary && (
                <label>
                    临时背景
                    <Textarea
                        value={background}
                        maxLength={20000}
                        rows={3}
                        onValueChange={onBackgroundChange}
                    />
                    <small>仅随本次提问使用，不保存为记忆。发送前可清空。</small>
                </label>
            )}
            {canWrite && !temporary && (!editing || (liveEdit && liveEdit.status !== "unavailable")) && (
                <form
                    className="ask-space-stack"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void review();
                    }}
                >
                    <small>{scopeHelp[scope]}</small>
                    <label>
                        主题
                        <Input
                            required
                            disabled={busy || !!editing}
                            maxLength={120}
                            value={topic}
                            onValueChange={(value) => {
                                setTopic(value);
                                setReviewed(undefined);
                            }}
                            placeholder="例如：饮食偏好"
                        />
                    </label>
                    <label>
                        内容
                        <Textarea
                            required
                            maxLength={4000}
                            disabled={busy}
                            rows={3}
                            value={content}
                            onValueChange={(value) => {
                                setContent(value);
                                setReviewed(undefined);
                            }}
                        />
                    </label>
                    <details
                        key={editing?.id}
                        open={expiresOpen}
                        onToggle={(event) => setExpiresOpen(event.currentTarget.open)}
                    >
                        <summary>有效期（可选）{expires && date(new Date(expires).getTime())}</summary>
                        <Input
                            aria-label="有效期"
                            disabled={busy}
                            type="datetime-local"
                            value={expires}
                            onValueChange={(value) => {
                                setExpires(value);
                                setReviewed(undefined);
                            }}
                        />
                    </details>
                    {preview && data && (
                        <div className="ask-space-stack">
                            <strong>
                                {labels[scope]} ·{" "}
                                {expires
                                    ? date(new Date(expires).getTime())
                                    : "长期有效"}
                            </strong>
                            <p>{content}</p>
                            <small>
                                {editing
                                    ? "用户纠正，保留原来源"
                                    : sourceMessageId
                                      ? "来源：当前回答"
                                      : "手动添加"}
                                {editing && liveEdit && !liveEdit.enabled && " · 纠正后仍停用"}
                            </small>
                            {reviewed?.hidden && (
                                <p role="alert">
                                    同主题旧记忆的来源已失效，无法显示内容。确认替换将删除这条旧记忆。
                                </p>
                            )}
                            {matches.map((match) => (
                                <div key={match.id}>
                                    <strong>
                                        {match.scope === scope
                                            ? "替换旧记忆"
                                            : "其他范围保留"}{" "}
                                        · {labels[match.scope]}
                                    </strong>
                                    <p>{match.content}</p>
                                    <small>
                                        {date(match.confirmedAt)} ·{" "}
                                        {match.sourceMessageId ? "来自对话消息" : "手动添加"}
                                    </small>
                                </div>
                            ))}
                            {conflict && editing ? (
                                <p role="alert">
                                    此范围已有启用中的同主题记忆，请先停用旧记忆。
                                </p>
                            ) : (
                                <Button
                                    type="button"
                                    variant="default"
                                    disabled={busy}
                                    data-ask-action="confirm-memory"
                                    onClick={save}
                                >
                                    {conflict
                                        ? "替换旧记忆"
                                        : matches.length
                                          ? "在不同范围并存"
                                          : "确认保存"}
                                </Button>
                            )}
                        </div>
                    )}
                    <div className="ask-space-actions">
                        {editConflict && (
                            <p role="alert">记忆已更新，请放弃草稿后重新核对。</p>
                        )}
                        {!preview && (
                            <Button
                                type="submit"
                                disabled={
                                    busy || editConflict || !data || !normalized || !content.trim()
                                }
                            >
                                {editing ? "预览纠正" : "记住这条"}
                            </Button>
                        )}
                        {(editing || preview) && (
                            <Button type="button" disabled={busy} onClick={reset}>
                                放弃
                            </Button>
                        )}
                    </div>
                </form>
            )}
            {error && <p role="alert">{error}</p>}
            {list.loading && <small>加载中…</small>}
            {list.error && (
                <Button onClick={refresh}>{list.error}，重试</Button>
            )}
            {!canWrite && data?.length === 0 && <small>暂无记忆</small>}
            {!!data?.length && (
                <small>
                    {onExcludedChange && "本次不用只影响这次提问，可恢复。"}
                    停用后不再用于后续回答，不会删除历史或撤回已发送的内容。
                </small>
            )}
            {data?.map((item) => (
                <article className="ask-space-item" key={item.id}>
                    <strong>{item.topic}</strong>
                    <small>
                        {labels[item.scope]} · {status[item.status]}
                        {excludedIds.includes(item.id) && " · 本次已排除"} ·{" "}
                        {item.expiresAt
                            ? date(item.expiresAt) + " 到期"
                            : "长期有效"}
                    </small>
                    <p>{item.content}</p>
                    <small>
                        {date(item.confirmedAt)} 确认 ·{" "}
                        {item.lastUsedAt
                            ? "最近使用 " + date(item.lastUsedAt)
                            : "尚未使用"}
                    </small>
                    {item.sourceConversationId &&
                    item.sourceMessageId &&
                    onOpenConversation ? (
                        <Button
                            variant="link"
                            onClick={() =>
                                onOpenConversation(
                                    item.sourceConversationId!,
                                    item.sourceMessageId!,
                                )
                            }
                        >
                            查看来源消息
                        </Button>
                    ) : (
                        <small>
                            {item.status === "unavailable"
                                ? "请重新核对来源"
                                : item.sourceMessageId
                                  ? "来自对话消息"
                                  : "手动添加"}
                        </small>
                    )}
                    <div className="ask-space-actions">
                        {item.status === "active" && onExcludedChange && (
                            <Button
                                onClick={() =>
                                    onExcludedChange(
                                        excludedIds.includes(item.id)
                                            ? excludedIds.filter(
                                                  (id) => id !== item.id,
                                              )
                                            : [...excludedIds, item.id],
                                    )
                                }
                            >
                                {excludedIds.includes(item.id)
                                    ? "恢复本次使用"
                                    : "本次不用"}
                            </Button>
                        )}
                        {canWrite && item.status !== "unavailable" && (
                            <Button
                                disabled={busy}
                                onClick={() => {
                                    setOnce(false);

                                    setScope(item.scope);
                                    setEditing({
                                        id: item.id,
                                        revision: item.revision,
                                    });
                                    setReviewed(undefined);
                                    setTopic(item.topic);
                                    setContent(item.content);
                                    setExpires(dateInput(item.expiresAt));
                                }}
                            >
                                纠正
                            </Button>
                        )}
                        {canWrite && item.status !== "unavailable" && (
                            <Button
                                disabled={busy}
                                onClick={() =>
                                    mutate(
                                        url(item.spaceId) + "/" + item.id,
                                        "PATCH",
                                        {
                                            expectedRevision: item.revision,
                                            enabled: !item.enabled,
                                        },
                                    )
                                }
                            >
                                {item.enabled ? "停用" : "启用"}
                            </Button>
                        )}
                        <Button
                            disabled={busy}
                            variant="ghost-danger"
                            onClick={() =>
                                setDeleting({
                                    id: item.id,
                                    spaceId: item.spaceId,
                                    revision: item.revision,
                                })
                            }
                        >
                            删除
                        </Button>
                    </div>
                </article>
            ))}
            <AlertDialog
                open={!!deleting}
                onOpenChange={(open) => {
                    if (!open) setDeleting(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogTitle>删除记忆？</AlertDialogTitle>
                    <AlertDialogDescription>
                        删除后不再用于后续对话，已发送的内容不会改变。
                    </AlertDialogDescription>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                if (deleting)
                                    void mutate(
                                        url(deleting.spaceId) +
                                            "/" +
                                            deleting.id,
                                        "DELETE",
                                        { expectedRevision: deleting.revision },
                                        editing?.id === deleting.id,
                                    );
                            }}
                        >
                            删除
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </section>
    );
}
