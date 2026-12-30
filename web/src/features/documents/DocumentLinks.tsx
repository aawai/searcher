import {
    useEffect,
    useImperativeHandle,
    useMemo,
    useRef,
    useState,
    type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
    documentBindings,
    documentLinkMarkdown,
    isLinkText,
    parseDocumentHref,
} from "@shared/document-links.ts";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import type {
    DocumentBacklinksDto,
    DocumentDto,
    DocumentPageDto,
    DocumentSummaryDto,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Input } from "../../components/ui/input.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { getActiveLinkInfo } from "../markdown-editor/commands.ts";
import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import {
    canCutWithoutSource,
    copySelection,
    handleLinkPaste,
    insertLinkContent,
    type LinkRange,
} from "./document-link-clipboard.ts";
import type { DocumentSession } from "./document-session-types.ts";
import type { DocumentEventSubscriptions } from "./document-event-subscriptions.ts";
import {
    requestSection,
    resolveSection,
    sectionAnchors,
} from "./document-section.ts";
import { captureDocumentWrite } from "./document-readonly.ts";

interface Props {
    userId: string;
    id: string;
    session: DocumentSession;
    events?: DocumentEventSubscriptions;
    onOpen?: (id: string) => void | Promise<boolean>;
    readOnly: boolean;
    editor: RefObject<MarkdownEditorHandle | null>;
    source: RefObject<HTMLTextAreaElement | null>;
    host: RefObject<HTMLDivElement | null>;
    launcher: RefObject<(() => void) | null>;
}
interface Intent {
    range: LinkRange;
    title: string;
    alias: string;
    target?: { id: string; section: string | null };
}

function selection(props: Props): LinkRange | undefined {
    const source = props.source.current;
    const editor = source ? null : props.editor.current;
    const { revision, editorEpoch } = props.session.getSnapshot();
    const selected = editor?.view.state.selection;
    const from = source?.selectionStart ?? selected?.from;
    const to = source?.selectionEnd ?? selected?.to;
    if (from === undefined || to === undefined) return;
    return { source, editor, from, to, revision, epoch: editorEpoch };
}

function linkAt(range: LinkRange, typed: boolean): Intent | undefined {
    const { editor, source, from } = range;
    const state = editor?.view.state;
    const cursor = state?.selection.$from;
    if (
        cursor?.parent.type.spec.code ||
        cursor
            ?.marks()
            .some(
                (mark) =>
                    mark.type.spec.code ||
                    mark.type.name === "code" ||
                    (typed && mark.type.name === "link"),
            )
    )
        return;
    const text =
        source?.value ??
        cursor?.parent.textBetween(
            0,
            cursor.parent.content.size,
            "\n",
            "\uFFFC",
        ) ??
        "";
    const offset = cursor?.parentOffset ?? from;
    if (typed) {
        if (text.slice(Math.max(0, offset - 2), offset) !== "[[") return;
        if (source && !isLinkText(text, offset - 2)) return;
        return { range: { ...range, from: from - 2 }, title: "", alias: "" };
    }
    const active = state && getActiveLinkInfo(state);
    const target = active
        ? parseDocumentHref(active.href)
        : source &&
          documentBindings(text).find(
              (b) => b.start <= offset && offset <= b.end,
          );
    if (target) return { range, title: "", alias: "", target };
    for (const match of text.matchAll(
        /\[\[([^[\]\n|]+)(?:\|([^[\]\n]*))?\]\]/g,
    )) {
        if (match.index > offset || match.index + match[0].length < offset)
            continue;
        if (source && !isLinkText(text, match.index)) return;
        const start = from - offset + match.index;
        return {
            range: { ...range, from: start, to: start + match[0].length },
            title: match[1].trim(),
            alias: (match[2] || match[1]).trim(),
        };
    }
}

