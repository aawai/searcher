import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";

export interface ImagePreviewItem {
    id: string;
    src: string;
    name: string;
}

export function ImagePreviewDialog({
    open,
    onOpenChange,
    images,
    initialIndex = 0,
    finalFocus,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    images: readonly ImagePreviewItem[];
    initialIndex?: number;
    finalFocus?: React.RefObject<HTMLElement | null>;
}) {
    const [index, setCurrentIndex] = useState<number>();
    const [failed, setFailed] = useState<string>();
    const [loaded, setLoaded] = useState<string>();
    const currentIndex = Math.max(0, Math.min(index ?? initialIndex, images.length - 1));
    const activeImage = images[currentIndex];
    useEffect(() => {
        if (open && !images.length) onOpenChange(false);
        if (!open) {
            setCurrentIndex(undefined);
            setLoaded(undefined);
            setFailed(undefined);
        }
    }, [open, images.length, onOpenChange]);
    const hasMultiple = images.length > 1;

    useEffect(() => {
        if (!open || !hasMultiple) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "ArrowLeft") {
                e.preventDefault();
                setCurrentIndex((currentIndex - 1 + images.length) % images.length);
            } else if (e.key === "ArrowRight") {
                e.preventDefault();
                setCurrentIndex((currentIndex + 1) % images.length);
            }
        };
        document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [open, hasMultiple, images.length, currentIndex]);

    const handleDownload = () => {
        if (!activeImage) return;
        const link = document.createElement("a");
        link.href = activeImage.src;
        link.download = activeImage.name || "image";
        document.body.appendChild(link);
        link.click();
        link.remove();
    };

    const handlePrev = () => {
        if (!hasMultiple) return;
        setCurrentIndex((currentIndex - 1 + images.length) % images.length);
    };

    const handleNext = () => {
        if (!hasMultiple) return;
        setCurrentIndex((currentIndex + 1) % images.length);
    };

    return (
        <Dialog open={open && Boolean(activeImage)} onOpenChange={onOpenChange}>
            <DialogContent finalFocus={finalFocus} className="ask-image-lightbox flex flex-col gap-3">
                <DialogHeader className="ask-image-lightbox__header flex min-w-0 items-center justify-between gap-3">
                    <div className="ask-image-lightbox__meta flex min-w-0 flex-1 items-center gap-2">
                        <DialogTitle
                            className="ask-image-lightbox__title min-w-0 truncate"
                            title={activeImage?.name}
                        >
                            {activeImage?.name ?? "图片预览"}
                        </DialogTitle>
                        {hasMultiple && (
                            <span
                                className="ask-image-lightbox__counter shrink-0 rounded-[var(--radius-pill)] bg-[var(--surface-chip)] px-2 py-0.5 text-[length:var(--font-metadata-size)] text-[var(--muted)] tabular-nums"
                                aria-live="polite"
                            >
                                {currentIndex + 1} / {images.length}
                            </span>
                        )}
                    </div>
                    <div className="ask-image-lightbox__actions flex shrink-0 items-center gap-1">
                        {activeImage && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="ask-image-lightbox__action-btn"
                                onClick={handleDownload}
                                aria-label="下载图片"
                            >
                                <ChromeIcon
                                    name="download"
                                    fallback={Download}
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            </Button>
                        )}
                        <DialogClose
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="ask-image-lightbox__action-btn"
                                    aria-label="关闭预览"
                                />
                            }
                        >
                            <ChromeIcon
                                name="close"
                                fallback={X}
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                        </DialogClose>
                    </div>
                </DialogHeader>

                <div className="ask-image-lightbox__stage relative flex min-h-0 flex-1 items-center justify-center overflow-auto rounded border border-[var(--border-subtle)] bg-[var(--surface-stage)] p-4">
                    {hasMultiple && (
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="ask-image-lightbox__nav ask-image-lightbox__nav--prev absolute start-3 top-1/2 -translate-y-1/2"
                            onClick={handlePrev}
                            aria-label="上一张图片"
                        >
                            <ChromeIcon
                                name="chevron-left"
                                fallback={ChevronLeft}
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                        </Button>
                    )}

                    {activeImage && failed !== activeImage.src && loaded !== activeImage.src && (
                        <span role="status" className="absolute text-[var(--muted)]">加载原图中…</span>
                    )}
                    {!activeImage || failed === activeImage.src
                        ? (
                            <p
                                role="status"
                                className="ask-image-lightbox__error m-0 text-[length:var(--font-body-size)] text-[var(--muted)]"
                            >
                                图片加载失败
                                <Button variant="link" data-ask-action="retry-original" onClick={() => setFailed(undefined)}>重试</Button>
                            </p>
                        )
                        : (
                            <img
                                key={activeImage.src}
                                src={activeImage.src}
                                alt={activeImage.name}
                                className="ask-image-lightbox__img relative block h-auto max-h-full max-w-full rounded-[var(--radius-sm)] object-contain"
                                onLoad={() => setLoaded(activeImage.src)}
                                onError={() => setFailed(activeImage.src)}
                            />
                        )}

                    {hasMultiple && (
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="ask-image-lightbox__nav ask-image-lightbox__nav--next absolute end-3 top-1/2 -translate-y-1/2"
                            onClick={handleNext}
                            aria-label="下一张图片"
                        >
                            <ChromeIcon
                                name="chevron-right"
                                fallback={ChevronRight}
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                        </Button>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
