import { type FormEvent, useEffect, useRef, useState } from "react";
import type { DocumentSettingsDto } from "@shared/documents.ts";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
import { api, json } from "../../lib/api.ts";
import {
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { DEFAULT_PAPER_SETTINGS } from "./paper.ts";

export interface DocumentPaperSettingsDialogProps {
    documentId: string;
    settings: DocumentSettingsDto | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSaved: (settings: DocumentSettingsDto) => void;
}

const MARGIN_PRESETS = [
    { key: "standard", label: "标准 20 mm", mm: 20 },
    { key: "narrow", label: "窄 12.7 mm", mm: 12.7 },
    { key: "wide", label: "宽 25.4 mm", mm: 25.4 },
] as const;

type MarginSide = "top" | "right" | "bottom" | "left";
type Margins = Record<MarginSide, number>;

const MARGIN_FIELDS: readonly { side: MarginSide; label: string }[] = [
    { side: "top", label: "上边距" },
    { side: "right", label: "右边距" },
    { side: "bottom", label: "下边距" },
    { side: "left", label: "左边距" },
];

const marginsFrom = (settings: DocumentSettingsDto | null): Margins => {
    const s = settings ?? DEFAULT_PAPER_SETTINGS;
    return {
        top: s.marginTopMm,
        right: s.marginRightMm,
        bottom: s.marginBottomMm,
        left: s.marginLeftMm,
    };
};

const isValidMargin = (value: number) =>
    Number.isFinite(value) && value >= 5 && value <= 50;

export function DocumentPaperSettingsDialog({
    documentId,
    settings,
    open,
    onOpenChange,
    onSaved,
}: DocumentPaperSettingsDialogProps) {
    const [paperSize, setPaperSize] = useState<"a4" | "letter">(
        settings?.paperSize ?? DEFAULT_PAPER_SETTINGS.paperSize,
    );
    const [orientation, setOrientation] = useState<"portrait" | "landscape">(
        settings?.orientation ?? DEFAULT_PAPER_SETTINGS.orientation,
    );
    const [margins, setMargins] = useState<Margins>(() =>
        marginsFrom(settings)
    );
    const [invalidSides, setInvalidSides] = useState<readonly MarginSide[]>([]);
    const marginInputs = useRef<Partial<Record<MarginSide, HTMLInputElement>>>(
        {},
    );
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        setPaperSize(settings?.paperSize ?? DEFAULT_PAPER_SETTINGS.paperSize);
        setOrientation(
            settings?.orientation ?? DEFAULT_PAPER_SETTINGS.orientation,
        );
        setMargins(marginsFrom(settings));
        setInvalidSides([]);
        setError(null);
    }, [settings]);

    const activePreset =
        MARGIN_PRESETS.find(({ mm }) =>
            margins.top === mm && margins.right === mm &&
            margins.bottom === mm && margins.left === mm
        )?.key ?? null;

    const applyPreset = (mm: number) => {
        setMargins({ top: mm, right: mm, bottom: mm, left: mm });
        setInvalidSides([]);
        setError(null);
    };

    const setMargin = (side: MarginSide, raw: string) => {
        const parsed = parseFloat(raw);
        setMargins((cur) => ({
            ...cur,
            [side]: Number.isFinite(parsed) ? parsed : 0,
        }));
        setInvalidSides((cur) => cur.filter((s) => s !== side));
        setError(null);
    };

    const handleSubmit = async (e?: FormEvent) => {
        e?.preventDefault();
        const invalid = MARGIN_FIELDS
            .map(({ side }) => side)
            .filter((side) => !isValidMargin(margins[side]));
        setInvalidSides(invalid);
        if (invalid.length > 0) {
            marginInputs.current[invalid[0]]?.focus();
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            const saved = await api<DocumentSettingsDto>(
                `/api/documents/${encodeURIComponent(documentId)}/settings`,
                json("PUT", {
                    paperSize,
                    orientation,
                    marginTopMm: margins.top,
                    marginRightMm: margins.right,
                    marginBottomMm: margins.bottom,
                    marginLeftMm: margins.left,
                }),
            );
            onSaved(saved);
            onOpenChange(false);
        } catch (err) {
            setError(
                err instanceof Error ? err.message : "保存设置失败，请重试",
            );
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="document-paper-dialog" surface="grouped">
                <DialogHeader>
                    <DialogTitle>纸张与打印设置</DialogTitle>
                    <DialogDescription>
                        仅影响此笔记的分页与打印。
                    </DialogDescription>
                </DialogHeader>
                <div className="document-paper-settings">
                    {error && (
                        <StatusBanner tone="error" density="compact">
                            {error}
                        </StatusBanner>
                    )}
                    <form
                        noValidate
                        onSubmit={handleSubmit}
                        className="document-paper-form"
                    >
                        <SettingsGroup>
                            <SettingsRow title="纸张规格">
                                <RadioGroup
                                    id="paper-size-select"
                                    variant="segmented"
                                    aria-label="纸张规格"
                                    value={paperSize}
                                    disabled={submitting}
                                    onValueChange={(next) =>
                                        setPaperSize(next as "a4" | "letter")}
                                >
                                    <RadioGroupItem value="a4">
                                        A4
                                    </RadioGroupItem>
                                    <RadioGroupItem value="letter">
                                        US Letter
                                    </RadioGroupItem>
                                </RadioGroup>
                            </SettingsRow>
                            <SettingsRow title="版面方向">
                                <RadioGroup
                                    id="paper-orientation-select"
                                    variant="segmented"
                                    aria-label="版面方向"
                                    value={orientation}
                                    disabled={submitting}
                                    onValueChange={(next) =>
                                        setOrientation(
                                            next as "portrait" | "landscape",
                                        )}
                                >
                                    <RadioGroupItem value="portrait">
                                        纵向
                                    </RadioGroupItem>
                                    <RadioGroupItem value="landscape">
                                        横向
                                    </RadioGroupItem>
                                </RadioGroup>
                            </SettingsRow>
                        </SettingsGroup>

                        <SettingsGroup
                            title="页边距"
                            headingLevel={3}
                            footer="每边 5–50 mm。"
                        >
                            <SettingsRow title="预设">
                                {MARGIN_PRESETS.map(({ key, label, mm }) => (
                                    <Button
                                        key={key}
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        aria-pressed={activePreset === key}
                                        disabled={submitting}
                                        onClick={() => applyPreset(mm)}
                                    >
                                        {label}
                                    </Button>
                                ))}
                            </SettingsRow>
                            {MARGIN_FIELDS.map(({ side, label }) => {
                                const id = `margin-${side}-input`;
                                const invalid = invalidSides.includes(side);
                                const value = margins[side];
                                return (
                                    <SettingsRow
                                        key={side}
                                        title={label}
                                        labelFor={id}
                                        message={invalid
                                            ? (
                                                <span role="alert">
                                                    {`${label}须在 5–50 mm 之间`}
                                                </span>
                                            )
                                            : undefined}
                                        messageId={`${id}-error`}
                                        invalid={invalid}
                                    >
                                        <Input
                                            ref={(
                                                node: HTMLInputElement | null,
                                            ) => {
                                                if (node) {
                                                    marginInputs.current[side] =
                                                        node;
                                                }
                                            }}
                                            id={id}
                                            type="number"
                                            min={5}
                                            max={50}
                                            step="any"
                                            disabled={submitting}
                                            aria-invalid={invalid || undefined}
                                            aria-describedby={invalid
                                                ? `${id}-error`
                                                : undefined}
                                            value={Number.isFinite(value)
                                                ? value
                                                : ""}
                                            onChange={(e) =>
                                                setMargin(side, e.target.value)}
                                        />
                                        <span>mm</span>
                                    </SettingsRow>
                                );
                            })}
                        </SettingsGroup>

                        <DialogFooter>
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={submitting}
                                onClick={() => onOpenChange(false)}
                            >
                                取消
                            </Button>
                            <Button
                                type="submit"
                                variant="default"
                                disabled={submitting}
                            >
                                {submitting ? "保存中…" : "保存"}
                            </Button>
                        </DialogFooter>
                    </form>
                </div>
            </DialogContent>
        </Dialog>
    );
}
