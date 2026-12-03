import {
    type DragEvent,
    type MouseEvent,
    useEffect,
    useRef,
    useState,
} from "react";
import { BookmarkPlus, Check, Copy } from "lucide-react";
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

const BOOKMARKLET_LABEL = "剪藏到 Searcher";
const COPY_FEEDBACK_RESET_MS = 2500;

export function BookmarkletSection({ origin }: BookmarkletSectionProps = {}) {
    const resolvedOrigin = origin ??
        (typeof globalThis.location !== "undefined"
            ? globalThis.location.origin
            : "");
    const safeOrigin = normalizeClipperOrigin(resolvedOrigin);
    const bookmarklet = safeOrigin
        ? buildWebClipperBookmarklet(safeOrigin)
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
            `请将“${BOOKMARKLET_LABEL}”拖到浏览器书签栏，或点击下方“复制脚本”手动添加。`,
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
        ? "已复制剪藏书签脚本，可在浏览器中新建书签并粘贴到网址栏。"
        : copyState === "error"
        ? "无法访问剪贴板，请直接拖拽上方书签按钮到书签栏或检查浏览器权限。"
        : null;

    return (
        <SettingsGroup
            title="网页剪藏书签"
            footer="在任意网页点击该书签会抓取页面标题、链接与当前选中文字，并在新标签页打开 Searcher 记录；未登录时仅在当前标签页暂存，登录后自动保存。"
        >
            <SettingsRow
                title="拖拽到书签栏"
                description={safeOrigin
                    ? `将右侧按钮拖到浏览器书签栏，即可一键剪藏到当前站点（${safeOrigin}）。`
                    : "请在 http 或 https 站点中打开以生成当前站点的剪藏书签。"}
                message={dragHint
                    ? <span role="status" aria-live="polite">{dragHint}</span>
                    : undefined}
            >
                {bookmarklet
                    ? (
                        <a
                            ref={anchorRef}
                            draggable
                            className={buttonVariants({
                                variant: "default",
                                size: "sm",
                            })}
                            aria-label={`${BOOKMARKLET_LABEL}（拖动到浏览器书签栏安装）`}
                            onClick={handleAnchorClick}
                            onDragStart={handleAnchorDragStart}
                        >
                            <BookmarkPlus size={14} aria-hidden="true" />
                            <span>{BOOKMARKLET_LABEL}</span>
                        </a>
                    )
                    : (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled
                        >
                            <BookmarkPlus size={14} aria-hidden="true" />
                            <span>暂不可用</span>
                        </Button>
                    )}
            </SettingsRow>

            <SettingsRow
                title="手动添加脚本"
                description="若书签栏未显示或使用手机浏览器，可复制脚本后新建书签，并将内容粘贴到网址（URL）栏。"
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
