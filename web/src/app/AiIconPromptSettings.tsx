import { useEffect, useRef, useState } from "react";
import { ChevronDown, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import {
    BUILTIN_ICON_STYLES,
    type CustomIconStylePreset,
    DEFAULT_ICON_STYLE_ID,
    DEFAULT_REFERENCE_ICON_PROMPT_TEMPLATE,
    DEFAULT_TEXT_ICON_PROMPT_TEMPLATE,
    ICON_CUSTOM_STYLES_MAX_COUNT,
    ICON_PROMPT_MAX_LENGTH,
    ICON_STYLE_NAME_MAX_LENGTH,
    ICON_STYLE_PROMPT_MAX_LENGTH,
    type IconGenerationPreferences,
    resolveIconStyle,
} from "@shared/icon-prompts.ts";
import type { PreferencesDto } from "@shared/contracts.ts";
import { api, json } from "../lib/api.ts";
import { errorMessage } from "./state.tsx";
import { ConfirmAlertDialog } from "./shared-ui.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { Textarea } from "../components/ui/textarea.tsx";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../components/ui/select.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../components/ui/dialog.tsx";
import {
    FormField,
    FormFields,
    SettingsGroup,
    SettingsRow,
} from "../components/searcher/semantic.tsx";

interface IconDefaultsState {
    defaultStyle: string;
    defaultCount: 1 | 2 | 3;
    defaultProtocol: "openai" | "gemini";
    referenceTemplate: string;
    textTemplate: string;
}

const INITIAL_DEFAULTS: IconDefaultsState = {
    defaultStyle: DEFAULT_ICON_STYLE_ID,
    defaultCount: 1,
    defaultProtocol: "openai",
    referenceTemplate: DEFAULT_REFERENCE_ICON_PROMPT_TEMPLATE,
    textTemplate: DEFAULT_TEXT_ICON_PROMPT_TEMPLATE,
};

function PromptTemplateRow({
    id,
    title,
    value,
    defaultValue,
    disabled,
    onChange,
}: {
    id: string;
    title: string;
    value: string;
    defaultValue: string;
    disabled: boolean;
    onChange: (next: string) => void;
}) {
    return (
        <SettingsRow
            title={title}
            labelFor={id}
            className="settings-row--vertical"
            description={`${value.length}/${ICON_PROMPT_MAX_LENGTH}`}
        >
            <div className="ai-icon-template-field">
                <Textarea
                    id={id}
                    className="ai-icon-template-textarea"
                    rows={6}
                    maxLength={ICON_PROMPT_MAX_LENGTH}
                    value={value}
                    disabled={disabled}
                    onChange={(e) => onChange(e.target.value)}
                />
                <div className="ai-icon-template-actions">
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() => onChange(defaultValue)}
                    >
                        <RotateCcw size="1em" className="icon-sm" />
                        <span>恢复默认</span>
                    </Button>
                </div>
            </div>
        </SettingsRow>
    );
}

