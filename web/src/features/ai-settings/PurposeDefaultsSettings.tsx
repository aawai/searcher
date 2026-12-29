import { useAiAccess } from "../ask/ai-access.tsx";
import { useEffect, useState } from "react";
import {
    purposes,
    requiresChat,
    type ModelPurpose,
    type PurposePolicy,
} from "@shared/ai/capability.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import {
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import { api, json } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import {
    notifyAiCapabilitiesChanged,
    notifyAiModelsChanged,
} from "../omnibox/useAiModels.ts";

export const purposeNames: Record<ModelPurpose, string> = {
    chat: "对话",
    reasoning: "推理",
    vision: "视觉输入",
    tools: "工具调用",
    nativeWebSearch: "原生联网",
    imageGeneration: "生成图片",
    imageEditing: "编辑图片",
};

interface PurposeSettingsProps {
    spaceId?: string;
    models?: AiModelDto[];
}
export function PurposeDefaultsSettings(props: PurposeSettingsProps) {
    return <DefaultSelectors key={props.spaceId ?? ""} {...props} />;
}
function DefaultSelectors({
    spaceId,
    models,
}: {
    spaceId?: string;
    models?: AiModelDto[];
}) {
    const can = useAiAccess();
    const writable =
        can("models", "write") && (!spaceId || can("spaces", "write"));
    const [policy, setPolicy] = useState<PurposePolicy>();
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        let active = true;
        setPolicy(undefined);
        setError("");
        void api<PurposePolicy>(
            "/api/ai/model-defaults" +
                (spaceId ? "?spaceId=" + encodeURIComponent(spaceId) : ""),
        ).then(
            (data) => {
                if (active) setPolicy(data);
            },
            (err) => {
                if (active) setError(errorMessage(err));
            },
        );
        return () => {
            active = false;
        };
    }, [spaceId, models]);
    async function save(purpose: ModelPurpose, modelPk: string) {
        if (!writable || saving) return;
        setSaving(true);
        setError("");
        try {
            const result = await api<PurposePolicy>(
                "/api/ai/model-defaults",
                json("PATCH", {
                    purpose,
                    spaceId,
                    modelPk: modelPk === "inherit" ? null : modelPk,
                }),
            );
            setPolicy(result);
            notifyAiCapabilitiesChanged();
            notifyAiModelsChanged();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }
    return (
        <SettingsGroup
            title={spaceId ? "空间默认模型" : "按用途选择模型"}
            footer={
                spaceId
                    ? "本次选择优先。空间偏好不会开启工具或联网。"
                    : "未设置的普通对话沿用原默认模型。专项用途未设置时需手动选择。"
            }
        >
            {error && <StatusBanner tone="error">{error}</StatusBanner>}
            {policy &&
                purposes.map((purpose) => {
                    const current = policy.defaults[purpose];
                    const available = (model: AiModelDto) =>
                        model.capabilityStates?.[purpose].effective &&
                        (!requiresChat(purpose) || model.capabilityStates.chat.effective);
                    if (!writable) {
                        const selected = policy.models.find((m) => m.id === current);
                        const fallback = spaceId ? "沿用个人设置" : "未设置";
                        return (
                            <SettingsRow key={purpose} title={purposeNames[purpose]}>
                                {current !== undefined ? selected && available(selected)
                                    ? selected.displayName : "已失效" : fallback}
                            </SettingsRow>
                        );
                    }
                    const options = policy.models
                        .filter(available)
                        .map((m) => ({
                            value: m.id,
                            label:
                                m.displayName +
                                " · " +
                                (m.providerName ?? m.modelId),
                        }));
                    const stale =
                        current !== undefined &&
                        !options.some((o) => o.value === current);
                    options.unshift({
                        value: "inherit",
                        label: spaceId ? "沿用个人设置" : "未设置",
                    });
                    if (stale)
                        options.unshift({
                            value: "stale",
                            label: "已失效，请重选",
                        });
                    return (
                        <SettingsRow
                            key={purpose}
                            title={purposeNames[purpose]}
                        >
                            <Select
                                items={options}
                                value={stale ? "stale" : (current ?? "inherit")}
                                disabled={saving}
                                onValueChange={(value) => {
                                    if (value && value !== "stale")
                                        void save(purpose, value);
                                }}
                            >
                                <SelectTrigger
                                    className="max-w-[min(48vw,16rem)]"
                                    aria-label={
                                        purposeNames[purpose] + "默认模型"
                                    }
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {options.map((o) => (
                                        <SelectItem
                                            key={o.value}
                                            value={o.value}
                                            disabled={o.value === "stale"}
                                        >
                                            {o.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </SettingsRow>
                    );
                })}
        </SettingsGroup>
    );
}
