import { useEffect, useRef, useState } from "react";
import { ChevronRight, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { ChromeIcon } from "../components/ui/retro-pixel-icons.tsx";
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
import { createRandomId } from "../lib/random-id.ts";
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
            <div className="ai-icon-template-field flex flex-col gap-2 w-full">
                <Textarea
                    id={id}
                    className="ai-icon-template-textarea w-full font-mono"
                    rows={6}
                    maxLength={ICON_PROMPT_MAX_LENGTH}
                    value={value}
                    disabled={disabled}
                    onChange={(e) => onChange(e.target.value)}
                />
                <div className="ai-icon-template-actions flex justify-end">
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() => onChange(defaultValue)}
                    >
                        <ChromeIcon
                            name="rotate-ccw"
                            fallback={RotateCcw}
                            size="1em"
                            className="icon-sm"
                        />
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
    embedded = false,
}: {
    onStatus: (message: string) => void;
    onError: (message: string) => void;
    embedded?: boolean;
}) {
    const [expanded, setExpanded] = useState(false);
    const [loading, setLoading] = useState(false);
    const loadedRef = useRef(false);
    const [saving, setSaving] = useState(false);
    const [defaults, setDefaults] =
        useState<IconDefaultsState>(INITIAL_DEFAULTS);
    const [customStyles, setCustomStyles] = useState<CustomIconStylePreset[]>(
        [],
    );

    const [styleDialogOpen, setStyleDialogOpen] = useState(false);
    const [editingStyleId, setEditingStyleId] = useState<string | null>(null);
    const [styleName, setStyleName] = useState("");
    const [stylePrompt, setStylePrompt] = useState("");
    const [deleteStyleTarget, setDeleteStyleTarget] =
        useState<CustomIconStylePreset | null>(null);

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
            defaultStyle:
                resolveIconStyle(ig.defaultStyle, list)?.id ??
                DEFAULT_ICON_STYLE_ID,
            defaultCount: ig.defaultCount ?? 1,
            defaultProtocol: ig.defaultProtocol ?? "openai",
            referenceTemplate:
                ig.referenceTemplate?.trim() ||
                DEFAULT_REFERENCE_ICON_PROMPT_TEMPLATE,
            textTemplate:
                ig.textTemplate?.trim() || DEFAULT_TEXT_ICON_PROMPT_TEMPLATE,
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
                      : item,
              )
            : [
                  ...customStyles,
                  {
                      id: `custom_${createRandomId().slice(0, 8)}`,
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
                defaultStyle:
                    defaults.defaultStyle === target.id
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

    const row = (
        <SettingsRow title="应用图标生成">
            <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setExpanded(true)}
                data-testid="ai-icon-settings-toggle"
            >
                <span>配置</span>
                <ChromeIcon
                    name="chevron-right"
                    fallback={ChevronRight}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </Button>
        </SettingsRow>
    );

    return (
        <>
            {embedded ? (
                row
            ) : (
                <SettingsGroup title="高级设置">{row}</SettingsGroup>
            )}

            <Dialog open={expanded} onOpenChange={setExpanded}>
                <DialogContent
                    aria-label="应用图标生成设置"
                    className="ai-icon-settings-dialog"
                >
                    <DialogHeader>
                        <DialogTitle>应用图标生成</DialogTitle>
                    </DialogHeader>

                    <div
                        id="ai-icon-prompt-settings-panel"
                        className="ai-icon-settings-dialog-body flex flex-col gap-5 min-w-0 overflow-y-auto pe-1"
                    >
                        <SettingsGroup
                            title="默认参数与模板"
                            footer="变量：{{siteName}}、{{siteDomain}}、{{description}}、{{stylePrompt}}；条件块：{{#siteDomain}}、{{#description}}"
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
                                            <SelectItem
                                                key={value}
                                                value={value}
                                            >
                                                {label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </SettingsRow>
                            <SettingsRow title="生成数量">
                                <RadioGroup
                                    variant="segmented"
                                    aria-label="默认生成数量"
                                    value={String(defaults.defaultCount)}
                                    disabled={busy}
                                    onValueChange={(next) => {
                                        const parsed = Number(next);
                                        if (
                                            parsed === 1 ||
                                            parsed === 2 ||
                                            parsed === 3
                                        ) {
                                            setDefaults((p) => ({
                                                ...p,
                                                defaultCount: parsed,
                                            }));
                                        }
                                    }}
                                >
                                    <RadioGroupItem value="1">
                                        1 张
                                    </RadioGroupItem>
                                    <RadioGroupItem value="2">
                                        2 张
                                    </RadioGroupItem>
                                    <RadioGroupItem value="3">
                                        3 张
                                    </RadioGroupItem>
                                </RadioGroup>
                            </SettingsRow>
                            <SettingsRow
                                title="图片协议"
                                description="参考图重绘推荐 Gemini"
                            >
                                <RadioGroup
                                    variant="segmented"
                                    aria-label="默认图片协议"
                                    value={defaults.defaultProtocol}
                                    disabled={busy}
                                    onValueChange={(next) => {
                                        if (
                                            next === "openai" ||
                                            next === "gemini"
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
                                title="参考图重绘模板"
                                value={defaults.referenceTemplate}
                                defaultValue={
                                    DEFAULT_REFERENCE_ICON_PROMPT_TEMPLATE
                                }
                                disabled={busy}
                                onChange={(referenceTemplate) =>
                                    setDefaults((p) => ({
                                        ...p,
                                        referenceTemplate,
                                    }))
                                }
                            />
                            <PromptTemplateRow
                                id="ai-icon-text-template"
                                title="纯文本生成模板"
                                value={defaults.textTemplate}
                                defaultValue={DEFAULT_TEXT_ICON_PROMPT_TEMPLATE}
                                disabled={busy}
                                onChange={(textTemplate) =>
                                    setDefaults((p) => ({
                                        ...p,
                                        textTemplate,
                                    }))
                                }
                            />
                        </SettingsGroup>

                        <SettingsGroup
                            title="自定义风格"
                            actions={
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={
                                        busy ||
                                        customStyles.length >=
                                            ICON_CUSTOM_STYLES_MAX_COUNT
                                    }
                                    onClick={() => openStyleDialog()}
                                >
                                    <ChromeIcon
                                        name="plus"
                                        fallback={Plus}
                                        size="1em"
                                        className="icon-sm"
                                    />
                                    <span>新建风格</span>
                                </Button>
                            }
                            footer={`最多 ${ICON_CUSTOM_STYLES_MAX_COUNT} 个，对应 {{stylePrompt}}`}
                        >
                            {customStyles.length === 0 ? (
                                <div className="ai-empty-row">
                                    <span>暂无自定义风格</span>
                                </div>
                            ) : (
                                customStyles.map((item) => (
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
                                            onClick={() =>
                                                openStyleDialog(item)
                                            }
                                        >
                                            <ChromeIcon
                                                name="pencil"
                                                fallback={Pencil}
                                                size="1em"
                                                className="icon-sm"
                                            />
                                            <span>编辑</span>
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            aria-label={`删除风格 ${item.name}`}
                                            disabled={saving}
                                            onClick={() =>
                                                setDeleteStyleTarget(item)
                                            }
                                        >
                                            <ChromeIcon
                                                name="trash"
                                                fallback={Trash2}
                                                size="1em"
                                                className="icon-sm"
                                            />
                                            <span>删除</span>
                                        </Button>
                                    </SettingsRow>
                                ))
                            )}
                        </SettingsGroup>
                    </div>

                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={saving}
                            onClick={() => setExpanded(false)}
                        >
                            关闭
                        </Button>
                        <Button
                            type="button"
                            variant="default"
                            disabled={busy}
                            onClick={handleSaveDefaults}
                        >
                            {saving ? "保存中…" : "保存"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={styleDialogOpen} onOpenChange={setStyleDialogOpen}>
                <DialogContent aria-label={dialogTitle}>
                    <DialogHeader>
                        <DialogTitle>{dialogTitle}</DialogTitle>
                    </DialogHeader>
                    <FormFields>
                        <FormField
                            label="风格名称"
                            labelFor="ai-custom-style-name"
                        >
                            <Input
                                id="ai-custom-style-name"
                                placeholder="如：毛玻璃液态"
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
                                placeholder="输入风格描述（背景、材质、光照等）…"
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
                            disabled={
                                saving ||
                                !styleName.trim() ||
                                !stylePrompt.trim()
                            }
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
                title="删除风格？"
                description={
                    deleteStyleTarget
                        ? `将永久删除风格“${deleteStyleTarget.name}”。`
                        : "将永久删除该自定义风格。"
                }
                confirmLabel="删除"
                agentConfirm="永久删除该自定义图标风格"
                onConfirm={() => {
                    if (deleteStyleTarget) {
                        void handleDeleteStyle(deleteStyleTarget);
                    }
                }}
            />
        </>
    );
}
