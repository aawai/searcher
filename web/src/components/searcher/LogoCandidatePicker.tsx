import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import {
    Check,
    ChevronDown,
    ChevronUp,
    Loader2,
    RotateCcw,
    Sparkles,
} from "lucide-react";
import { ICON_PROMPT_MAX_LENGTH } from "@shared/icon-prompts.ts";
import type { LogoSession } from "./useLogoSession.ts";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../ui/dialog.tsx";
import { Button, buttonVariants } from "../ui/button.tsx";
import { routes } from "../../app/routes.ts";
import { Input } from "../ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../ui/select.tsx";
import { Switch } from "../ui/switch.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { cn } from "../../lib/utils.ts";
import { SettingsRow } from "./semantic.tsx";

function ConfirmRow({
    label,
    valueClassName,
    children,
}: {
    label: string;
    valueClassName?: string;
    children: ReactNode;
}) {
    return (
        <div className="app-ai-confirm-item">
            <span className="app-ai-confirm-label">{label}</span>
            <span className={cn("app-ai-confirm-value", valueClassName)}>
                {children}
            </span>
        </div>
    );
}

/** The AI source of the app form's icon group: rows inside that group. */
export function LogoCandidatePicker({ session }: { session: LogoSession }) {
    const {
        busy,
        candidates,
        confirmSnapshot,
        effectivePrompt,
        isPromptCustomized,
        models,
        promptExpanded,
        referenceIcon,
    } = session;

    if (session.loadingModels) {
        return (
            <SettingsRow title="">
                <span className="app-ai-loading">
                    <Loader2 size="1em" className="icon-sm animate-spin" />
                    <span>加载模型…</span>
                </span>
            </SettingsRow>
        );
    }

    if (!models.length) {
        return (
            <SettingsRow
                title=""
                description="暂无可用模型，请先在 AI 设置中配置。"
            >
                <Link
                    to={routes.settings("ai")}
                    className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                    })}
                    onClick={session.onClose}
                >
                    AI 设置
                </Link>
            </SettingsRow>
        );
    }

    const modelItems = models.map((item) => ({
        value: item.id,
        label: `${item.displayName} · ${
            session.providers.find((provider) =>
                provider.id === item.providerId
            )?.name ?? "未知"
        } · ${item.modelId}`,
    }));
    const styleItems = session.styleOptions.map((item) => ({
        value: item.id,
        label: item.label,
    }));
    const closeConfirm = () => {
        session.setConfirmOpen(false);
        session.setConfirmSnapshot(null);
    };
    const PromptChevron = promptExpanded ? ChevronUp : ChevronDown;

    return (
        <>
            {referenceIcon && (
                <SettingsRow
                    title="参考当前图标"
                    labelFor="ai-use-reference-icon"
                >
                    <img
                        src={referenceIcon.previewUrl}
                        alt=""
                        width={28}
                        height={28}
                        className="app-ai-ref-thumb"
                    />
                    <Switch
                        id="ai-use-reference-icon"
                        aria-label="参考当前图标"
                        checked={session.useReferenceIcon}
                        disabled={busy}
                        onCheckedChange={session.setUseReferenceIcon}
                    />
                </SettingsRow>
            )}
            <SettingsRow title="模型" labelFor="ai-model-select">
                <Select
                    items={modelItems}
                    value={session.selectedId}
                    onValueChange={(next) => {
                        if (next !== null) session.setSelectedId(next);
                    }}
                    disabled={busy}
                >
                    <SelectTrigger id="ai-model-select" aria-label="模型">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {modelItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                                {item.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </SettingsRow>
            <SettingsRow
                title="风格"
                labelFor="ai-style-select"
                description={
                    <Link
                        to={routes.settings("ai")}
                        className="app-ai-settings-link"
                        onClick={session.onClose}
                    >
                        管理风格与模板
                    </Link>
                }
            >
                <Select
                    items={styleItems}
                    value={session.style}
                    onValueChange={(next) => {
                        if (next !== null) session.setStyle(next);
                    }}
                    disabled={busy || isPromptCustomized}
                >
                    <SelectTrigger id="ai-style-select" aria-label="风格">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {styleItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                                {item.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </SettingsRow>
            <SettingsRow title="数量">
                <RadioGroup
                    variant="segmented"
                    aria-label="生成数量"
                    value={String(session.count)}
                    disabled={busy}
                    onValueChange={(next) => {
                        const parsed = Number(next);
                        if (parsed === 1 || parsed === 2 || parsed === 3) {
                            session.setCount(parsed);
                        }
                    }}
                >
                    {([1, 2, 3] as const).map((n) => (
                        <RadioGroupItem key={n} value={String(n)}>
                            {n} 张
                        </RadioGroupItem>
                    ))}
                </RadioGroup>
            </SettingsRow>
            <SettingsRow
                title="图片协议"
                message={session.effectiveReference &&
                        session.imageProtocol === "openai"
                    ? "参考图调用 /images/edits；若不支持请切换 Gemini 原生"
                    : undefined}
                messageId="ai-image-protocol-hint"
            >
                <RadioGroup
                    id="ai-image-protocol"
                    variant="segmented"
                    aria-label="图片协议"
                    aria-describedby="ai-image-protocol-hint"
                    value={session.imageProtocol}
                    disabled={busy}
                    onValueChange={(next) => {
                        if (next === "openai" || next === "gemini") {
                            session.setImageProtocol(next);
                        }
                    }}
                >
                    <RadioGroupItem value="openai">
                        OpenAI Images
                    </RadioGroupItem>
                    <RadioGroupItem value="gemini">Gemini 原生</RadioGroupItem>
                </RadioGroup>
            </SettingsRow>
            <SettingsRow
                title="补充描述"
                labelFor="ai-description-input"
                className="settings-row--vertical"
                description={session.description.length > 0
                    ? `${session.description.length}/300`
                    : undefined}
            >
                <Input
                    id="ai-description-input"
                    type="text"
                    placeholder="描述用途或细节（可选）"
                    maxLength={300}
                    value={session.description}
                    onChange={(event) =>
                        session.setDescription(event.target.value)}
                    disabled={busy || isPromptCustomized}
                />
            </SettingsRow>
            <SettingsRow
                title="提示词"
                description={isPromptCustomized ? "已自定义" : undefined}
            >
                {isPromptCustomized && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => session.setCustomPrompt(null)}
                    >
                        <RotateCcw size="1em" className="icon-sm" />
                        <span>恢复默认</span>
                    </Button>
                )}
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-expanded={promptExpanded}
                    onClick={() => session.setPromptExpanded(!promptExpanded)}
                >
                    <PromptChevron size="1em" className="icon-sm" />
                    <span>
                        {promptExpanded ? "收起" : "自定义"}
                    </span>
                </Button>
            </SettingsRow>
            {promptExpanded && (
                <SettingsRow
                    title=""
                    labelFor="ai-custom-prompt"
                    className="settings-row--vertical"
                    description={`${effectivePrompt.length}/${ICON_PROMPT_MAX_LENGTH}`}
                >
                    <Textarea
                        id="ai-custom-prompt"
                        aria-label="自定义提示词"
                        className="app-ai-prompt-textarea"
                        placeholder="输入提示词"
                        rows={7}
                        maxLength={ICON_PROMPT_MAX_LENGTH}
                        value={effectivePrompt}
                        disabled={busy}
                        onChange={(event) =>
                            session.setCustomPrompt(event.target.value)}
                    />
                </SettingsRow>
            )}
            <SettingsRow title="">
                {candidates.length > 0 && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                            session.setCandidates([]);
                            session.setSelectedCandidateIndex(null);
                        }}
                    >
                        清除
                    </Button>
                )}
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || !session.selectedId ||
                        !session.siteName.trim() ||
                        (isPromptCustomized && !effectivePrompt.trim())}
                    onClick={session.promptGenerateConfirm}
                >
                    {busy
                        ? (
                            <Loader2
                                size="1em"
                                className="icon-sm animate-spin"
                            />
                        )
                        : <Sparkles size="1em" className="icon-sm" />}
                    <span>{busy ? "生成中…" : "生成"}</span>
                </Button>
            </SettingsRow>
            {candidates.length > 0 && (
                <SettingsRow
                    title=""
                    className="settings-row--vertical"
                >
                    <RadioGroup
                        className="app-ai-candidates-grid"
                        data-count={String(candidates.length)}
                        aria-label="AI 图标候选"
                        disabled={busy}
                        value={session.selectedCandidateIndex !== null
                            ? String(session.selectedCandidateIndex)
                            : ""}
                        onValueChange={(value) => {
                            const index = Number(value);
                            const candidate = candidates[index];
                            if (Number.isInteger(index) && candidate) {
                                void session.choose(candidate, index);
                            }
                        }}
                    >
                        {candidates.map((candidate, index) => {
                            const isSelected =
                                session.selectedCandidateIndex === index;
                            return (
                                <RadioGroupItem
                                    key={index}
                                    value={String(index)}
                                    disabled={busy}
                                    className={cn(
                                        "app-ai-candidate-card",
                                        isSelected && "is-selected",
                                    )}
                                    aria-label={`选用第 ${
                                        index + 1
                                    } 个 AI 图标`}
                                >
                                    <div className="app-ai-candidate-img-box">
                                        <img
                                            src={candidate.dataUrl}
                                            alt=""
                                            width={128}
                                            height={128}
                                        />
                                    </div>
                                    <div className="app-ai-candidate-footer">
                                        <span
                                            className="app-ai-candidate-radio-dot"
                                            aria-hidden="true"
                                        >
                                            {isSelected && (
                                                <Check
                                                    size="1em"
                                                    className="icon-sm"
                                                />
                                            )}
                                        </span>
                                        <span>
                                            {isSelected
                                                ? "已选用"
                                                : candidates.length === 1
                                                ? "选用"
                                                : `图标 ${index + 1}`}
                                        </span>
                                    </div>
                                </RadioGroupItem>
                            );
                        })}
                    </RadioGroup>
                </SettingsRow>
            )}
            <Dialog
                open={session.confirmOpen}
                onOpenChange={(open) => {
                    if (open) session.setConfirmOpen(true);
                    else closeConfirm();
                }}
            >
                <DialogContent className="app-ai-confirm-dialog">
                    {confirmSnapshot && (
                        <>
                            <DialogHeader>
                                <DialogTitle>生成 AI 图标</DialogTitle>
                                <DialogDescription>
                                    将发送至服务商，可能产生费用。
                                </DialogDescription>
                            </DialogHeader>
                            <div className="app-ai-confirm-body">
                                <ConfirmRow
                                    label="服务商"
                                    valueClassName="app-ai-confirm-value--emphasis"
                                >
                                    {confirmSnapshot.providerName}（
                                    {confirmSnapshot.baseUrl}）
                                </ConfirmRow>
                                <ConfirmRow label="模型">
                                    {confirmSnapshot.modelDisplayName}（
                                    {confirmSnapshot.modelId}）
                                </ConfirmRow>
                                <ConfirmRow
                                    label="模式"
                                    valueClassName="app-ai-confirm-ref-row"
                                >
                                    {confirmSnapshot.referenceIcon && (
                                        <img
                                            src={confirmSnapshot.referenceIcon
                                                .previewUrl}
                                            alt=""
                                            width={20}
                                            height={20}
                                            className="app-ai-ref-thumb"
                                        />
                                    )}
                                    <span>
                                        {confirmSnapshot.referenceIcon
                                            ? "参考图"
                                            : "文生图"} ·{" "}
                                        {confirmSnapshot.count} 张
                                    </span>
                                </ConfirmRow>
                                <ConfirmRow label="图片协议">
                                    {confirmSnapshot.imageProtocol === "gemini"
                                        ? "Gemini 原生"
                                        : "OpenAI Images"}
                                </ConfirmRow>
                                <ConfirmRow label="风格">
                                    {confirmSnapshot.isPromptCustomized
                                        ? "自定义"
                                        : confirmSnapshot.styleLabel}
                                </ConfirmRow>
                                <ConfirmRow
                                    label="名称"
                                    valueClassName="app-ai-confirm-value--emphasis"
                                >
                                    {confirmSnapshot.siteName}
                                </ConfirmRow>
                                {confirmSnapshot.siteDomain && (
                                    <ConfirmRow label="域名">
                                        {confirmSnapshot.siteDomain}
                                    </ConfirmRow>
                                )}
                                <div className="app-ai-confirm-prompt-box">
                                    <div className="app-ai-confirm-prompt-title">
                                        提示词
                                    </div>
                                    <pre className="app-ai-confirm-prompt-pre">
                                        {confirmSnapshot.finalPrompt}
                                    </pre>
                                </div>
                            </div>
                            <DialogFooter>
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={closeConfirm}
                                >
                                    取消
                                </Button>
                                <Button
                                    type="button"
                                    variant="default"
                                    disabled={busy}
                                    onClick={() => {
                                        const snapshot = confirmSnapshot;
                                        closeConfirm();
                                        void session.executeGenerate(snapshot);
                                    }}
                                >
                                    确认生成
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
