import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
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
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    images: readonly ImagePreviewItem[];
    initialIndex?: number;
}) {
    const [currentIndex, setCurrentIndex] = useState(0);
    const [loadError, setLoadError] = useState(false);

    useEffect(() => {
        if (!open) return;
        if (images.length === 0) {
            onOpenChange(false);
            return;
        }
        const clamped = Math.min(
            Math.max(0, initialIndex),
            images.length - 1,
        );
        setCurrentIndex(clamped);
    }, [open, initialIndex, images.length, onOpenChange]);

    useEffect(() => {
        if (images.length === 0) {
            if (open) onOpenChange(false);
            return;
        }
        setCurrentIndex((prev) => Math.min(prev, images.length - 1));
    }, [images.length, open, onOpenChange]);

    const activeImage = images[currentIndex] ?? null;

    useEffect(() => {
        setLoadError(false);
    }, [activeImage?.src, open]);

    const hasMultiple = images.length > 1;

    useEffect(() => {
        if (!open || !hasMultiple) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "ArrowLeft") {
                e.preventDefault();
                setCurrentIndex((prev) =>
                    (prev - 1 + images.length) % images.length
                );
            } else if (e.key === "ArrowRight") {
                e.preventDefault();
                setCurrentIndex((prev) => (prev + 1) % images.length);
            }
        };
        document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [open, hasMultiple, images.length]);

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
        setCurrentIndex((prev) => (prev - 1 + images.length) % images.length);
    };

    const handleNext = () => {
        if (!hasMultiple) return;
        setCurrentIndex((prev) => (prev + 1) % images.length);
    };

    return (
        <Dialog open={open && Boolean(activeImage)} onOpenChange={onOpenChange}>
            <DialogContent className="ask-image-lightbox">
                <DialogHeader className="ask-image-lightbox__header">
                    <div className="ask-image-lightbox__meta">
                        <DialogTitle
                            className="ask-image-lightbox__title"
                            title={activeImage?.name}
                        >
                            {activeImage?.name ?? "图片预览"}
                        </DialogTitle>
                        {hasMultiple && (
                            <span
                                className="ask-image-lightbox__counter"
                                aria-live="polite"
                            >
                                {currentIndex + 1} / {images.length}
                            </span>
                        )}
                    </div>
                    <div className="ask-image-lightbox__actions">
                        {activeImage && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="ask-image-lightbox__action-btn"
                                onClick={handleDownload}
                                aria-label="下载图片"
                            >
                                <Download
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
                            <X
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                        </DialogClose>
                    </div>
                </DialogHeader>

                <div className="ask-image-lightbox__stage">
                    {hasMultiple && (
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="ask-image-lightbox__nav ask-image-lightbox__nav--prev"
                            onClick={handlePrev}
                            aria-label="上一张图片"
                        >
                            <ChevronLeft
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                        </Button>
                    )}

                    {loadError || !activeImage
                        ? (
                            <p
                                role="status"
                                className="ask-image-lightbox__error"
                            >
                                图片加载失败
                            </p>
                        )
                        : (
                            <img
                                src={activeImage.src}
                                alt={activeImage.name}
                                className="ask-image-lightbox__img"
                                onError={() => setLoadError(true)}
                            />
                        )}

                    {hasMultiple && (
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="ask-image-lightbox__nav ask-image-lightbox__nav--next"
                            onClick={handleNext}
                            aria-label="下一张图片"
                        >
                            <ChevronRight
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