export function DocumentLinks(props: Props) {
    const [intent, setIntent] = useState<Intent>();
    const [message, setMessage] = useState("");
    const current = useCommittedRef(props);
    useImperativeHandle(props.launcher, () => () => {
        const range = selection(props);
        if (range)
            setIntent(linkAt(range, false) ?? { range, title: "", alias: "" });
    });
    const { host, session, events } = props;
    useEffect(() => {
        const root = host.current;
        if (!root) return;
        let generation = 0;
        const invalidate = () => {
            generation++;
            setIntent(undefined);
            setMessage("");
        };
        const unsubscribe = events?.subscribeLock(invalidate);
        function active(event: Event) {
            const node = event.target;
            if (
                !(node instanceof Element) ||
                !node.closest(".ProseMirror, .document-source-textarea")
            )
                return;
            return selection(current.current);
        }
        function click(event: MouseEvent) {
            const range = active(event);
            if (!range) return;
            const anchor = (event.target as Element).closest("a");
            const href = anchor?.getAttribute("href");
            const target = href ? parseDocumentHref(href) : null;
            if (href && !target && !href.startsWith("/documents/")) return;
            if (target || href?.startsWith("/documents/")) {
                event.preventDefault();
                event.stopPropagation();
                if (!target) setMessage("链接格式无效，请重新选择文档");
                else setIntent({ range, title: "", alias: "", target });
            } else if (!range.source && range.from === range.to) {
                const hit = linkAt(range, false);
                if (hit && !hit.target) setIntent(hit);
            }
        }
        function keyboard(event: KeyboardEvent) {
            if (
                event.isComposing ||
                event.key !== "Enter" ||
                (!event.metaKey && !event.ctrlKey)
            )
                return;
            const range = active(event);
            if (!range) return;
            const hit = linkAt(range, false);
            if (!hit) return;
            event.preventDefault();
            event.stopPropagation();
            setIntent(hit);
        }
        function input(event: Event) {
            if (
                !(event instanceof InputEvent) ||
                !event.data?.endsWith("[") ||
                event.isComposing ||
                current.current.readOnly
            )
                return;
            const token = generation;
            requestAnimationFrame(() => {
                if (generation !== token) return;
                const range = active(event);
                const hit = range && linkAt(range, true);
                if (hit) setIntent(hit);
            });
        }
        function copy(event: ClipboardEvent) {
            const range = active(event);
            if (!range) return;
            const cut = event.type === "cut";
            const doc = session.getSnapshot().document;
            if (cut) {
                const { readOnly, userId, id } = current.current;
                const writable = !readOnly && !doc?.locked && captureDocumentWrite(userId, id)();
                if (writable && (!doc || doc.isLocked) && canCutWithoutSource(range))
                    return;
                event.preventDefault();
                event.stopPropagation();
                if (!writable) return;
            }
            if (!event.clipboardData) return;
            if (copySelection(event.clipboardData, range, doc)) {
                event.preventDefault();
                event.stopPropagation();
                if (cut) {
                    try {
                        insertLinkContent(session, range, "");
                    } catch (error) {
                        setMessage(
                            error instanceof Error ? error.message : "剪切失败",
                        );
                    }
                }
            } else if (cut && range.from !== range.to) {
                setMessage("无法核对来源，未剪切内容");
            }
        }
        function paste(event: ClipboardEvent) {
            const range = active(event);
            if (!range || current.current.readOnly) return;
            const token = generation;
            void handleLinkPaste(
                event,
                current.current.userId,
                session,
                range,
                () => token === generation,
                setMessage,
            );
        }
        root.addEventListener("click", click, true);
        root.addEventListener("keydown", keyboard, true);
        root.addEventListener("input", input, true);
        root.addEventListener("copy", copy, true);
        root.addEventListener("cut", copy, true);
        root.addEventListener("paste", paste, true);
        return () => {
            generation++;
            unsubscribe?.();
            root.removeEventListener("click", click, true);
            root.removeEventListener("keydown", keyboard, true);
            root.removeEventListener("input", input, true);
            root.removeEventListener("copy", copy, true);
            root.removeEventListener("cut", copy, true);
            root.removeEventListener("paste", paste, true);
        };
    }, [host, session, events, current]);
    return (
        <>
            {message && (
                <StatusBanner tone="warning">
                    {message}
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setMessage("")}
                    >
                        关闭
                    </Button>
                </StatusBanner>
            )}
            {intent && (
                <LinkDialog
                    {...props}
                    notify={setMessage}
                    intent={intent}
                    close={() => setIntent(undefined)}
                />
            )}
        </>
    );
}

