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
import { Button } from "../ui/button.tsx";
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
        <div className="flex items-baseline gap-2 break-words">
            <span className="shrink-0 w-[68px] text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                {label}
            </span>
            <span className={cn("flex-1 min-w-0", valueClassName)}>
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
                <span className="inline-flex items-center gap-[var(--space-inline-gap)] text-[var(--muted)]">
                    <Loader2 size="1em" className="icon-sm animate-spin" />
                    <span>加载模型…</span>
                </span>
            </SettingsRow>
        );
    }

    if (session.modelError) {
        return (
            <SettingsRow title="图标模型加载失败" description={session.modelError}>
                <Button type="button" variant="outline" size="sm" onClick={session.reloadModels}>
                    重试加载模型
                </Button>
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
                        className="w-7 h-7 rounded-[calc(var(--radius-sm)*0.8)] object-cover shrink-0 shadow-[var(--shadow-glyph-edge)]"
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
            <SettingsRow
                title={session.effectiveReference ? "编辑模型" : "生成模型"}
                labelFor="ai-model-select"
                message={session.permissionHint || (session.staleSelection ? "原模型已不可用，请重新选择。" : undefined)}
                messageId="ai-model-hint"
                description={!models.length ? (
                    <>
                        {session.effectiveReference ? "暂无可编辑图片的模型。" : "暂无可生成图片的模型。"}
                        <Link to={routes.settings("ai")} className="text-[var(--accent)]" onClick={session.onClose}>前往 AI 设置</Link>
                    </>
                ) : undefined}
            >
                <Select
                    items={modelItems}
                    value={session.selectedId || null}
                    onValueChange={(next) => {
                        if (next !== null) session.setSelectedId(next);
                    }}
                    disabled={busy || !models.length}
                >
                    <SelectTrigger id="ai-model-select" aria-label="模型" aria-describedby="ai-model-hint">
                        <SelectValue placeholder="请选择模型" />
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
                        className="app-ai-settings-link text-[var(--accent)] no-underline"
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
            {session.imageProtocol && (
                <SettingsRow
                    title="图片协议"
                    message={session.protocolConflict ? "与旧图标偏好不同，生成前请核对模型协议。" : undefined}
                    messageId="ai-image-protocol-hint"
                >
                    {session.imageProtocol === "gemini" ? "Gemini 原生" : "OpenAI Images"}
                </SettingsRow>
            )}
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
                        className="app-ai-prompt-textarea w-full font-[family-name:var(--font-mono)] leading-[var(--font-body-line-height)]"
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
                    disabled={busy || !!session.permissionHint || !session.selectedId ||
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
                                    <div className="w-full aspect-square grid place-items-center overflow-hidden rounded-[calc(var(--radius)-8px)] bg-[var(--surface-stage)]">
                                        <img
                                            src={candidate.dataUrl}
                                            alt=""
                                            width={128}
                                            height={128}
                                            className="w-full h-full object-contain"
                                        />
                                    </div>
                                    <div className="flex items-center gap-[var(--space-inline-gap)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--foreground)]">
                                        <span
                                            className="app-ai-candidate-radio-dot w-[var(--icon-sm)] h-[var(--icon-sm)] rounded-[var(--radius-pill)] border border-[var(--border-control)] inline-flex items-center justify-center text-[var(--accent-foreground)] bg-transparent"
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
                <DialogContent className="grid-rows-[auto_minmax(0,1fr)_auto]">
                    {confirmSnapshot && (
                        <>
                            <DialogHeader>
                                <DialogTitle>生成 AI 图标</DialogTitle>
                                <DialogDescription>
                                    {confirmSnapshot.reviewedProtocol
                                        ? "旧图标偏好与模型协议不同，请核对下方协议。下一步确认费用。"
                                        : "请核对接收方、提示词和图片数量。下一步确认费用。"}
                                </DialogDescription>
                            </DialogHeader>
                            <div className="flex flex-col gap-2 min-h-0 overflow-y-auto py-1 text-[length:var(--font-body-size)] text-[var(--foreground)]">
                                <ConfirmRow
                                    label="服务商"
                                    valueClassName="font-medium"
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
                                    valueClassName="inline-flex items-center gap-2"
                                >
                                    {confirmSnapshot.referenceIcon && (
                                        <img
                                            src={confirmSnapshot.referenceIcon
                                                .previewUrl}
                                            alt=""
                                            width={20}
                                            height={20}
                                            className="w-7 h-7 rounded-[calc(var(--radius-sm)*0.8)] object-cover shrink-0 shadow-[var(--shadow-glyph-edge)]"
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
                                    valueClassName="font-medium"
                                >
                                    {confirmSnapshot.siteName}
                                </ConfirmRow>
                                {confirmSnapshot.siteDomain && (
                                    <ConfirmRow label="域名">
                                        {confirmSnapshot.siteDomain}
                                    </ConfirmRow>
                                )}
                                <div className="mt-1 pt-2 border-t border-[var(--border)] flex flex-col gap-1">
                                    <div className="text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                                        {confirmSnapshot.isPromptCustomized && confirmSnapshot.count > 1
                                            ? "所有图片使用同一提示词" : "提示词"}
                                    </div>
                                    {confirmSnapshot.prompts.map((prompt, index) => (
                                        <div key={index}>
                                            {confirmSnapshot.prompts.length > 1 && `第 ${index + 1} 张`}
                                            <pre className="m-0 p-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-code-well)] text-[var(--foreground)] font-[family-name:var(--font-mono)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] whitespace-pre-wrap break-words max-h-[140px] overflow-y-auto">
                                                {prompt}
                                            </pre>
                                        </div>
                                    ))}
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
                                    data-agent-confirm="核对图标接收方、生成参数和参考图后继续"
                                    disabled={busy || !!session.permissionHint}
                                    onClick={() => void session.executeGenerate(confirmSnapshot)}
                                >
                                    {confirmSnapshot.reviewedProtocol ? "使用模型协议并继续" : "继续确认费用"}
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
