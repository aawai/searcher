import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ExternalLink, Pencil, Unlink, X } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";

import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { toLocalOverlayPosition } from "./editor-overlay-position.ts";

export interface EditorLinkPopoverProps {
    readOnly?: boolean;
    mode: "preview" | "edit";
    href: string;
    hasExistingLink: boolean;
    position: { top: number; left: number };
    portalContainer?: HTMLElement | null;
    onSwitchToEdit: () => void;
    onSave: (href: string) => void;
    onRemove: () => void;
    onClose: () => void;
}

export function EditorLinkPopover({
    readOnly = false,
    mode,
    href,
    hasExistingLink,
    position,
    portalContainer,
    onSwitchToEdit,
    onSave,
    onRemove,
    onClose,
}: EditorLinkPopoverProps) {
    const [draft, setDraft] = useState(href);
    const [copied, setCopied] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        setDraft(href);
    }, [href, mode]);

    useEffect(() => {
        if (mode === "edit") {
            inputRef.current?.focus();
            inputRef.current?.select();
        }
    }, [mode]);

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const maxWidth = mode === "edit" ? 340 : 320;
    const localPos = toLocalOverlayPosition(
        portalContainer,
        position,
        { width: maxWidth, height: 42 },
        8,
    );

    const handleCopy = async () => {
        try {
            await globalThis.navigator?.clipboard?.writeText(href);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            // Clipboard may be unavailable.
        }
    };

    const safeExternalHref = /^https?:\/\//i.test(href) ? href : undefined;

    return createPortal(
        <div
            className="editor-floating-bar editor-link-popover flex items-center gap-[2px] rounded bg-[var(--surface-l3)] p-1 text-[var(--foreground)]"
            role="dialog"
            aria-label={mode === "edit" ? "编辑链接" : "链接操作"}
            style={{ top: `${localPos.top}px`, left: `${localPos.left}px` }}
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    onClose();
                }
            }}
        >
            {mode === "preview"
                ? (
                    <div
                        className="flex items-center gap-1"
                        onPointerDown={(e) => e.preventDefault()}
                    >
                        {safeExternalHref
                            ? (
                                <a
                                    href={safeExternalHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex max-w-[200px] items-center gap-1 px-[6px] text-[length:var(--font-metadata-size)] text-[var(--accent)] no-underline hover:underline"
                                    title={href}
                                >
                                    <ChromeIcon
                                        name="external-link"
                                        fallback={ExternalLink}
                                        size="1em"
                                        className="icon-xs"
                                        aria-hidden="true"
                                    />
                                    <span className="truncate">
                                        {href}
                                    </span>
                                </a>
                            )
                            : (
                                <span
                                    className="inline-flex max-w-[200px] items-center gap-1 px-[6px] text-[length:var(--font-metadata-size)] text-[var(--accent)]"
                                    title={href}
                                >
                                    <span className="truncate">
                                        {href}
                                    </span>
                                </span>
                            )}
                        <span
                            className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                            aria-hidden="true"
                        />
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="editor-floating-bar__btn h-[28px] w-[28px] p-0"
                            aria-label="复制链接"
                            title={copied ? "已复制" : "复制链接"}
                            onClick={() => void handleCopy()}
                        >
                            {copied
                                ? (
                                    <ChromeIcon
                                        name="check"
                                        fallback={Check}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                )
                                : (
                                    <ChromeIcon
                                        name="copy"
                                        fallback={Copy}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                )}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="editor-floating-bar__btn"
                            aria-label="编辑链接"
                            title="编辑链接"
                            disabled={readOnly}
                            onClick={onSwitchToEdit}
                        >
                            <ChromeIcon
                                name="pencil"
                                fallback={Pencil}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="editor-floating-bar__btn editor-floating-bar__btn--danger"
                            aria-label="移除链接"
                            title="移除链接"
                            disabled={readOnly}
                            onClick={onRemove}
                        >
                            <Unlink
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                    </div>
                )
                : (
                    <form
                        className="flex items-center gap-1"
                        onSubmit={(e) => {
                            e.preventDefault();
                            const trimmed = draft.trim();
                            if (!trimmed) return;
                            onSave(trimmed);
                        }}
                    >
                        <Input
                            ref={inputRef}
                            type="url"
                            required
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            placeholder="https://example.com"
                            aria-label="链接地址"
                            className="h-[28px] w-[210px] text-[length:var(--font-metadata-size)]"
                        />
                        <Button
                            type="submit"
                            variant="default"
                            size="sm"
                            className="h-[28px] px-[10px] text-[length:var(--font-metadata-size)]"
                        >
                            确定
                        </Button>
                        {hasExistingLink && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="editor-floating-bar__btn editor-floating-bar__btn--danger"
                                aria-label="移除链接"
                                title="移除链接"
                                onClick={onRemove}
                            >
                                <Unlink
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            </Button>
                        )}
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="editor-floating-bar__btn"
                            aria-label="取消"
                            title="取消"
                            onClick={onClose}
                        >
                            <ChromeIcon
                                name="close"
                                fallback={X}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                    </form>
                )}
        </div>,
        target,
    );
}
