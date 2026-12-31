import { CatalogEvidence, connectionDenial, describeChatSuggestion, fieldLabels, protocols } from "./CatalogEvidence.tsx";
import { ModelPricing } from "./ModelPricing.tsx";
import { Input } from "../../components/ui/input.tsx";
import type { PurposeDefaults } from "@shared/ai/capability.ts";
import { useState } from "react";
import { ModelAccessNotice } from "./PurposeDefaultsSettings.tsx";
import { useAiPolicy, useAiScope } from "../ask/ai-access.tsx";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { RotateCcw } from "lucide-react";
import type {
    AiModelDto,
    NativeWebSearchMode,
    UpdateModelInput,
} from "@shared/ai/types.ts";
import {
    CANONICAL_REASONING_EFFORTS,
    NATIVE_WEB_SEARCH_MODES,
    type ReasoningEffort,
    type ReasoningOverride,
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
    getReasoningEffortLabel,
    resolveInitialReasoningConfig,
    toggleReasoningLevel,
} from "./ai-settings-helpers.ts";

const NATIVE_SEARCH_LABELS: Readonly<Record<NativeWebSearchMode, string>> = {
    disabled: "关闭",
    openai_responses: "OpenAI Responses",
    gemini_native: "Gemini 原生",
};

type ResetField = NonNullable<UpdateModelInput["reset"]>;
const resetFields: ResetField[] = ["all", "chat", "vision", "tools", "reasoning", "nativeWebSearch", "imageGeneration", "imageEditing", "imageProtocol"];
interface ReasoningConfigDialogProps {
    defaults?: PurposeDefaults;
    open: boolean;
    model: AiModelDto | null;
    recipient?: string;
    manageable?: boolean;
    /** Only admin backend passes true to expose shared model pricing controls. */
    allowPricing?: boolean;
    sharedUsagePending?: boolean;
    working: boolean;
    onClose: () => void;
    onRefresh: () => Promise<void>;
    onSave: (
        modelId: string,
        override: ReasoningOverride | undefined,
        nativeWebSearchMode: NativeWebSearchMode | undefined,
        declarations: UpdateModelInput,
    ) => Promise<string | null>;
    onRevert: (modelId: string, reset: ResetField) => Promise<string | null>;
}

export function ReasoningConfigDialog(props: ReasoningConfigDialogProps) {
    const scope = useAiScope();
    if (!props.model || !props.open) return null;
    return (
        <ModelEditor
            key={`${scope}:${props.model.id}:${props.model.configurationId ?? ""}`}
            {...props}
            model={props.model}
        />
    );
}

