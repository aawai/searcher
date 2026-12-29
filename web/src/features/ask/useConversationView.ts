import { createRandomId } from "../../lib/random-id.ts";
import { useCommittedRef } from "./useCommittedRef.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ConversationFullData } from "./types.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import {
    getActiveBranchMessages,
    readingWindow,
    resolveLeafForSibling,
} from "./tree-utils.ts";

export function conversationUrl(id: string) {
    return "/api/ai/conversations/" + encodeURIComponent(id);
}
export function readConversation(
    id: string,
    anchor?: string,
    complete = false,
) {
    const params = new URLSearchParams({ window: "60" });
    if (anchor) params.set("anchor", anchor);
    return api<ConversationFullData>(
        conversationUrl(id) + (complete ? "" : "?" + params),
    );
}
export interface ReadingFocus {
    messageId: string;
    block: ScrollLogicalPosition;
    restore?: boolean;
}
interface VisiblePosition {
    id: string;
    offset: number;
}
export interface SideThread {
    id: string;
    parentId: string;
    returnLeaf: string | null;
    returnAnchor?: string;
    position?: VisiblePosition;
    scrollTop: number;
}
interface Options {
    data: ConversationFullData | null;
    setData: React.Dispatch<React.SetStateAction<ConversationFullData | null>>;
    onError: (text: string | null) => void;
    routeMessage?: string;
    routeId?: string;
    isStreaming: boolean;
    hasUnsent: () => boolean;
}
interface Cursor {
    conversationId: string;
    leaf: string | null;
    side?: SideThread;
}
function olderThan(
    next: ConversationFullData["conversation"],
    current: ConversationFullData["conversation"],
) {
    return (next.revision ?? 0) < (current.revision ?? 0) ||
        (next.branchRevision ?? 0) < (current.branchRevision ?? 0);
}

