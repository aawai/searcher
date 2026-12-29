import { useEffect, useState } from "react";
import { useAiAccess } from "../ask/ai-access.tsx";
import { RotateCcw } from "lucide-react";
import type {
    AiModelDto,
    DiscoveryMode,
    NativeWebSearchMode,
    UpdateModelInput,
} from "@shared/ai/types.ts";
import {
    CANONICAL_REASONING_EFFORTS,
    NATIVE_WEB_SEARCH_MODES,
    type ReasoningEffort,
    type ReasoningOverride,
    recommendNativeWebSearchMode,
} from "@shared/ai/model-capabilities.ts";
import { CapabilityChecks } from "./CapabilityChecks.tsx";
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
    getReasoningEffortLabel,
    resolveInitialReasoningConfig,
    toggleReasoningLevel,
} from "./ai-settings-helpers.ts";

const NATIVE_SEARCH_LABELS: Readonly<Record<NativeWebSearchMode, string>> = {
    disabled: "关闭",
    openai_responses: "OpenAI Responses",
    gemini_native: "Gemini 原生",
};

interface ReasoningConfigDialogProps {
    open: boolean;
    model: AiModelDto | null;
    providerDiscoveryMode?: DiscoveryMode;
    recipient?: string;
    working: boolean;
    onClose: () => void;
    onRefresh: () => Promise<void>;
    onSave: (
        modelId: string,
        override: ReasoningOverride | undefined,
        nativeWebSearchMode: NativeWebSearchMode,
        declarations: UpdateModelInput,
    ) => Promise<string | null>;
    onRevert: (modelId: string) => Promise<string | null>;
}

