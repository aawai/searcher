import {
    type KeyboardEvent,
    type ReactNode,
    type RefObject,
    useContext,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    useEscapeLayer,
    useOptionalEscapeLayerStack,
} from "../../components/ui/escape-layer-stack.tsx";
import type {
    DocumentSession,
    DocumentSessionSnapshot,
} from "./document-session-types.ts";
import type { DocumentViewMode } from "./DocumentModeSwitch.tsx";
import { DocumentVisit } from "./document-navigation.tsx";
import { DocumentDifference } from "./DocumentDifference.tsx";
import {
    discardDocumentHit,
    returnFromDocumentLocate,
    type DocumentLocate,
} from "./document-locate.ts";
import { findDocumentText, type ReplaceScope } from "./document-find.ts";
import { previewReplacement, type ReplacePreview } from "./document-replace.ts";
import {
    prepareDocumentReview,
    type DocumentReview,
} from "./document-review.ts";
import { highlightDocumentHit } from "./document-hit-highlight.ts";

void import("./document-find.css");

interface FindOptions {
    session: DocumentSession;
    snapshot: DocumentSessionSnapshot;
    userId: string;
    documentId: string;
    locating: DocumentLocate | null;
    readOnly: boolean;
    editorReady: number;
    ready: boolean;
    inactive: boolean;
    mode: DocumentViewMode;
    onMode(mode: DocumentViewMode): void;
    editor: RefObject<MarkdownEditorHandle | null>;
    textarea: RefObject<HTMLTextAreaElement | null>;
    area: RefObject<HTMLDivElement | null>;
}

interface FindState {
    query: string;
    index: number;
    local: boolean;
}
const byVisit = new WeakMap<object, { nonce?: string; state: FindState }>();
const empty: FindState = { query: "", index: 0, local: true };

export function useDocumentFind(options: FindOptions) {
    const { locating, session, ready, snapshot, userId, documentId } = options;
    const visit = useContext(DocumentVisit);
    const input = useRef<HTMLInputElement>(null);
    const focusOrigin = useRef<HTMLElement | null>(null);
    const [composing, setComposing] = useState(false);
    const [local, setLocal] = useState<FindState | null>();
    const [binding, setBinding] = useState({ session, locating, ready });
    if (
        binding.session !== session ||
        binding.locating !== locating ||
        binding.ready !== ready
    ) {
        setBinding({ session, locating, ready });
        setLocal(undefined);
        setComposing(false);
    }
    useLayoutEffect(() => {
        focusOrigin.current = null;
    }, [session, locating, ready]);
    // undefined inherits the visit; null explicitly closes a restored panel.
    const privateDoc =
        snapshot.document?.isLocked || snapshot.conflict?.isLocked;
    const prior = visit && !privateDoc ? byVisit.get(visit) : undefined;
    const restored =
        prior && prior.nonce === locating?.nonce
            ? prior.state
            : locating
              ? { query: locating.query, index: 0, local: false }
              : null;
    const state = ready ? (local === undefined ? restored : local) : null;
    const update = (value: FindState | null) => {
        setLocal(value);
        if (!visit) return;
        if (value && !privateDoc)
            byVisit.set(visit, { nonce: locating?.nonce, state: value });
        else byVisit.delete(visit);
    };
    useLayoutEffect(() => {
        const unavailable =
            snapshot.accessSuspended || snapshot.document?.locked ||
            (!snapshot.loading && !snapshot.document && !!snapshot.error);
        if (visit && (privateDoc || unavailable)) byVisit.delete(visit);
        if (locating && unavailable)
            discardDocumentHit(userId, documentId, locating.nonce);
    }, [
        visit,
        snapshot.document,
        snapshot.accessSuspended,
        snapshot.loading,
        snapshot.error,
        privateDoc,
        locating,
        userId,
        documentId,
    ]);
    const close = () => {
        update(null);
        if (locating) returnFromDocumentLocate(userId, documentId);
        else if (focusOrigin.current?.isConnected)
            focusOrigin.current.focus({ preventScroll: true });
        else if (options.mode === "source")
            options.textarea.current?.focus({ preventScroll: true });
        else options.editor.current?.focus();
    };
    const show = () => {
        if (!ready || composing) return;
        if (state) {
            input.current?.focus({ preventScroll: true });
            input.current?.select();
            return;
        }
        focusOrigin.current =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
        update(empty);
    };
    const returnAction: ReactNode = locating?.canReturn ? (
        <Button variant="ghost" size="sm" data-notes-action="return-search" onClick={close}>
            返回搜索结果
        </Button>
    ) : null;
    return {
        returnAction,
        open: !!state,
        toggle: state ? close : show,
        shortcut: (event: KeyboardEvent<HTMLDivElement>) => {
            if (
                !(event.metaKey || event.ctrlKey) ||
                event.shiftKey ||
                event.altKey ||
                event.key.toLowerCase() !== "f" ||
                !event.currentTarget.contains(event.target as Node) ||
                event.nativeEvent.isComposing ||
                composing ||
                !ready
            )
                return;
            event.preventDefault();
            event.stopPropagation();
            show();
        },
        compositionStart: () => setComposing(true),
        compositionEnd: () => setComposing(false),
        panel: state && (
            <FindBar
                key={JSON.stringify([userId, documentId, locating?.nonce])}
                options={options}
                state={state}
                update={update}
                input={input}
                composing={composing}
                close={close}
                returnAction={returnAction}
            />
        ),
    };
}

