import { type FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import type { DocumentSettingsDto } from "@shared/documents.ts";
import { WindowDrawer } from "../../components/ui/window-drawer.tsx";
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
import {
    DEFAULT_PAPER_SETTINGS,
    type UpdateDocumentSettingsInput,
} from "./paper.ts";

export interface DocumentPaperSettingsDialogProps {
    documentId: string;
    session: object;
    settings: DocumentSettingsDto | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSaved: (settings: DocumentSettingsDto) => void;
    onPreview?: (draft: UpdateDocumentSettingsInput | null) => void;
}

const MARGIN_PRESETS = [
    { key: "standard", label: "标准", mm: 20 },
    { key: "narrow", label: "窄", mm: 12.7 },
    { key: "wide", label: "宽", mm: 25.4 },
] as const;

type MarginSide = "top" | "right" | "bottom" | "left";
type Margins = Record<MarginSide, number>;

const MARGIN_FIELDS: readonly { side: MarginSide; label: string }[] = [
    { side: "top", label: "上" },
    { side: "right", label: "右" },
    { side: "bottom", label: "下" },
    { side: "left", label: "左" },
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
    session,
    settings,
    open,
    onOpenChange,
    onSaved,
    onPreview,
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
    const wasOpenRef = useRef(false);
    const dirtyRef = useRef(false);
    const onPreviewRef = useCommittedRef(onPreview);
    const generation = useRef(0);
    useLayoutEffect(() => {
        setSubmitting(false);
        dirtyRef.current = false;
        return () => { generation.current++; };
    }, [session, open]);

    useEffect(() => {
        const justOpened = open && !wasOpenRef.current;
        wasOpenRef.current = open;
        if (!open) {
            dirtyRef.current = false;
            return;
        }
        if (justOpened || !dirtyRef.current) {
            setPaperSize(
                settings?.paperSize ?? DEFAULT_PAPER_SETTINGS.paperSize,
            );
            setOrientation(
                settings?.orientation ?? DEFAULT_PAPER_SETTINGS.orientation,
            );
            setMargins(marginsFrom(settings));
            setInvalidSides([]);
            setError(null);
            dirtyRef.current = false;
        }
    }, [session, open, settings]);

    useEffect(() => {
        if (!open) {
            onPreviewRef.current?.(null);
            return;
        }
        if (
            dirtyRef.current &&
            isValidMargin(margins.top) &&
            isValidMargin(margins.right) &&
            isValidMargin(margins.bottom) &&
            isValidMargin(margins.left)
        ) {
            onPreviewRef.current?.({
                paperSize,
                orientation,
                marginTopMm: margins.top,
                marginRightMm: margins.right,
                marginBottomMm: margins.bottom,
                marginLeftMm: margins.left,
            });
        }
    }, [open, paperSize, orientation, margins]);

    useEffect(() => {
        return () => {
            onPreviewRef.current?.(null);
        };
    }, []);

    const activePreset =
        MARGIN_PRESETS.find(({ mm }) =>
            margins.top === mm && margins.right === mm &&
            margins.bottom === mm && margins.left === mm
        )?.key ?? null;

    const applyPreset = (mm: number) => {
        dirtyRef.current = true;
        setMargins({ top: mm, right: mm, bottom: mm, left: mm });
        setInvalidSides([]);
        setError(null);
    };

    const setMargin = (side: MarginSide, raw: string) => {
        dirtyRef.current = true;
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
        if (!documentId) return;
        const invalid = MARGIN_FIELDS
            .map(({ side }) => side)
            .filter((side) => !isValidMargin(margins[side]));
        setInvalidSides(invalid);
        if (invalid.length > 0) {
            marginInputs.current[invalid[0]]?.focus();
            return;
        }
        const owner = generation.current;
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
            if (generation.current !== owner) return;
            onSaved(saved);
            onOpenChange(false);
        } catch (err) {
            if (generation.current !== owner) return;
            setError(
                err instanceof Error ? err.message : "保存设置失败，请重试",
            );
        } finally {
            if (generation.current === owner) setSubmitting(false);
        }
    };

    return (
        <WindowDrawer
            open={open}
            onOpenChange={(next) => {
                if (!submitting) onOpenChange(next);
            }}
            side="right"
            width="min(340px, 88cqi)"
            label="页面设置"
            title="页面设置"
            dataAttributes={{ "data-notes-drawer": "paper-settings" }}
            bodyClassName="gap-[var(--space-4)] bg-[var(--surface-grouped-canvas)]"
            footer={
                <>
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
                        form="document-paper-settings-form"
                        variant="default"
                        disabled={submitting || !documentId}
                    >
                        {submitting ? "保存中…" : "保存"}
                    </Button>
                </>
            }
        >
            {error && (
                <StatusBanner tone="error" density="compact">
                    {error}
                </StatusBanner>
            )}
            <form
                id="document-paper-settings-form"
                noValidate
                onSubmit={handleSubmit}
                className="document-paper-form flex flex-col gap-[var(--space-4)]"
            >
                        <SettingsGroup>
                            <SettingsRow title="纸张">
                                <RadioGroup
                                    id="paper-size-select"
                                    variant="segmented"
                                    aria-label="纸张规格"
                                    value={paperSize}
                                    disabled={submitting}
                                    onValueChange={(next) => {
                                        dirtyRef.current = true;
                                        setPaperSize(next as "a4" | "letter");
                                    }}
                                >
                                    <RadioGroupItem value="a4">
                                        A4
                                    </RadioGroupItem>
                                    <RadioGroupItem value="letter">
                                        US Letter
                                    </RadioGroupItem>
                                </RadioGroup>
                            </SettingsRow>
                            <SettingsRow title="方向">
                                <RadioGroup
                                    id="paper-orientation-select"
                                    variant="segmented"
                                    aria-label="版面方向"
                                    value={orientation}
                                    disabled={submitting}
                                    onValueChange={(next) => {
                                        dirtyRef.current = true;
                                        setOrientation(
                                            next as "portrait" | "landscape",
                                        );
                                    }}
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
                                                    请输入 5–50 mm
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
            </form>
        </WindowDrawer>
    );
}