function ModelEditor({
    defaults,
    manageable = true,
    allowPricing = false,
    sharedUsagePending = false,
    open,
    model,
    recipient,
    working,
    onClose,
    onRefresh,
    onSave,
    onRevert,
}: ReasoningConfigDialogProps & { model: AiModelDto }) {
    const { can, authorize } = useAiPolicy();
    const writable = manageable && can("models", "write");
    const currentManager = useCommittedRef(manageable);
    const [reset, setReset] = useState<ResetField>();
    const [alias, setAlias] = useState(model.alias ?? "");
    const [convert, setConvert] = useState(false);
    const protocol = model.protocol ?? "openai-compatible";
    const images = protocol === "gemini" || protocol === "openai-compatible";
    const affected = Object.entries(defaults ?? {}).filter(([, id]) => id === model.id).map(([key]) => fieldLabels[key] ?? key);
    if (model.isDefault) affected.push("服务商默认对话");
    const resetItems = resetFields.filter((field) => field === "all" || model.fields?.[field]?.source === "manual" ||
        (field === "reasoning" && model.reasoningCapabilitySource === "manual") ||
        (field === "nativeWebSearch" && model.nativeWebSearchMode && model.nativeWebSearchMode !== "disabled")
    ).map((value) => ({ value, label: value === "all" ? "全部手动能力" : fieldLabels[value] }));
    const [initial] = useState(() => resolveInitialReasoningConfig(model));
    const [manualReasoningEnabled, setManualReasoningEnabled] = useState(initial.enabled);
    const [selectedLevels, setSelectedLevels] = useState(initial.levels);
    const [defaultLevel, setDefaultLevel] = useState<ReasoningEffort | null>(initial.defaultLevel);
    const initialSearch = model.nativeWebSearchMode ?? "disabled";
    const [nativeWebSearchMode, setNativeWebSearchMode] = useState(initialSearch);
    const [original] = useState(() => ({
        supportsText: model.supportsText,
        supportsVision: model.supportsVision,
        supportsTools: model.supportsTools,
        supportsImageGeneration: !!model.supportsImageGeneration,
        supportsImageEditing: !!model.supportsImageEditing,
        imageProtocol: model.imageProtocol ?? (protocol === "gemini" ? "gemini" as const : "openai" as const),
    }));
    const [declarations, setDeclarations] = useState(original);
    const suggestion = writable ? model.chatSuggestion : undefined;
    const [testing, setTesting] = useState(false);
    const [error, setError] = useState("");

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

    const editableReasoning =
        protocol === "openai-compatible" ||
        protocol === "anthropic" ||
        protocol === "gemini";
    const changedReasoning = initial.enabled !== manualReasoningEnabled ||
        (manualReasoningEnabled && (initial.defaultLevel !== defaultLevel ||
            initial.levels.length !== selectedLevels.length ||
            initial.levels.some((level) => !selectedLevels.includes(level))));
    const hasImages = declarations.supportsImageGeneration || declarations.supportsImageEditing;
    const declarationChanges: UpdateModelInput = Object.fromEntries(
        Object.entries(declarations).filter(([key, value]) =>
            (key !== "imageProtocol" || hasImages) && value !== original[key as keyof typeof original],
        ),
    );
    if (alias.trim() !== (model.alias ?? "")) declarationChanges.alias = alias.trim() || null;
    if (convert) declarationChanges.convertToManual = true;
    const dirty = changedReasoning || Object.keys(declarationChanges).length > 0 ||
        nativeWebSearchMode !== initialSearch;
    const invalid = changedReasoning && manualReasoningEnabled && selectedLevels.length === 0;

    async function submit(revert: boolean) {
        if (!writable || working || testing || (!revert && (!dirty || invalid))) return;
        setTesting(true);
        setError("");
        try {
            if (!(await authorize("write")) || !currentManager.current) return;
            const err = revert && reset ? await onRevert(model.id, reset) : await onSave(
                model.id,
                changedReasoning
                    ? buildReasoningOverride(manualReasoningEnabled, selectedLevels, defaultLevel)
                    : undefined,
                nativeWebSearchMode !== initialSearch ? nativeWebSearchMode : undefined,
                declarationChanges,
            );
            if (err) setError(err);
        } finally {
            setTesting(false);
        }
    }

    const nativeSearchDenial = connectionDenial(model.fields?.nativeWebSearch);
    const reasoningDenial = connectionDenial(model.fields?.reasoning);
    const nativeSearchAvailable = images && declarations.supportsText && model.supportsStreaming;
    const searchModes = NATIVE_WEB_SEARCH_MODES.filter((mode) => mode === "disabled" ||
        (!nativeSearchDenial && nativeSearchAvailable && (protocol !== "gemini" || mode === "gemini_native")));

    function fillSuggestion() {
        if (!suggestion || dirty || working || testing || reset) return;
        if (suggestion.vision || suggestion.tools) {
            setDeclarations({
                ...declarations,
                supportsVision: suggestion.vision ?? declarations.supportsVision,
                supportsTools: suggestion.tools ?? declarations.supportsTools,
            });
        }
        if (suggestion.reasoning) {
            setManualReasoningEnabled(true);
            setSelectedLevels(suggestion.reasoning.levels);
            setDefaultLevel(suggestion.reasoning.defaultLevel ?? null);
        }
        if (suggestion.nativeWebSearch) setNativeWebSearchMode(suggestion.nativeWebSearch.mode);
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) handleClose();
            }}
        >
            <DialogContent
                aria-label="模型能力设置"
                className="ai-provider-dialog max-h-[85dvh] overflow-y-auto"
            >
                <DialogHeader>
                    <DialogTitle>模型能力设置</DialogTitle>
                    <DialogDescription>
                        <span className="break-all">
                            {model.providerName && `${model.providerName} · `}
                            {model.displayName !== model.modelId && `${model.displayName} · `}
                            {model.modelId} · {protocols[protocol]}
                        </span>
                    </DialogDescription>
                </DialogHeader>
                <div className="model-config-dialog-body grid gap-4">
                    {!manageable ? (
                        <StatusBanner>共享模型仅管理员可配置和验证。</StatusBanner>
                    ) : !writable ? (
                        <ModelAccessNotice />
                    ) : !can("models", "send") ? (
                        <StatusBanner>可以保存配置，但当前权限不允许发送验证请求。</StatusBanner>
                    ) : sharedUsagePending ? (
                        <StatusBanner>管理员确认共享用量后才能验证。</StatusBanner>
                    ) : null}
                    {dirty && !writable && <p>更改尚未提交，关闭后将丢失。</p>}
                    {model.deprecated && <StatusBanner>服务商已弃用此模型，请核对现有默认用途。</StatusBanner>}
                    {model.manual && <p>手动添加，不因目录缺席移除。</p>}
                    {model.missing && <StatusBanner>
                        主目录中未找到此模型，已停止派发。请核对原始 ID 和默认用途。
                        {writable && <label className="flex items-center gap-2">
                            <Checkbox checked={convert} disabled={working || testing} onCheckedChange={setConvert} />
                            转为手动添加，恢复按已保存的用途调用（未验证）
                        </label>}
                    </StatusBanner>}
                    {writable ? <FormField label="服务商内别名" labelFor="ai-model-alias" hint="仅在此服务商内使用，调用仍发送原始 ID。">
                        <Input id="ai-model-alias" value={alias} maxLength={100} disabled={working || testing}
                            onInput={(event) => setAlias(event.currentTarget.value)} />
                    </FormField> : alias && <p className="break-all">别名：{alias}</p>}
                    {suggestion && (
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="grid flex-auto basis-56 gap-1 text-sm">
                                <p className="font-medium">建议：{describeChatSuggestion(suggestion)}</p>
                                <p className="text-[var(--muted)]">
                                    建议未经验证，保存后生效。
                                    {suggestion.nativeWebSearch && "联网仅配置协议，不会自动开启对话联网。"}
                                </p>
                            </div>
                            <Button type="button" variant="outline" onClick={fillSuggestion}
                                disabled={dirty || working || testing || !!reset}>
                                填入建议
                            </Button>
                        </div>
                    )}
                    {images && model.suggestedImageGeneration && !declarations.supportsImageGeneration && (
                        <p className="text-sm text-[var(--muted)]">
                            名称提示这可能是图片模型，服务商未声明生成能力。
                            {writable && "请按实际支持的用途勾选；纯图片模型可取消「对话」。"}
                        </p>
                    )}
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-x-3">
                        {(
                            [
                                ["supportsText", "chat", "对话"],
                                ["supportsVision", "vision", "支持视觉（图片输入）"],
                                ["supportsTools", "tools", "工具调用"],
                                ["supportsImageGeneration", "imageGeneration", "生成图片"],
                                ["supportsImageEditing", "imageEditing", "编辑图片"],
                            ] as const
                        ).map(([key, field, label]) => {
                            if (!images && key.startsWith("supportsImage")) return null;
                            const denial = connectionDenial(model.fields?.[field]);
                            const blocked = !!denial && !declarations[key];
                            return (
                                <div
                                    className="flex items-center gap-3 min-h-11"
                                    key={key}
                                >
                                    <Checkbox
                                        id={"manual-" + key}
                                        checked={!!declarations[key]}
                                        disabled={!writable || working || testing || blocked}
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
                                    {denial && (
                                        <span className="text-sm text-[var(--muted)]">{denial}</span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    {hasImages && protocol === "gemini" && <p>图片协议：Gemini generateContent</p>}
                    {hasImages && protocol === "openai-compatible" && (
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
                    {editableReasoning && <div className="reasoning-toggle-row flex items-center gap-3">
                        <Checkbox
                            id="manual-reasoning-toggle"
                            checked={manualReasoningEnabled}
                            disabled={!writable || working || testing || (!!reasoningDenial && !manualReasoningEnabled)}
                            aria-label="开启该模型的推理能力"
                            onCheckedChange={setManualReasoningEnabled}
                        />
                        <label
                            htmlFor="manual-reasoning-toggle"
                            className="reasoning-toggle-label font-medium cursor-pointer"
                        >
                            开启推理
                        </label>
                        {reasoningDenial && (
                            <span className="text-sm text-[var(--muted)]">{reasoningDenial}</span>
                        )}
                    </div>}
                    {!editableReasoning && initial.enabled && <p>服务商声明支持推理，当前协议不支持手动配置强度。</p>}
                    {editableReasoning && manualReasoningEnabled && (
                        <FormFields>
                            {initial.enabled && !initial.levels.length && !selectedLevels.length && (
                                <p>服务商未提供强度档位。保持未选时，不发送强度参数。</p>
                            )}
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
                                        <SelectValue placeholder={selectedLevels.length ? "未指定默认强度" : "未选择强度"} />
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
                    {(nativeSearchAvailable || nativeWebSearchMode !== "disabled") && <FormFields>
                        <FormField
                            label="原生联网搜索"
                            labelFor="ai-native-web-search-mode"
                        >
                            <div className="native-search-row flex items-center gap-2 [&>:first-child]:flex-auto [&>:first-child]:min-w-0">
                                <Select
                                    items={searchModes.map(
                                        (mode) => ({
                                            value: mode,
                                            label: NATIVE_SEARCH_LABELS[
                                                mode
                                            ],
                                        }),
                                    )}
                                    value={nativeWebSearchMode}
                                    disabled={!writable || working || testing || (!!nativeSearchDenial && nativeWebSearchMode === "disabled")}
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
                                        {searchModes.map(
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
                                {nativeSearchDenial && (
                                    <span className="text-sm text-[var(--muted)]">{nativeSearchDenial}</span>
                                )}
                            </div>
                        </FormField>
                    </FormFields>}
                    {invalid && writable && <StatusBanner>请至少选择一种推理强度。</StatusBanner>}
                    {dirty && !invalid && writable && !sharedUsagePending && can("models", "send") && (
                        <p className="text-sm">保存更改后即可验证。</p>
                    )}
                    <CapabilityChecks
                        allowed={manageable && !sharedUsagePending}
                        recipient={recipient}
                        model={model}
                        busy={working || testing || dirty || !!reset}
                        onBusy={setTesting}
                        onRefresh={onRefresh}
                    />
                    {model.fields && <details className="min-w-0">
                        <summary className="cursor-pointer">识别依据与手动覆盖</summary>
                        <CatalogEvidence fields={model.fields} />
                    </details>}
                    {manageable && allowPricing && <ModelPricing model={model} />}
                    {writable && reset && (
                        <div className="grid min-w-0 gap-2">
                            <FormField label="恢复范围" labelFor="ai-reset-field">
                                <Select items={resetItems} value={reset} disabled={working || testing}
                                    onValueChange={(next) => { if (next) setReset(next as ResetField); }}>
                                    <SelectTrigger id="ai-reset-field" aria-label="恢复范围"><SelectValue /></SelectTrigger>
                                    <SelectContent>{resetItems.map(({ value, label }) => (
                                        <SelectItem key={value} value={value}>{label}</SelectItem>
                                    ))}</SelectContent>
                                </Select>
                            </FormField>
                            {model.fields && <CatalogEvidence fields={Object.fromEntries(Object.entries(model.fields)
                                .filter(([key, item]) => item.source === "manual" && (reset === "all" || key === reset)))} />}
                            <p>清除所选手动覆盖，使用最近识别结果。能力变化可能使相关验证过期、默认模型不可用，不会自动改投。</p>
                            {!!affected.length && <p>请核对：{affected.join("、")}</p>}
                            {dirty && <p>继续将丢弃未保存的更改。</p>}
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" variant="outline" disabled={working || testing} onClick={() => setReset(undefined)}>暂不恢复</Button>
                                <Button type="button" disabled={working || testing} onClick={() => void submit(true)}>确认恢复自动</Button>
                            </div>
                        </div>
                    )}
                    {error && (
                        <StatusBanner tone="error">{error}</StatusBanner>
                    )}
                    <div className="model-config-actions flex flex-wrap items-center justify-between gap-2 [&>.button--ghost:first-child]:-ms-3">
                        {writable && !reset && (
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={working || testing}
                                onClick={() => setReset("all")}
                            >
                                <RotateCcw size="1em" className="icon-sm" />
                                <span>恢复自动</span>
                            </Button>
                        )}
                        <div className="model-config-action-group flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                variant="outline"
                                disabled={working || testing}
                                onClick={handleClose}
                            >
                                {writable ? "取消" : "关闭"}
                            </Button>
                            {writable && !reset && (
                                <Button
                                    type="button"
                                    variant="default"
                                    onClick={() => void submit(false)}
                                    disabled={working || testing || !dirty || invalid}
                                >
                                    {working ? "保存中…" : "保存"}
                                </Button>
                            )}
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
