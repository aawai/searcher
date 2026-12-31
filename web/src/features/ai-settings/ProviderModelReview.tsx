import { parseManualModels } from "./manual-models.ts";
import { CatalogEvidence, connectionDenial, declarationLabel, describeChatSuggestion, ModelComparison, sourceLabel, fieldLabels } from "./CatalogEvidence.tsx";
import { eligibleChat, type PurposeDefaults } from "@shared/ai/capability.ts";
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
const filters = [{ value: "all", label: "全部" }, { value: "pending", label: "需确认" }, { value: "unknown", label: "未识别用途" }, ...purposes];
const diffFilters = [...filters, { value: "changed", label: "有差异" }, { value: "missing", label: "目录缺席" }];
const pageSize = 20;

function editable(model: PreviewModel) {
    return !model.missing && !model.manual && !model.locked;
}

type ReviewProps = {
    preview: ProviderPreview | null;
    shared: boolean;
    conflicted: boolean;
    previousSelection?: ProviderSelection & { selected?: string[] };
    warning: ReactNode;
    existing: boolean;
    protocol: ProviderProtocol;
    modelsInUse?: AiModelDto[];
    providerId?: string;
    defaults?: (PurposeDefaults & { imageDefaults?: string }) | null;
    writable: boolean;
    working: boolean;
    children: ReactNode;
    error: ReactNode;
    onSave: (selection: ProviderSelection & { requestKey: string; selected?: string[] }) => Promise<void>;
    onBack: () => void;
    onClose: () => void;
};

