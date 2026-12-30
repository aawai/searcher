import { parseManualModels } from "./manual-models.ts";
import { CatalogEvidence, describeChatSuggestion, ModelComparison, protocols, sourceLabel, fieldLabels } from "./CatalogEvidence.tsx";
import type { PurposeDefaults } from "@shared/ai/capability.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ModelChoice, PreviewModel, ProviderPreview, ProviderSelection } from "@shared/ai/provider-preview.ts";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import { DialogFooter } from "../../components/ui/dialog.tsx";
import { Input } from "../../components/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import { FormField, StatusBanner } from "../../components/searcher/semantic.tsx";
import { createRandomId } from "../../lib/random-id.ts";

const purposes = [
    { value: "chat", label: "对话" },
    { value: "imageGeneration", label: "图片生成" },
    { value: "imageEditing", label: "图片编辑" },
] as const;
const filters = [{ value: "all", label: "全部" }, { value: "pending", label: "需确认" }, ...purposes];
const diffFilters = [...filters, { value: "changed", label: "有差异" }, { value: "missing", label: "目录缺席" }];
const pageSize = 20;

function editable(model: PreviewModel) {
    return !model.missing && !model.manual && !model.locked;
}

type ReviewProps = {
    preview: ProviderPreview | null;
    existing: boolean;
    protocol: ProviderProtocol;
    modelsInUse?: AiModelDto[];
    providerId?: string;
    defaults?: PurposeDefaults | null;
    writable: boolean;
    working: boolean;
    children: ReactNode;
    error: ReactNode;
    onSave: (selection: ProviderSelection & { requestKey: string; selected?: string[] }) => Promise<void>;
    onBack: () => void;
    onClose: () => void;
};

