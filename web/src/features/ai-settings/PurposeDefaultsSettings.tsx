import { Button } from "../../components/ui/button.tsx";
import { useAiPolicy, useAiScope } from "../ask/ai-access.tsx";
import { useEffect, useState } from "react";
import {
    pickDefaultAiModel,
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

export function ModelAccessNotice({ space = false }: { space?: boolean }) {
    const { state, can, refresh, reason } = useAiPolicy();
    if (state === "loading") return <StatusBanner>正在获取模型权限…</StatusBanner>;
    if (state === "failed") {
        return (
            <StatusBanner tone="error">
                模型权限获取失败，暂时只能查看。
                <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>
                    重试
                </Button>
            </StatusBanner>
        );
    }
    if (can("models", "write")) {
        return space && !can("spaces", "write")
            ? <StatusBanner>当前空间仅允许查看，不能修改默认模型。</StatusBanner>
            : null;
    }
    const reasons = {
        account: "当前账户仅允许查看模型配置，请联系管理员开通权限。",
        deployment: "当前部署仅允许查看模型配置。",
        invalid: "部署权限配置无效，暂时只能查看。请联系管理员检查配置。",
        production: "生产环境尚未开放模型配置，当前仅允许查看。",
    };
    return <StatusBanner>{reasons[reason ?? "deployment"]}</StatusBanner>;
}

type ReviewedPolicy = PurposePolicy & { imageDefaults?: string };
interface PurposeSettingsProps {
    spaceId?: string;
    revision?: number;
    onDefaults?: (value?: PurposePolicy["defaults"] & { imageDefaults?: string }) => void;
}
export function PurposeDefaultsSettings(props: PurposeSettingsProps) {
    const scope = useAiScope();
    return <DefaultSelectors key={`${scope}:${props.spaceId ?? ""}`} {...props} />;
}
function DefaultSelectors({ spaceId, revision, onDefaults }: PurposeSettingsProps) {
    const { can, authorize } = useAiPolicy();
    const writable =
        can("models", "write") && (!spaceId || can("spaces", "write"));
    const [policy, setPolicy] = useState<PurposePolicy>();
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        let active = true;
        setPolicy(undefined);
        onDefaults?.();
        setError("");
        void api<ReviewedPolicy>(
            "/api/ai/model-defaults" +
                (spaceId ? "?spaceId=" + encodeURIComponent(spaceId) : ""),
        ).then(
            (data) => {
                if (active) {
                    setPolicy(data);
                    onDefaults?.({ ...data.defaults, imageDefaults: data.imageDefaults });
                }
            },
            (err) => {
                if (active) setError(errorMessage(err));
            },
        );
        return () => {
            active = false;
        };
    }, [spaceId, revision, onDefaults]);
    async function save(purpose: ModelPurpose, modelPk: string) {
        if (!writable || saving || (policy?.defaults[purpose] ?? "inherit") === modelPk) return;
        setSaving(true);
        setError("");
        try {
            if (!(await authorize("write", spaceId ? "spaces" : undefined))) return;
            const result = await api<ReviewedPolicy>(
                "/api/ai/model-defaults",
                json("PATCH", {
                    purpose,
                    spaceId,
                    modelPk: modelPk === "inherit" ? null : modelPk,
                }),
            );
            setPolicy(result);
            onDefaults?.({ ...result.defaults, imageDefaults: result.imageDefaults });
            notifyAiModelsChanged();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSaving(false);
        }
    }
    const fallback = !spaceId && policy && policy.defaults.chat === undefined
        ? pickDefaultAiModel(policy.models.filter((model) => model.capabilityStates?.chat.effective), policy.withdrawnDefault)
        : null;
    return (
        <SettingsGroup
            title={spaceId ? "空间默认模型" : "按用途选择模型"}
            footer={
                spaceId
                    ? "手动指定优先。自动选择先看空间专项、个人专项，再看空间对话、个人对话。设置偏好不会开启工具或联网。"
                    : "自动对话先看空间专项、个人专项，再看空间对话、个人对话，最后从合格模型中优先选星标。星标仅表示本服务商默认对话。已失效的选择需重选。"
            }
        >
            <ModelAccessNotice space={!!spaceId} />
            {error && <StatusBanner tone="error">{error}</StatusBanner>}
            {policy &&
                purposes.map((purpose) => {
                    const current = policy.defaults[purpose];
                    const available = (model: AiModelDto) =>
                        model.capabilityStates?.[purpose].effective &&
                        model.capabilityStates[purpose].automatic !== false &&
                        (!requiresChat(purpose) || (model.capabilityStates.chat.effective && model.capabilityStates.chat.automatic !== false));
                    if (!writable) {
                        const selected = policy.models.find((m) => m.id === current);
                        const fallback = spaceId ? "沿用个人设置" : "未设置";
                        return (
                            <SettingsRow key={purpose} title={purposeNames[purpose]}>
                                {current !== undefined ? selected && available(selected)
                                    ? [selected.displayName, selected.providerName].filter(Boolean).join(" · ") : "已失效" : fallback}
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
                    const empty = !options.length;
                    const stale =
                        current !== undefined &&
                        !options.some((o) => o.value === current);
                    options.unshift({
                        value: "inherit",
                        label: spaceId ? "沿用个人设置" : purpose === "chat" && fallback
                            ? "自动：" + [fallback.displayName, fallback.providerName].filter(Boolean).join(" · ") : "未设置",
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
                            description={empty && purpose === "imageEditing"
                                ? "没有可用的编辑模型。请在服务商的模型能力设置中核对「编辑图片」、图片协议和验证结果。仅支持生成的模型不能编辑。"
                                : undefined}
                        >
                            <Select
                                items={options}
                                value={stale ? "stale" : (current ?? "inherit")}
                                disabled={saving || (empty && !stale)}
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
