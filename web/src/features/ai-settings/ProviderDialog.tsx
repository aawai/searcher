import { useEffect, useState } from "react";
import type { AiProviderDto } from "@shared/ai/types.ts";
import type { DiscoveryMode } from "@shared/ai/model-capabilities.ts";
import { Button } from "../../components/ui/button.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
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
import { SecretInput } from "../../components/searcher/SecretInput.tsx";
import {
    FormField,
    FormFields,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { DISCOVERY_MODE_ITEMS } from "./ai-settings-helpers.ts";

export interface ProviderSavePayload {
    editingId: string | null;
    name: string;
    baseUrl: string;
    apiKey: string;
    scope: "user" | "system";
    discoveryMode: DiscoveryMode;
    enabled: boolean;
}

interface ProviderDialogProps {
    open: boolean;
    editingProvider: AiProviderDto | null;
    isAdmin: boolean;
    working: boolean;
    onClose: () => void;
    onSave: (payload: ProviderSavePayload) => Promise<string | null>;
}

export function ProviderDialog({
    open,
    editingProvider,
    isAdmin,
    working,
    onClose,
    onSave,
}: ProviderDialogProps) {
    const editing = editingProvider?.id ?? null;
    const [name, setName] = useState("");
    const [baseUrl, setBaseUrl] = useState("");
    const [apiKey, setApiKey] = useState("");
    const [scope, setScope] = useState<"user" | "system">("user");
    const [providerEnabled, setProviderEnabled] = useState(true);
    const [providerEnabledTouched, setProviderEnabledTouched] = useState(false);
    const [discoveryMode, setDiscoveryMode] = useState<DiscoveryMode>("auto");
    const [formError, setFormError] = useState("");

    useEffect(() => {
        if (!open) {
            setFormError("");
            return;
        }
        if (editingProvider) {
            setName(editingProvider.name);
            setBaseUrl(editingProvider.baseUrl);
            setApiKey("");
            setScope(editingProvider.scope);
            setProviderEnabled(editingProvider.enabled);
            setProviderEnabledTouched(false);
            setDiscoveryMode(editingProvider.discoveryMode ?? "auto");
        } else {
            setName("");
            setBaseUrl("");
            setApiKey("");
            setScope("user");
            setProviderEnabled(true);
            setProviderEnabledTouched(false);
            setDiscoveryMode("auto");
        }
        setFormError("");
    }, [open, editingProvider]);

    function handleClose() {
        if (working) return;
        setFormError("");
        onClose();
    }

    async function handleSubmit(event: React.FormEvent) {
        event.preventDefault();
        if (working) return;
        setFormError("");
        const error = await onSave({
            editingId: editing,
            name,
            baseUrl,
            apiKey,
            scope,
            discoveryMode,
            enabled: providerEnabled,
        });
        if (error) {
            setFormError(error);
        }
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) handleClose();
            }}
        >
            <DialogContent
                aria-label={editing ? "编辑服务商" : "添加服务商"}
            >
                <DialogHeader>
                    <DialogTitle>
                        {editing ? "编辑服务商" : "添加服务商"}
                    </DialogTitle>
                </DialogHeader>
                <form onSubmit={handleSubmit} className="ai-provider-form grid gap-4">
                    <FormFields>
                        <FormField label="名称" labelFor="ai-provider-name">
                            <Input
                                id="ai-provider-name"
                                required
                                maxLength={100}
                                disabled={working}
                                value={name}
                                placeholder="如 OpenAI、DeepSeek"
                                onChange={(e) => setName(e.target.value)}
                            />
                        </FormField>
                        <FormField
                            label="Base URL"
                            labelFor="ai-provider-base-url"
                        >
                            <Input
                                id="ai-provider-base-url"
                                required
                                type="url"
                                disabled={working}
                                placeholder="https://api.openai.com/v1"
                                value={baseUrl}
                                onChange={(e) => setBaseUrl(e.target.value)}
                            />
                        </FormField>
                        <FormField
                            label="发现方式"
                            labelFor="ai-discovery-mode"
                        >
                            <Select
                                items={DISCOVERY_MODE_ITEMS}
                                value={discoveryMode}
                                disabled={working}
                                onValueChange={(next) => {
                                    if (next !== null) {
                                        setDiscoveryMode(
                                            next as DiscoveryMode,
                                        );
                                    }
                                }}
                            >
                                <SelectTrigger
                                    id="ai-discovery-mode"
                                    aria-label="模型发现方式"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="auto">
                                        自动
                                    </SelectItem>
                                    <SelectItem value="openai-compatible">
                                        OpenAI 兼容
                                    </SelectItem>
                                    <SelectItem value="cliproxyapi">
                                        CLIProxyAPIHome
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        </FormField>
                        <FormField
                            label="API Key"
                            labelFor="ai-api-key"
                            hint={editing && editingProvider &&
                                    !editingProvider.enabled
                                ? "填写新 Key 后将自动启用"
                                : undefined}
                            messageId="ai-api-key-hint"
                        >
                            <SecretInput
                                key={`${editing ?? "new"}-${open}`}
                                id="ai-api-key"
                                required={!editing}
                                disabled={working}
                                autoComplete="off"
                                aria-describedby="ai-api-key-hint"
                                value={apiKey}
                                onChange={(e) => {
                                    const nextVal = e.target.value;
                                    setApiKey(nextVal);
                                    if (
                                        editing &&
                                        editingProvider &&
                                        !editingProvider.enabled &&
                                        !providerEnabledTouched &&
                                        nextVal.trim().length > 0
                                    ) {
                                        setProviderEnabled(true);
                                    }
                                }}
                                placeholder={editing
                                    ? "留空则不修改"
                                    : "sk-..."}
                                showLabel="显示 API Key"
                                hideLabel="隐藏 API Key"
                            />
                        </FormField>
                        {editing && (
                            <div className="ai-provider-enable-row flex items-center justify-between gap-3 px-3 py-2 rounded-[var(--control-radius)] bg-[var(--surface)]">
                                <div className="ai-provider-enable-copy flex flex-col gap-[var(--space-half)] min-w-0">
                                    <label
                                        htmlFor="ai-provider-enabled-switch"
                                        className="ai-provider-enable-label font-medium text-[var(--foreground)] cursor-pointer"
                                    >
                                        启用服务商
                                    </label>
                                </div>
                                <Switch
                                    id="ai-provider-enabled-switch"
                                    aria-label="启用该服务商"
                                    checked={providerEnabled}
                                    disabled={working}
                                    onCheckedChange={(checked) => {
                                        setProviderEnabled(checked);
                                        setProviderEnabledTouched(true);
                                    }}
                                />
                            </div>
                        )}
                        {isAdmin && (
                            <FormField
                                label="范围"
                                hint={editing && editingProvider &&
                                        scope !== editingProvider.scope
                                    ? scope === "system"
                                        ? "切换后所有登录用户均可使用此服务商下已启用的模型"
                                        : "切换后将仅对你本人可见，其他用户无法再使用此服务商"
                                    : undefined}
                            >
                                <RadioGroup
                                    variant="segmented"
                                    aria-label="范围"
                                    value={scope}
                                    disabled={working}
                                    onValueChange={(next) =>
                                        setScope(
                                            next as "user" | "system",
                                        )}
                                >
                                    <RadioGroupItem value="user">
                                        个人
                                    </RadioGroupItem>
                                    <RadioGroupItem value="system">
                                        系统共享
                                    </RadioGroupItem>
                                </RadioGroup>
                            </FormField>
                        )}
                    </FormFields>
                    {formError && (
                        <StatusBanner tone="error">
                            {formError}
                        </StatusBanner>
                    )}
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={working}
                            onClick={handleClose}
                        >
                            取消
                        </Button>
                        <Button
                            type="submit"
                            variant="default"
                            disabled={working}
                        >
                            {working ? "验证中…" : editing ? "保存" : "添加"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
