import {
    type RefObject,
    useCallback,
    useContext,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { TextSelection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { DocumentVisit } from "./document-navigation.tsx";
import { scrollSourceHeading } from "./document-hit-highlight.ts";
import { foldSections } from "./document-folding.ts";
import {
    confirmReadingPoint,
    headingAt,
    readingHeadings,
    type ReadingPoint,
    readPoint,
    storePoint,
} from "./document-reading.ts";
import {
    listenForSection,
    readingFingerprint,
    sectionAnchors,
} from "./document-section.ts";

interface Options {
    userId: string;
    documentId: string;
    version: number;
    body: string;
    epoch: number;
    privateNote: boolean;
    inaccessible: boolean;
    ready: boolean;
    editorReady: number;
    source: boolean;
    temporary: boolean;
    editor: RefObject<{ view: EditorView } | null>;
    textarea: RefObject<HTMLTextAreaElement | null>;
    area: RefObject<HTMLElement | null>;
}

function scrollToPosition(
    view: EditorView,
    area: HTMLElement,
    pos: number,
    offset: number,
) {
    const top = view.coordsAtPos(pos).top - area.getBoundingClientRect().top;
    area.scrollTo({ top: area.scrollTop + top - offset, behavior: "instant" });
}

function selectHeading(view: EditorView, area: HTMLElement, index: number) {
    const heading = readingHeadings(view.state.doc)[index];
    if (!heading) return;
    view.dispatch(
        view.state.tr
            .setSelection(TextSelection.create(view.state.doc, heading.pos + 1))
            .setMeta("addToHistory", false),
    );
    view.focus();
    scrollToPosition(view, area, heading.pos + 1, 16);
}

function viewportPosition(view: EditorView, area: HTMLElement) {
    const rect = area.getBoundingClientRect();
    const content = view.dom.getBoundingClientRect();
    // ProseMirror may scroll a little above the heading when extending
    // a selection. Keep that visible heading, not the previous section's tail.
    const { $head } = view.state.selection;
    if ($head.parent.type.name === "heading") {
        const headingTop = view.coordsAtPos($head.start()).top - rect.top;
        if (headingTop >= 0 && headingTop < area.clientHeight / 4)
            return $head.start();
    }
    const top = rect.top + Math.min(42, area.clientHeight / 4);
    const left = Math.max(rect.left, content.left) + 8;
    const pos = view.posAtCoords({ top, left })?.pos;
    if (pos !== undefined) return pos;
    // Page gutters and page breaks need not map to an editable position.
    const headings = readingHeadings(view.state.doc);
    let lo = 0;
    let hi = headings.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (view.coordsAtPos(headings[mid].pos + 1).top <= top) lo = mid + 1;
        else hi = mid;
    }
    return lo ? headings[lo - 1].pos + 1 : 0;
}

function readingSaveQueue(save: () => void) {
    let timer: number | undefined;
    function cancel() {
        window.clearTimeout(timer);
        timer = undefined;
    }
    function flush() {
        cancel();
        save();
    }
    return {
        schedule() {
            cancel();
            timer = window.setTimeout(flush, 250);
        },
        flush,
        cancel,
    };
}

export function useDocumentReading(options: Options) {
    const {
        userId,
        documentId,
        editorReady,
        epoch,
        privateNote,
        source,
        ready,
        temporary,
        editor,
        textarea,
        area,
    } = options;
    const visit = useContext(DocumentVisit);
    const [active, setActive] = useState(-1);
    const [notice, setNotice] = useState("");
    const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(
        () => new Set(),
    );
    const current = useRef(options);
    const forgotten = useRef(false);
    const capture = useRef<((force?: boolean) => void) | null>(null);
    const pageRestore = useRef<(() => void) | null>(null);
    const key = `searcher:reading:1:${encodeURIComponent(userId)}:${encodeURIComponent(documentId)}`;
    const storageKey = source ? `${key}:source` : key;
    useLayoutEffect(() => {
        current.current = options;
    });
    const forget = useCallback(() => {
        forgotten.current = true;
        storePoint(key);
        storePoint(`${key}:source`);
        if (visit) delete visit.point;
    }, [key, visit]);
    useLayoutEffect(() => {
        if (documentId && (privateNote || options.inaccessible)) forget();
        else forgotten.current = false;
    }, [documentId, privateNote, options.inaccessible, forget]);
    useLayoutEffect(() => {
        setCollapsed((prior) => (prior.size ? new Set() : prior));
    }, [epoch, source, documentId]);
    // Capture before the folding plugin is removed: unfolding changes the
    // viewport's chapter even though the user hasn't scrolled.
    useLayoutEffect(
        () => () => capture.current?.(),
        [
            userId,
            documentId,
            epoch,
            ready,
            editorReady,
            source,
            temporary,
            privateNote,
            storageKey,
            visit,
            editor,
            textarea,
            area,
        ],
    );
    useLayoutEffect(() => {
        const view = editor.current?.view;
        if (!view || !ready || source || temporary || !collapsed.size) return;
        return foldSections(view, collapsed, () => setCollapsed(new Set()));
    }, [ready, editorReady, collapsed, source, temporary, editor, epoch]);

    useLayoutEffect(() => {
        const scroller = area.current;
        const view = source ? null : editor.current?.view;
        const ta = source ? textarea.current : null;
        if (!ready || !scroller || (!view && !ta)) return;
        const field = ta ?? view!.dom;
        const target = ta ?? scroller;
        let focused = false;
        let fingerprint = "";
        let previousBody: string | undefined;
        let frame = 0;
        const save = readingSaveQueue(snapshot);
        let touched = false;
        const canFocus = () =>
            document.activeElement === document.body ||
            field.contains(document.activeElement) ||
            !!document.activeElement?.closest("[data-document-travel]");
        let pendingLink = 0;
        const writable = !!documentId && !temporary && !privateNote;
        const signature = () => {
            if (previousBody !== current.current.body) {
                previousBody = current.current.body;
                fingerprint = readingFingerprint(previousBody);
            }
            return fingerprint;
        };
        function snapshot() {
            if (
                !writable ||
                forgotten.current ||
                !scroller?.clientHeight ||
                !field.isConnected ||
                view?.isDestroyed ||
                current.current.epoch !== epoch ||
                current.current.privateNote
            )
                return;
            const position = view
                ? viewportPosition(view, scroller)
                : ta!.selectionStart;
            const headings = view && readingHeadings(view.state.doc);
            const section =
                headings?.[headingAt(headings, position)]?.key ?? "";
            const point: ReadingPoint = {
                source,
                version: current.current.version,
                fingerprint: signature(),
                section,
                position,
                offset: view
                    ? view.coordsAtPos(position).top -
                      scroller.getBoundingClientRect().top
                    : ta!.scrollTop,
                anchor: view ? view.state.selection.anchor : ta!.selectionStart,
                head: view ? view.state.selection.head : ta!.selectionEnd,
                focused,
            };
            if (visit?.id === documentId) visit.point = point;
            storePoint(storageKey, point);
        }
        function highlight() {
            frame = 0;
            if (view && !view.isDestroyed && scroller?.clientHeight) {
                setActive(
                    headingAt(
                        readingHeadings(view.state.doc),
                        viewportPosition(view, scroller),
                    ),
                );
            }
        }
        function changed() {
            if (!frame) frame = requestAnimationFrame(highlight);
            if (!writable) return;
            touched = true;
            save.schedule();
        }
        function focus() {
            focused = true;
            changed();
        }
        function selection() {
            if (field.contains(document.activeElement)) changed();
        }
        function cancelPageRestore() {
            pageRestore.current = null;
        }
        function stale() {
            ta?.setSelectionRange(0, 0);
            target.scrollTo({ top: 0, behavior: "instant" });
            setNotice("原阅读位置已变化，已回到篇首。可从大纲重新定位。");
        }
        function restore(point: ReadingPoint) {
            if (ta) {
                if (
                    point.version !== current.current.version ||
                    point.fingerprint !== signature() ||
                    point.head > ta.value.length ||
                    point.anchor > ta.value.length
                )
                    return stale();
                if (point.focused && visit?.point === point && canFocus())
                    ta.focus({ preventScroll: true });
                ta.setSelectionRange(point.anchor, point.head);
                ta.scrollTop = point.offset;
                return;
            }
            if (!view || !scroller) return;
            const { doc } = view.state;
            const result = confirmReadingPoint(
                point,
                current.current.version,
                signature(),
                readingHeadings(doc),
                doc.content.size,
            );
            if (!result) return stale();
            const { anchor, head } = point;
            if (
                result.exact &&
                anchor <= doc.content.size &&
                head <= doc.content.size &&
                doc.resolve(anchor).parent.inlineContent &&
                doc.resolve(head).parent.inlineContent
            ) {
                view.dispatch(
                    view.state.tr
                        .setSelection(TextSelection.create(doc, anchor, head))
                        .setMeta("addToHistory", false),
                );
                if (point.focused && visit?.point === point && canFocus())
                    view.focus();
            } else if (!result.exact) {
                view.dispatch(
                    view.state.tr
                        .setSelection(
                            TextSelection.create(doc, result.position),
                        )
                        .setMeta("addToHistory", false),
                );
                setNotice("正文已更新，已回到核对过的章节。旧选区已取消。");
            }
            const align = () => {
                if (!view.isDestroyed && view.state.doc === doc) {
                    scrollToPosition(
                        view,
                        scroller,
                        result.position,
                        result.exact ? point.offset : 16,
                    );
                }
            };
            align();
            pageRestore.current = align;
        }
        setNotice("");
        let explicit = false;
        const unsubscribe = listenForSection(userId, documentId, (key) => {
            explicit = true;
            cancelPageRestore();
            const anchors = sectionAnchors(current.current.body);
            const matches = anchors.filter((item) => item.key === key);
            const match = matches[0];
            const headings = view && readingHeadings(view.state.doc);
            const body = current.current.body;
            if (
                matches.length !== 1 ||
                (headings &&
                    (headings.length !== anchors.length ||
                        headings[match.index].level !== match.level ||
                        headings[match.index].text.trim() !== match.text))
            ) {
                setNotice("引用的章节已变化或不唯一，未跳转。");
                return;
            }
            setNotice("");
            setCollapsed(new Set());
            cancelAnimationFrame(pendingLink);
            pendingLink = requestAnimationFrame(() => {
                if (current.current.body !== body) {
                    setNotice("引用的章节已变化，请重新打开链接。");
                    return;
                }
                if (view && !view.isDestroyed)
                    selectHeading(view, scroller, match.index);
                if (ta) {
                    const position =
                        body.length === ta.value.length
                            ? match.offset
                            : body.slice(0, match.offset).replace(/\r\n/g, "\n")
                                  .length;
                    ta.focus({ preventScroll: true });
                    ta.setSelectionRange(position, position);
                    scrollSourceHeading(ta, position);
                }
            });
        });
        if (writable && !explicit) {
            const point =
                visit?.point?.source === source
                    ? visit.point
                    : readPoint(storageKey);
            if (point) restore(point);
            else if (ta) ta.setSelectionRange(0, 0);
        }
        // Restoring can focus the field before its listeners are installed.
        focused = field.contains(document.activeElement);
        capture.current = (force) => {
            if (force || touched || (writable && visit && !visit.point))
                save.flush();
        };
        if (scroller.clientHeight) frame = requestAnimationFrame(highlight);
        const listeners = new window.AbortController();
        const { signal } = listeners;
        target.addEventListener("scroll", changed, { signal });
        field.addEventListener("focus", focus, { signal });
        field.addEventListener("input", changed, { signal });
        document.addEventListener("selectionchange", selection, { signal });
        window.addEventListener("pagehide", save.flush, { signal });
        for (const event of ["wheel", "pointerdown", "keydown", "touchstart"]) {
            scroller.addEventListener(event, cancelPageRestore, { passive: true, signal });
        }
        return () => {
            unsubscribe();
            cancelAnimationFrame(frame);
            cancelAnimationFrame(pendingLink);
            cancelPageRestore();
            save.cancel();
            listeners.abort();
            capture.current = null;
        };
    }, [
        userId,
        documentId,
        epoch,
        ready,
        editorReady,
        source,
        temporary,
        privateNote,
        storageKey,
        visit,
        editor,
        textarea,
        area,
    ]);

    return {
        active,
        notice,
        collapsed,
        forget,
        dismiss: () => setNotice(""),
        toggle: (index: number) => {
            setCollapsed((old) => {
                const next = new Set(old);
                if (!next.delete(index)) next.add(index);
                return next;
            });
        },
        jump: (index: number) => {
            const view = editor.current?.view;
            const scroller = area.current;
            if (!view || !scroller) return;
            pageRestore.current = null;
            selectHeading(view, scroller, index);
            setActive(index);
            setNotice("");
            capture.current?.(true);
        },
        layout() {
            pageRestore.current?.();
            pageRestore.current = null;
        },
    };
}