// Preserve legacy non-UUID bindings, but never call collection endpoints as documents.
const reserved = new Set([
    "events",
    "tags",
    "search",
    "trash",
    "home-order",
    "last-opened",
    "inbox",
]);

async function loadTarget(id: string, signal?: AbortSignal) {
    if (!/^[\w-]+$/.test(id) || reserved.has(id.toLowerCase())) {
        throw new Error("链接格式无效，请重新选择文档");
    }
    const doc = await api<DocumentDto>(
        `/api/documents/${encodeURIComponent(id)}`,
        { signal },
    );
    if (
        doc?.id !== id ||
        typeof doc.body !== "string" ||
        typeof doc.displayTitle !== "string" ||
        !Number.isSafeInteger(doc.version)
    ) {
        throw new Error("链接目标不匹配，请重新选择文档");
    }
    return doc;
}

function LinkDialog({
    intent,
    session,
    onOpen,
    readOnly,
    id,
    userId,
    events,
    close,
    notify,
}: Props & {
    intent: Intent;
    close: () => void;
    notify: (message: string) => void;
}) {
    const [query, setQuery] = useState(intent.title);
    const [alias, setAlias] = useState(intent.alias);
    const [items, setItems] = useState<DocumentSummaryDto[]>([]);
    const [graph, setGraph] = useState<DocumentBacklinksDto>();
    const [preview, setPreview] = useState<DocumentDto>();
    const [section, setSection] = useState(intent.target?.section ?? "");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [choice, setChoice] = useState(intent.target?.id);
    const [binding, setBinding] = useState(!intent.target);
    const [canWrite] = useState(() => captureDocumentWrite(userId, id));
    const loadSignal = useRef<AbortSignal | null>(null);
    const sections = useMemo(
        () => (preview ? sectionAnchors(preview.body) : []),
        [preview],
    );
    const ambiguous =
        !!section &&
        sections.filter((item) => item.key === section).length !== 1;
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        loadSignal.current = signal;
        const unsubscribe = events?.subscribeAll((event) => {
            if (!choice && event.documentId === id) return;
            if (choice && event.documentId !== choice) return;
            controller.abort();
            setPreview(undefined);
            setGraph(undefined);
            setItems([]);
            setBusy(false);
            setError("文档状态已变化，请关闭后重新查看");
        });
        async function load() {
            setBusy(true);
            setError("");
            setPreview(undefined);
            if (choice) {
                const doc = await loadTarget(choice, signal);
                if (signal.aborted) return;
                if (doc.locked || doc.isLocked)
                    throw new Error("目标为私密文档，请在目录中解锁后查看");
                setPreview(doc);
            } else {
                if (id) {
                    const data = await api<DocumentBacklinksDto>(
                        `/api/documents/${encodeURIComponent(id)}/backlinks`,
                        { signal },
                    );
                    if (signal.aborted) return;
                    setGraph(data);
                }
                if (!readOnly || intent.title) {
                    const all: DocumentSummaryDto[] = [];
                    let cursor: string | null = null;
                    do {
                        const params = new URLSearchParams({ limit: "100" });
                        if (cursor) params.set("cursor", cursor);
                        const page: DocumentPageDto = await api(
                            `/api/documents?${params}`,
                            { signal },
                        );
                        if (signal.aborted) return;
                        all.push(
                            ...page.items.filter(
                                (item) => item.id !== id && !item.isLocked,
                            ),
                        );
                        cursor = page.nextCursor;
                    } while (cursor);
                    setItems(all);
                }
            }
        }
        void load()
            .catch((e: unknown) => {
                if (!signal.aborted)
                    setError(
                        e instanceof ApiError && [404, 423].includes(e.code)
                            ? "文档已删除、锁定或无权访问"
                            : e instanceof Error
                              ? e.message
                              : "无法读取文档，请重试",
                    );
            })
            .finally(() => {
                if (!signal.aborted) setBusy(false);
            });
        return () => {
            controller.abort();
            unsubscribe?.();
        };
    }, [choice, events, id, intent.title, readOnly]);
    async function applyLink(insert: boolean) {
        const signal = loadSignal.current;
        if (!signal || signal.aborted || !preview || preview.id !== choice || busy || ambiguous) return;
        setBusy(true);
        try {
            const fresh = await loadTarget(choice, signal);
            if (signal.aborted) return;
            if (
                fresh.isLocked ||
                fresh.locked ||
                fresh.version !== preview.version ||
                (section && resolveSection(fresh.body, section) === null)
            ) {
                throw new Error("目标或章节已变化，请重新选择");
            }
            if (insert) {
                if (readOnly || !canWrite())
                    throw new Error("文档已切换为只读");
                const text = documentLinkMarkdown(
                    fresh.id,
                    alias.trim() || fresh.displayTitle,
                    section,
                );
                if (intent.range.source) {
                    // Release the modal focus trap before targeting the native undo stack.
                    if (!insertLinkContent(session, intent.range, text, true))
                        throw new Error("插入后超出文档上限，请精简后重试");
                    flushSync(close);
                    try {
                        if (canWrite())
                            insertLinkContent(session, intent.range, text);
                    } catch (error) {
                        notify(
                            error instanceof Error
                                ? error.message
                                : "插入失败，请重试",
                        );
                    }
                    return;
                }
                if (!insertLinkContent(session, intent.range, text))
                    throw new Error("插入后超出文档上限，请精简后重试");
            } else {
                if (!onOpen || (await onOpen(fresh.id)) === false)
                    throw new Error("无法离开当前文档，请检查保存状态");
                if (section) requestSection(userId, fresh.id, section);
            }
            close();
        } catch (e) {
            if (!signal.aborted) {
                setPreview(undefined);
                setError(e instanceof Error ? e.message : "操作失败，请重试");
            }
        } finally {
            if (!signal.aborted) setBusy(false);
        }
    }
    const search = query.trim().toLowerCase();
    const matches = search
        ? items.filter(
              (item) =>
                  item.displayTitle.toLowerCase().includes(search) ||
                  item.notebookName?.toLowerCase().includes(search),
          )
        : items;
    const choose = (target: string, bind: boolean) => {
        setGraph(undefined);
        setItems([]);
        setChoice(target);
        setBinding(bind);
        setSection("");
    };
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) close();
            }}
        >
            <DialogContent className="flex max-h-[80dvh] flex-col gap-3 overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>
                        {choice ? "文档预览" : "文档链接"}
                    </DialogTitle>
                </DialogHeader>
                {error && <StatusBanner tone="error">{error}</StatusBanner>}
                {busy && <p role="status">正在读取文档…</p>}
                {!choice && (
                    <>
                        {intent.title && (
                            <p>这处标题尚未绑定，请核对文件夹和内容。</p>
                        )}
                        {(!readOnly || intent.title) && (
                            <Input
                                data-document-link-search
                                aria-label="按标题或文件夹查找"
                                placeholder="按标题或文件夹查找"
                                value={query}
                                onChange={(event) =>
                                    setQuery(event.target.value)
                                }
                            />
                        )}
                        {!search &&
                            graph &&
                            (["backlinks", "outlinks"] as const).map((key) => (
                                <section key={key}>
                                    <h3>
                                        {key === "backlinks"
                                            ? "引用本文"
                                            : "本文引用"}
                                    </h3>
                                    {!graph[key].length && (
                                        <p className="text-[var(--muted)]">
                                            暂无已绑定的链接
                                        </p>
                                    )}
                                    {graph[key].map((item) => (
                                        <Button
                                            key={item.id}
                                            data-relation={key}
                                            data-document-link={item.id}
                                            variant="ghost"
                                            className="h-auto w-full flex-col items-start whitespace-normal text-left"
                                            onClick={() =>
                                                choose(item.id, false)
                                            }
                                        >
                                            <span className="wrap-anywhere">
                                                {item.displayTitle}
                                            </span>
                                            <span className="wrap-anywhere text-[var(--muted)]">
                                                {item.snippet}
                                            </span>
                                        </Button>
                                    ))}
                                </section>
                            ))}
                        {(!readOnly || intent.title) && (
                            <section>
                                <h3>
                                    {readOnly ? "候选文档" : "选择要引用的文档"}
                                </h3>
                                {!busy && !matches.length && (
                                    <p>没有匹配的可用文档</p>
                                )}
                                {matches.map((item) => (
                                    <Button
                                        key={item.id}
                                        data-link-candidate={item.id}
                                        variant="ghost"
                                        className="h-auto w-full justify-start whitespace-normal text-left"
                                        onClick={() =>
                                            choose(item.id, !readOnly)
                                        }
                                    >
                                        <span className="wrap-anywhere">
                                            {item.displayTitle} ·{" "}
                                            {item.notebookName || "未分类"} ·{" "}
                                            {item.id.slice(0, 8)}
                                        </span>
                                    </Button>
                                ))}
                            </section>
                        )}
                    </>
                )}
                {preview && (
                    <>
                        <h3 className="wrap-anywhere">
                            {preview.displayTitle} ·{" "}
                            {preview.notebookName || "未分类"}
                        </h3>
                        {ambiguous ? (
                            <StatusBanner tone="warning">
                                章节已变化或有重复，无法准确定位。
                            </StatusBanner>
                        ) : (
                            <p className="wrap-anywhere whitespace-pre-wrap">
                                {preview.body
                                    .slice(
                                        section
                                            ? sections.find(
                                                  (item) =>
                                                      item.key === section,
                                              )?.offset
                                            : 0,
                                    )
                                    .slice(0, 260)}
                            </p>
                        )}
                        {binding && !readOnly && (
                            <>
                                <Input
                                    data-link-alias
                                    placeholder={preview.displayTitle}
                                    aria-label="链接别名"
                                    value={alias}
                                    onChange={(e) => setAlias(e.target.value)}
                                />
                                {sections.length > 0 && (
                                    <Select
                                        value={section || "document"}
                                        onValueChange={(value) =>
                                            setSection(
                                                value === "document"
                                                    ? ""
                                                    : (value ?? ""),
                                            )
                                        }
                                    >
                                        <SelectTrigger aria-label="引用位置">
                                            <SelectValue>
                                                {sections.find(
                                                    (item) =>
                                                        item.key === section,
                                                )?.text ?? "整篇文档"}
                                            </SelectValue>
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="document">
                                                整篇文档
                                            </SelectItem>
                                            {sections.map((item) => (
                                                <SelectItem
                                                    value={item.key}
                                                    key={item.index}
                                                >
                                                    {item.index + 1}.{" "}
                                                    {item.text}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                )}
                                <Button
                                    data-link-action="insert"
                                    variant="default"
                                    disabled={busy || ambiguous}
                                    onClick={() => void applyLink(true)}
                                >
                                    插入链接
                                </Button>
                            </>
                        )}
                        {onOpen && (
                            <Button
                                data-link-action="open"
                                variant={binding ? "outline" : "default"}
                                disabled={busy || ambiguous}
                                onClick={() => void applyLink(false)}
                            >
                                打开文档
                            </Button>
                        )}
                    </>
                )}
                {choice && !intent.target && (
                    <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setChoice(undefined)}
                    >
                        返回列表
                    </Button>
                )}
                <DialogClose render={<Button variant="ghost" />}>
                    关闭
                </DialogClose>
            </DialogContent>
        </Dialog>
    );
}
