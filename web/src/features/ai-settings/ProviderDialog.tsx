import { useEffect, useRef, useState } from "react";
import { protocols } from "./CatalogEvidence.tsx";
import type { PurposePolicy } from "@shared/ai/capability.ts";
import { providerApiRoot, resolveProviderProtocol, isLocalOllama, protocolChoices, type ProtocolChoice, type AuthMode } from "@shared/ai/provider-protocol.ts";
import type { AiModelDto, AiProviderDto } from "@shared/ai/types.ts";
import type { DiscoveryMode } from "@shared/ai/model-capabilities.ts";
import type { ProviderPreview, ProviderSelection } from "@shared/ai/provider-preview.ts";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { Input } from "../../components/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group.tsx";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.tsx";
import { SecretInput } from "../../components/searcher/SecretInput.tsx";
import { FormField, FormFields, StatusBanner } from "../../components/searcher/semantic.tsx";
import { api, json } from "../../lib/api.ts";
import { useAiPolicy } from "../ask/ai-access.tsx";
import { DISCOVERY_MODE_ITEMS } from "./ai-settings-helpers.ts";
import { ProviderModelReview } from "./ProviderModelReview.tsx";

export interface ProviderSavePayload extends ProviderSelection {
    editingId: string | null;
    selected?: string[];
    protocol: ProtocolChoice;
    authMode: AuthMode;
    name: string;
    baseUrl: string;
    apiKey: string;
    scope: "user" | "system";
    discoveryMode: DiscoveryMode;
    enabled: boolean;
    approveSharedUsage?: boolean;
    requestKey?: string;
}

interface ProviderDialogProps {
    open: boolean;
    editingProvider: AiProviderDto | null;
    expectedUserId?: string;
    models?: AiModelDto[];
    defaults?: (PurposePolicy["defaults"] & { imageDefaults?: string }) | null;
    action?: "manual" | "review";
    /** Streamlined preset + API key one-step atomic onboarding (e.g. from empty /ask). */
    quickConnect?: boolean;
    /** Only admin backend passes true to manage system-shared providers. */
    allowSystemScope?: boolean;
    /** Lock provider scope when opened from a dedicated surface. */
    fixedScope?: "user" | "system";
    isAdmin: boolean;
    working: boolean;
    onClose: () => void;
    onSave: (payload: ProviderSavePayload) => Promise<string | null | { conflict: string }>;
}

const protocolItems = protocolChoices.map((value) => ({ value, label: protocols[value] }));
function normalizedAddress(value: string) {
    return URL.parse(value)?.href.replace(/\/+$/, "") ?? value.trim();
}
function hostFallbackName(url: string) {
    const parsed = URL.parse(url.trim());
    return parsed?.hostname || "";
}