export function AiIconPromptSettings({
    onStatus,
    onError,
}: {
    onStatus: (message: string) => void;
    onError: (message: string) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const [loading, setLoading] = useState(false);
    const loadedRef = useRef(false);
    const [saving, setSaving] = useState(false);
    const [defaults, setDefaults] = useState<IconDefaultsState>(
        INITIAL_DEFAULTS,
    );
    const [customStyles, setCustomStyles] = useState<CustomIconStylePreset[]>(
        [],
    );

    const [styleDialogOpen, setStyleDialogOpen] = useState(false);
    const [editingStyleId, setEditingStyleId] = useState<string | null>(null);
    const [styleName, setStyleName] = useState("");
    const [stylePrompt, setStylePrompt] = useState("");
    const [deleteStyleTarget, setDeleteStyleTarget] = useState<
        CustomIconStylePreset | null
    >(null);

    useEffect(() => {
        if (!expanded || loadedRef.current) return;
        let active = true;
        setLoading(true);
        void api<PreferencesDto>("/api/preferences")
            .then((prefs) => {
                if (!active) return;
                loadedRef.current = true;
                const ig = prefs.aiGenerationDefaults?.iconGeneration;
                if (ig) applyPreferences(ig);
            })
            .catch((err) => {
                if (active) onError(errorMessage(err));
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [expanded]);

    function applyPreferences(ig: IconGenerationPreferences) {
        const list = ig.customStyles ?? [];
        setCustomStyles(list);
        setDefaults({
            defaultStyle: resolveIconStyle(ig.defaultStyle, list)?.id ??
                DEFAULT_ICON_STYLE_ID,
            defaultCount: ig.defaultCount ?? 1,
            defaultProtocol: ig.defaultProtocol ?? "openai",
            referenceTemplate: ig.referenceTemplate?.trim() ||
                DEFAULT_REFERENCE_ICON_PROMPT_TEMPLATE,
            textTemplate: ig.textTemplate?.trim() ||
                DEFAULT_TEXT_ICON_PROMPT_TEMPLATE,
        });
    }

    async function persist(
        patch: {
            defaultStyle?: string;
            defaultCount?: 1 | 2 | 3;
            defaultProtocol?: "openai" | "gemini";
            referenceTemplate?: string | null;
            textTemplate?: string | null;
            customStyles?: CustomIconStylePreset[] | null;
        },
        successMessage: string,
    ) {
        setSaving(true);
        try {
            const updated = await api<PreferencesDto>(
                "/api/preferences",
                json("PATCH", {
                    aiGenerationDefaults: { iconGeneration: patch },
                }),
            );
            applyPreferences(
                updated.aiGenerationDefaults?.iconGeneration ?? {},
            );
            onStatus(successMessage);
        } catch (err) {
            onError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    function normalizeTemplate(raw: string, fallback: string): string | null {
        const trimmed = raw.trim();
        return trimmed === fallback.trim() ? null : trimmed || null;
    }

    function handleSaveDefaults() {
        void persist(
            {
                defaultStyle: defaults.defaultStyle,
                defaultCount: defaults.defaultCount,
                defaultProtocol: defaults.defaultProtocol,
                referenceTemplate: normalizeTemplate(
                    defaults.referenceTemplate,
                    DEFAULT_REFERENCE_ICON_PROMPT_TEMPLATE,
                ),
                textTemplate: normalizeTemplate(
                    defaults.textTemplate,
                    DEFAULT_TEXT_ICON_PROMPT_TEMPLATE,
                ),
            },
            "已保存图标生成设置",
        );
    }

    function openStyleDialog(item?: CustomIconStylePreset) {
        setEditingStyleId(item?.id ?? null);
        setStyleName(item?.name ?? "");
        setStylePrompt(item?.prompt ?? "");
        setStyleDialogOpen(true);
    }

    async function handleSaveStyle() {
        const trimmedName = styleName.trim();
        const trimmedPrompt = stylePrompt.trim();
        if (!trimmedName || !trimmedPrompt) return;

        const nextStyles = editingStyleId
            ? customStyles.map((item) =>
                item.id === editingStyleId
                    ? { ...item, name: trimmedName, prompt: trimmedPrompt }
                    : item
            )
            : [
                ...customStyles,
                {
                    id: `custom_${crypto.randomUUID().slice(0, 8)}`,
                    name: trimmedName,
                    prompt: trimmedPrompt,
                },
            ];
        setStyleDialogOpen(false);
        await persist(
            { customStyles: nextStyles },
            editingStyleId ? "已更新自定义风格" : "已添加自定义风格",
        );
    }

    async function handleDeleteStyle(target: CustomIconStylePreset) {
        const nextStyles = customStyles.filter((item) => item.id !== target.id);
        setDeleteStyleTarget(null);
        await persist(
            {
                customStyles: nextStyles.length > 0 ? nextStyles : null,
                defaultStyle: defaults.defaultStyle === target.id
                    ? DEFAULT_ICON_STYLE_ID
                    : defaults.defaultStyle,
            },
            `已删除风格“${target.name}”`,
        );
    }

    const busy = loading || saving;
    const styleItems = [
        ...BUILTIN_ICON_STYLES.map((item) => ({
            value: item.id,
            label: item.label,
        })),
        ...customStyles.map((item) => ({
            value: item.id,
            label: `${item.name}（自定义）`,
        })),
    ];
    const dialogTitle = editingStyleId ? "编辑自定义风格" : "新建自定义风格";

    return (
        <section
            className="ai-advanced-section"
            data-expanded={expanded || undefined}
        >
            <SettingsGroup title="高级设置">
                <SettingsRow
                    title="应用图标生成"
                    description="默认风格、提示词模板与自定义图标风格"
                >
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-expanded={expanded}
                        aria-controls="ai-icon-prompt-settings-panel"
                        onClick={() => setExpanded((prev) => !prev)}
                        data-testid="ai-icon-settings-toggle"
                    >
                        <span>{expanded ? "收起" : "展开"}</span>
                        <ChevronDown
                            size="1em"
                            className="icon-sm ai-advanced-chevron"
                            aria-hidden="true"
                        />
                    </Button>
                </SettingsRow>
            </SettingsGroup>

            {expanded && (
                <div
                    id="ai-icon-prompt-settings-panel"
                    className="ai-advanced-panel"
                >
                    <SettingsGroup
                        title="生成参数与模板"
                        footer="模板支持变量：{{siteName}}、{{siteDomain}}、{{description}}、{{stylePrompt}}，以及条件块 {{#siteDomain}}...{{/siteDomain}}、{{#description}}...{{/description}}。"
                    >
                        <SettingsRow
                            title="默认风格"
                            labelFor="ai-icon-default-style"
                        >
                            <Select
                                items={styleItems}
                                value={defaults.defaultStyle}
                                disabled={busy}
                                onValueChange={(next) => {
                                    if (next !== null) {
                                        setDefaults((p) => ({
                                            ...p,
                                            defaultStyle: next,
                                        }));
                                    }
                                }}
                            >
                                <SelectTrigger
                                    id="ai-icon-default-style"
                                    aria-label="默认风格"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {styleItems.map(({ value, label }) => (
                                        <SelectItem key={value} value={value}>
                                            {label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </SettingsRow>
                        <SettingsRow title="默认生成数量">
                            <RadioGroup
                                variant="segmented"
                                aria-label="默认生成数量"
                                value={String(defaults.defaultCount)}
                                disabled={busy}
                                onValueChange={(next) => {
                                    const parsed = Number(next);
                                    if (
                                        parsed === 1 || parsed === 2 ||
                                        parsed === 3
                                    ) {
                                        setDefaults((p) => ({
                                            ...p,
                                            defaultCount: parsed,
                                        }));
                                    }
                                }}
                            >
                                <RadioGroupItem value="1">1 张</RadioGroupItem>
                                <RadioGroupItem value="2">2 张</RadioGroupItem>
                                <RadioGroupItem value="3">3 张</RadioGroupItem>
                            </RadioGroup>
                        </SettingsRow>
                        <SettingsRow
                            title="默认图片协议"
                            description="参考图重绘建议 Gemini 原生"
                        >
                            <RadioGroup
                                variant="segmented"
                                aria-label="默认图片协议"
                                value={defaults.defaultProtocol}
                                disabled={busy}
                                onValueChange={(next) => {
                                    if (
                                        next === "openai" || next === "gemini"
                                    ) {
                                        setDefaults((p) => ({
                                            ...p,
                                            defaultProtocol: next,
                                        }));
                                    }
                                }}
                            >
                                <RadioGroupItem value="openai">
                                    OpenAI Images
                                </RadioGroupItem>
                                <RadioGroupItem value="gemini">
                                    Gemini 原生
                                </RadioGroupItem>
                            </RadioGroup>
                        </SettingsRow>
                        <PromptTemplateRow
                            id="ai-icon-ref-template"
                            title="基于参考图重绘模板"
                            value={defaults.referenceTemplate}
                            defaultValue={DEFAULT_REFERENCE_ICON_PROMPT_TEMPLATE}
                            disabled={busy}
                            onChange={(referenceTemplate) =>
                                setDefaults((p) => ({
                                    ...p,
                                    referenceTemplate,
                                }))}
                        />
                        <PromptTemplateRow
                            id="ai-icon-text-template"
                            title="无参考图生成模板"
                            value={defaults.textTemplate}
                            defaultValue={DEFAULT_TEXT_ICON_PROMPT_TEMPLATE}
                            disabled={busy}
                            onChange={(textTemplate) =>
                                setDefaults((p) => ({ ...p, textTemplate }))}
                        />
                        <SettingsRow title="">
                            <Button
                                type="button"
                                variant="default"
                                size="sm"
                                disabled={busy}
                                onClick={handleSaveDefaults}
                            >
                                {saving ? "保存中…" : "保存设置"}
                            </Button>
                        </SettingsRow>
                    </SettingsGroup>

                    <SettingsGroup
                        title="自定义图标风格"
                        footer={`最多 ${ICON_CUSTOM_STYLES_MAX_COUNT} 个，对应模板中的 {{stylePrompt}}。`}
                    >
                        <SettingsRow
                            title="自定义风格"
                            description={customStyles.length > 0
                                ? `已创建 ${customStyles.length} 个自定义风格`
                                : undefined}
                        >
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={busy ||
                                    customStyles.length >=
                                        ICON_CUSTOM_STYLES_MAX_COUNT}
                                onClick={() => openStyleDialog()}
                            >
                                <Plus size="1em" className="icon-sm" />
                                <span>新建风格</span>
                            </Button>
                        </SettingsRow>
                        {customStyles.map((item) => (
                            <SettingsRow
                                key={item.id}
                                title={item.name}
                                description={item.prompt}
                            >
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    aria-label={`编辑风格 ${item.name}`}
                                    disabled={saving}
                                    onClick={() => openStyleDialog(item)}
                                >
                                    <Pencil size="1em" className="icon-sm" />
                                    <span>编辑</span>
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    aria-label={`删除风格 ${item.name}`}
                                    disabled={saving}
                                    onClick={() => setDeleteStyleTarget(item)}
                                >
                                    <Trash2 size="1em" className="icon-sm" />
                                    <span>删除</span>
                                </Button>
                            </SettingsRow>
                        ))}
                    </SettingsGroup>
                </div>
            )}

            <Dialog open={styleDialogOpen} onOpenChange={setStyleDialogOpen}>
                <DialogContent aria-label={dialogTitle}>
                    <DialogHeader>
                        <DialogTitle>{dialogTitle}</DialogTitle>
                        <DialogDescription>
                            定义统一背景、材质、光照与色彩规则，供所有应用图标复用。
                        </DialogDescription>
                    </DialogHeader>
                    <FormFields>
                        <FormField
                            label="风格名称"
                            labelFor="ai-custom-style-name"
                        >
                            <Input
                                id="ai-custom-style-name"
                                placeholder="例如：毛玻璃液态"
                                maxLength={ICON_STYLE_NAME_MAX_LENGTH}
                                value={styleName}
                                onChange={(e) => setStyleName(e.target.value)}
                            />
                        </FormField>
                        <FormField
                            label="风格提示词"
                            labelFor="ai-custom-style-prompt"
                        >
                            <Textarea
                                id="ai-custom-style-prompt"
                                placeholder="例如：Clean dark obsidian square background (#14161B), glowing translucent glass emblem with crisp specular rim..."
                                rows={5}
                                maxLength={ICON_STYLE_PROMPT_MAX_LENGTH}
                                value={stylePrompt}
                                onChange={(e) => setStylePrompt(e.target.value)}
                            />
                        </FormField>
                    </FormFields>
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => setStyleDialogOpen(false)}
                        >
                            取消
                        </Button>
                        <Button
                            type="button"
                            variant="default"
                            disabled={saving || !styleName.trim() ||
                                !stylePrompt.trim()}
                            onClick={() => void handleSaveStyle()}
                        >
                            保存
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <ConfirmAlertDialog
                open={deleteStyleTarget !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteStyleTarget(null);
                }}
                title="删除自定义风格？"
                description={deleteStyleTarget
                    ? `将永久删除风格“${deleteStyleTarget.name}”。`
                    : "将永久删除该自定义风格。"}
                confirmLabel="删除"
                agentConfirm="永久删除该自定义图标风格"
                onConfirm={() => {
                    if (deleteStyleTarget) {
                        void handleDeleteStyle(deleteStyleTarget);
                    }
                }}
            />
        </section>
    );
}
