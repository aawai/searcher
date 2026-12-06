import {
    type KeyboardEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../ui/dialog.tsx";
import { Button } from "../ui/button.tsx";
import { WallpaperSurface } from "./WallpaperSurface.tsx";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    type WallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import {
    DEFAULT_WALLPAPER_COMPOSITION,
    type WallpaperComposition,
} from "@shared/wallpaper.ts";
import { Monitor, RotateCcw, Smartphone } from "lucide-react";

export interface WallpaperCompositionDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    source: string | null;
    initialComposition?: WallpaperComposition | null;
    presentation?: WallpaperPresentation | null;
    isCurrent?: boolean;
    onSaveComposition: (
        composition: WallpaperComposition,
    ) => Promise<void> | void;
    onSetAsCurrent?: (
        composition: WallpaperComposition,
    ) => Promise<void> | void;
}

function clampFocal(v: number): number {
    return Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000;
}

export function WallpaperCompositionDialog({
    open,
    onOpenChange,
    source,
    initialComposition,
    presentation,
    isCurrent = false,
    onSaveComposition,
    onSetAsCurrent,
}: WallpaperCompositionDialogProps) {
    const focalHintId = useId();
    const [focal, setFocal] = useState<WallpaperComposition>(
        initialComposition ?? DEFAULT_WALLPAPER_COMPOSITION,
    );
    const [saving, setSaving] = useState(false);
    const [imageAspect, setImageAspect] = useState<number | null>(null);
    const [wasOpen, setWasOpen] = useState(open);
    const effectivePresentation = useMemo<WallpaperPresentation>(() => ({
        ...(presentation ?? DEFAULT_WALLPAPER_PRESENTATION),
        composition: focal,
    }), [presentation, focal]);

    const isDraggingRef = useRef(false);

    useEffect(() => {
        if (!source) {
            setImageAspect(null);
            return;
        }
        if (
            source.startsWith("/api/wallpaper/") ||
            /^https?:\/\//.test(source) ||
            source.startsWith("data:")
        ) {
            const img = new Image();
            img.onload = () => {
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setImageAspect(img.naturalWidth / img.naturalHeight);
                }
            };
            img.src = source;
        } else {
            setImageAspect(16 / 9);
        }
    }, [source]);

    // Start from the saved focal point whenever the dialog opens. Parent re-renders
    // (new `initialComposition` identity, viewport changes) must not discard an
    // in-progress adjustment, so the reset is keyed to the open transition only.
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setFocal(initialComposition ?? DEFAULT_WALLPAPER_COMPOSITION);
            setSaving(false);
        }
    }

    const updateFocalFromPointer = useCallback(
        (
            e: ReactPointerEvent<HTMLDivElement> | PointerEvent,
            container: HTMLDivElement,
        ) => {
            const rect = container.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const clickX = e.clientX - rect.left;
            const clickY = e.clientY - rect.top;
            const containerAspect = rect.width / rect.height;
            const imgAspect = imageAspect ?? (16 / 9);

            let normX = clickX / rect.width;
            let normY = clickY / rect.height;
            if (containerAspect < imgAspect) {
                const renderedW = rect.height * imgAspect;
                normX = (clickX + focal.focalX * (renderedW - rect.width)) /
                    renderedW;
            } else if (containerAspect > imgAspect) {
                const renderedH = rect.width / imgAspect;
                normY = (clickY + focal.focalY * (renderedH - rect.height)) /
                    renderedH;
            }

            setFocal({ focalX: clampFocal(normX), focalY: clampFocal(normY) });
        },
        [focal.focalX, focal.focalY, imageAspect],
    );

    const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        const container = e.currentTarget;
        container.setPointerCapture(e.pointerId);
        isDraggingRef.current = true;
        updateFocalFromPointer(e, container);
    };

    const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (!isDraggingRef.current) return;
        updateFocalFromPointer(e, e.currentTarget);
    };

    const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (!isDraggingRef.current) return;
        isDraggingRef.current = false;
        try {
            e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
            // pointer capture may already be lost
        }
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        const step = e.shiftKey ? 0.05 : 0.02;
        let deltaX = 0;
        let deltaY = 0;

        if (e.key === "ArrowLeft") deltaX = -step;
        else if (e.key === "ArrowRight") deltaX = step;
        else if (e.key === "ArrowUp") deltaY = -step;
        else if (e.key === "ArrowDown") deltaY = step;
        else if (e.key === "Home") {
            e.preventDefault();
            e.stopPropagation();
            setFocal(DEFAULT_WALLPAPER_COMPOSITION);
            return;
        } else {
            return;
        }

        e.preventDefault();
        e.stopPropagation();
        setFocal((prev: WallpaperComposition) => ({
            focalX: clampFocal(prev.focalX + deltaX),
            focalY: clampFocal(prev.focalY + deltaY),
        }));
    };

    const runAction = async (
        action: (composition: WallpaperComposition) => Promise<void> | void,
    ) => {
        setSaving(true);
        try {
            await action(focal);
            onOpenChange(false);
        } catch {
            // Keep dialog open on failure so user does not lose adjustments
        } finally {
            setSaving(false);
        }
    };

    const focalXPercent = `${(focal.focalX * 100).toFixed(1)}%`;
    const focalYPercent = `${(focal.focalY * 100).toFixed(1)}%`;

    const positionMarker = useCallback((element: HTMLDivElement | null) => {
        if (!element) return;
        element.style.left = focalXPercent;
        element.style.top = focalYPercent;
    }, [focalXPercent, focalYPercent]);

    const renderPreviewCard = (
        variant: "desktop" | "mobile",
        icon: ReactNode,
        label: string,
        showCoverBand = false,
    ) => (
        <div
            className={`wallpaper-composition-preview-card wallpaper-composition-preview-card--${variant}`}
        >
            <div className="wallpaper-composition-preview-card__header">
                {icon}
                <span>{label}</span>
            </div>
            <div
                className={`wallpaper-preview-container wallpaper-preview-container--${variant}`}
                data-testid={`wallpaper-preview-${variant}`}
                tabIndex={0}
                role="slider"
                aria-label={`${label} 壁纸预览与构图焦点调整`}
                aria-describedby={focalHintId}
                aria-valuenow={Math.round(focal.focalX * 100)}
                aria-valuetext={`X: ${focalXPercent}, Y: ${focalYPercent}`}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onKeyDown={handleKeyDown}
            >
                <WallpaperSurface
                    source={source}
                    presentation={effectivePresentation}
                    embedded
                />
                {showCoverBand && (
                    <div
                        className="wallpaper-cover-band"
                        data-testid="wallpaper-cover-band"
                        aria-hidden="true"
                    />
                )}
                <div
                    ref={positionMarker}
                    className="wallpaper-focal-marker"
                    data-testid={showCoverBand
                        ? "wallpaper-focal-marker"
                        : undefined}
                >
                    <div className="wallpaper-focal-marker__ring" />
                    <div className="wallpaper-focal-marker__dot" />
                </div>
            </div>
        </div>
    );

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="wallpaper-composition-dialog"
                data-testid="wallpaper-preview-dialog"
            >
                <DialogHeader>
                    <DialogTitle>调整构图</DialogTitle>
                    <DialogDescription>
                        拖动或用方向键调整焦点，预览不同屏幕的裁切。
                    </DialogDescription>
                </DialogHeader>

                <div className="wallpaper-composition-toolbar">
                    <div className="wallpaper-composition-readout">
                        <span>焦点</span>
                        <code>X: {focalXPercent} · Y: {focalYPercent}</code>
                    </div>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setFocal(DEFAULT_WALLPAPER_COMPOSITION)}
                        data-testid="wallpaper-focal-reset-btn"
                    >
                        <RotateCcw size="1em" className="icon-sm" />
                        <span>重置居中</span>
                    </Button>
                </div>

                <p
                    id={focalHintId}
                    className="wallpaper-composition-hint"
                    data-testid="wallpaper-focal-hint"
                >
                    桌面预览中的标记区域为搜索框与应用位置，建议将画面主体避开该区域。
                </p>

                <div className="wallpaper-composition-previews">
                    {renderPreviewCard(
                        "desktop",
                        <Monitor size="1em" className="icon-md" />,
                        "桌面 16:9",
                        true,
                    )}
                    {renderPreviewCard(
                        "mobile",
                        <Smartphone size="1em" className="icon-md" />,
                        "手机 9:19.5",
                    )}
                </div>

                <DialogFooter>
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                        disabled={saving}
                    >
                        取消
                    </Button>
                    {!isCurrent && onSetAsCurrent && (
                        <Button
                            type="button"
                            variant="default"
                            onClick={() => void runAction(onSetAsCurrent)}
                            disabled={saving}
                            data-testid="wallpaper-preview-apply-btn"
                        >
                            设为当前壁纸
                        </Button>
                    )}
                    <Button
                        type="button"
                        variant={isCurrent ? "default" : "outline"}
                        onClick={() => void runAction(onSaveComposition)}
                        disabled={saving}
                        data-testid="wallpaper-preview-save-btn"
                    >
                        {isCurrent ? "保存构图" : "仅保存构图"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
