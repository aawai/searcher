import { useState } from "react";
import { ChevronDown, Settings2 } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Slider } from "../../components/ui/slider.tsx";
import type { UserGenerationConfig } from "@shared/contracts.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import type { GenerationConfig } from "./types.ts";

export type { UserGenerationConfig };

export interface GenerationSettingsProps {
    config: GenerationConfig;
    onChange: (config: GenerationConfig) => void;
    model?: AiModelDto;
    isReasoningStrict?: boolean;
    onSaveDefault?: (config: UserGenerationConfig) => Promise<void> | void;
    onResetDefault?: () => Promise<void> | void;
    isDefault?: boolean;
}

export function GenerationSettings({
    config,
    onChange,
    model,
    isReasoningStrict: isReasoningStrictProp,
    onSaveDefault,
    onResetDefault,
    isDefault = false,
}: GenerationSettingsProps) {
    const [open, setOpen] = useState(false);
    const [savedNotice, setSavedNotice] = useState(false);
    const [saving, setSaving] = useState(false);
    const [resetting, setResetting] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const isStrict = isReasoningStrictProp ?? model?.isReasoningStrict ?? false;

    const temperature = config.temperature ?? 0.7;
    const topP = config.topP ?? 1.0;
    const maxTokens = config.maxTokens ?? 4096;

    const isCustomized = (!isStrict &&
        (config.temperature !== undefined || config.topP !== undefined)) ||
        config.maxTokens !== undefined;

    function handleResetCurrent() {
        onChange({
            ...config,
            temperature: undefined,
            topP: undefined,
            maxTokens: undefined,
        });
    }

    async function handleSaveAsDefault() {
        if (!onSaveDefault || saving) return;
        const defaultConfig: UserGenerationConfig = {
            maxTokens: config.maxTokens,
            reasoningEffort: config.reasoningEffort,
        };
        if (!isStrict) {
            defaultConfig.temperature = config.temperature;
            defaultConfig.topP = config.topP;
        }
        setSaving(true);
        setActionError(null);
        try {
            await onSaveDefault(defaultConfig);
            setSavedNotice(true);
            setTimeout(() => setSavedNotice(false), 2000);
        } catch (err: unknown) {
            setActionError(
                err instanceof Error ? err.message : "保存默认参数失败",
            );
            setTimeout(() => setActionError(null), 3500);
        } finally {
            setSaving(false);
        }
    }

    async function handleResetDefaultAction() {
        if (!onResetDefault || resetting) return;
        setResetting(true);
        setActionError(null);
        try {
            await onResetDefault();
        } catch (err: unknown) {
            setActionError(
                err instanceof Error ? err.message : "恢复默认失败",
            );
            setTimeout(() => setActionError(null), 3500);
        } finally {
            setResetting(false);
        }
    }

    return (
        <section className="ask-composer__section ask-generation-settings flex flex-col gap-2 pt-3">
            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ask-generation-settings__toggle w-full justify-between px-2"
                aria-expanded={open}
                aria-controls="ask-generation-settings-body"
                onClick={() => setOpen((prev) => !prev)}
            >
                <span className="ask-generation-settings__toggle-label inline-flex items-center gap-2 font-medium">
                    <Settings2
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>生成参数</span>
                    {isCustomized && (
                        <span className="ask-generation-settings__status text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--accent)]">
                            已自定义
                        </span>
                    )}
                </span>
                <ChromeIcon
                    name="chevron-down"
                    fallback={ChevronDown}
                    size="1em"
                    className={`icon-sm ask-generation-settings__chevron text-[var(--muted)]${
                        open ? " is-open" : ""
                    }`}
                    aria-hidden="true"
                />
            </Button>

            {open && (
                <div
                    id="ask-generation-settings-body"
                    role="region"
                    aria-label="生成参数设置"
                    className="ask-generation-settings__body flex flex-col gap-3 pt-1"
                >
                    {isCustomized && (
                        <div className="ask-generation-settings__head flex items-center justify-between gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={handleResetCurrent}
                                title="重置采样与长度参数"
                            >
                                重置
                            </Button>
                        </div>
                    )}

                    {isStrict
                        ? (
                            <p className="ask-generation-settings__note m-0 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                此模型不支持调整 Temperature 与 Top P
                            </p>
                        )
                        : (
                            <>
                                <div className="ask-generation-settings__field flex flex-col gap-2">
                                    <div className="ask-generation-settings__label flex items-baseline justify-between gap-2">
                                        <span>Temperature</span>
                                        <span className="ask-generation-settings__value text-[var(--muted)] tabular-nums">
                                            {temperature.toFixed(2)}
                                        </span>
                                    </div>
                                    <Slider
                                        min={0}
                                        max={2}
                                        step={0.05}
                                        value={[temperature]}
                                        onValueChange={(val) => {
                                            const next = Array.isArray(val)
                                                ? val[0]
                                                : val;
                                            onChange({
                                                ...config,
                                                temperature: next,
                                            });
                                        }}
                                        aria-label="Temperature"
                                    />
                                </div>

                                <div className="ask-generation-settings__field flex flex-col gap-2">
                                    <div className="ask-generation-settings__label flex items-baseline justify-between gap-2">
                                        <span>Top P</span>
                                        <span className="ask-generation-settings__value text-[var(--muted)] tabular-nums">
                                            {topP.toFixed(2)}
                                        </span>
                                    </div>
                                    <Slider
                                        min={0.05}
                                        max={1}
                                        step={0.05}
                                        value={[topP]}
                                        onValueChange={(val) => {
                                            const next = Array.isArray(val)
                                                ? val[0]
                                                : val;
                                            onChange({ ...config, topP: next });
                                        }}
                                        aria-label="Top P"
                                    />
                                </div>
                            </>
                        )}

                    <div className="ask-generation-settings__field flex flex-col gap-2">
                        <div className="ask-generation-settings__label flex items-baseline justify-between gap-2">
                            <span>Max Tokens</span>
                            <span className="ask-generation-settings__value text-[var(--muted)] tabular-nums">
                                {maxTokens}
                            </span>
                        </div>
                        <Slider
                            min={256}
                            max={16384}
                            step={256}
                            value={[maxTokens]}
                            onValueChange={(val) => {
                                const next = Array.isArray(val) ? val[0] : val;
                                onChange({ ...config, maxTokens: next });
                            }}
                            aria-label="Max Tokens"
                        />
                    </div>

                    {(onSaveDefault || onResetDefault) && (
                        <div className="ask-generation-settings__footer flex flex-wrap items-center gap-2">
                            {onResetDefault && isDefault && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={resetting}
                                    onClick={handleResetDefaultAction}
                                    title="恢复该模型的系统默认参数"
                                >
                                    {resetting ? "恢复中…" : "恢复默认"}
                                </Button>
                            )}
                            {onSaveDefault && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={saving}
                                    onClick={handleSaveAsDefault}
                                    className="ask-generation-settings__save ml-auto"
                                >
                                    {savedNotice
                                        ? "已设为默认"
                                        : saving
                                        ? "保存中…"
                                        : "设为默认"}
                                </Button>
                            )}
                            {actionError && (
                                <p className="ask-generation-settings__error m-0 basis-full text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--danger)]">
                                    {actionError}
                                </p>
                            )}
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}
