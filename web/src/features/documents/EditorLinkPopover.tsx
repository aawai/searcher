import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ExternalLink, Pencil, Unlink, X } from "lucide-react";

import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { toLocalOverlayPosition } from "./editor-overlay-position.ts";

export interface EditorLinkPopoverProps {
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
            className="editor-floating-bar editor-link-popover"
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
                        className="editor-link-popover__preview"
                        onPointerDown={(e) => e.preventDefault()}
                    >
                        {safeExternalHref
                            ? (
                                <a
                                    href={safeExternalHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="editor-link-popover__url"
                                    title={href}
                                >
                                    <ExternalLink
                                        size="1em"
                                        className="icon-xs"
                                        aria-hidden="true"
                                    />
                                    <span className="editor-link-popover__url-text">
                                        {href}
                                    </span>
                                </a>
                            )
                            : (
                                <span
                                    className="editor-link-popover__url"
                                    title={href}
                                >
                                    <span className="editor-link-popover__url-text">
                                        {href}
                                    </span>
                                </span>
                            )}
                        <span
                            className="editor-floating-bar__divider"
                            aria-hidden="true"
                        />
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="editor-floating-bar__btn"
                            aria-label="复制链接"
                            title={copied ? "已复制" : "复制链接"}
                            onClick={() => void handleCopy()}
                        >
                            {copied
                                ? (
                                    <Check
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                )
                                : (
                                    <Copy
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
                            onClick={onSwitchToEdit}
                        >
                            <Pencil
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
                        className="editor-link-popover__form"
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
                            className="editor-link-popover__input"
                        />
                        <Button
                            type="submit"
                            variant="default"
                            size="sm"
                            className="editor-link-popover__save"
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
                            <X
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
