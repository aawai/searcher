import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import type { AiModelDto } from "../../../../src/features/ai/types.ts";
import {
    CANONICAL_REASONING_EFFORTS,
    type ReasoningEffort,
    type ReasoningOverride,
    resolveEffectiveCapability,
} from "../../../../src/features/ai/model-capabilities.ts";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    FormField,
    FormFields,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import {
    buildReasoningOverride,
    DEFAULT_REASONING_LEVELS,
    getCapabilitySourceLabel,
    getReasoningEffortLabel,
    resolveInitialReasoningConfig,
    toggleReasoningLevel,
} from "./ai-settings-helpers.ts";

interface ReasoningConfigDialogProps {
    open: boolean;
    model: AiModelDto | null;
    working: boolean;
    onClose: () => void;
    onSave: (
        modelId: string,
        override: ReasoningOverride,
    ) => Promise<string | null>;
    onRevert: (modelId: string) => Promise<string | null>;
}

export function ReasoningConfigDialog({
    open,
    model,
    working,
    onClose,
    onSave,
    onRevert,
}: ReasoningConfigDialogProps) {
    const [manualReasoningEnabled, setManualReasoningEnabled] = useState(false);
    const [selectedLevels, setSelectedLevels] = useState<ReasoningEffort[]>([
        ...DEFAULT_REASONING_LEVELS,
    ]);
    const [defaultLevel, setDefaultLevel] = useState<ReasoningEffort | null>(
        "medium",
    );
    const [error, setError] = useState("");

    useEffect(() => {
        if (!model) {
            setError("");
            return;
        }
        const initial = resolveInitialReasoningConfig(model);
        setManualReasoningEnabled(initial.enabled);
        setSelectedLevels(initial.levels);
        setDefaultLevel(initial.defaultLevel);
        setError("");
    }, [model]);

    function handleClose() {
        if (working) return;
        setError("");
        onClose();
    }

    function handleToggleLevel(level: ReasoningEffort) {
        const next = toggleReasoningLevel(selectedLevels, defaultLevel, level);
        setSelectedLevels(next.levels);
        setDefaultLevel(next.defaultLevel);
    }

    async function handleSave() {
        if (!model || working) return;
        setError("");
        const override = buildReasoningOverride(
            manualReasoningEnabled,
            selectedLevels,
            defaultLevel,
        );
        const err = await onSave(model.id, override);
        if (err) {
            setError(err);
        }
    }

    async function handleRevert() {
        if (!model || working) return;
        setError("");
        const err = await onRevert(model.id);
        if (err) {
            setError(err);
        }
    }

    const configuringSource = model
        ? getCapabilitySourceLabel(
            resolveEffectiveCapability(model.metadataJson, model.modelId)
                .source,
        )
        : "";

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) handleClose();
            }}
        >
            <DialogContent aria-label="推理设置">
                <DialogHeader>
                    <DialogTitle>推理设置</DialogTitle>
                    <DialogDescription>
                        {model
                            ? `${model.displayName} · 来源：${configuringSource}`
                            : ""}
                    </DialogDescription>
                </DialogHeader>
                {model && (
                    <div className="model-config-dialog-body">
                        <div className="reasoning-toggle-row">
                            <Checkbox
                                id="manual-reasoning-toggle"
                                checked={manualReasoningEnabled}
                                disabled={working}
                                aria-label="开启该模型的推理能力"
                                onCheckedChange={setManualReasoningEnabled}
                            />
                            <label
                                htmlFor="manual-reasoning-toggle"
                                className="reasoning-toggle-label"
                            >
                                开启推理
                            </label>
                        </div>
                        {manualReasoningEnabled && (
                            <FormFields>
                                <FormField
                                    label="支持的强度"
                                    role="group"
                                    aria-label="支持的强度"
                                >
                                    <div className="reasoning-levels-grid">
                                        {CANONICAL_REASONING_EFFORTS.map(
                                            (effort) => (
                                                <label
                                                    key={effort}
                                                    className="reasoning-level-item"
                                                >
                                                    <Checkbox
                                                        aria-label={getReasoningEffortLabel(
                                                            effort,
                                                        )}
                                                        checked={selectedLevels
                                                            .includes(effort)}
                                                        disabled={working}
                                                        onCheckedChange={() =>
                                                            handleToggleLevel(
                                                                effort,
                                                            )}
                                                    />
                                                    <span>
                                                        {getReasoningEffortLabel(
                                                            effort,
                                                        )}
                                                    </span>
                                                </label>
                                            ),
                                        )}
                                    </div>
                                </FormField>
                                <FormField
                                    label="默认强度"
                                    labelFor="ai-reasoning-default-level"
                                >
                                    <Select
                                        items={Object.fromEntries(
                                            selectedLevels.map((lvl) => [
                                                lvl,
                                                getReasoningEffortLabel(lvl),
                                            ]),
                                        )}
                                        value={selectedLevels.length > 0
                                            ? defaultLevel
                                            : null}
                                        disabled={working ||
                                            selectedLevels.length === 0}
                                        onValueChange={(next) => {
                                            if (next !== null) {
                                                setDefaultLevel(
                                                    next as ReasoningEffort,
                                                );
                                            }
                                        }}
                                    >
                                        <SelectTrigger
                                            id="ai-reasoning-default-level"
                                            aria-label="默认强度"
                                        >
                                            <SelectValue>
                                                {(
                                                    value:
                                                        | ReasoningEffort
                                                        | null,
                                                ) => value &&
                                                        selectedLevels.includes(
                                                            value,
                                                        )
                                                    ? getReasoningEffortLabel(
                                                        value,
                                                    )
                                                    : "请先选择支持的强度"}
                                            </SelectValue>
                                        </SelectTrigger>
                                        <SelectContent>
                                            {selectedLevels.map((lvl) => (
                                                <SelectItem
                                                    key={lvl}
                                                    value={lvl}
                                                >
                                                    {getReasoningEffortLabel(
                                                        lvl,
                                                    )}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </FormField>
                            </FormFields>
                        )}
                        {error && (
                            <StatusBanner tone="error">
                                {error}
                            </StatusBanner>
                        )}
                        <div className="model-config-actions">
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={working}
                                onClick={() => void handleRevert()}
                            >
                                <RotateCcw size="1em" className="icon-sm" />
                                <span>恢复自动发现</span>
                            </Button>
                            <div className="model-config-action-group">
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={working}
                                    onClick={handleClose}
                                >
                                    取消
                                </Button>
                                <Button
                                    type="button"
                                    variant="default"
                                    onClick={() => void handleSave()}
                                    disabled={working ||
                                        (manualReasoningEnabled &&
                                            selectedLevels.length === 0)}
                                >
                                    {working ? "保存中…" : "保存"}
                                </Button>
                            </div>
                        </div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
