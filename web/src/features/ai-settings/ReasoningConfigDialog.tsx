import { useEffect, useState } from "react";
import { Play, RotateCcw } from "lucide-react";
import type {
    AiModelDto,
    DiscoveryMode,
    NativeWebSearchMode,
    TestWebSearchResultDto,
} from "@shared/ai/types.ts";
import {
    CANONICAL_REASONING_EFFORTS,
    NATIVE_WEB_SEARCH_MODES,
    type ReasoningEffort,
    type ReasoningOverride,
    recommendNativeWebSearchMode,
} from "@shared/ai/model-capabilities.ts";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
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
    working: boolean;
    onClose: () => void;
    onSave: (
        modelId: string,
        override: ReasoningOverride,
        nativeWebSearchMode: NativeWebSearchMode,
        supportsVision: boolean,
    ) => Promise<string | null>;
    onRevert: (modelId: string) => Promise<string | null>;
}

export function ReasoningConfigDialog({
    open,
    model,
    providerDiscoveryMode,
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
    const [nativeWebSearchMode, setNativeWebSearchMode] = useState<
        NativeWebSearchMode
    >("disabled");
    const [supportsVision, setSupportsVision] = useState(false);
    const [testingSearch, setTestingSearch] = useState(false);
    const [searchTestResult, setSearchTestResult] = useState<
        TestWebSearchResultDto | null
    >(null);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!model) {
            setError("");
            setSearchTestResult(null);
            return;
        }
        const initial = resolveInitialReasoningConfig(model);
        setManualReasoningEnabled(initial.enabled);
        setSelectedLevels(initial.levels);
        setDefaultLevel(initial.defaultLevel);
        setNativeWebSearchMode(model.nativeWebSearchMode ?? "disabled");
        setSupportsVision(Boolean(model.supportsVision));
        setSearchTestResult(null);
        setError("");
    }, [model]);

    function handleClose() {
        if (working || testingSearch) return;
        setError("");
        setSearchTestResult(null);
        onClose();
    }

    function handleToggleLevel(level: ReasoningEffort) {
        const next = toggleReasoningLevel(selectedLevels, defaultLevel, level);
        setSelectedLevels(next.levels);
        setDefaultLevel(next.defaultLevel);
    }

    async function handleSave() {
        if (!model || working || testingSearch) return;
        setError("");
        const override = buildReasoningOverride(
            manualReasoningEnabled,
            selectedLevels,
            defaultLevel,
        );
        const err = await onSave(
            model.id,
            override,
            nativeWebSearchMode,
            supportsVision,
        );
        if (err) {
            setError(err);
        }
    }

    async function handleTestNativeSearch() {
        if (!model || working || testingSearch) return;
        if (nativeWebSearchMode === "disabled") return;
        setTestingSearch(true);
        setSearchTestResult(null);
        setError("");
        try {
            const res = await api<TestWebSearchResultDto>(
                `/api/ai/models/${encodeURIComponent(model.id)}/test-web-search`,
                json("POST", { mode: nativeWebSearchMode }),
            );
            setSearchTestResult(res);
        } catch (err) {
            setSearchTestResult({
                ok: false,
                mode: nativeWebSearchMode,
                latencyMs: 0,
                resultCount: 0,
                message: errorMessage(err),
            });
        } finally {
            setTestingSearch(false);
        }
    }

    async function handleRevert() {
        if (!model || working || testingSearch) return;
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
            <DialogContent aria-label="推理设置">
                <DialogHeader>
                    <DialogTitle>模型能力设置</DialogTitle>
                    <DialogDescription>
                        {model ? model.displayName : ""}
                    </DialogDescription>
                </DialogHeader>
                {model && (
                    <div className="model-config-dialog-body grid gap-4">
                        <div className="reasoning-toggle-row flex items-center gap-3">
                            <Checkbox
                                id="manual-vision-toggle"
                                checked={supportsVision}
                                disabled={working}
                                aria-label="支持视觉（图片输入）"
                                onCheckedChange={setSupportsVision}
                            />
                            <label
                                htmlFor="manual-vision-toggle"
                                className="reasoning-toggle-label font-medium cursor-pointer"
                            >
                                支持视觉（图片输入）
                            </label>
                        </div>
                        <div className="reasoning-toggle-row flex items-center gap-3">
                            <Checkbox
                                id="manual-reasoning-toggle"
                                checked={manualReasoningEnabled}
                                disabled={working}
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
                                        items={selectedLevels.map((lvl) => ({
                                            value: lvl,
                                            label: getReasoningEffortLabel(lvl),
                                        }))}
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
                                hint={recommendedMode
                                    ? `推荐：${NATIVE_SEARCH_LABELS[recommendedMode]}，无需外置搜索源`
                                    : undefined}
                            >
                                <div className="native-search-row flex items-center gap-2 [&>:first-child]:flex-auto [&>:first-child]:min-w-0">
                                    <Select
                                        items={NATIVE_WEB_SEARCH_MODES.map(
                                            (mode) => ({
                                                value: mode,
                                                label:
                                                    NATIVE_SEARCH_LABELS[mode],
                                            }),
                                        )}
                                        value={nativeWebSearchMode}
                                        disabled={working || testingSearch}
                                        onValueChange={(next) => {
                                            if (next) {
                                                setNativeWebSearchMode(
                                                    next as NativeWebSearchMode,
                                                );
                                                setSearchTestResult(null);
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
                                                        {NATIVE_SEARCH_LABELS[
                                                            mode
                                                        ]}
                                                    </SelectItem>
                                                ),
                                            )}
                                        </SelectContent>
                                    </Select>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={working || testingSearch ||
                                            nativeWebSearchMode === "disabled"}
                                        onClick={() =>
                                            void handleTestNativeSearch()}
                                    >
                                        <Play
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>
                                            {testingSearch ? "测试中…" : "测试"}
                                        </span>
                                    </Button>
                                </div>
                            </FormField>
                            {searchTestResult && (
                                <StatusBanner
                                    tone={searchTestResult.ok
                                        ? "success"
                                        : "error"}
                                >
                                    {searchTestResult.message}
                                </StatusBanner>
                            )}
                        </FormFields>
                        {error && (
                            <StatusBanner tone="error">
                                {error}
                            </StatusBanner>
                        )}
                        <div className="model-config-actions flex flex-wrap items-center justify-between gap-2 [&>.button--ghost:first-child]:-ms-3">
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={working}
                                onClick={() => void handleRevert()}
                            >
                                <RotateCcw size="1em" className="icon-sm" />
                                <span>恢复默认</span>
                            </Button>
                            <div className="model-config-action-group flex flex-wrap justify-end gap-2">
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