export function ReasoningConfigDialog({
    open,
    model,
    providerDiscoveryMode,
    recipient,
    working,
    onClose,
    onRefresh,
    onSave,
    onRevert,
}: ReasoningConfigDialogProps) {
    const can = useAiAccess();
    const writable = can("models", "write");
    const [manualReasoningEnabled, setManualReasoningEnabled] = useState(false);
    const [selectedLevels, setSelectedLevels] = useState<ReasoningEffort[]>([
        ...DEFAULT_REASONING_LEVELS,
    ]);
    const [defaultLevel, setDefaultLevel] = useState<ReasoningEffort | null>(
        "medium",
    );
    const [nativeWebSearchMode, setNativeWebSearchMode] =
        useState<NativeWebSearchMode>("disabled");
    const [declarations, setDeclarations] = useState<UpdateModelInput>({});
    const [testing, setTesting] = useState(false);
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
        setNativeWebSearchMode(model.nativeWebSearchMode ?? "disabled");
        setDeclarations({
            supportsText: model.supportsText,
            supportsVision: model.supportsVision,
            supportsTools: model.supportsTools,
            supportsImageGeneration: !!model.supportsImageGeneration,
            supportsImageEditing: !!model.supportsImageEditing,
            imageProtocol: model.imageProtocol ?? "openai",
        });
        setError("");
    }, [model]);

    function handleClose() {
        if (working || testing) return;
        setError("");
        onClose();
    }

    function handleToggleLevel(level: ReasoningEffort) {
        const next = toggleReasoningLevel(selectedLevels, defaultLevel, level);
        setSelectedLevels(next.levels);
        setDefaultLevel(next.defaultLevel);
    }

    const initialReasoning = model
        ? resolveInitialReasoningConfig(model)
        : null;
    const changedReasoning =
        initialReasoning &&
        (initialReasoning.enabled !== manualReasoningEnabled ||
            initialReasoning.defaultLevel !== defaultLevel ||
            initialReasoning.levels.join() !== selectedLevels.join());
    const declarationChanges = Object.fromEntries(
        Object.entries(declarations).filter(
            ([key, value]) => value !== model?.[key as keyof AiModelDto],
        ),
    );
    const dirty =
        !!changedReasoning ||
        Object.keys(declarationChanges).length > 0 ||
        nativeWebSearchMode !== (model?.nativeWebSearchMode ?? "disabled");

    async function handleSave() {
        if (!writable || !model || working || testing) return;
        setError("");
        const override = buildReasoningOverride(
            manualReasoningEnabled,
            selectedLevels,
            defaultLevel,
        );
        const err = await onSave(
            model.id,
            changedReasoning ? override : undefined,
            nativeWebSearchMode,
            declarationChanges,
        );
        if (err) {
            setError(err);
        }
    }

    async function handleRevert() {
        if (!writable || !model || working || testing) return;
        setError("");
        const err = await onRevert(model.id);
        if (err) {
            setError(err);
        }
    }

    const recommendedMode = model
        ? recommendNativeWebSearchMode(model.modelId, providerDiscoveryMode)
        : null;

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) handleClose();
            }}
        >
            <DialogContent
                aria-label="模型能力设置"
                className="max-h-[85dvh] overflow-y-auto"
            >
                <DialogHeader>
                    <DialogTitle>模型能力设置</DialogTitle>
                    <DialogDescription>
                        {model ? model.displayName : ""}
                    </DialogDescription>
                </DialogHeader>
                {model && (
                    <div className="model-config-dialog-body grid gap-4">
                        <div className="grid grid-cols-2 gap-x-3">
                            {(
                                [
                                    ["supportsText", "对话"],
                                    ["supportsVision", "支持视觉（图片输入）"],
                                    ["supportsTools", "工具调用"],
                                    ["supportsImageGeneration", "生成图片"],
                                    ["supportsImageEditing", "编辑图片"],
                                ] as const
                            ).map(([key, label]) => (
                                <div
                                    className="flex items-center gap-3 min-h-11"
                                    key={key}
                                >
                                    <Checkbox
                                        id={"manual-" + key}
                                        checked={!!declarations[key]}
                                        disabled={!writable || working || testing}
                                        aria-label={label}
                                        onCheckedChange={(checked) =>
                                            setDeclarations((old) => ({
                                                ...old,
                                                [key]: checked,
                                            }))
                                        }
                                    />
                                    <label
                                        htmlFor={"manual-" + key}
                                        className="font-medium cursor-pointer"
                                    >
                                        {label}
                                    </label>
                                </div>
                            ))}
                        </div>
                        {(declarations.supportsImageGeneration ||
                            declarations.supportsImageEditing) && (
                            <FormField label="图片协议">
                                <Select
                                    value={
                                        declarations.imageProtocol ?? "openai"
                                    }
                                    disabled={!writable || working || testing}
                                    items={[
                                        {
                                            value: "openai",
                                            label: "OpenAI Images",
                                        },
                                        { value: "gemini", label: "Gemini" },
                                    ]}
                                    onValueChange={(value) => {
                                        if (
                                            value === "openai" ||
                                            value === "gemini"
                                        )
                                            setDeclarations((old) => ({
                                                ...old,
                                                imageProtocol: value,
                                            }));
                                    }}
                                >
                                    <SelectTrigger aria-label="图片协议">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="openai">
                                            OpenAI Images
                                        </SelectItem>
                                        <SelectItem value="gemini">
                                            Gemini
                                        </SelectItem>
                                    </SelectContent>
                                </Select>
                            </FormField>
                        )}
                        <div className="reasoning-toggle-row flex items-center gap-3">
                            <Checkbox
                                id="manual-reasoning-toggle"
                                checked={manualReasoningEnabled}
                                disabled={!writable || working || testing}
                                aria-label="开启该模型的推理能力"
                                onCheckedChange={setManualReasoningEnabled}
                            />
                            <label
                                htmlFor="manual-reasoning-toggle"
                                className="reasoning-toggle-label font-medium cursor-pointer"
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
                                    <div className="reasoning-levels-grid grid gap-x-3 gap-y-1">
                                        {CANONICAL_REASONING_EFFORTS.map(
                                            (effort) => (
                                                <label
                                                    key={effort}
                                                    className="reasoning-level-item flex items-center gap-2 min-h-[var(--control-compact-height)] cursor-pointer"
                                                >
                                                    <Checkbox
                                                        aria-label={getReasoningEffortLabel(
                                                            effort,
                                                        )}
                                                        checked={selectedLevels.includes(
                                                            effort,
                                                        )}
                                                        disabled={
                                                            !writable || working || testing
                                                        }
                                                        onCheckedChange={() =>
                                                            handleToggleLevel(
                                                                effort,
                                                            )
                                                        }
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
                                        items={selectedLevels.map((lvl) => ({
                                            value: lvl,
                                            label: getReasoningEffortLabel(lvl),
                                        }))}
                                        value={
                                            selectedLevels.length > 0
                                                ? defaultLevel
                                                : null
                                        }
                                        disabled={
                                            !writable || working || testing ||
                                            selectedLevels.length === 0
                                        }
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
                                            <SelectValue placeholder="先选择强度" />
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
                        <FormFields>
                            <FormField
                                label="原生联网搜索"
                                labelFor="ai-native-web-search-mode"
                                hint={
                                    recommendedMode
                                        ? `推荐：${NATIVE_SEARCH_LABELS[recommendedMode]}，无需外置搜索源`
                                        : undefined
                                }
                            >
                                <div className="native-search-row flex items-center gap-2 [&>:first-child]:flex-auto [&>:first-child]:min-w-0">
                                    <Select
                                        items={NATIVE_WEB_SEARCH_MODES.map(
                                            (mode) => ({
                                                value: mode,
                                                label: NATIVE_SEARCH_LABELS[
                                                    mode
                                                ],
                                            }),
                                        )}
                                        value={nativeWebSearchMode}
                                        disabled={!writable || working || testing}
                                        onValueChange={(next) => {
                                            if (next) {
                                                setNativeWebSearchMode(
                                                    next as NativeWebSearchMode,
                                                );
                                            }
                                        }}
                                    >
                                        <SelectTrigger
                                            id="ai-native-web-search-mode"
                                            aria-label="原生联网协议"
                                        >
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {NATIVE_WEB_SEARCH_MODES.map(
                                                (mode) => (
                                                    <SelectItem
                                                        key={mode}
                                                        value={mode}
                                                    >
                                                        {
                                                            NATIVE_SEARCH_LABELS[
                                                                mode
                                                            ]
                                                        }
                                                    </SelectItem>
                                                ),
                                            )}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </FormField>
                        </FormFields>
                        {dirty && writable && can("models", "send") && (
                            <p className="text-sm">保存更改后即可验证。</p>
                        )}
                        <CapabilityChecks
                            recipient={recipient}
                            model={model}
                            busy={working || testing || dirty}
                            onBusy={setTesting}
                            onRefresh={onRefresh}
                        />
                        {error && (
                            <StatusBanner tone="error">{error}</StatusBanner>
                        )}
                        <div className="model-config-actions flex flex-wrap items-center justify-between gap-2 [&>.button--ghost:first-child]:-ms-3">
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={!writable || working || testing}
                                onClick={() => void handleRevert()}
                            >
                                <RotateCcw size="1em" className="icon-sm" />
                                <span>恢复默认</span>
                            </Button>
                            <div className="model-config-action-group flex flex-wrap justify-end gap-2">
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={working || testing}
                                    onClick={handleClose}
                                >
                                    {writable ? "取消" : "关闭"}
                                </Button>
                                <Button
                                    type="button"
                                    variant="default"
                                    onClick={() => void handleSave()}
                                    disabled={
                                        !writable || working || testing ||
                                        (manualReasoningEnabled &&
                                            selectedLevels.length === 0)
                                    }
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