export function ProviderModelReview({
    preview, writable, working, children, error, onSave, onBack, onClose,
    existing, protocol, modelsInUse, providerId, defaults,
}: ReviewProps) {
    const diff = existing && !!preview;
    const choices = diff ? diffFilters : filters;
    const images = protocol === "gemini" || protocol === "openai-compatible";
    const [selected, setSelected] = useState(new Set<string>());
    const [replace, setReplace] = useState(false);
    useEffect(() => setReplace(false), [defaults?.imageGeneration, defaults?.imageEditing]);
    const initialFocus = useRef<HTMLInputElement>(null);
    const manualFocus = useRef<HTMLTextAreaElement>(null);
    useEffect(() => { (initialFocus.current ?? manualFocus.current)?.focus(); }, []);
    const [raw, setRaw] = useState("");
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [limit, setLimit] = useState(pageSize);
    const [edits, setEdits] = useState(new Map<string, ModelChoice>());
    const [generation, setGeneration] = useState<string>();
    const [editing, setEditing] = useState<string>();
    const requestKey = useRef<string | null>(null);
    const [manual, setManual] = useState(() => parseManualModels("", protocol));
    const existingIds = useMemo(() => new Set(existing && !preview ? modelsInUse?.filter((m) => m.providerId === providerId).map((m) => m.modelId) : []),
        [existing, preview, modelsInUse, providerId]);
    const models = preview?.models ?? manual.models;
    const search = query.trim().toLowerCase();
    const visible: PreviewModel[] = [];
    let matches = 0;
    let pendingChat = 0;
    let hasChatSuggestions = false;
    const visibleChat: PreviewModel[] = [];
    const visibleGeneration: PreviewModel[] = [];
    let chatDefault: string | undefined;
    let missing = 0;
    let changed = 0;
    const conflicts: string[] = [];
    const ignored: string[] = [];
    for (const model of models) {
        const change = edits.get(model.id);
        if (!preview && existingIds.has(model.id)) conflicts.push(model.id);
        if (model.changed) changed++;
        const suggested = images && editable(model) && model.suggestedImageGeneration && !model.imageGeneration;
        const needsGeneration = suggested && !change?.imageGeneration;
        const chatSuggestion = preview && editable(model) && (change?.chat ?? model.chat) && model.chatSuggestion;
        const needsChat = chatSuggestion && !change?.acceptChatSuggestions;
        if (chatSuggestion) hasChatSuggestions = true;
        if (needsChat) pendingChat++;
        if (needsGeneration) ignored.push(model.id);
        if (!diff && !model.deprecated && !chatDefault && (!preview || model.streaming) && (change?.chat ??
            (model.chat && (model.source === "provider" || model.source === "preset")))) chatDefault = model.id;
        if (!preview && !purposes.some(({ value }) => change?.[value])) missing++;
        if (search && !model.id.toLowerCase().includes(search) && !model.displayName.toLowerCase().includes(search)) continue;
        if (filter === "pending" && !needsGeneration && !needsChat) continue;
        if (filter === "changed" && !model.changed) continue;
        if (filter === "missing" && !model.missing) continue;
        if (!["pending", "all", "changed", "missing"].includes(filter) && !purposes.some(({ value }) =>
            filter === value && ((change?.[value] ?? model[value]) || (value === "imageGeneration" && suggested))
        )) continue;
        if (++matches > limit) continue;
        visible.push(model);
        if (needsChat) visibleChat.push(model);
        if (needsGeneration) visibleGeneration.push(model);
    }

    function selectRows(rows: PreviewModel[], checked: boolean) {
        const next = new Set(selected);
        const retained = checked ? edits : new Map(edits);
        for (const { id } of rows) {
            if (checked) next.add(id);
            else {
                next.delete(id);
                const change = retained.get(id);
                if (change?.acceptChatSuggestions) {
                    const rest = { ...change };
                    delete rest.acceptChatSuggestions;
                    if (Object.keys(rest).length === 1) retained.delete(id);
                    else retained.set(id, rest);
                }
                if (generation === id) setGeneration(undefined);
                if (editing === id) setEditing(undefined);
            }
        }
        setSelected(next);
        if (!checked) {
            setEdits(retained);
            setReplace(false);
        }
    }
    const differences = visible.filter((model) => model.changed);
    function acceptVisibleSuggestions(rows: PreviewModel[], field: "imageGeneration" | "acceptChatSuggestions") {
        const next = new Map(edits);
        if (diff) selectRows(rows, true);
        for (const { id } of rows) next.set(id, { id, ...next.get(id), [field]: true });
        requestKey.current = null;
        setEdits(next);
    }

    function update(model: PreviewModel, patch: Partial<ModelChoice>) {
        requestKey.current = null;
        const next = new Map(edits);
        const change = { id: model.id, ...next.get(model.id), ...patch };
        if (preview) {
            for (const { value } of purposes) {
                if (change[value] === model[value]) delete change[value];
            }
            if (change.imageProtocol === model.imageProtocol) delete change.imageProtocol;
            if (!change.acceptChatSuggestions || !(change.chat ?? model.chat)) delete change.acceptChatSuggestions;
        }
        if (!(change.imageGeneration ?? model.imageGeneration) && generation === model.id) { setGeneration(undefined); setReplace(false); }
        if (!(change.imageEditing ?? model.imageEditing) && editing === model.id) { setEditing(undefined); setReplace(false); }
        if (!(change.imageGeneration ?? model.imageGeneration) && !(change.imageEditing ?? model.imageEditing)) delete change.imageProtocol;
        if (Object.keys(change).length === 1) {
            next.delete(model.id);
        } else next.set(model.id, change);
        if (diff) {
            const rows = new Set(selected);
            if (model.changed || next.has(model.id) || generation === model.id || editing === model.id) rows.add(model.id);
            else rows.delete(model.id);
            setSelected(rows);
        }
        setEdits(next);
    }

    // A hidden default is returned as an empty ID, not as an unset preference.
    const previous = [generation && defaults?.imageGeneration, editing && defaults?.imageEditing].filter((id) => id !== undefined);
    const replacement = previous.length > 0;
    const suspended = !writable && (existing || !preview || edits.size > 0 || !!generation || !!editing);
    const valid = !suspended && models.length > 0 && (preview || !missing) && !conflicts.length &&
        (!diff || selected.size > 0) && (!replacement || replace) && (!generation && !editing || defaults !== null);
    const allowDefaults = writable && (!existing || diff);
    function submit() {
        if (!valid || working) return;
        const selection: ProviderSelection & { selected?: string[] } = {};
        if (diff) selection.selected = Array.from(selected);
        if (replacement && replace) selection.replaceDefaults = true;
        if (preview) {
            selection.previewId = preview.previewId;
            if (writable && edits.size) {
                for (const change of edits.values()) {
                    if (!diff || selected.has(change.id)) (selection.changes ??= []).push(change);
                }
            }
        } else {
            selection.manualModels = models.map(({ id, imageProtocol }) => {
                const row = edits.get(id);
                return {
                    id, ...(row?.alias?.trim() ? { alias: row.alias.trim() } : {}),
                    chat: Boolean(row?.chat), imageGeneration: Boolean(row?.imageGeneration),
                    imageEditing: Boolean(row?.imageEditing),
                    ...(row?.imageGeneration || row?.imageEditing ? { imageProtocol: row.imageProtocol ?? imageProtocol } : {}),
                };
            });
        }
        if (writable && generation) selection.generationDefault = generation;
        if (writable && editing) selection.editingDefault = editing;
        requestKey.current ??= preview?.previewId ?? createRandomId();
        void onSave({ ...selection, requestKey: requestKey.current });
    }

    return (
        <div className="grid min-w-0 gap-3">
            <div className="min-w-0 text-sm">{children}</div>
            {!preview && (
                <FormField label="模型 ID" labelFor="ai-manual-ids" hint="每行一个 ID 或用逗号分隔。也可粘贴表格：ID、别名、用途三列用制表符分隔，用途填对话、生成、编辑。不请求目录，手动添加的模型未经验证。">
                    <Textarea ref={manualFocus} id="ai-manual-ids" rows={3} value={raw} disabled={working || !writable} onInput={(event) => {
                        const text = event.currentTarget.value;
                        setReplace(false);
                        const parsed = parseManualModels(text, protocol);
                        setRaw(text);
                        if (parsed.error) {
                            // Compare corrected input against the last valid rows, not the partial parse.
                            setManual({ ...parsed, rows: manual.rows });
                            return;
                        }
                        setManual(parsed);
                        const next = new Map<string, ModelChoice>();
                        for (const [id, row] of parsed.rows) {
                            const previous = manual.rows.get(id);
                            const unchanged = previous && previous.alias === row.alias && previous.chat === row.chat &&
                                previous.imageGeneration === row.imageGeneration && previous.imageEditing === row.imageEditing;
                            next.set(id, unchanged ? edits.get(id) ?? row : row);
                        }
                        setEdits(next);
                        if (generation && !next.get(generation)?.imageGeneration) setGeneration(undefined);
                        if (editing && !next.get(editing)?.imageEditing) setEditing(undefined);
                        requestKey.current = null;
                    }} />
                </FormField>
            )}
            {suspended ? <p>配置权限已变更，未提交的选择已保留，暂时无法保存。</p>
                : !writable && <p>当前仅可查看模型配置，只能采纳已确定的用途。</p>}
            {preview && !preview.complete && <p>主目录或扩展资料不完整，仅展示已获取的结果。</p>}
            {conflicts.length > 0 && <StatusBanner tone="error"><p className="break-all">以下 ID 已存在，请移除或在原模型中修改：{conflicts.join("、")}</p></StatusBanner>}
            {defaults === null && <p>未获取到现有偏好，暂不能设置默认模型。</p>}
            {manual.error && <StatusBanner tone="error"><p className="break-all">{manual.error}</p></StatusBanner>}
            <p role="status">
                {models.length} 个模型
                {diff && `，${changed} 项差异，已选 ${selected.size} 项`}
                {manual.duplicates > 0 && `，已去除 ${manual.duplicates} 个重复 ID`}
                {missing > 0 && `，${missing} 个尚未选择用途`}
                {pendingChat > 0 && `，${pendingChat} 个对话能力建议未确认`}
                {ignored.length > 0 && `，${ignored.length} 个生成建议未确认，不会启用`}
            </p>
            {hasChatSuggestions && <p className="text-sm">对话能力建议未经验证，确认后才会应用。联网仅配置协议，不会默认开启。</p>}
            {ignored.length > 0 && <details className="min-w-0 break-all text-sm"><summary className="cursor-pointer">未采纳的生成建议</summary>{ignored.join("、")}</details>}
            {diff && !changed && !selected.size && !pendingChat && !ignored.length && <p>识别结果无变化，无需应用。</p>}
            {preview && (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Input className="min-w-0 flex-1" ref={initialFocus} placeholder="搜索模型名称或 ID" aria-label="搜索模型名称或 ID" value={query}
                        onInput={(e) => { setQuery(e.currentTarget.value); setLimit(pageSize); }} />
                    <Select items={choices} value={filter} onValueChange={(next) => {
                        if (next) setFilter(next);
                        setLimit(pageSize);
                    }}>
                        <SelectTrigger aria-label="筛选模型"><SelectValue /></SelectTrigger>
                        <SelectContent>{choices.map(({ value, label }) => (
                            <SelectItem key={value} value={value}>{label}</SelectItem>
                        ))}</SelectContent>
                    </Select>
                </div>
            )}
            {preview && !matches && <p>没有匹配的模型</p>}
            {writable && diff && differences.length > 0 && (
                <label className="flex items-center gap-2">
                    <Checkbox disabled={working} checked={differences.every((m) => selected.has(m.id))}
                        onCheckedChange={(checked) => selectRows(differences, checked)} />
                    选择当前列表中的 {differences.length} 项差异
                </label>
            )}
            {writable && visibleChat.length > 1 && (
                <Button type="button" variant="outline" disabled={working} onClick={() => acceptVisibleSuggestions(visibleChat, "acceptChatSuggestions")}>
                    确认当前列表中的 {visibleChat.length} 项对话能力建议
                </Button>
            )}
            {writable && visibleGeneration.length > 1 && (
                <Button type="button" variant="outline" disabled={working} onClick={() => acceptVisibleSuggestions(visibleGeneration, "imageGeneration")}>
                    确认当前列表中的 {visibleGeneration.length} 项生成建议
                </Button>
            )}
            <div className="max-h-[40dvh] min-w-0 overflow-y-auto divide-y divide-[var(--border)]">
                {visible.map((model) => {
                    const row = { ...model, ...edits.get(model.id) };
                    return (
                        <section key={row.id} aria-label={row.id} className="grid min-w-0 gap-2 py-3">
                            <p className="break-all font-medium">{row.displayName !== row.id && `${row.displayName} · `}{row.id}</p>
                            {preview && editable(model) && row.chat && row.chatSuggestion && (
                                <label className="flex min-w-0 items-start gap-2 text-sm">
                                    <Checkbox aria-label={`${row.id} 确认对话能力建议`} checked={!!row.acceptChatSuggestions}
                                        disabled={!writable || working} onCheckedChange={(checked) => update(model, { acceptChatSuggestions: checked })} />
                                    <span>确认对话能力建议：{describeChatSuggestion(row.chatSuggestion)}</span>
                                </label>
                            )}
                            {diff && (model.changed || selected.has(row.id) || edits.has(row.id)) && (
                                <label className="flex items-center gap-2">
                                    <Checkbox aria-label={row.id + " 应用差异"} checked={selected.has(row.id)} disabled={!writable || working}
                                        onCheckedChange={(checked) => selectRows([model], checked)} />
                                    应用差异
                                </label>
                            )}
                            {diff && model.changed && (
                                <details className="min-w-0 break-all text-sm">
                                    <summary className="cursor-pointer">对比原值与识别结果</summary>
                                    <ModelComparison model={model} />
                                </details>
                            )}
                            {!!model.defaults?.length && <p className="break-all">影响默认用途：{model.defaults.map((key) => fieldLabels[key] ?? key).join("、")}</p>}
                            {model.manual && <p>保留手动添加的模型</p>}
                            {model.locked && <p>主目录不完整，保留已有配置。</p>}
                            {model.missing && <p>主目录缺席，应用后停止派发并保留记录。可在模型能力设置中转为手动。</p>}
                            <p className="text-sm text-[var(--muted)]">
                                {preview ? (row.suggestedImageGeneration && row.source === "suggestion" ? "代理未声明" : sourceLabel(row.source)) : "手动添加 · 未验证"}
                                {" · " + protocols[protocol]}
                                {row.id === chatDefault && " · 对话默认候选"}
                                {row.deprecated && " · 已弃用"}
                                {preview && !row.streaming && " · 不支持流式对话"}
                                {preview && row.vision && " · 视觉输入"}
                                {preview && row.tools && " · 工具"}
                                {images && (row.imageGeneration || row.imageEditing || row.suggestedImageGeneration) && (row.imageProtocol === "openai" ? " · OpenAI Images" : " · Gemini generateContent")}
                                {editable(model) && row.suggestedImageGeneration && !model.imageGeneration && (row.imageGeneration ? " · 已确认生成" : " · 建议生成，需确认")}
                            </p>
                            {!preview && <Input aria-label={row.id + " 别名"} placeholder="别名（可选，调用仍使用原始 ID）" maxLength={100}
                                value={row.alias ?? ""} disabled={working || !writable} onInput={(e) => update(model, { alias: e.currentTarget.value })} />}
                            {preview && !(diff && model.changed) && (
                                <details className="min-w-0 break-all text-sm">
                                    <summary className="cursor-pointer">识别依据、限制与价格</summary>
                                    {!!row.reasoning?.length && <p>推理：{row.reasoning.join(" / ")}</p>}
                                    {row.contextWindow != null && <p>上下文：{row.contextWindow} Token</p>}
                                    {row.outputLimit != null && <p>输出上限：{row.outputLimit} Token</p>}
                                    <p>{row.price ?? "价格未提供"}</p>
                                    <CatalogEvidence fields={row.fields} />
                                </details>
                            )}
                            <div className="flex flex-wrap gap-3">
                                {purposes.map(({ value, label }) => (images || value === "chat") && (
                                    <label key={value} className="flex items-center gap-2">
                                        <Checkbox aria-label={`${row.id} ${label}`} checked={row[value]} disabled={working || !writable || !editable(model) || (value === "chat" && !!preview && !row.streaming && !row.chat)}
                                            onCheckedChange={(checked) => update(model, { [value]: checked })} />
                                        {label}
                                    </label>
                                ))}
                            </div>
                            {writable && editable(model) && protocol === "openai-compatible" && (row.imageGeneration || row.imageEditing) && (
                                <RadioGroup variant="segmented" aria-label={`${row.id} 图片协议`} value={row.imageProtocol}
                                    disabled={working} onValueChange={(value) => {
                                        if (value === "openai" || value === "gemini") update(model, { imageProtocol: value });
                                    }}>
                                    <RadioGroupItem value="openai">OpenAI</RadioGroupItem>
                                    <RadioGroupItem value="gemini">Gemini</RadioGroupItem>
                                </RadioGroup>
                            )}
                            {allowDefaults && editable(model) && row.imageGeneration && (defaults !== null || generation === row.id) && (
                                <label className="flex items-center gap-2">
                                    <Checkbox aria-label={`${row.id} 设为我的生成默认`} disabled={working} checked={generation === row.id}
                                        onCheckedChange={(value) => { setReplace(false); if (diff && value) selectRows([model], true); setGeneration(value ? row.id : undefined); requestKey.current = null; }} />
                                    设为我的生成默认
                                </label>
                            )}
                            {allowDefaults && editable(model) && row.imageEditing && (defaults !== null || editing === row.id) && (
                                <label className="flex items-center gap-2">
                                    <Checkbox aria-label={`${row.id} 设为我的编辑默认`} disabled={working} checked={editing === row.id}
                                        onCheckedChange={(value) => { setReplace(false); if (diff && value) selectRows([model], true); setEditing(value ? row.id : undefined); requestKey.current = null; }} />
                                    设为我的编辑默认
                                </label>
                            )}
                        </section>
                    );
                })}
                {matches > limit && <Button type="button" variant="outline" onClick={() => setLimit(limit + pageSize)}>显示更多</Button>}
            </div>
            {(generation || editing) && (
                <p className="break-all">我的默认选择：{[generation && `生成 ${generation}`, editing && `编辑 ${editing}`].filter(Boolean).join("，")}</p>
            )}
            {replacement && (
                <label className="flex min-w-0 items-start gap-2 break-all">
                    <Checkbox aria-label="确认替换默认模型" disabled={working || !writable} checked={replace} onCheckedChange={setReplace} />
                    确认替换已有默认模型：{previous.map((id) => modelsInUse?.find((m) => m.id === id)?.displayName ?? "原模型不可用").join("、")}
                </label>
            )}
            {error}
            <DialogFooter>
                <Button type="button" variant="outline" disabled={working} onClick={onClose}>取消</Button>
                {(!existing || diff) && <Button type="button" variant="outline" disabled={working} onClick={onBack}>{diff ? "返回重新获取" : "返回连接设置"}</Button>}
                {valid && <Button type="button" disabled={working} onClick={submit}>{working ? "保存中…" : diff ? "应用选中项" : "添加并应用"}</Button>}
            </DialogFooter>
        </div>
    );
}
