import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Pencil, Trash2, Upload, X } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";

import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { toLocalOverlayPosition } from "./editor-overlay-position.ts";

export interface SelectedImageState {
    pos: number;
    src: string;
    alt: string;
    title: string;
    width: string;
    containerWidth: number;
    position: { top: number; left: number };
}

export interface EditorImagePopoverProps {
    image: SelectedImageState;
    portalContainer?: HTMLElement | null;
    onUpdateAttrs: (
        attrs: { src?: string; alt?: string; title?: string; width?: string },
    ) => void;
    onReplaceFile: (file: File) => void;
    onDelete: () => void;
    onClose: () => void;
}

const WIDTH_PRESETS: ReadonlyArray<{ label: string; ratio: number | null }> = [
    { label: "25%", ratio: 0.25 },
    { label: "50%", ratio: 0.5 },
    { label: "75%", ratio: 0.75 },
    { label: "原始", ratio: null },
];

export function EditorImagePopover({
    image,
    portalContainer,
    onUpdateAttrs,
    onReplaceFile,
    onDelete,
    onClose,
}: EditorImagePopoverProps) {
    const [editingMeta, setEditingMeta] = useState(false);
    const [altDraft, setAltDraft] = useState(image.alt);
    const [titleDraft, setTitleDraft] = useState(image.title);
    const [srcDraft, setSrcDraft] = useState(image.src);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        setAltDraft(image.alt);
        setTitleDraft(image.title);
        setSrcDraft(image.src);
    }, [image.pos, image.alt, image.title, image.src]);

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const maxWidth = editingMeta ? 340 : 320;
    const localPos = toLocalOverlayPosition(
        portalContainer,
        image.position,
        { width: maxWidth, height: editingMeta ? 230 : 42 },
        8,
    );

    const handlePreset = (ratio: number | null) => {
        if (ratio === null) {
            onUpdateAttrs({ width: "" });
            return;
        }
        const base = image.containerWidth > 0 ? image.containerWidth : 680;
        const px = Math.max(80, Math.round(base * ratio));
        onUpdateAttrs({ width: String(px) });
    };

    return createPortal(
        <div
            className="editor-floating-bar editor-image-popover flex flex-col items-stretch gap-2 rounded bg-[var(--surface-l3)] p-1 text-[var(--foreground)]"
            role="dialog"
            aria-label="图片设置"
            style={{ top: `${localPos.top}px`, left: `${localPos.left}px` }}
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (editingMeta) setEditingMeta(false);
                    else onClose();
                }
            }}
        >
            <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                aria-hidden="true"
                tabIndex={-1}
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onReplaceFile(file);
                    e.target.value = "";
                }}
            />

            <div
                className="flex items-center gap-[2px]"
                onPointerDown={(e) => e.preventDefault()}
            >
                {WIDTH_PRESETS.map((preset) => (
                    <Button
                        key={preset.label}
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="editor-floating-bar__label-btn"
                        aria-pressed={preset.ratio === null
                            ? image.width === ""
                            : false}
                        onClick={() => handlePreset(preset.ratio)}
                    >
                        {preset.label}
                    </Button>
                ))}
                <span
                    className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                    aria-hidden="true"
                />
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="editor-floating-bar__btn"
                    aria-label="编辑图注与地址"
                    aria-pressed={editingMeta}
                    title="编辑图注与地址"
                    onClick={() => setEditingMeta((v) => !v)}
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
                    className="editor-floating-bar__btn"
                    aria-label="上传替换图片"
                    title="上传替换图片"
                    onClick={() => fileInputRef.current?.click()}
                >
                    <ChromeIcon
                        name="upload"
                        fallback={Upload}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </Button>
                <span
                    className="editor-floating-bar__divider mx-[2px] h-[18px] w-px shrink-0 bg-[var(--border)]"
                    aria-hidden="true"
                />
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="editor-floating-bar__btn editor-floating-bar__btn--danger"
                    aria-label="删除图片"
                    title="删除图片"
                    onClick={onDelete}
                >
                    <ChromeIcon
                        name="trash"
                        fallback={Trash2}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </Button>
            </div>

            {editingMeta && (
                <form
                    className="editor-image-popover__meta flex min-w-[280px] flex-col gap-2 p-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        const nextSrc = srcDraft.trim();
                        onUpdateAttrs({
                            ...(nextSrc && nextSrc !== image.src
                                ? { src: nextSrc }
                                : {}),
                            alt: altDraft.trim(),
                            title: titleDraft.trim(),
                        });
                        setEditingMeta(false);
                    }}
                >
                    <label className="flex flex-col gap-1 text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                        <span>图注</span>
                        <Input
                            value={titleDraft}
                            onChange={(e) => setTitleDraft(e.target.value)}
                            placeholder="显示在图片下方的说明"
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                        <span>替代文本</span>
                        <Input
                            value={altDraft}
                            onChange={(e) => setAltDraft(e.target.value)}
                            placeholder="无障碍描述（alt）"
                        />
                    </label>
                    {!image.src.startsWith("asset://") && (
                        <label className="flex flex-col gap-1 text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                            <span>图片地址</span>
                            <Input
                                type="url"
                                value={srcDraft}
                                onChange={(e) => setSrcDraft(e.target.value)}
                                placeholder="https://..."
                            />
                        </label>
                    )}
                    <div className="flex justify-end gap-1">
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditingMeta(false)}
                        >
                            <ChromeIcon
                                name="close"
                                fallback={X}
                                size="1em"
                                className="icon-xs"
                                aria-hidden="true"
                            />
                            <span>取消</span>
                        </Button>
                        <Button type="submit" variant="default" size="sm">
                            <ChromeIcon
                                name="check"
                                fallback={Check}
                                size="1em"
                                className="icon-xs"
                                aria-hidden="true"
                            />
                            <span>应用</span>
                        </Button>
                    </div>
                </form>
            )}
        </div>,
        target,
    );
}