export function ProviderModelReview({
    preview, writable, working, children, error, warning, onSave, onBack, onClose,
    existing, shared, conflicted, previousSelection, protocol, modelsInUse, providerId, defaults,
}: ReviewProps) {
    const diff = existing && !!preview;
    const locked = working || conflicted;
    const previousChoices = useMemo(() => {
        const choices = new Map<string, ModelChoice>();
        if (!previousSelection) return choices;
        for (const id of previousSelection.selected ?? []) choices.set(id, { id });
        for (const change of previousSelection.changes ?? []) choices.set(change.id, change);
        for (const id of [previousSelection.generationDefault, previousSelection.editingDefault]) {
            if (id && !choices.has(id)) choices.set(id, { id });
        }
        return choices;
    }, [previousSelection]);
    const choices = diff ? diffFilters : filters;
    const images = protocol === "gemini" || protocol === "openai-compatible";
    const [selected, setSelected] = useState(new Set<string>());
    const [confirmed, setConfirmed] = useState(false);
    const [replace, setReplace] = useState(false);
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
    let unknown = 0;
    let withdrawn = 0;
    const impacts: string[] = [];
    const conflicts: string[] = [];
    const ignored: string[] = [];
    for (const candidate of models) {
        const denial = connectionDenial(candidate.fields?.chat) ?? connectionDenial(candidate.fields?.streaming);
        const model = denial && candidate.chat ? { ...candidate, chat: false } : candidate;
        const change = edits.get(model.id);
        if (!preview && existingIds.has(model.id)) conflicts.push(model.id);
        if (model.changed) changed++;
        if (model.missing && model.changed) withdrawn++;
        const unidentified = !model.missing && !purposes.some(({ value }) => change?.[value] ?? model[value]);
        if (unidentified) unknown++;
        if (diff && selected.has(model.id)) {
            const risk = [];
            const old = model.previous;
            if (model.missing) risk.push("停止派发，保留记录，请重新选择模型");
            else if (old) {
                const lost: string[] = purposes.filter(({ value }) => old[value] && !(change?.[value] ?? model[value])).map(({ label }) => label);
                if (old.streaming && !model.streaming) lost.push("流式对话");
                if (old.vision && !model.vision) lost.push("视觉输入");
                if (old.tools && !model.tools) lost.push("工具调用");
                if (old.reasoning?.length && !model.reasoning?.length) lost.push("推理");
                if (lost.length) risk.push("不再支持" + lost.join("、"));
                if (old.price !== model.price) risk.push("费率：" + (old.price ?? "未知") + " → " + (model.price ?? "未知"));
            }
            if (model.defaults?.length) risk.push("影响默认用途：" + model.defaults.map((key) => fieldLabels[key] ?? key).join("、"));
            if (shared && !model.missing) risk.push("共享用户的可用范围或费用可能变化");
            if (risk.length) impacts.push(model.id + "：" + risk.join("；"));
        }
        const suggested = images && editable(model) && model.suggestedImageGeneration && !model.imageGeneration;
        const needsGeneration = suggested && !change?.imageGeneration;
        const chatSuggestion = preview && editable(model) && (change?.chat ?? model.chat) && model.chatSuggestion;
        const needsChat = chatSuggestion && !change?.acceptChatSuggestions;
        if (chatSuggestion) hasChatSuggestions = true;
        if (needsChat) pendingChat++;
        if (needsGeneration) ignored.push(model.id);
        if (!diff && !chatDefault && !model.missing && eligibleChat({
            chat: !denial && (change?.chat ?? model.chat),
            streaming: !preview || model.streaming,
            deprecated: model.deprecated,
            source: change?.chat ? "manual" : model.fields?.chat?.source ?? model.source,
        })) chatDefault = model.id;
        if (!preview && !purposes.some(({ value }) => change?.[value])) missing++;
        if (search && !model.id.toLowerCase().includes(search) && !model.displayName.toLowerCase().includes(search)) continue;
        if (filter === "unknown" && !unidentified) continue;
        if (filter === "pending" && !needsGeneration && !needsChat) continue;
        if (filter === "changed" && !model.changed) continue;
        if (filter === "missing" && !model.missing) continue;
        if (!["pending", "unknown", "all", "changed", "missing"].includes(filter) && !purposes.some(({ value }) =>
            filter === value && ((change?.[value] ?? model[value]) || (value === "imageGeneration" && suggested))
        )) continue;
        if (++matches > limit) continue;
        visible.push(model);
        if (needsChat) visibleChat.push(model);
        if (needsGeneration) visibleGeneration.push(model);
    }

    function selectRows(rows: PreviewModel[], checked: boolean) {
        setConfirmed(false);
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
    const differences = visible.filter((model) => model.changed && !model.locked && !model.manual);
    function acceptVisibleSuggestions(rows: PreviewModel[], field: "imageGeneration" | "acceptChatSuggestions") {
        const next = new Map(edits);
        if (diff) selectRows(rows, true);
        for (const { id } of rows) next.set(id, { id, ...next.get(id), [field]: true });
        requestKey.current = null;
        setEdits(next);
    }

    function update(model: PreviewModel, patch: Partial<ModelChoice>) {
        setConfirmed(false);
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
            if (model.changed || next.has(model.id) || (generation === model.id && (change.imageGeneration ?? model.imageGeneration)) ||
                (editing === model.id && (change.imageEditing ?? model.imageEditing))) rows.add(model.id);
            else rows.delete(model.id);
            setSelected(rows);
        }
        setEdits(next);
    }

    function setDefault(model: PreviewModel, purpose: "generation" | "editing", checked: boolean) {
        setReplace(false);
        const current = purpose === "generation" ? generation : editing;
        const other = purpose === "generation" ? editing : generation;
        if (checked && diff && current && current !== other && !edits.has(current) && !models.find((row) => row.id === current)?.changed) {
            setSelected((prev) => {
                const next = new Set(prev);
                next.delete(current);
                next.add(model.id);
                return next;
            });
            setConfirmed(false);
        } else if (diff && (checked || (!model.changed && !edits.has(model.id) && other !== model.id))) {
            selectRows([model], checked);
        }
        const assign = purpose === "generation" ? setGeneration : setEditing;
        assign(checked ? model.id : undefined);
        requestKey.current = null;
    }

    // A hidden default is returned as an empty ID, not as an unset preference.
    useEffect(() => setReplace(false), [defaults?.imageGeneration, defaults?.imageEditing, defaults?.imageDefaults, generation, editing]);
    const previous = [generation && defaults?.imageGeneration, editing && defaults?.imageEditing].filter((id) => id !== undefined);
    const replacement = previous.length > 0;
    const suspended = !writable && (existing || !preview || edits.size > 0 || !!generation || !!editing);
    const blocked = conflicted ? "请返回重新获取目录" : suspended ? "需要模型配置权限"
        : manual.error ? "请修正模型 ID 或用途" : conflicts.length ? "请移除已有模型 ID"
        : !models.length ? "请填写模型 ID" : !preview && missing ? `请为 ${missing} 个模型选择用途`
        : diff && !selected.size && !changed && !pendingChat && !ignored.length ? "识别结果无变化，无需应用。"
        : diff && !selected.size ? "请先选择要应用的模型" : (generation || editing) && defaults === null ? "请重新核对默认模型"
        : replacement && !replace ? "请确认替换默认模型" : impacts.length && !confirmed ? "请确认更新影响" : "";
    const allowDefaults = writable && (!existing || diff);
    function submit() {
        if (blocked || working) return;
        const selection: ProviderSelection & { selected?: string[] } = {};
        if (diff) selection.selected = Array.from(selected);
        if (replacement && replace) selection.replaceDefaults = true;
        if (generation || editing) selection.expectedImageDefaults = defaults?.imageDefaults;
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
        <>
            <div className="ai-provider-fields grid gap-3">
                {children}
                {!preview && (
                    <FormField label="模型 ID" labelFor="ai-manual-ids" messageId="ai-manual-hint" hint="每行一个 ID 或用逗号分隔。也可粘贴表格：ID、别名、用途三列用制表符分隔，用途填对话、生成、编辑。不请求目录，手动添加的模型未经验证。">
                        <Textarea ref={manualFocus} id="ai-manual-ids" aria-describedby={manual.error || conflicts.length ? "ai-manual-hint ai-manual-error" : "ai-manual-hint"}
                            aria-invalid={!!manual.error || !!conflicts.length} rows={3} value={raw} disabled={locked || !writable} onInput={(event) => {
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
                {preview && !preview.complete && <p>主目录或扩展资料不完整，未获取到的主目录项不会因此停用。</p>}
                {conflicts.length > 0 && <StatusBanner id="ai-manual-error" tone="error"><p className="break-all">以下 ID 已存在，请移除或在原模型中修改：{conflicts.join("、")}</p></StatusBanner>}
                {defaults === null && <p>默认偏好已变化或未加载，暂不能设置默认模型。请刷新页面后重新核对。</p>}
                {manual.error && <StatusBanner id="ai-manual-error" tone="error"><p className="break-all">{manual.error}</p></StatusBanner>}
                <p role="status">
                    {models.length} 个模型
                    {diff && `，${changed} 项差异，已选 ${selected.size} 项`}
                    {preview && unknown > 0 && `，${unknown} 个未识别用途`}
                    {manual.duplicates > 0 && `，已去除 ${manual.duplicates} 个重复 ID`}
                    {missing > 0 && `，${missing} 个尚未选择用途`}
                    {pendingChat > 0 && `，${pendingChat} 个对话能力建议未确认`}
                    {ignored.length > 0 && `，${ignored.length} 个生成建议未确认，不会启用`}
                </p>
                {withdrawn > 0 && <StatusBanner tone="error">主目录缺席 {withdrawn} 项。仅应用选中的下架项，受影响的默认用途需重选。</StatusBanner>}
                {hasChatSuggestions && <p>对话能力建议未经验证，确认后才会应用。联网仅配置协议，不会默认开启。</p>}
                {ignored.length > 0 && <p>生成建议未经验证，确认后可能产生图片费用。</p>}
                {ignored.length > 0 && <details className="min-w-0 break-all text-sm"><summary className="cursor-pointer">未采纳的生成建议</summary>{ignored.join("、")}</details>}
                {preview && !conflicted && previousChoices.size > 0 && (
                    <details className="min-w-0 break-all" data-ai-previous-selection="">
                        <summary className="cursor-pointer">上次选择的 {previousChoices.size} 项，请按新目录重新勾选</summary>
                        <ul>{Array.from(previousChoices, ([id, change]) => {
                            return <li key={id}>{id}
                                {purposes.map(({ value, label }) => change?.[value] !== undefined && <span key={value}> · {change[value] ? "开启" : "关闭"}{label}</span>)}
                                {change?.imageProtocol && ` · 图片协议：${change.imageProtocol}`}
                                {change?.acceptChatSuggestions && " · 采纳对话建议"}
                                {previousSelection?.generationDefault === id && " · 生成默认"}
                                {previousSelection?.editingDefault === id && " · 编辑默认"}
                            </li>;
                        })}</ul>
                    </details>
                )}
                {preview && (
                    <div className="ai-provider-filters flex min-w-0 flex-wrap items-center gap-2">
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
                        <Checkbox disabled={locked} checked={differences.every((m) => selected.has(m.id))}
                            onCheckedChange={(checked) => selectRows(differences, checked)} />
                        选择当前列表中的 {differences.length} 项差异
                    </label>
                )}
                {writable && visibleChat.length > 1 && (
                    <Button type="button" variant="outline" disabled={locked} onClick={() => acceptVisibleSuggestions(visibleChat, "acceptChatSuggestions")}>
                        确认当前列表中的 {visibleChat.length} 项对话能力建议
                    </Button>
                )}
                {writable && visibleGeneration.length > 1 && (
                    <Button type="button" variant="outline" disabled={locked} onClick={() => acceptVisibleSuggestions(visibleGeneration, "imageGeneration")}>
                        确认当前列表中的 {visibleGeneration.length} 项生成建议
                    </Button>
                )}
                <div className="min-w-0 divide-y divide-[var(--border)]">
                    {visible.map((model) => {
                        const row = { ...model, ...edits.get(model.id) };
                        const denial = connectionDenial(model.fields?.chat) ?? connectionDenial(model.fields?.streaming);
                        return (
                            <section key={row.id} aria-label={row.id} className="grid min-w-0 gap-2 py-3">
                                <p className="break-all font-medium">{row.displayName !== row.id && `${row.displayName} · `}{row.id}</p>
                                {preview && editable(model) && row.chat && row.chatSuggestion && (
                                    <label className="flex min-w-0 items-start gap-2 text-sm">
                                        <Checkbox data-model-choice="suggestions" aria-label={`${row.id} 确认对话能力建议`} checked={!!row.acceptChatSuggestions}
                                            disabled={!writable || locked} onCheckedChange={(checked) => update(model, { acceptChatSuggestions: checked })} />
                                        <span>确认未验证的对话能力建议：{describeChatSuggestion(row.chatSuggestion)}{row.chatSuggestion.nativeWebSearch && "（不会默认开启联网）"}</span>
                                    </label>
                                )}
                                {diff && !model.locked && !model.manual && (model.changed || selected.has(row.id) || edits.has(row.id)) && (
                                    <label className="flex items-center gap-2">
                                        <Checkbox data-model-choice="apply" aria-label={row.id + " 应用差异"} checked={selected.has(row.id)} disabled={!writable || locked}
                                            onCheckedChange={(checked) => selectRows([model], checked)} />
                                        {model.missing ? "应用下架" : model.previous ? "应用差异" : model.changed ? "添加新模型" : "应用配置"}
                                    </label>
                                )}
                                {diff && model.changed && (
                                    <details className="min-w-0 break-all text-sm">
                                        <summary className="cursor-pointer">对比原值与识别结果</summary>
                                        <ModelComparison model={model} />
                                    </details>
                                )}
                                {!!model.defaults?.length && <p className="break-all">影响默认用途：{model.defaults.map((key) => fieldLabels[key] ?? key).join("、")}</p>}
                                {Object.entries(row.fields ?? {}).map(([key, field]) => field.conflictingSupportAt !== undefined && (
                                    <p key={key} data-ai-risk="declaration">
                                        {fieldLabels[key] ?? key}声明冲突：主目录报告支持，但无法确认已解除限制。暂按不支持处理，请核对服务商配置。
                                    </p>
                                ))}
                                {model.manual && <p>保留手动添加的模型</p>}
                                {model.locked && <p>主目录不完整，保留已有配置。</p>}
                                {model.missing && <p>主目录缺席，应用后停止派发并保留记录。可在模型能力设置中转为手动。</p>}
                                <p className="text-sm text-[var(--muted)]">
                                    {preview ? (row.suggestedImageGeneration && row.source === "suggestion" ? "代理未声明" : sourceLabel(row.source)) : "手动添加 · 未验证"}
                                    {row.id === chatDefault && " · 本服务商默认对话候选"}
                                    {row.deprecated && " · 已弃用"}
                                    {preview && !row.streaming && " · 不支持流式对话"}
                                    {preview && row.vision && " · 视觉输入"}
                                    {preview && row.tools && " · 工具"}
                                    {images && (row.imageGeneration || row.imageEditing || row.suggestedImageGeneration) && (row.imageProtocol === "openai" ? " · OpenAI Images" : " · Gemini generateContent")}
                                    {editable(model) && row.suggestedImageGeneration && !model.imageGeneration && (row.imageGeneration ? " · 已确认生成" : " · 生成建议未验证，需确认")}
                                </p>
                                {!preview && <Input aria-label={row.id + " 别名"} placeholder="别名（可选，调用仍使用原始 ID）" maxLength={100}
                                    value={row.alias ?? ""} disabled={locked || !writable} onInput={(e) => update(model, { alias: e.currentTarget.value })} />}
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
                                            <Checkbox data-model-choice={value} aria-label={`${row.id} ${label}`} checked={row[value]}
                                                disabled={locked || !writable || !editable(model) || (value === "chat" && !!preview && (!!denial || (!row.streaming && !row.chat)))}
                                                onCheckedChange={(checked) => update(model, { [value]: checked })} />
                                            {label}
                                            {preview && !row[value] && <span className="text-sm text-[var(--muted)]">
                                                {value === "chat" && denial ? denial : edits.get(row.id)?.[value] === false ? "手动关闭" : declarationLabel(
                                                    model.fields?.[value], false, value === "imageGeneration" && model.suggestedImageGeneration,
                                                )}
                                            </span>}
                                        </label>
                                    ))}
                                </div>
                                {writable && editable(model) && protocol === "openai-compatible" && (row.imageGeneration || row.imageEditing) && (
                                    <RadioGroup variant="segmented" aria-label={`${row.id} 图片协议`} value={row.imageProtocol}
                                        disabled={locked} onValueChange={(value) => {
                                            if (value === "openai" || value === "gemini") update(model, { imageProtocol: value });
                                        }}>
                                        <RadioGroupItem value="openai">OpenAI</RadioGroupItem>
                                        <RadioGroupItem value="gemini">Gemini</RadioGroupItem>
                                    </RadioGroup>
                                )}
                                {allowDefaults && editable(model) && row.imageGeneration && (defaults !== null || generation === row.id) && (
                                    <label className="flex items-center gap-2">
                                        <Checkbox aria-label={`${row.id} 设为我的生成默认`} disabled={locked} checked={generation === row.id}
                                            onCheckedChange={(value) => setDefault(model, "generation", value)} />
                                        设为我的生成默认
                                    </label>
                                )}
                                {allowDefaults && editable(model) && row.imageEditing && (defaults !== null || editing === row.id) && (
                                    <label className="flex items-center gap-2">
                                        <Checkbox aria-label={`${row.id} 设为我的编辑默认`} disabled={locked} checked={editing === row.id}
                                            onCheckedChange={(value) => setDefault(model, "editing", value)} />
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
                        <Checkbox aria-label="确认替换默认模型" disabled={locked || !writable} checked={replace} onCheckedChange={setReplace} />
                        确认替换已有默认模型：{previous.map((id) => modelsInUse?.find((m) => m.id === id)?.displayName ?? "原模型不可用").join("、")}
                    </label>
                )}
                {impacts.length > 0 && <div className="grid min-w-0 gap-2">
                    <strong>选中项的影响</strong>
                    <ul className="grid gap-1 break-all text-sm">{impacts.map((impact) => <li key={impact}>{impact}</li>)}</ul>
                    <label className="flex items-center gap-2">
                        <Checkbox aria-label="确认更新影响" checked={confirmed} disabled={locked || !writable} onCheckedChange={setConfirmed} />
                        确认更新影响
                    </label>
                </div>}
                {error}
                {conflicted && <p>选择已保留供核对。请按新目录重新选择，旧确认不会自动应用。</p>}
            </div>
            <DialogFooter bordered>
                {warning}
                {blocked && <p id="ai-apply-reason" className="ai-provider-reason">{blocked}</p>}
                <Button type="button" variant="outline" disabled={working} onClick={onClose}>取消</Button>
                {(!existing || diff) && <Button type="button" data-ai-action="back-provider" aria-label={diff ? "返回重新获取" : "返回连接设置"} variant="outline" disabled={working} onClick={onBack}>
                    返回<span className="ai-provider-back-long">{diff ? "重新获取" : "连接设置"}</span>
                </Button>}
                <Button type="button" variant="default" data-ai-action="apply-models" aria-live="polite" disabled={!!blocked || working} onClick={submit}
                    aria-describedby={[warning && "ai-http-risk", blocked && "ai-apply-reason"].filter(Boolean).join(" ") || undefined}>
                    {working ? "保存中…" : diff ? "应用选中项" : "添加并应用"}
                </Button>
            </DialogFooter>
        </>
    );
}