const presets = [
    { value: "openai", label: "OpenAI", url: "https://api.openai.com/v1" },
    { value: "deepseek", label: "DeepSeek", url: "https://api.deepseek.com/v1" },
    { value: "anthropic", label: "Anthropic", url: "https://api.anthropic.com/v1" },
    { value: "gemini", label: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta" },
    { value: "openrouter", label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
    { value: "ollama", label: "Ollama", url: "http://localhost:11434" },
    { value: "custom", label: "自定义", url: "" },
];

export function ProviderDialog(props: ProviderDialogProps) {
    const title = props.action === "manual" ? "按 ID 添加" : props.action === "review" ? "检查模型更新" : props.editingProvider ? "编辑服务商" : "添加服务商";
    return (
        <Dialog open={props.open} onOpenChange={(open) => {
            if (!open && !props.working) props.onClose();
        }}>
            <DialogContent aria-label={title} scrollable className="ai-provider-dialog max-h-[85dvh]">
                <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
                {props.open && <ProviderForm key={JSON.stringify([props.expectedUserId, props.editingProvider?.id, props.action])} {...props} />}
            </DialogContent>
        </Dialog>
    );
}

function ProviderForm({ editingProvider: editing, expectedUserId, action, quickConnect = false, allowSystemScope = false, fixedScope, models, defaults, isAdmin, working, onClose, onSave }: ProviderDialogProps) {
    const isQuick = quickConnect && !editing && !action;
    const defaultPreset = isQuick ? presets[0] : presets.find((p) => p.value === "custom")!;
    const { can, authorize, state, refresh } = useAiPolicy();
    const writable = can("models", "write");
    const [preset, setPreset] = useState(defaultPreset.value);
    const [protocol, setProtocol] = useState<ProtocolChoice>(editing?.protocol ?? "auto");
    const [authMode, setAuthMode] = useState<AuthMode>(editing?.authMode ?? "key");
    const [name, setName] = useState(editing?.name ?? (isQuick ? defaultPreset.label : ""));
    const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? (isQuick ? defaultPreset.url : ""));
    const touched = useRef({ name: false, url: false, protocol: false });
    const [apiKey, setApiKey] = useState("");
    const [scope, setScope] = useState<"user" | "system">(fixedScope ?? editing?.scope ?? "user");
    const [enabled, setEnabled] = useState<boolean>();
    const [approve, setApprove] = useState(false);
    const [discoveryMode, setDiscoveryMode] = useState<DiscoveryMode>(editing?.discoveryMode ?? "auto");
    const [review, setReview] = useState<ProviderPreview | "manual" | null>(action === "manual" ? "manual" : null);
    const [error, setError] = useState("");
    const [previousSelection, setPreviousSelection] = useState<string[]>([]);
    const [conflicted, setConflicted] = useState(false);
    const [loading, setLoading] = useState(false);
    const request = useRef<AbortController | null>(null);
    const saving = useRef(false);
    const quickKeyRef = useRef<{ fingerprint: string; key: string }>({ fingerprint: "", key: "" });
    const apiKeyInputRef = useRef<HTMLInputElement>(null);
    const active = useRef(false);
    const [authorizing, setAuthorizing] = useState(false);
    const previousStep = useRef(review);
    const fetchButton = useRef<HTMLButtonElement>(null);
    const manualButton = useRef<HTMLButtonElement>(null);
    const errorNotice = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!error) return;
        errorNotice.current?.scrollIntoView?.({ block: "nearest" });
        if (/(?:401|403|密钥|认证|api\s*key)/i.test(error)) apiKeyInputRef.current?.focus();
    }, [error]);
    useEffect(() => {
        if (previousStep.current && !review) {
            const button = previousStep.current === "manual" ? manualButton.current : null;
            (button ?? fetchButton.current)?.focus();
        }
        previousStep.current = review;
    }, [review]);
    useEffect(() => {
        active.current = true;
        return () => {
            active.current = false;
            request.current?.abort();
        };
    }, []);

    const resolved = resolveProviderProtocol(baseUrl.trim(), protocol);
    const local = isLocalOllama(baseUrl.trim());
    const keyless = authMode === "none" && local && protocol === "ollama";
    const resolvedName = name.trim() || (isQuick ? hostFallbackName(baseUrl) : "");
    const connection = {
        name: resolvedName, baseUrl: baseUrl.trim(), apiKey: keyless ? "" : apiKey.trim(), scope,
        discoveryMode: resolved === "openai-compatible" ? discoveryMode : "auto" as const, protocol, authMode,
    };
    // Compare before interpreting /models: it may be part of the saved tenant root.
    const address = normalizedAddress(connection.baseUrl);
    const savedRoot = editing && address === editing.baseUrl;
    const sameAddress = savedRoot && (editing.authMode ?? "key") === authMode &&
        (editing.protocol ?? "openai-compatible") === resolved;
    const url = URL.parse(connection.baseUrl);
    const valid = connection.name && url && /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash && (keyless || sameAddress || connection.apiKey);
    const busy = working || loading || authorizing;
    const shared = scope === "system";
    const pending = isAdmin && shared && editing?.sharedUsagePending;
    const destination = savedRoot ? editing.baseUrl : providerApiRoot(connection.baseUrl, resolved);
    const recipient = connection.baseUrl && (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash)
        ? "请填写 HTTP 或 HTTPS 地址，不含登录凭据、查询参数或片段。"
        : keyless ? "本机免认证，不发送密钥：" + destination : destination
        ? `密钥接收地址：${destination}${/^http:\/\//i.test(destination) ? "（HTTP 明文）" : ""}` : "请先填写接收密钥的地址";
    const reviewProtocol = review && review !== "manual" ? review.protocol ?? resolved : resolved;
    const scopeNote = shared
        ? "系统共享：所有登录用户均可使用已开放的模型，费用由服务商账户承担，受共享用量限额约束。"
        : editing?.scope === "system" ? "改为个人后，其他用户将无法再使用此服务商。" : "仅个人使用";

    function changeUrl(value: string) {
        if (normalizedAddress(value) !== address) {
            setError("");
            setApiKey("");
            setAuthMode("key");
            setDiscoveryMode("auto");
            setApprove(false);
        }
        setBaseUrl(value);
    }

    function stopPreview() {
        request.current?.abort();
        request.current = null;
        setLoading(false);
    }

    async function fetchPreview() {
        if (!valid || busy || request.current || saving.current) return;
        const controller = new AbortController();
        request.current = controller;
        setLoading(true);
        setError("");
        try {
            const path = action && editing ? "/api/ai/providers/" + encodeURIComponent(editing.id) + "/preview" : "/api/ai/providers/preview";
            const result = await api<ProviderPreview>(path, {
                ...json("POST", action ? { expectedUpdatedAt: editing?.updatedAt } : connection), signal: controller.signal, expectedUserId,
            });
            if (controller.signal.aborted) return;
            if (result.models.length) setReview(result);
            else setError("目录中没有模型，请检查地址或按 ID 添加。");
        } catch (e) {
            if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "获取失败，请重试");
        } finally {
            if (request.current === controller) stopPreview();
        }
    }

    async function save(selection: ProviderSelection & { selected?: string[]; requestKey?: string }) {
        if (!valid || busy || conflicted || saving.current || (!writable && (action || review === "manual"))) return;
        saving.current = true;
        setAuthorizing(true);
        setError("");
        try {
            if ((action || selection.changes || selection.manualModels || selection.generationDefault || selection.editingDefault ||
                (pending && approve)) && !(await authorize("write"))) {
                setError("当前不能保存能力更改，请核对配置权限后重试。");
                return;
            }
            if (!active.current) return;
            const message = await onSave({
                ...connection, editingId: editing?.id ?? null,
                enabled: enabled ?? (editing?.enabled !== false || Boolean(connection.apiKey)),
                ...(pending && approve ? { approveSharedUsage: true } : {}),
                ...selection,
            });
            if (!active.current) return;
            if (message && typeof message !== "string") {
                if (selection.selected) setPreviousSelection(selection.selected);
                setConflicted(true);
                setError(message.conflict);
            } else if (message) setError(message);
        } finally {
            saving.current = false;
            setAuthorizing(false);
        }
    }

    function nextQuickRequestKey() {
        // P1-11: include apiKey in the in-memory fingerprint so correcting a bad key uses a fresh requestKey (no 409)
        // while double-clicking with identical input remains idempotent.
        const fingerprint = JSON.stringify([connection.name, connection.baseUrl, connection.apiKey, connection.protocol, connection.authMode, connection.scope, connection.discoveryMode]);
        if (quickKeyRef.current.fingerprint !== fingerprint || !quickKeyRef.current.key) {
            quickKeyRef.current = { fingerprint, key: crypto.randomUUID() };
        }
        return quickKeyRef.current.key;
    }

    const suggestManualFallback = isQuick && !review && /(?:模型|目录|未获取|\/models)/i.test(error);
    const notice = <>
        {error && (
            <StatusBanner ref={errorNotice} tone="error" className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 flex-1">{error}</span>
                {suggestManualFallback && writable && (
                    <Button type="button" variant="outline" size="sm" onClick={() => {
                        setError("");
                        setReview("manual");
                    }}>填写模型 ID</Button>
                )}
            </StatusBanner>
        )}
        {state === "failed" && <StatusBanner tone="error">
            模型权限获取失败，暂时只能查看。
            <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>重试获取权限</Button>
        </StatusBanner>}
    </>;
    if (review) return (
        <ProviderModelReview
            existing={!!action} protocol={reviewProtocol} modelsInUse={models} providerId={editing?.id}
            defaults={defaults?.imageDefaults && (review === "manual" || review.imageDefaults === defaults.imageDefaults) ? defaults : null}
            preview={review === "manual" ? null : review}
            writable={writable} working={busy} onSave={save} shared={shared} conflicted={conflicted} previousSelection={previousSelection}
            onBack={() => { setReview(null); setError(""); setConflicted(false); }}
            onClose={onClose} error={notice}
        >
            <p className="break-all">{connection.name} · {scopeNote}</p>
            <p className="break-all">{recipient}</p>
            <p>{protocols[reviewProtocol]} · {keyless ? "本机免认证" : "API Key 认证"}</p>
        </ProviderModelReview>
    );

    if (action && editing) return (
        <>
            <div className="ai-provider-fields grid gap-3">
                <p className="break-all">{connection.name} · {protocols[resolved]} · {scopeNote}</p>
                <p className="break-all">{recipient}</p>
                <p>只读取目录，不调用模型。核对后仅应用勾选项，保留手动设置。</p>
                {!writable && <p>当前仅可查看，无法应用识别结果。</p>}
                {notice}
            </div>
            <DialogFooter>
                <Button type="button" variant="outline" onClick={loading ? stopPreview : onClose}>{loading ? "取消获取" : "取消"}</Button>
                <Button ref={fetchButton} data-ai-action="fetch-models" type="button" disabled={busy || !writable} onClick={() => void fetchPreview()}>{loading ? "获取中…" : "获取模型"}</Button>
            </DialogFooter>
        </>
    );

    return (
        <form className="ai-provider-form" onSubmit={(event) => {
            event.preventDefault();
            if (editing) void save({});
            else if (isQuick) void save({ requestKey: nextQuickRequestKey() });
            else void fetchPreview();
        }}>
            <FormFields className="ai-provider-fields">
                {!editing && (
                    <FormField label="服务商预设" labelFor="ai-provider-preset">
                        <Select items={presets} value={preset} disabled={busy} onValueChange={(value) => {
                            const item = presets.find((p) => p.value === value);
                            if (!item) return;
                            setPreset(item.value);
                            setError("");
                            quickKeyRef.current = { fingerprint: "", key: "" };
                            if (isQuick) {
                                // P1-01: in quick mode the URL field is hidden on non-custom presets;
                                // always resync URL/name/protocol and clear apiKey so keys never go to a stale endpoint.
                                touched.current = { name: false, url: false, protocol: false };
                                setApiKey("");
                                setName(item.url ? item.label : "");
                                changeUrl(item.url);
                                setProtocol(item.value === "ollama" ? "ollama" : "auto");
                            } else {
                                if (!touched.current.name) setName(item.url ? item.label : "");
                                if (!touched.current.url) {
                                    changeUrl(item.url);
                                    if (!touched.current.protocol) setProtocol(item.value === "ollama" ? "ollama" : "auto");
                                }
                            }
                        }}>
                            <SelectTrigger id="ai-provider-preset" aria-label="服务商预设"><SelectValue /></SelectTrigger>
                            <SelectContent>{presets.map(({ value, label }) => (
                                <SelectItem key={value} value={value}>{label}</SelectItem>
                            ))}</SelectContent>
                        </Select>
                    </FormField>
                )}
                {(!isQuick || preset === "custom") && (
                    <>
                        <FormField label="名称" labelFor="ai-provider-name">
                            <Input id="ai-provider-name" required={!isQuick} maxLength={100} disabled={busy} value={name}
                                placeholder={isQuick ? "留空默认使用域名" : "如 OpenAI、DeepSeek"} onInput={(e) => {
                                    touched.current.name = true;
                                    setName(e.currentTarget.value);
                                }} />
                        </FormField>
                        <FormField label="Base URL" labelFor="ai-provider-base-url">
                            <Input id="ai-provider-base-url" required type="url" maxLength={2048} disabled={busy}
                                placeholder="https://api.openai.com/v1" value={baseUrl} onInput={(e) => {
                                    touched.current.url = true;
                                    changeUrl(e.currentTarget.value);
                                }} />
                        </FormField>
                    </>
                )}
                {local && resolved === "ollama" && (
                    <label className="flex items-start gap-2">
                        <Checkbox aria-label="本机免认证" checked={keyless} disabled={busy} onCheckedChange={(checked) => {
                            setApiKey("");
                            setProtocol("ollama");
                            setAuthMode(checked ? "none" : "key");
                            setApprove(false);
                        }} />
                        本机免认证（仅限 Searcher 服务器上的 Ollama，不是浏览器所在设备）
                    </label>
                )}
                {keyless ? <p className="break-all">{recipient}</p> : <FormField label="API Key" labelFor="ai-api-key" messageId="ai-api-key-hint"
                    hint={<span className="break-all">{recipient}{editing && !sameAddress && "。地址或认证方式已变更，请重新填写 Key"}{editing && !editing.enabled && enabled === undefined && "。填写新 Key 后将自动启用"}</span>}>
                    <SecretInput ref={apiKeyInputRef} key={JSON.stringify([address, protocol])} id="ai-api-key" required={!sameAddress}
                        disabled={busy || !connection.baseUrl} autoComplete="off" aria-describedby="ai-api-key-hint"
                        value={apiKey} onInput={(e) => setApiKey(e.currentTarget.value)}
                        placeholder={sameAddress ? "留空则不修改" : "sk-..."}
                        showLabel="显示 API Key" hideLabel="隐藏 API Key" />
                </FormField>}
                {connection.baseUrl && <p className="text-sm">连接协议：{protocols[resolved]}</p>}
                {editing && (
                    <div className="ai-provider-enable-row flex items-center justify-between gap-3 px-3 py-2 rounded-[var(--control-radius)] bg-[var(--surface)]">
                        <label htmlFor="ai-provider-enabled-switch" className="font-medium cursor-pointer">启用服务商</label>
                        <Switch id="ai-provider-enabled-switch" aria-label="启用该服务商"
                            checked={enabled ?? (editing.enabled || Boolean(connection.apiKey))}
                            disabled={busy} onCheckedChange={setEnabled} />
                    </div>
                )}
                <details>
                    <summary className="cursor-pointer">高级设置</summary>
                    <div className="grid min-w-0 gap-3 pt-3">
                        {isAdmin && allowSystemScope && !fixedScope && (
                            <FormField label="范围">
                                <RadioGroup variant="segmented" aria-label="范围" value={scope} disabled={busy}
                                    onValueChange={(next) => {
                                        if (next === "user" || next === "system") {
                                            setScope(next);
                                            setApprove(false);
                                        }
                                    }}>
                                    <RadioGroupItem value="user">个人</RadioGroupItem>
                                    <RadioGroupItem value="system">系统共享</RadioGroupItem>
                                </RadioGroup>
                            </FormField>
                        )}
                        <FormField label="连接协议" labelFor="ai-provider-protocol">
                            <Select items={protocolItems} value={protocol} disabled={busy} onValueChange={(next) => {
                                if (!next || next === protocol) return;
                                setApiKey("");
                                setAuthMode("key");
                                setDiscoveryMode("auto");
                                touched.current.protocol = true;
                                setProtocol(next as ProtocolChoice);
                                setApprove(false);
                            }}>
                                <SelectTrigger id="ai-provider-protocol" aria-label="连接协议"><SelectValue /></SelectTrigger>
                                <SelectContent>{protocolItems.map(({ value, label }) => (
                                    <SelectItem key={value} value={value}>{label}</SelectItem>
                                ))}</SelectContent>
                            </Select>
                        </FormField>
                        {resolved === "openai-compatible" && <FormField label="扩展目录" labelFor="ai-discovery-mode">
                            <Select items={DISCOVERY_MODE_ITEMS} value={discoveryMode} disabled={busy}
                                onValueChange={(next) => { if (next) setDiscoveryMode(next as DiscoveryMode); }}>
                                <SelectTrigger id="ai-discovery-mode" aria-label="扩展目录"><SelectValue /></SelectTrigger>
                                <SelectContent>{DISCOVERY_MODE_ITEMS.map(({ value, label }) => (
                                    <SelectItem key={value} value={value}>{label}</SelectItem>
                                ))}</SelectContent>
                            </Select>
                        </FormField>}
                        {isQuick && writable && (
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" variant="outline" size="sm" disabled={busy || !valid} onClick={() => void fetchPreview()}>
                                    预览并筛选模型
                                </Button>
                                <Button type="button" variant="outline" size="sm" disabled={busy || !valid} onClick={() => setReview("manual")}>
                                    填写模型 ID
                                </Button>
                            </div>
                        )}
                    </div>
                </details>
                {connection.discoveryMode === "cliproxyapi" && <p>Home 扩展仅补充已有模型的资料，访问同源 /user/models 时保留代理前缀，不发送密钥。</p>}
                {isAdmin && allowSystemScope && <p>{scopeNote}</p>}
                {pending && (
                    <label className="flex items-start gap-2">
                        <Checkbox checked={approve} disabled={busy || !writable} onCheckedChange={setApprove} />
                        同意开放新的付费用途（包括图片生成和编辑）；不勾选则保持原范围
                        {!writable && "。当前部署未开放模型配置权限"}
                    </label>
                )}
                {notice}
            </FormFields>
            <DialogFooter>
                <Button type="button" variant="outline" disabled={working} onClick={loading ? stopPreview : onClose}>
                    {loading ? "取消获取" : "取消"}
                </Button>
                {!isQuick && !editing && writable && (
                    <Button ref={manualButton} type="button" variant="outline" disabled={busy || !valid} onClick={(event) => {
                        if (event.currentTarget.closest("form")?.reportValidity()) {
                            setError("");
                            setReview("manual");
                        }
                    }}>按 ID 添加</Button>
                )}
                <Button ref={fetchButton} type="submit" disabled={busy || !valid}>
                    {loading ? "获取中…" : working ? "保存中…" : editing ? "保存" : isQuick ? "连接并保存" : "获取模型"}
                </Button>
            </DialogFooter>
        </form>
    );
}
