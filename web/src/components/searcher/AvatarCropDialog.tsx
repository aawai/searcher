import { useEffect, useState } from "react";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import {
    createImageCropperController,
    type ImageCrop,
    ImageCropper,
    ImageCropperImage,
    ImageCropperSelection,
    ImageCropperViewport,
} from "@ui-sdk/react/image-cropper";
import { type AvatarCrop, normalizeAvatarCrop } from "@shared/avatar.ts";
import { Button } from "../ui/button.tsx";
import {
    Dialog,
    DialogBackdrop,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogPopup,
    DialogPortal,
    DialogTitle,
} from "../ui/dialog.tsx";
import { Slider } from "../ui/slider.tsx";
import { StatusBanner } from "./semantic.tsx";
import {
    AVATAR_CROP_MAX_ZOOM,
    AVATAR_CROP_MIN_ZOOM,
    clampAvatarZoom,
} from "./avatar-crop.ts";
import "./avatar-crop.css";

const PREVIEW_SIZE = 56;

function imageCropToAvatarCrop(
    crop: Required<ImageCrop>,
    naturalWidth: number,
    naturalHeight: number,
): AvatarCrop {
    const minDim = Math.max(1, Math.min(naturalWidth, naturalHeight));
    return normalizeAvatarCrop(
        {
            x: crop.x / naturalWidth,
            y: crop.y / naturalHeight,
            size: crop.width / minDim,
        },
        naturalWidth,
        naturalHeight,
    );
}

function avatarCropToImageCrop(
    crop: AvatarCrop,
    naturalWidth: number,
    naturalHeight: number,
): ImageCrop {
    const normalized = normalizeAvatarCrop(crop, naturalWidth, naturalHeight);
    const minDim = Math.max(1, Math.min(naturalWidth, naturalHeight));
    const side = normalized.size * minDim;
    return {
        x: normalized.x * naturalWidth,
        y: normalized.y * naturalHeight,
        width: side,
        height: side,
    };
}

export interface AvatarCropDialogProps {
    open: boolean;
    mode: "upload" | "recrop";
    imageUrl: string | null;
    initialCrop?: AvatarCrop | null;
    saving: boolean;
    error?: string;
    onOpenChange: (open: boolean) => void;
    onConfirm: (crop: AvatarCrop) => void | Promise<void>;
}