const scopes = { current: "当前匹配", selection: "选区", all: "全文" };
const expired = "内容或范围已变化，请重新预览";

function FindBar({
    options,
    state,
    update,
    input,
    composing,
    close,
    returnAction,
}: {
    options: FindOptions;
    state: FindState;
    update: (value: FindState) => void;
    input: RefObject<HTMLInputElement | null>;
    composing: boolean;
    close: () => void;
    returnAction: ReactNode;
}) {
    const {
        snapshot,
        locating,
        mode,
        editor,
        textarea,
        area,
        readOnly,
        editorReady,
        inactive,
    } = options;
    const source = mode === "source";
    const target = () => (source ? textarea.current : editor.current);
    const [documentNode, setNode] = useState(() =>
        source ? null : editor.current?.view.state.doc,
    );
    const [replacing, setReplacing] = useState(false);
    const [replacement, setReplacement] = useState("");
    const [preview, setPreview] = useState<ReplacePreview | null>(null);
    const pending = useRef<ReplacePreview | null>(null);
    const [review, setReview] = useState<DocumentReview | null>(null);
    const [checking, setChecking] = useState(false);
    const accepting = useRef(false);
    const applying = useRef(false);
    useLayoutEffect(
        () => () => {
            pending.current = null;
        },
        [],
    );
    const [error, setError] = useState("");
    const stack = useOptionalEscapeLayerStack();
    const { query } = state;
    const origin = state.local ? null : locating;
    const titleOnly =
        origin &&
        (origin.titleOnly ||
            snapshot.document?.isLocked ||
            snapshot.conflict?.isLocked);
    const disabled =
        inactive ||
        composing ||
        snapshot.loading ||
        !!snapshot.draft ||
        !!snapshot.conflict ||
        readOnly;
    useLayoutEffect(() => {
        if (!locating) input.current?.focus({ preventScroll: true });
    }, [input, locating]);
    useLayoutEffect(() => {
        setNode(source ? null : editor.current?.view.state.doc);
    }, [editor, source, editorReady, snapshot.body, snapshot.editorEpoch]);
    const content = useMemo(
        () => (source ? snapshot.body.replace(/\r\n?/g, "\n") : documentNode),
        [source, snapshot.body, documentNode],
    );
    const hits = useMemo(
        () =>
            content && query && !titleOnly && !composing
                ? findDocumentText(content, origin?.bodyTerms ?? [query])
                : [],
        [content, query, origin, titleOnly, composing],
    );
    const index = Math.max(0, Math.min(state.index, hits.length - 1));
    const current = hits[index];
    const protectedCount = useMemo(
        () => hits.reduce((n, h) => n + Number(h.protected), 0),
        [hits],
    );
    useLayoutEffect(() => {
        const surface = source ? textarea.current : editor.current?.view;
        if (
            !current ||
            !surface ||
            !area.current ||
            inactive ||
            (!source && documentNode !== editor.current?.view.state.doc)
        )
            return;
        return highlightDocumentHit(surface, area.current, current);
    }, [
        current,
        mode,
        source,
        editor,
        textarea,
        area,
        editorReady,
        documentNode,
        inactive,
    ]);
    const cancel = (message = "") => {
        pending.current = null;
        accepting.current = false;
        setChecking(false);
        setReview(null);
        setPreview(null);
        setError(message);
    };
    const escape = () => {
        if (composing) return;
        if (preview) cancel();
        else close();
    };
    useEscapeLayer(!!stack && !inactive, escape, "window-overlay");
    useLayoutEffect(() => {
        if (readOnly) {
            setReplacing(false);
            setReplacement("");
            cancel();
        }
    }, [readOnly]);
    useLayoutEffect(() => {
        if (!preview) return;
        const validate = () => {
            if (
                !applying.current &&
                pending.current === preview &&
                (disabled ||
                    !preview.valid(target()) ||
                    (review && !review.valid()))
            ) {
                cancel(expired);
            }
        };
        validate();
        document.addEventListener("selectionchange", validate);
        return () => document.removeEventListener("selectionchange", validate);
    });
    const change = (next: FindState) => {
        cancel();
        update(next);
    };
    const step = (by: number) => {
        if (hits.length && !composing)
            change({
                ...state,
                index: (index + by + hits.length) % hits.length,
            });
    };
    const prepare = async (scope: ReplaceScope) => {
        if (pending.current) return;
        const surface = target();
        if (
            !surface ||
            disabled ||
            ("view" in surface &&
                (surface.view.composing ||
                    surface.view.state.doc !== documentNode))
        )
            return;
        cancel();
        const plan = previewReplacement({
            ...options,
            scope,
            replacement,
            index,
            hits,
            target: surface,
        });
        if (typeof plan === "string") return setError(plan);
        pending.current = plan;
        setPreview(plan);
        try {
            const prepared = await prepareDocumentReview(options.session);
            if (pending.current !== plan) return;
            if (!prepared.valid() || !plan.valid(target()))
                return cancel(expired);
            setReview(prepared);
        } catch (cause) {
            if (pending.current === plan)
                cancel(cause instanceof Error ? cause.message : expired);
        }
    };
    const confirm = async () => {
        if (
            !preview ||
            !review ||
            pending.current !== preview ||
            accepting.current ||
            disabled
        )
            return;
        if (!preview.valid(target()) || !review.valid()) return cancel(expired);
        accepting.current = true;
        setChecking(true);
        try {
            const applied = await review.accept(() => {
                if (pending.current !== preview || !preview.valid(target()))
                    return false;
                // Synchronous input may rerender before accept returns. It isn't an expiry.
                applying.current = true;
                try {
                    return preview.apply();
                } finally {
                    applying.current = false;
                }
            });
            if (pending.current === preview) cancel(applied ? "" : expired);
        } catch (cause) {
            if (pending.current === preview)
                cancel(cause instanceof Error ? cause.message : expired);
        }
    };
    const changed =
        origin &&
        (snapshot.document?.version !== origin.version ||
            snapshot.saveStatus !== "saved" ||
            !!snapshot.draft);
    const titleChanged =
        titleOnly &&
        !origin?.query
            .split(/\s+/)
            .every((term) =>
                snapshot.title.toLowerCase().includes(term.toLowerCase()),
            );
    const canReplace =
        !!current && !preview && !disabled && hits.length > protectedCount;
    return (
        <section
            className="document-find"
            aria-label="查找与替换"
            onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || composing) {
                    e.stopPropagation();
                    return;
                }
                if (e.key === "Escape" && !stack) escape();
                if (e.key !== "Escape") e.stopPropagation();
            }}
        >
            <div className="document-find-row">
                <Input
                    ref={input}
                    aria-label="文内查找"
                    placeholder={source ? "查找 Markdown 源码" : "查找正文"}
                    autoComplete="off"
                    spellCheck={false}
                    value={query}
                    onValueChange={(query) =>
                        change({ query, index: 0, local: true })
                    }
                    onKeyDown={(e) => {
                        if (
                            e.key === "Enter" &&
                            !e.nativeEvent.isComposing &&
                            !composing
                        ) {
                            e.preventDefault();
                            step(e.shiftKey ? -1 : 1);
                        }
                    }}
                />
                <output className="tabular-nums" aria-label="匹配计数">
                    {hits.length ? `${index + 1} / ${hits.length}` : "0 / 0"}
                </output>
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label="上一处"
                    disabled={!current}
                    onClick={() => step(-1)}
                >
                    <ChevronUp className="icon-sm" />
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label="下一处"
                    disabled={!current}
                    onClick={() => step(1)}
                >
                    <ChevronDown className="icon-sm" />
                </Button>
                {!readOnly && (
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={replacing}
                        onClick={() => {
                            cancel();
                            setReplacing(!replacing);
                        }}
                    >
                        替换
                    </Button>
                )}
                {returnAction}
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label="退出查找"
                    onClick={close}
                >
                    <X className="icon-sm" />
                </Button>
            </div>
            {(origin || source || (query && !current && !composing)) && (
                <div className="document-find-row">
                    {changed && <span>版本或草稿已变化，已按当前内容核对</span>}
                    {titleOnly ? (
                        <span>
                            {titleChanged
                                ? "当前标题未找到原匹配"
                                : "仅标题匹配"}
                        </span>
                    ) : !current && !composing && query ? (
                        <span>当前内容未找到匹配</span>
                    ) : origin && (origin.bodyTerms?.length ?? 0) > 1 ? (
                        <span>按关键词分别定位</span>
                    ) : null}
                    {origin && (
                        <Button
                            variant="link"
                            size="sm"
                            onClick={() =>
                                change({ query, index: 0, local: true })
                            }
                        >
                            重查原句
                        </Button>
                    )}
                    {source ? (
                        <span>源码查找包含标记和地址</span>
                    ) : (
                        !current &&
                        !titleOnly &&
                        query && (
                            <Button
                                variant="link"
                                size="sm"
                                onClick={() => options.onMode("source")}
                            >
                                切到源码查找
                            </Button>
                        )
                    )}
                </div>
            )}
            {replacing && !readOnly && (
                <>
                    <div className="document-find-row">
                        <Input
                            aria-label="替换为"
                            autoComplete="off"
                            placeholder="替换为（留空删除）"
                            value={replacement}
                            onValueChange={(text) => {
                                cancel();
                                setReplacement(text);
                            }}
                        />
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={!canReplace || current?.protected}
                            onClick={() => prepare("current")}
                        >
                            替换当前
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={!canReplace}
                            onClick={() => prepare("selection")}
                        >
                            替换选区
                        </Button>
                        <Button
                            size="sm"
                            disabled={!canReplace}
                            onClick={() => prepare("all")}
                        >
                            全部替换
                        </Button>
                    </div>
                    {snapshot.draft && <p>请先恢复或放弃本机草稿</p>}
                    {protectedCount > 0 && (
                        <p>
                            跳过代码、地址、附件名、图片说明和跨链接匹配，共{" "}
                            {protectedCount} 处
                        </p>
                    )}
                    {error && <p role="alert">{error}</p>}
                    {preview && (
                        <>
                            <div className="document-find-row">
                                <strong>
                                    {scopes[preview.scope]} · {preview.count} 处
                                </strong>
                                {source && (
                                    <span>
                                        将直接修改源码，可能影响链接、附件和格式
                                    </span>
                                )}
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => cancel()}
                                >
                                    取消
                                </Button>
                                {!review || checking ? (
                                    <span role="status">正在核对文档…</span>
                                ) : (
                                    <Button
                                        size="sm"
                                        variant="default"
                                        disabled={disabled}
                                        onClick={confirm}
                                    >
                                        {source ? "确认修改源码" : "确认替换"}
                                    </Button>
                                )}
                            </div>
                            <div className="document-find-diff" role="region" aria-label="替换差异" tabIndex={0}>
                                <DocumentDifference
                                    from={snapshot.body}
                                    to={preview.body}
                                />
                            </div>
                        </>
                    )}
                </>
            )}
        </section>
    );
}
