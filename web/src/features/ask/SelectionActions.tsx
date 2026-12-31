import { Checkbox } from "../../components/ui/checkbox.tsx";
import { useAiAccess } from "./ai-access.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import "./draft-actions.css";

const labels = {
    ask: "追问",
    side: "单独讨论",
    explain: "解释",
    translate: "翻译",
    rewrite: "改写",
    verify: "查证",
    copy: "复制",
    save: "保存到",
};
export type SelectionAction = keyof typeof labels;
export interface AnswerSelection {
    messageId: string;
    text: string;
    start: number;
    end: number;
    prefix?: string;
}
function element(node: Node) {
    return node.nodeType === 1 ? (node as Element) : node.parentElement;
}
export function selectedAnswer(
    scope: Element,
    range: Range,
    includePrefix = false,
): AnswerSelection | null {
    const answer = element(range.startContainer)?.closest("[data-answer-id]");
    const messageId = answer?.getAttribute("data-answer-id");
    if (
        !answer ||
        !messageId ||
        !scope.contains(answer) ||
        element(range.endContainer)?.closest("[data-answer-id]") !== answer
    )
        return null;
    // Both endpoints use the same visible-text projection. DOM offsets on
    // elements count children, while offsets on text nodes count UTF-16 units.
    let body = "";
    let from: number | undefined;
    let to: number | undefined;
    let boundary = false;
    function visit(node: Node) {
        if (node.nodeType === 3) {
            const value = node.nodeValue!;
            if (boundary && body && !body.endsWith("\n") && !value.startsWith("\n"))
                body += "\n";
            boundary = false;
            if (node === range.startContainer) from = body.length + range.startOffset;
            if (node === range.endContainer) to = body.length + range.endOffset;
            body += value;
            return;
        }
        if (node.nodeType !== 1) return;
        const el = node as Element;
        if (el.matches(
            '.ask-codeblock__header, .ask-codeblock__error, .ask-svg-preview__fallback-note, button, input, select, textarea, [role="button"], [role="toolbar"], [hidden], [aria-hidden="true"]',
        )) {
            if (el.contains(range.startContainer)) from = body.length;
            if (el.contains(range.endContainer)) to = body.length;
            return;
        }
        if (el.tagName === "BR") {
            body += "\n";
            boundary = false;
            return;
        }
        const block = el.matches("p, div, pre, li, blockquote, h1, h2, h3, h4, h5, h6, tr, td, th, hr");
        if (block) boundary = true;
        for (let i = 0; i <= el.childNodes.length && to === undefined; i++) {
            if (node === range.startContainer && i === range.startOffset) from = body.length;
            if (node === range.endContainer && i === range.endOffset) to = body.length;
            else if (i < el.childNodes.length) visit(el.childNodes[i]);
        }
        if (block) boundary = true;
    }
    visit(answer);
    if (from === undefined || to === undefined || to <= from) return null;
    const raw = body.slice(from, to);
    const text = raw.trim();
    if (!text) return null;
    const start = from + raw.length - raw.trimStart().length;
    const result: AnswerSelection = { messageId, text, start, end: start + text.length };
    if (includePrefix) result.prefix = body.slice(0, start);
    return result;
}
interface Pick {
    selection: AnswerSelection;
    rect: DOMRect;
    range: Range;
    expanded?: boolean;
}
export function SelectionActions({
    onAction,
    includePrefix,
}: {
    includePrefix?: boolean;
    onAction: (action: SelectionAction, selection: AnswerSelection) => void;
}) {
    const can = useAiAccess();
    const marker = useRef<HTMLSpanElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [pick, setPick] = useState<Pick | null>(null);
    useEscapeLayer(!!pick, () => setPick(null), "window-overlay");
    useEffect(() => {
        const scope = marker.current!.parentElement!;
        const doc = scope.ownerDocument;
        const win = doc.defaultView!;
        const dismiss = () => setPick(null);
        const update = () => {
            if (panel.current?.contains(doc.activeElement)) return;
            const selection = doc.getSelection();
            if (
                !selection ||
                selection.rangeCount !== 1 ||
                selection.isCollapsed
            )
                return dismiss();
            const range = selection.getRangeAt(0);
            const result = selectedAnswer(scope, range);
            if (!result) return dismiss();
            setPick({
                selection: result,
                rect: range.getBoundingClientRect(),
                range: range.cloneRange(),
            });
        };
        const key = (event: KeyboardEvent) => {
            if (!panel.current) return;
            if (event.key === "F10" && event.shiftKey) {
                event.preventDefault();
                panel.current.querySelector("button")?.focus();
            }
        };
        const outside = (event: Event) => {
            if (!panel.current?.contains(event.target as Node)) dismiss();
        };
        doc.addEventListener("selectionchange", update);
        doc.addEventListener("pointerdown", outside, true);
        doc.addEventListener("keydown", key, true);
        doc.addEventListener("scroll", outside, true);
        win.addEventListener("resize", dismiss);
        return () => {
            doc.removeEventListener("selectionchange", update);
            doc.removeEventListener("pointerdown", outside, true);
            doc.removeEventListener("keydown", key, true);
            doc.removeEventListener("scroll", outside, true);
            win.removeEventListener("resize", dismiss);
        };
    }, []);
    useLayoutEffect(() => {
        const node = panel.current;
        if (!node || !pick) return;
        const win = node.ownerDocument.defaultView!;
        const { width, height } = node.getBoundingClientRect();
        const r = pick.rect;
        const x = Math.max(
            8,
            Math.min(
                win.innerWidth - width - 8,
                r.left + (r.width - width) / 2,
            ),
        );
        const y =
            r.top >= height + 16
                ? r.top - height - 8
                : Math.max(
                      8,
                      Math.min(win.innerHeight - height - 8, r.bottom + 8),
                  );
        node.style.left = x + "px";
        node.style.top = y + "px";
    }, [pick, can]);
    function apply(action: SelectionAction) {
        const scope = marker.current?.parentElement;
        if (!scope || !pick) return;
        const current = selectedAnswer(scope, pick.range, includePrefix);
        setPick(null);
        if (
            !current ||
            current.messageId !== pick.selection.messageId ||
            current.text !== pick.selection.text ||
            current.start !== pick.selection.start
        )
            return;
        scope.ownerDocument.getSelection()?.removeAllRanges();
        onAction(action, current);
    }
    return (
        <>
            <span ref={marker} hidden />
            {pick &&
                createPortal(
                    <div
                        className="ask-selection-actions"
                        ref={panel}
                        role="group"
                        aria-label="选区操作"
                        aria-keyshortcuts="Shift+F10"
                        onMouseDown={(event) => event.preventDefault()}
                        onBlur={(event) => {
                            if (
                                !event.currentTarget.contains(
                                    event.relatedTarget,
                                )
                            )
                                setPick(null);
                        }}
                    >
                        {can("chat", "send") && (
                            <button type="button" onClick={() => apply("ask")}>
                                {labels.ask}
                            </button>
                        )}
                        <button type="button" onClick={() => apply("copy")}>
                            {labels.copy}
                        </button>
                        <button
                            type="button"
                            aria-expanded={!!pick.expanded}
                            onClick={() => setPick({ ...pick, expanded: !pick.expanded })}
                        >
                            更多
                        </button>
                        {pick.expanded && (
                            <div className="flex w-full flex-wrap border-t border-[var(--border-subtle)]">
                                {can("chat", "send") &&
                                    (["side", "explain", "translate", "rewrite", "verify"] as const)
                                        .map((action) => (
                                            <button
                                                key={action}
                                                type="button"
                                                onClick={() => apply(action)}
                                            >
                                                {labels[action]}
                                            </button>
                                        ))}
                                <button type="button" onClick={() => apply("save")}>
                                    {labels.save}
                                </button>
                            </div>
                        )}
                    </div>,
                    marker.current!.ownerDocument.body,
                )}
        </>
    );
}