export function AvatarCropDialog({
    open,
    mode,
    imageUrl,
    initialCrop,
    saving,
    error,
    onOpenChange,
    onConfirm,
}: AvatarCropDialogProps) {
    const [cropper] = useState(() => createImageCropperController());
    const [naturalSize, setNaturalSize] = useState<
        { width: number; height: number } | null
    >(null);
    const [currentCrop, setCurrentCrop] = useState<Required<ImageCrop> | null>(
        null,
    );
    const [zoom, setZoom] = useState(AVATAR_CROP_MIN_ZOOM);

    useEffect(() => {
        if (!open) {
            setNaturalSize(null);
            setCurrentCrop(null);
            setZoom(AVATAR_CROP_MIN_ZOOM);
        }
    }, [open, imageUrl]);

    const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
        const img = e.currentTarget;
        const width = img.naturalWidth;
        const height = img.naturalHeight;
        if (width < 1 || height < 1) return;
        setNaturalSize({ width, height });
        if (initialCrop) {
            cropper.setCrop(avatarCropToImageCrop(initialCrop, width, height));
        }
    };

    const applyZoom = (nextZoom: number) => {
        const clamped = clampAvatarZoom(nextZoom);
        cropper.setZoom(clamped);
        setZoom(clamped);
    };

    const handleReset = () => {
        if (!naturalSize) return;
        const side = Math.min(naturalSize.width, naturalSize.height);
        cropper.setCrop({
            x: (naturalSize.width - side) / 2,
            y: (naturalSize.height - side) / 2,
            width: side,
            height: side,
        });
        setZoom(AVATAR_CROP_MIN_ZOOM);
    };

    const handleSubmit = () => {
        if (!naturalSize || !currentCrop || saving) return;
        const crop = imageCropToAvatarCrop(
            currentCrop,
            naturalSize.width,
            naturalSize.height,
        );
        void onConfirm(crop);
    };

    const previewStyle = naturalSize && currentCrop && currentCrop.width > 0
        ? (() => {
            const scale = PREVIEW_SIZE / currentCrop.width;
            return {
                width: `${naturalSize.width * scale}px`,
                height: `${naturalSize.height * scale}px`,
                left: `${-currentCrop.x * scale}px`,
                top: `${-currentCrop.y * scale}px`,
            };
        })()
        : null;

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next && saving) return;
                onOpenChange(next);
            }}
        >
            <DialogPortal>
                <DialogBackdrop />
                <DialogPopup className="avatar-crop-dialog">
                    <DialogHeader>
                        <DialogTitle>裁剪头像</DialogTitle>
                        <DialogDescription>
                            拖动或缩放调整显示区域，原图会自动保留。
                        </DialogDescription>
                    </DialogHeader>

                    <ImageCropper
                        className="avatar-crop-workspace flex flex-col items-center gap-4 my-4"
                        aria-label="头像裁剪区域，支持拖动、滚轮缩放或方向键微调位置"
                        src={imageUrl ?? undefined}
                        mode="frame"
                        aspectRatio={1}
                        shape="circle"
                        maxZoom={AVATAR_CROP_MAX_ZOOM}
                        disabled={saving}
                        controller={cropper}
                        onCropChange={(nextCrop) => {
                            setCurrentCrop(nextCrop);
                            const nextZoom = cropper.getZoom();
                            if (Number.isFinite(nextZoom)) {
                                setZoom(clampAvatarZoom(nextZoom));
                            }
                        }}
                    >
                        <ImageCropperViewport className="avatar-crop-stage relative aspect-square overflow-hidden rounded-[var(--radius)] cursor-grab touch-none select-none outline-none">
                            <ImageCropperImage
                                alt="待裁剪头像"
                                onLoad={handleImageLoad}
                            />
                            <ImageCropperSelection className="avatar-crop-mask absolute inset-0 pointer-events-none" />
                        </ImageCropperViewport>

                        <div className="avatar-crop-controls flex flex-col gap-3 w-full">
                            <div className="avatar-crop-preview-row flex items-center gap-3 px-3 py-2 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)]">
                                <div
                                    className="avatar-crop-preview relative flex-none overflow-hidden rounded-[var(--radius-pill)]"
                                    aria-hidden="true"
                                >
                                    {imageUrl && previewStyle && (
                                        <img
                                            src={imageUrl}
                                            alt=""
                                            className="avatar-crop-preview-image absolute max-w-none max-h-none pointer-events-none select-none"
                                            draggable={false}
                                            style={previewStyle}
                                        />
                                    )}
                                </div>
                            </div>

                            <div className="avatar-crop-zoom-row flex items-center gap-2 [&_.slider]:flex-1 [&_.slider]:min-w-0">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label="缩小"
                                    disabled={!naturalSize || saving ||
                                        zoom <= AVATAR_CROP_MIN_ZOOM}
                                    onClick={() => applyZoom(zoom - 0.25)}
                                >
                                    <ZoomOut
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                                <Slider
                                    aria-label="缩放比例"
                                    min={AVATAR_CROP_MIN_ZOOM}
                                    max={AVATAR_CROP_MAX_ZOOM}
                                    step={0.01}
                                    value={zoom}
                                    disabled={!naturalSize || saving}
                                    onValueChange={(value) => {
                                        const next = Array.isArray(value)
                                            ? value[0]
                                            : value;
                                        if (typeof next === "number") {
                                            applyZoom(next);
                                        }
                                    }}
                                />
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label="放大"
                                    disabled={!naturalSize || saving ||
                                        zoom >= AVATAR_CROP_MAX_ZOOM}
                                    onClick={() => applyZoom(zoom + 0.25)}
                                >
                                    <ZoomIn
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={!naturalSize || saving}
                                    onClick={handleReset}
                                >
                                    <RotateCcw
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>重置</span>
                                </Button>
                            </div>
                        </div>
                    </ImageCropper>

                    {error && <StatusBanner tone="error">{error}</StatusBanner>}

                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={saving}
                            onClick={() => onOpenChange(false)}
                        >
                            取消
                        </Button>
                        <Button
                            type="button"
                            variant="default"
                            disabled={!naturalSize || !currentCrop || saving}
                            onClick={handleSubmit}
                        >
                            {saving
                                ? "保存中…"
                                : mode === "recrop"
                                ? "保存"
                                : "设为头像"}
                        </Button>
                    </DialogFooter>
                </DialogPopup>
            </DialogPortal>
        </Dialog>
    );
}
