import { createRandomId } from "../../lib/random-id.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ConversationFullData } from "./types.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import { mergeCanonicalConversation } from "./useAskStream.ts";
import { getActiveBranchMessages } from "./tree-utils.ts";
import { readingWindow, resolveLeafForSibling } from "./reading-window.ts";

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
    image?: boolean;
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
    onRead?: (text: string | null) => void;
    onMissing?: (id: string) => void;
    routeMessage?: string;
    routeId?: string;
    isStreaming: boolean;
    hasUnsent: () => boolean;
}
interface Cursor {
    conversationId: string;
    leaf: string | null;
    side?: SideThread;
    // Only a return to the active path may advance with an ordinary append.
    intent?: "follow" | "fixed" | "result";
    // On failed generation, undefined follows the active leaf, null requires
    // an explicit retry/return, and an ID keeps a selected branch pinned.
    continuation?: string | null;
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
    onRead,
    onMissing,
    routeMessage,
    routeId,
    isStreaming,
    hasUnsent,
}: Options) {
    const conv = data?.conversation;
    const id = conv?.id;
    const [view, setView] = useState<Cursor>();
    const [comparisonAnswer, setComparisonAnswer] = useState<string>();
    const [focus, setFocus] = useState<ReadingFocus>();
    // A draft warning belongs to the pinned reading cursor, not the conversation.
    const [notice, setNotice] = useState<string | Cursor>("");
    const [full, setFull] = useState(false);
    const current = view?.conversationId === id ? view : undefined;
    const active = conv?.activeLeafMessageId ?? null;
    const readingLeaf = current ? current.leaf : active;
    const side = current?.side;
    // A receipt locates a reply for reading and retry, not permission to
    // switch branches. Only an automatic cursor may fall back on failure.
    const target = useMemo(() => readingLeaf && readingLeaf !== active
        ? data?.messages.findLast((m) => m.id === readingLeaf) : undefined,
        [readingLeaf, active, data?.messages]);
    const unpersisted = readingLeaf !== active &&
        (!target || readingLeaf === "temp-assistant" || readingLeaf === "temp-user");
    const unavailable = !!readingLeaf && readingLeaf !== active &&
        (unpersisted || target?.status === "failed" || target?.status === "streaming");
    const continuation = current?.continuation;
    const blocked = unavailable && (current?.intent !== "result" || continuation === null ||
        (continuation !== undefined && continuation !== active && !data?.messages.some(m =>
            m.id === continuation && !m.unloaded && m.status !== "failed" && m.status !== "streaming" &&
            (side ? m.sideThreadId === side.id : !m.sideThreadId))));
    const leaf = !unavailable ? readingLeaf : blocked ? null : continuation ?? active;
    const [loading, setLoading] = useState(false);
    // A failed selection cannot silently authorize sending to the old leaf.
    const [selection, setSelection] = useState<"locating" | "failed">();
    const locatingLeaf = selection !== undefined || blocked;
    const failedReply = !selection && !unpersisted && target?.role === "assistant" &&
        target.status === "failed" && !target.unloaded && !target.uncertainOutcome ? target.id : undefined;
    const ticket = useRef(0);
    const navigation = useRef(0);
    const [renderedIntent, setRenderedIntent] = useState(0);
    // Follow ordinary continuations unless a pending write can still move
    // the active branch independently of this later navigation.
    const accepts = useRef<Set<symbol> | null>(null);
    function selectPath(path: Cursor | undefined, activeId?: string | null) {
        if (!path || path.side || path.leaf !== activeId) {
            setView(path?.intent === "follow" ? { ...path, intent: "fixed" } : path);
            return;
        }
        setView(accepts.current?.size ? { ...path, intent: "follow" } : undefined);
    }
    // A refresh may supersede the request, never the reader's navigation intent.
    const pending = useRef<{
        anchor?: string;
        full?: boolean;
        selectLeaf?: boolean;
        resolveSelection?: boolean;
        block?: ScrollLogicalPosition;
        accepted?: ConversationFullData["conversation"];
        path?: Cursor;
        restore?: SideThread;
    }>({});
    // A new reading position supersedes older windows, not a send to the same leaf.
    function cancelReading() {
        ticket.current++;
        pending.current = {};
        setLoading(false);
    }
    function cancelNavigation() {
        setRenderedIntent(++navigation.current);
        setSelection(undefined);
        cancelReading();
    }
    const live = useCommittedRef(data);
    const liveRoute = useCommittedRef(routeId);
    const followed = useRef<{
        conversationId: string; answerId: string; image: boolean; positioned?: boolean; continuation?: string | null;
    } | null>(null);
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
    }, [data, readingLeaf, side]);
    function reset() {
        accepts.current = null;
        setComparisonAnswer(undefined);
        cancelNavigation();
        setView(undefined);
        setFocus(undefined);
        setNotice("");
        setFull(false);
        followed.current = null;
        at.current = undefined;
        resumeTop.current = undefined;
    }
    useEffect(() => {
        setRenderedIntent(navigation.current);
        return () => {
            ticket.current++;
            navigation.current++;
        };
    }, []);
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
        const path = thread.messages.some((m) => m.id === origin.returnLeaf)
            ? { conversationId: thread.conversation.id, leaf: origin.returnLeaf }
            : undefined;
        selectPath(path, thread.conversation.activeLeafMessageId);
    }
    // A user-selected reading path is independent of the server's write target,
    // even when both refer to the same leaf at the time of selection.
    function readingCursor(thread: ConversationFullData): Cursor {
        return current ?? {
            conversationId: thread.conversation.id,
            leaf: thread.conversation.activeLeafMessageId ?? null,
        };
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
        if (scroll && preferred?.leaf && thread.messages.some((m) => m.id === preferred.leaf) &&
            getActiveBranchMessages(thread.messages, preferred.leaf).some((m) => m.id === messageId)) {
            const activeId = thread.conversation.activeLeafMessageId;
            if (preferred.intent === "follow" && !accepts.current?.size &&
                getActiveBranchMessages(thread.messages, activeId).some((m) => m.id === preferred.leaf)) {
                setView(undefined);
            } else selectPath(preferred, activeId);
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
        selectPath({
            conversationId: thread.conversation.id,
            leaf: !scroll ? messageId
                : inActive && !threadId ? branch.at(-1)!.id
                : resolveLeafForSibling(thread.messages, messageId),
            side: openedSide,
        }, thread.conversation.activeLeafMessageId);
        setFocus(scroll ? { messageId, block } : undefined);
    }
    async function refresh(
        options: {
            anchor?: string;
            full?: boolean;
            selectLeaf?: boolean;
            resolveSelection?: boolean;
            locate?: Cursor;
            block?: ScrollLogicalPosition;
            restore?: SideThread;
            replaceWindow?: boolean;
            afterTask?: boolean;
            conversationId?: string;
        } = {},
    ) {
        const requested = options.conversationId ?? id;
        // Closing the previous conversation can broadcast while the next route is loading.
        if (!requested || (routeId && routeId !== requested)) return;
        const seq = ++ticket.current;
        if (options.locate || options.restore) {
            // Back and side restoration already invalidated the old target.
            if (options.selectLeaf || options.resolveSelection)
                setRenderedIntent(++navigation.current);
            pending.current.resolveSelection = options.selectLeaf || options.resolveSelection || pending.current.resolveSelection;
            if (pending.current.resolveSelection) setSelection("locating");
            pending.current.path = options.locate;
            pending.current.restore = options.restore;
            pending.current.block = options.block;
            pending.current.anchor = options.anchor;
            pending.current.selectLeaf = options.selectLeaf;
        }
        if (options.full) pending.current.full = true;
        const { anchor, selectLeaf, resolveSelection, restore, block, full: loadFull } = pending.current;
        if (loadFull || anchor) setLoading(true);
        let selected = false;
        try {
            const target = anchor ?? options.anchor ??
                (options.afterTask || focus?.image || unpersisted ? undefined : (focus?.messageId ?? current?.leaf ?? undefined));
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
            onRead?.(null);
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
            let preferred = pending.current.path ?? current;
            const pendingResult = followed.current?.conversationId === requested ? followed.current : null;
            const ownImage = pendingResult?.image && pendingResult.answerId === next.conversation.activeLeafMessageId;
            if (pendingResult?.image && !pendingResult.positioned && !anchor && !restore && !preferred?.side &&
                next.messages.some(m => m.id === pendingResult.answerId && !m.unloaded)) {
                // Locate only the first authorized frame of our submission. A
                // later checkpoint or image decode must not reclaim the reader.
                pendingResult.positioned = true;
                at.current = undefined;
                setFocus({ messageId: pendingResult.answerId, block: "center", image: true });
            }
            if (ownImage) followed.current = null;
            if (
                previous && !restore && !options.afterTask && !ownImage && !preferred?.side &&
                (!preferred || preferred.leaf === previous.conversation.activeLeafMessageId ||
                    (preferred.intent === "result" && leaf === previous.conversation.activeLeafMessageId && !isStreaming)) &&
                previous.conversation.branchRevision !== next.conversation.branchRevision &&
                previous.conversation.activeLeafMessageId !== next.conversation.activeLeafMessageId &&
                hasUnsent()
            ) {
                preferred = {
                    conversationId: requested,
                    leaf: previous.conversation.activeLeafMessageId ?? null,
                    intent: "fixed",
                };
                setView(preferred);
                setNotice(preferred);
            }
            if (restore) restoreSide(restore, next);
            else if (anchor) {
                if (resolveSelection && !next.messages.some((m) => m.id === anchor && !m.unloaded)) {
                    onError("消息已不可用。");
                } else if (preferred?.leaf === anchor && !next.messages.some((m) => m.id === anchor)) {
                    setView(undefined);
                    setFocus(undefined);
                    onError("消息已不可用。");
                } else {
                    choose(next, anchor, !selectLeaf, preferred, block);
                    selected = true;
                    setSelection(undefined);
                }
            } else if (options.afterTask) {
                if (pendingResult) {
                    const result = next.messages.find((m) => m.id === pendingResult.answerId);
                    if (!side && result && result.id !== next.conversation.activeLeafMessageId) {
                        setView({ conversationId: requested, leaf: result.id, intent: "result", continuation: pendingResult.continuation });
                        if (result.status === "complete") setNotice("结果保留在原分支，未切换续写位置。");
                    } else if (!side) {
                        if (!result && pendingResult.continuation === null) setSelection("failed");
                        selectPath(!result && pendingResult.continuation ? {
                            conversationId: requested, leaf: pendingResult.continuation,
                        } : undefined, next.conversation.activeLeafMessageId);
                    }
                    followed.current = null;
                }
            } else if (
                preferred?.leaf && !next.messages.some((m) => m.id === preferred.leaf)
            ) {
                if (preferred.intent !== "result" || preferred.continuation === null) setSelection("failed");
                else selectPath(preferred.continuation ? { ...preferred, leaf: preferred.continuation, intent: "fixed" } : undefined,
                    next.conversation.activeLeafMessageId);
            }
            setData(sameScope ? mergeCanonicalConversation({ canonical: next, previous }) : next);
        } catch (error) {
            if (seq !== ticket.current) return;
            if (
                error instanceof ApiError &&
                error.code === 404 &&
                !anchor && !options.anchor
            ) {
                onMissing?.(requested);
                setData(null);
                reset();
            }
            (onRead ?? onError)(errorMessage(error));
        } finally {
            if (ticket.current === seq) {
                if (resolveSelection && !selected) setSelection("failed");
                pending.current = {};
                setLoading(false);
            }
        }
    }
    function locate(messageId: string, block: ScrollLogicalPosition = "center") {
        followed.current = null;
        if (!data) return;
        // The branch includes unloaded ancestors. Unknown anchors and jumps
        // outside it must lock the old target until the new path is known.
        const ancestor = !locatingLeaf && readingLeaf && branch.at(-1)?.id === readingLeaf
            ? branch.find((m) => m.id === messageId) : undefined;
        if (ancestor && !ancestor.unloaded) {
            cancelReading();
            setFocus({ messageId, block });
        } else if (!ancestor && data.messages.some((m) => m.id === messageId && !m.unloaded)) {
            cancelNavigation();
            choose(data, messageId, true, readingCursor(data), block);
        } else void refresh({ anchor: messageId, locate: readingCursor(data), block, resolveSelection: !ancestor });
    }
    useEffect(() => {
        if (id && id === routeId && routeMessage) locate(routeMessage);
    }, [routeMessage, id, routeId]);
    async function readLeaf(messageId: string) {
        if (!data) return;
        followed.current = null;
        const target = data.messages.find((m) => m.id === messageId);
        if (!target || target.unloaded) {
            await refresh({ anchor: messageId, locate: readingCursor(data), selectLeaf: true });
            return;
        }
        cancelNavigation();
        choose(data, messageId, false);
    }
    function follow(conversationId: string, answerId: string, image = false) {
        cancelNavigation();
        setFocus(undefined);
        // A failed retry must not silently move an explicit choice to the
        // active branch. A side thread's main-line origin can only start it once.
        const continuation = image ? undefined : blocked || (side && leaf === side.parentId)
            ? null : side || leaf !== active ? leaf : undefined;
        followed.current = { conversationId, answerId, image, continuation };
        // Staged images are overlaid on the reading path, never a write target.
        setView(image ? undefined : { conversationId, leaf: answerId, side, intent: "result", continuation });
    }
    function startSide(parentId: string) {
        if (!id) return;
        cancelNavigation();
        setFocus(undefined);
        followed.current = null;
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
        if (locatingLeaf) setComparisonAnswer(undefined);
        if (side) returnFromSide(side);
        else {
            const path = id && active ? { conversationId: id, leaf: active, intent: "follow" as const } : undefined;
            setFocus(undefined);
            selectPath(path, active);
            if (path && data?.messages.some((m) => m.id === path.leaf && m.unloaded))
                void refresh({ anchor: path.leaf, locate: path, block: "end" });
        }
    }
    function applyBranch(row: ConversationFullData["conversation"]) {
        const latest = live.current?.conversation;
        if (!latest || latest.id !== row.id || olderThan(row, latest)) return false;
        setData((old) =>
            old?.conversation.id === row.id && !olderThan(row, old.conversation)
                ? { ...old, conversation: row }
                : old,
        );
        return true;
    }
    async function accept(onRejected?: (reason: string) => void) {
        if (!conv || !leaf || (unavailable && leaf === active) || side || isStreaming || locatingLeaf ||
            renderedIntent !== navigation.current || live.current?.conversation.id !== conv.id ||
            (liveRoute.current && liveRoute.current !== conv.id)) return;
        const write = Symbol();
        (accepts.current ??= new Set()).add(write);
        const intent = navigation.current;
        try {
            const row = await api<typeof conv>(
                conversationUrl(conv.id),
                {
                    ...json("PATCH", {
                        activeLeafMessageId: leaf,
                        expectedBranchRevision: conv.branchRevision ?? 0,
                        expectedRevision: conv.revision ?? 0,
                    }),
                    expectedUserId: conv.userId,
                },
            );
            if (!accepts.current?.has(write)) return;
            if (!applyBranch(row)) {
                if (intent === navigation.current && live.current?.conversation.id === conv.id) {
                    onRejected?.("分支已再次更新，草稿已保留。请重新核对。");
                    void refresh({ replaceWindow: true });
                }
                return;
            }
            if (pending.current.anchor || pending.current.full || pending.current.restore)
                pending.current.accepted = row;
            if (intent !== navigation.current) {
                // A confirmed switch turns the temporary return into a reading
                // selection, including any window still being fetched for it.
                const pin = (path?: Cursor): Cursor | undefined =>
                    path?.intent === "follow" && path.leaf !== row.activeLeafMessageId
                        ? { ...path, intent: "fixed" } : path;
                setView(pin);
                pending.current.path = pin(pending.current.path);
                return;
            }
            setView(undefined);
            setNotice("");
            return row;
        } catch (error) {
            const stillCurrent = () => intent === navigation.current &&
                live.current?.conversation.id === conv.id &&
                (!liveRoute.current || liveRoute.current === conv.id);
            if (!stillCurrent()) return;
            if (error instanceof ApiError && error.code === 409) {
                await refresh();
                if (!stillCurrent()) return;
                const reason = "分支已更新，草稿已保留。请核对后再发送。";
                if (onRejected) onRejected(reason);
                else setNotice(reason);
            } else {
                (onRejected ?? onError)(errorMessage(error));
                if (onRejected) void refresh({ replaceWindow: true });
            }
        } finally {
            if (accepts.current?.delete(write) && !accepts.current.size) {
                const activeId = live.current?.conversation.activeLeafMessageId;
                setView((path) => path?.intent === "follow" && path.leaf === activeId
                    ? undefined : path);
            }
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
        () => getActiveBranchMessages(data?.messages ?? [], readingLeaf),
        [data?.messages, readingLeaf],
    );
    const reading = useMemo(
        () =>
            readingWindow(
                data?.messages ?? [],
                branch,
                focus?.image ? undefined : focus?.messageId,
                side?.id,
            ),
        [data?.messages, branch, focus?.messageId, focus?.image, side?.id],
    );
    const reviewing = !locatingLeaf && !side && !!current && leaf !== active && !isStreaming;
    return {
        viewport,
        focus,
        notice: selection === "failed" ? "未能定位回答，草稿已保留。请重新选择或取消选择。"
            : blocked && side && !isStreaming ? failedReply
                ? "本轮无法续写，请重试或返回主线。" : "本轮无法续写，请返回主线。"
            : blocked && !isStreaming ? "此消息无法续写，请重新选择或取消选择。"
            : typeof notice === "string" ? notice
            : reviewing && current === notice ? "续写位置已变化，草稿仍在原分支。" : "",
        setNotice,
        current: unavailable && !blocked && leaf === active && !side ? undefined : current,
        retryLeaf: blocked ? failedReply : undefined,
        // A failed reply can bind the retry recipient without becoming a valid parent.
        recipientLeaf: leaf ?? failedReply ?? null,
        side,
        leaf,
        branch,
        reading,
        loading,
        locatingLeaf,
        navigationCurrent: () => renderedIntent === navigation.current,
        full,
        reset,
        readLeaf,
        comparisonAnswer,
        readComparison(messageId: string) {
            setComparisonAnswer(messageId);
            return readLeaf(messageId);
        },
        refresh,
        locate,
        follow,
        startSide,
        back,
        accept,
        discard,
        reviewing,
        segmented: reading.segmented,
    };
}
export type ConversationView = ReturnType<typeof useConversationView>;