export function useConversationView({
    data,
    setData,
    onError,
    routeMessage,
    routeId,
    isStreaming,
    hasUnsent,
}: Options) {
    const conv = data?.conversation;
    const id = conv?.id;
    const [view, setView] = useState<Cursor>();
    const [focus, setFocus] = useState<ReadingFocus>();
    const [notice, setNotice] = useState("");
    const [full, setFull] = useState(false);
    const current = view?.conversationId === id ? view : undefined;
    const active = conv?.activeLeafMessageId ?? null;
    const leaf = current ? current.leaf : active;
    const side = current?.side;
    const [loading, setLoading] = useState(false);
    const ticket = useRef(0);
    const navigation = useRef(0);
    // A refresh may supersede the request, never the reader's navigation intent.
    const pending = useRef<{
        anchor?: string;
        full?: boolean;
        selectLeaf?: boolean;
        block?: ScrollLogicalPosition;
        accepted?: ConversationFullData["conversation"];
        restore?: SideThread;
    }>({});
    function cancelNavigation() {
        navigation.current++;
        ticket.current++;
        pending.current = {};
        setLoading(false);
    }
    const live = useCommittedRef(data);
    const followed = useRef<string | null>(null);
    const followedLeaf = useRef<string | null>(null);
    const viewport = useRef<HTMLDivElement | null>(null);
    const at = useRef<VisiblePosition | undefined>(undefined);
    const resumeTop = useRef<number | undefined>(undefined);
    function visiblePosition(): VisiblePosition | undefined {
        const root = viewport.current;
        if (!root) return;
        const top = root.getBoundingClientRect().top;
        for (const node of root.querySelectorAll<HTMLElement>(
            "[data-message-id]",
        )) {
            const rect = node.getBoundingClientRect();
            if (rect.bottom <= top || !node.dataset.messageId) continue;
            return { id: node.dataset.messageId, offset: rect.top - top };
        }
    }
    useLayoutEffect(() => {
        const root = viewport.current;
        if (!root) return;
        const previous = at.current;
        at.current = undefined;
        const fallback = resumeTop.current;
        resumeTop.current = undefined;
        if (previous) {
            const el = Array.from(
                root.querySelectorAll<HTMLElement>("[data-message-id]"),
            ).find((n) => n.dataset.messageId === previous.id);
            if (el) {
                root.scrollTop += el.getBoundingClientRect().top -
                    root.getBoundingClientRect().top - previous.offset;
                return;
            }
        }
        if (fallback !== undefined) root.scrollTop = fallback;
    }, [data, leaf, side]);
    function reset() {
        cancelNavigation();
        setView(undefined);
        setFocus(undefined);
        setNotice("");
        setFull(false);
        followed.current = null;
        followedLeaf.current = null;
        at.current = undefined;
        resumeTop.current = undefined;
    }
    useEffect(
        () => () => {
            ticket.current++;
            navigation.current++;
        },
        [],
    );
    function sideOrigin() {
        const position = side?.position ?? visiblePosition();
        return {
            returnLeaf: side ? side.returnLeaf : leaf,
            returnAnchor: side?.returnAnchor ?? position?.id ?? focus?.messageId,
            position,
            scrollTop: side?.scrollTop ?? viewport.current?.scrollTop ?? 0,
        };
    }
    function restoreSide(origin: SideThread, thread: ConversationFullData) {
        at.current = origin.position;
        resumeTop.current = origin.scrollTop;
        setFocus(origin.returnAnchor
            ? { messageId: origin.returnAnchor, block: "nearest", restore: true }
            : undefined);
        setView(origin.returnLeaf === thread.conversation.activeLeafMessageId ||
            !thread.messages.some((m) => m.id === origin.returnLeaf)
            ? undefined
            : { conversationId: thread.conversation.id, leaf: origin.returnLeaf });
    }
    function choose(
        thread: ConversationFullData,
        messageId: string,
        scroll = true,
        preferred = current,
        block: ScrollLogicalPosition = "center",
    ) {
        const row = thread.messages.find((m) => m.id === messageId);
        if (!row) {
            onError("消息已不可用。");
            return;
        }
        if (scroll && preferred && getActiveBranchMessages(thread.messages, preferred.leaf)
            .some((m) => m.id === messageId)) {
            setView(preferred);
            setFocus({ messageId, block });
            return;
        }
        const branch = getActiveBranchMessages(
            thread.messages,
            thread.conversation.activeLeafMessageId,
        );
        const inActive = branch.some((m) => m.id === messageId);
        const threadId = row.sideThreadId;
        const openedSide = threadId
            ? side?.id === threadId
                ? side
                : {
                      id: threadId,
                      parentId:
                          thread.messages.find(
                              (m) => m.sideThreadId === threadId,
                          )?.parentMessageId ?? messageId,
                      ...sideOrigin(),
                  }
            : undefined;
        setView(
            inActive && scroll && !threadId
                ? undefined
                : {
                      conversationId: thread.conversation.id,
                      leaf: scroll ? resolveLeafForSibling(thread.messages, messageId) : messageId,
                      side: openedSide,
                  },
        );
        setFocus(scroll ? { messageId, block } : undefined);
    }
    async function refresh(
        options: {
            anchor?: string;
            full?: boolean;
            selectLeaf?: boolean;
            locate?: boolean;
            block?: ScrollLogicalPosition;
            restore?: SideThread;
            replaceWindow?: boolean;
            afterTask?: boolean;
            conversationId?: string;
        } = {},
    ) {
        const requested = options.conversationId ?? id;
        if (!requested) return;
        const seq = ++ticket.current;
        if (options.locate || options.restore) {
            navigation.current++;
            pending.current.restore = options.restore;
            pending.current.block = options.block;
            pending.current.anchor = options.anchor;
            pending.current.selectLeaf = options.selectLeaf;
        }
        if (options.full) pending.current.full = true;
        const { anchor, selectLeaf, restore, block, full: loadFull } = pending.current;
        if (loadFull || anchor) setLoading(true);
        try {
            const target = anchor ?? options.anchor ??
                (options.afterTask ? undefined : (focus?.messageId ?? current?.leaf ?? undefined));
            let previous: ConversationFullData | null;
            let next: ConversationFullData;
            // A PATCH can finish between the server read and its delivery, even
            // before React commits it. Retry only when our revision advanced.
            for (;;) {
                const baseline = pending.current.accepted ?? live.current?.conversation;
                next = await readConversation(requested, target, full || loadFull);
                if (ticket.current !== seq) return;
                previous = live.current;
                if (previous && previous.conversation.id !== requested) return;
                if (!previous && !options.conversationId) return;
                const accepted = pending.current.accepted;
                const latest = accepted && (!previous || olderThan(previous.conversation, accepted))
                    ? accepted : previous?.conversation;
                if (!latest || !olderThan(next.conversation, latest)) break;
                if (!anchor && !restore && !loadFull) return;
                if (!baseline || !olderThan(baseline, latest)) {
                    onError("对话已更新，请重新定位。");
                    return;
                }
                pending.current.accepted = latest;
            }
            const sameScope =
                previous?.conversation.revision === next.conversation.revision;
            if (
                previous &&
                sameScope &&
                !options.replaceWindow &&
                !loadFull
            ) {
                const cached = new Map(
                    previous.messages
                        .filter((m) => !m.unloaded && m.status !== "streaming")
                        .map((m) => [m.id, m]),
                );
                next.messages = next.messages.map((m) =>
                    m.unloaded && cached.has(m.id)
                        ? {
                              ...cached.get(m.id)!,
                              excluded: m.excluded,
                              favoriteAt: m.favoriteAt,
                          }
                        : m,
                );
            }
            if (loadFull) setFull(true);
            if (!anchor && !restore) at.current = visiblePosition();
            if (
                previous &&
                previous.conversation.spaceId !== next.conversation.spaceId
            ) {
                setNotice(
                    next.conversation.spaceId
                        ? "对话已移入另一空间，请核对下轮使用的背景。"
                        : "对话已独立，原空间说明不再生效。",
                );
            }
            let preferred = current;
            if (
                previous && !current && !restore && !options.afterTask &&
                previous.conversation.branchRevision !== next.conversation.branchRevision &&
                hasUnsent()
            ) {
                preferred = {
                    conversationId: requested,
                    leaf: previous.conversation.activeLeafMessageId ?? null,
                };
                setView(preferred);
                setNotice("其他窗口已更改续写位置。草稿仍在原分支，请选择继续位置。");
            }
            if (restore) restoreSide(restore, next);
            else if (anchor) choose(next, anchor, !selectLeaf, preferred, block);
            else if (options.afterTask) {
                if (followed.current === requested) {
                    const result = followedLeaf.current;
                    if (
                        !side &&
                        result &&
                        result !== next.conversation.activeLeafMessageId &&
                        next.messages.some((m) => m.id === result)
                    ) {
                        setView({ conversationId: requested, leaf: result });
                        setNotice("结果保留在原分支，未切换续写位置。");
                    } else if (!side) setView(undefined);
                    followed.current = null;
                    followedLeaf.current = null;
                }
            } else if (
                preferred?.leaf && !next.messages.some((m) => m.id === preferred.leaf)
            ) setView(undefined);
            setData(next);
        } catch (error) {
            if (seq !== ticket.current) return;
            if (
                error instanceof ApiError &&
                error.code === 404 &&
                !anchor && !options.anchor
            ) {
                setData(null);
                reset();
            }
            onError(errorMessage(error));
        } finally {
            if (ticket.current === seq) {
                pending.current = {};
                setLoading(false);
            }
        }
    }
    function locate(messageId: string, block: ScrollLogicalPosition = "center") {
        followed.current = null;
        if (!data) return;
        if (data.messages.some((m) => m.id === messageId && !m.unloaded)) {
            cancelNavigation();
            choose(data, messageId, true, current, block);
        } else void refresh({ anchor: messageId, locate: true, block });
    }
    useEffect(() => {
        if (id && id === routeId && routeMessage) locate(routeMessage);
    }, [routeMessage, id, routeId]);
    async function readLeaf(messageId: string) {
        if (!data) return;
        followed.current = null;
        const target = data.messages.find((m) => m.id === messageId);
        if (target?.unloaded) {
            await refresh({ anchor: messageId, locate: true, selectLeaf: true });
            return;
        }
        cancelNavigation();
        choose(data, messageId, false);
    }
    function follow(conversationId: string, answerId: string) {
        cancelNavigation();
        setFocus(undefined);
        followed.current = conversationId;
        followedLeaf.current = answerId;
        setView({ conversationId, leaf: answerId, side });
    }
    function startSide(parentId: string) {
        if (!id) return;
        cancelNavigation();
        setFocus(undefined);
        const thread: SideThread = {
            id: createRandomId(),
            parentId,
            ...sideOrigin(),
        };
        setView({ conversationId: id, leaf: parentId, side: thread });
    }
    function returnFromSide(origin: SideThread, reload = false) {
        if (!data) return;
        const anchor = origin.returnAnchor ?? origin.returnLeaf ?? undefined;
        if (reload || data.messages.some((m) => m.id === anchor && m.unloaded)) {
            void refresh({ anchor, restore: origin });
        } else restoreSide(origin, data);
    }
    function back() {
        cancelNavigation();
        followed.current = null;
        setNotice("");
        if (side) returnFromSide(side);
        else {
            setFocus(undefined);
            setView(undefined);
            if (data?.messages.some((m) => m.id === active && m.unloaded))
                void refresh({ anchor: active ?? undefined });
        }
    }
    async function accept() {
        if (!conv || !leaf || side || isStreaming) return;
        const intent = navigation.current;
        try {
            const row = await api<typeof conv>(
                conversationUrl(conv.id),
                json("PATCH", {
                    activeLeafMessageId: leaf,
                    expectedBranchRevision: conv.branchRevision ?? 0,
                }),
            );
            const latest = live.current?.conversation;
            if (!latest || latest.id !== conv.id || olderThan(row, latest)) return;
            setData((old) =>
                old?.conversation.id === row.id && !olderThan(row, old.conversation)
                    ? { ...old, conversation: row }
                    : old,
            );
            if (intent !== navigation.current) {
                if (pending.current.anchor || pending.current.full || pending.current.restore)
                    pending.current.accepted = row;
                // Returning to the old active branch normally clears the cursor.
                // Pin it before the successful PATCH changes what “active” means.
                if (latest.activeLeafMessageId !== row.activeLeafMessageId)
                    setView((selected) => selected ?? {
                        conversationId: row.id,
                        leaf: latest.activeLeafMessageId ?? null,
                    });
                return;
            }
            setView(undefined);
            setNotice("");
        } catch (error) {
            if (intent !== navigation.current || live.current?.conversation.id !== conv.id) return;
            onError(errorMessage(error));
            if (error instanceof ApiError && error.code === 409)
                await refresh();
        }
    }
    async function discard() {
        if (!side || !id) return;
        const intent = navigation.current;
        try {
            if (data?.messages.some((m) => m.sideThreadId === side.id))
                await api(
                    conversationUrl(id) +
                        "/side-threads/" +
                        encodeURIComponent(side.id),
                    { method: "DELETE" },
                );
            if (intent !== navigation.current || live.current?.conversation.id !== id) return;
            cancelNavigation();
            followed.current = null;
            setNotice("");
            returnFromSide(side, true);
        } catch (error) {
            if (intent === navigation.current && live.current?.conversation.id === id)
                onError(errorMessage(error));
        }
    }
    const branch = useMemo(
        () => getActiveBranchMessages(data?.messages ?? [], leaf),
        [data?.messages, leaf],
    );
    const reading = useMemo(
        () =>
            readingWindow(
                data?.messages ?? [],
                branch,
                focus?.messageId,
                side?.id,
            ),
        [data?.messages, branch, focus?.messageId, side?.id],
    );
    return {
        viewport,
        focus,
        notice,
        setNotice,
        current,
        side,
        leaf,
        branch,
        reading,
        loading,
        full,
        reset,
        readLeaf,
        refresh,
        locate,
        follow,
        startSide,
        back,
        accept,
        discard,
        reviewing: !side && !!current && leaf !== active && !isStreaming,
        segmented: reading.segmented,
    };
}
export type ConversationView = ReturnType<typeof useConversationView>;
