import {
    type DragEvent,
    type MouseEvent,
    useEffect,
    useRef,
    useState,
} from "react";
import { BookmarkPlus, Check, Copy } from "lucide-react";
import { Switch } from "../../components/ui/switch.tsx";
import { Button, buttonVariants } from "../../components/ui/button.tsx";
import {
    SettingsGroup,
    SettingsRow,
} from "../../components/searcher/semantic.tsx";
import {
    buildWebClipperBookmarklet,
    normalizeClipperOrigin,
} from "./bookmarklet.ts";

export interface BookmarkletSectionProps {
    /** Override the current site origin (for testing or SSR). */
    origin?: string;
}

const COPY_FEEDBACK_RESET_MS = 2500;

export function BookmarkletSection({ origin }: BookmarkletSectionProps = {}) {
    const resolvedOrigin = origin ??
        (typeof globalThis.location !== "undefined"
            ? globalThis.location.origin
            : "");
    const safeOrigin = normalizeClipperOrigin(resolvedOrigin);
    const [append, setAppend] = useState(false);
    const label = append ? "追加到 Searcher" : "剪藏到 Searcher";
    const bookmarklet = safeOrigin
        ? buildWebClipperBookmarklet(safeOrigin, append)
        : null;

    const anchorRef = useRef<HTMLAnchorElement | null>(null);
    const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [dragHint, setDragHint] = useState<string | null>(null);
    const [copyState, setCopyState] = useState<"idle" | "copied" | "error">(
        "idle",
    );

    // Attach the `javascript:` href imperatively so React does not warn on
    // JSX `javascript:` URLs while still enabling native drag-to-bookmarks.
    useEffect(() => {
        const node = anchorRef.current;
        if (!node) return;
        if (bookmarklet) {
            node.setAttribute("href", bookmarklet);
        } else {
            node.removeAttribute("href");
        }
    }, [bookmarklet]);

    useEffect(() => {
        return () => {
            if (resetTimerRef.current !== null) {
                globalThis.clearTimeout(resetTimerRef.current);
            }
        };
    }, []);

    function handleAnchorClick(event: MouseEvent<HTMLAnchorElement>) {
        event.preventDefault();
        setDragHint(
            "请拖拽到书签栏，或点击下方“复制脚本”手动添加。",
        );
    }

    function handleAnchorDragStart(event: DragEvent<HTMLAnchorElement>) {
        if (!bookmarklet) {
            event.preventDefault();
            return;
        }
        setDragHint(null);
        event.dataTransfer.effectAllowed = "copyLink";
        event.dataTransfer.setData("text/uri-list", bookmarklet);
        event.dataTransfer.setData("text/plain", bookmarklet);
    }

    async function handleCopy() {
        if (!bookmarklet) return;
        if (resetTimerRef.current !== null) {
            globalThis.clearTimeout(resetTimerRef.current);
            resetTimerRef.current = null;
        }
        try {
            if (!navigator.clipboard?.writeText) {
                throw new Error("clipboard unavailable");
            }
            await navigator.clipboard.writeText(bookmarklet);
            setCopyState("copied");
            resetTimerRef.current = globalThis.setTimeout(() => {
                setCopyState("idle");
                resetTimerRef.current = null;
            }, COPY_FEEDBACK_RESET_MS);
        } catch {
            setCopyState("error");
        }
    }

    const copyMessage = copyState === "copied"
        ? "已复制，新建书签并粘贴到网址栏即可。"
        : copyState === "error"
        ? "复制失败，请检查剪贴板权限或直接拖拽上方按钮。"
        : null;

    return (
        <SettingsGroup
            title="网页剪藏书签"
            footer="点击可剪藏当前网页标题、链接与选中文字。"
        >
            <SettingsRow
                title="追加到文档"
                description="启用后，安装的书签会先让你选择目标文档。"
            >
                <Switch
                    aria-label="追加到文档"
                    checked={append}
                    onCheckedChange={(checked) => {
                        setAppend(checked);
                        setCopyState("idle");
                        setDragHint(null);
                    }}
                />
            </SettingsRow>
            <SettingsRow
                title="拖拽到书签栏"
                description={safeOrigin
                    ? undefined
                    : "请在 http 或 https 站点打开"}
                message={dragHint
                    ? <span role="status" aria-live="polite">{dragHint}</span>
                    : undefined}
            >
                {bookmarklet ? (
                    <a
                        ref={anchorRef}
                        draggable
                        className={buttonVariants({
                            variant: "outline",
                            size: "sm",
                        })}
                        aria-label={`${label}（拖动到浏览器书签栏安装）`}
                        onClick={handleAnchorClick}
                        onDragStart={handleAnchorDragStart}
                    >
                        <BookmarkPlus size={14} aria-hidden="true" />
                        <span>{label}</span>
                    </a>
                ) : (
                    <Button type="button" variant="outline" size="sm" disabled>
                        <BookmarkPlus size={14} aria-hidden="true" />
                        <span>暂不可用</span>
                    </Button>
                )}
            </SettingsRow>

            <SettingsRow
                title="手动添加"
                description="复制后粘贴到新建书签的网址栏"
                invalid={copyState === "error"}
                message={copyMessage
                    ? (
                        <span role="status" aria-live="polite">
                            {copyMessage}
                        </span>
                    )
                    : undefined}
            >
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCopy}
                    disabled={!bookmarklet}
                >
                    {copyState === "copied"
                        ? <Check size={14} aria-hidden="true" />
                        : <Copy size={14} aria-hidden="true" />}
                    <span>
                        {copyState === "copied" ? "已复制" : "复制脚本"}
                    </span>
                </Button>
            </SettingsRow>
        </SettingsGroup>
    );
}