export function SideThreadActions({
    conclusions,
    onReturn,
    onDiscard,
    onBring,
}: {
    conclusions: readonly { id: string; text: string }[];
    onReturn: () => void;
    onDiscard: () => void;
    onBring: (ids: string[]) => void;
}) {
    const [selected, setSelected] = useState<string[]>([]);
    const [modal, setModal] = useState<"discard" | "preview" | null>(null);
    const chosen = conclusions.filter((c) => selected.includes(c.id));
    return (
        <div className="ask-side-actions">
            <button
                type="button"
                data-ask-action="return-from-side"
                onClick={onReturn}
            >
                返回原对话
            </button>
            {!!conclusions.length && (
                <details>
                    <summary>选择结论</summary>
                    {conclusions.map((c) => (
                        <label key={c.id}>
                            <Checkbox
                                checked={selected.includes(c.id)}
                                onCheckedChange={(next) =>
                                    setSelected(
                                        next
                                            ? [...selected, c.id]
                                            : selected.filter(
                                                  (id) => id !== c.id,
                                              ),
                                    )
                                }
                            />
                            {c.text.slice(0, 120)}
                        </label>
                    ))}
                    <button
                        type="button"
                        disabled={!chosen.length}
                        onClick={() => setModal("preview")}
                    >
                        预览带回内容
                    </button>
                </details>
            )}
            <button type="button" onClick={() => setModal("discard")}>
                丢弃本次讨论
            </button>
            <AlertDialog
                open={!!modal}
                onOpenChange={(open) => {
                    if (!open) setModal(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {modal === "discard"
                                ? "丢弃本次讨论？"
                                : "带回选中结论？"}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {modal === "discard"
                                ? "本次单独讨论将被删除，原对话不受影响。"
                                : "仅将下列内容带回原对话，不会自动发送。"}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {modal === "preview" && (
                        <pre className="ask-draft-preview">
                            {chosen.map((c) => c.text).join("\n\n")}
                        </pre>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            disabled={modal === "preview" && !chosen.length}
                            onClick={() => {
                                if (modal === "discard") onDiscard();
                                else if (chosen.length)
                                    onBring(chosen.map((c) => c.id));
                                setModal(null);
                            }}
                        >
                            {modal === "discard" ? "丢弃" : "带回原对话"}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
