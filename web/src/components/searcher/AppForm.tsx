import { useAppSessionContext } from "./AppSessionProvider.tsx";
import { Check, Loader2, RefreshCw, Upload } from "lucide-react";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../ui/select.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs.tsx";
import { LogoCandidatePicker } from "./LogoCandidatePicker.tsx";
import { SettingsGroup, SettingsRow, StatusBanner } from "./semantic.tsx";
import { WebAppGlyph } from "./WebAppIcon.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../ui/alert-dialog.tsx";
import { WEBAPP_ICON_UPLOAD_MAX_MIB } from "@shared/webapp-icon-limits.ts";

const ICON_SOURCE_LABELS = {
    website: "网站图标",
    upload: "上传图片",
    url: "网络图片",
    ai: "AI 生成",
    default: "首字母",
} as const;

const CONFIRM_COPY = {
    duplicate: {
        title: "应用已存在，仍要添加？",
        description:
            "已存在相同网址的应用。重复添加可设置不同名称、图标或文件夹。",
        busyLabel: "添加中…",
        idleLabel: "继续添加",
    },
    icon_update: {
        title: "网址已变更，重新获取图标？",
        description: "",
        busyLabel: "更新中…",
        idleLabel: "获取并保存",
    },
} as const;

export function AppForm() {
    const s = useAppSessionContext();
    const {
        editingApp,
        groups,
        appUrl,
        appGroupId,
        appOpenMode,
        appIconSource,
        iconPreviewUrl,
        urlFetchStatus,
        urlFetchMessage,
        urlValidationError,
        isSubmitting,
        iconExpanded,
        iconError,
    } = s;
    // The URL row always keeps its second line, sized for the retry button, so
    // fetch feedback arriving later never moves the rows and footer below it.
    const urlMessage = (
        <span
            className="app-dialog-url-status flex flex-wrap items-center gap-[var(--space-inline-gap)] min-h-[var(--control-compact-height)]"
            data-tone={urlValidationError || urlFetchStatus === "error"
                ? "danger"
                : urlFetchStatus === "success"
                ? "success"
                : undefined}
        >
            {urlValidationError
                ? <span role="alert">{urlValidationError}</span>
                : urlFetchStatus === "loading"
                ? (
                    <>
                        <Loader2 size="1em" className="icon-sm animate-spin" />
                        <span>{urlFetchMessage}</span>
                    </>
                )
                : urlFetchStatus === "success"
                ? (
                    <>
                        <ChromeIcon
                            name="check"
                            fallback={Check}
                            size="1em"
                            className="icon-sm"
                        />
                        <span>{urlFetchMessage}</span>
                    </>
                )
                : urlFetchStatus === "error"
                ? (
                    <>
                        <span>{urlFetchMessage}</span>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={s.handleRetryFetch}
                        >
                            重新获取
                        </Button>
                    </>
                )
                : null}
        </span>
    );
    const groupItems = [
        { value: "", label: "未分组" },
        ...groups.map((g) => ({ value: g.id, label: g.name })),
    ];
    const confirmCopy = CONFIRM_COPY[s.activeConfirmType];
    const isAutoLoading = urlFetchStatus === "loading";

    return (
        <div className="flex flex-col flex-1 min-h-0">
            <form
                onSubmit={s.handleSubmit}
                className="app-dialog-form flex flex-col flex-1 min-h-0 overflow-hidden"
            >
                <div className="flex-1 min-h-0 overflow-y-auto pt-[var(--space-row-gap)] px-[var(--space-5)] pb-[var(--space-5)]">
                    {s.formError && (
                        <StatusBanner
                            tone="error"
                            className="mb-[var(--space-4)]"
                        >
                            {s.formError}
                        </StatusBanner>
                    )}

                    <SettingsGroup>
                        <SettingsRow
                            title="网址"
                            labelFor="app-url-input"
                            className="settings-row--vertical"
                            message={urlMessage}
                            messageId="app-url-message"
                            invalid={Boolean(urlValidationError)}
                        >
                            <Input
                                id="app-url-input"
                                required
                                type="text"
                                placeholder="https://example.com"
                                value={appUrl}
                                onChange={(e) =>
                                    s.handleUrlChange(e.target.value)}
                                onBlur={s.handleUrlBlur}
                                autoFocus={!editingApp}
                                aria-invalid={Boolean(urlValidationError) ||
                                    undefined}
                                aria-describedby="app-url-message"
                            />
                        </SettingsRow>
                        <SettingsRow
                            title="名称"
                            labelFor="app-name-input"
                            className="settings-row--vertical"
                        >
                            <Input
                                id="app-name-input"
                                placeholder="默认使用域名"
                                value={s.appName}
                                onChange={(e) => s.setAppName(e.target.value)}
                            />
                        </SettingsRow>
                        <SettingsRow title="文件夹" labelFor="app-group-select">
                            <Select
                                items={groupItems}
                                value={appGroupId}
                                onValueChange={(next) => {
                                    if (next !== null) s.setAppGroupId(next);
                                }}
                            >
                                <SelectTrigger
                                    id="app-group-select"
                                    aria-label="文件夹"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {groupItems.map((item) => (
                                        <SelectItem
                                            key={item.value || "__none"}
                                            value={item.value}
                                        >
                                            {item.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </SettingsRow>
                    </SettingsGroup>

                    <SettingsGroup>
                        <SettingsRow
                            title="打开方式"
                            description={appOpenMode === "global"
                                ? `当前：${
                                    s.appearance.target === "new_tab"
                                        ? "新标签页"
                                        : "当前页"
                                }`
                                : undefined}
                        >
                            <RadioGroup
                                variant="segmented"
                                aria-label="打开方式"
                                value={appOpenMode}
                                onValueChange={(val) =>
                                    s.setAppOpenMode(
                                        val as
                                            | "global"
                                            | "current"
                                            | "new_tab",
                                    )}
                            >
                                <RadioGroupItem value="global">
                                    跟随全局
                                </RadioGroupItem>
                                <RadioGroupItem value="new_tab">
                                    新标签页
                                </RadioGroupItem>
                                <RadioGroupItem value="current">
                                    当前页
                                </RadioGroupItem>
                            </RadioGroup>
                        </SettingsRow>
                    </SettingsGroup>

                    <SettingsGroup title="图标" headingLevel={3}>
                        <SettingsRow
                            title="当前图标"
                            description={iconPreviewUrl ||
                                    appIconSource !== "default"
                                ? ICON_SOURCE_LABELS[appIconSource]
                                : undefined}
                            message={iconError
                                ? <span role="alert">{iconError}</span>
                                : undefined}
                            invalid={Boolean(iconError)}
                        >
                            {iconPreviewUrl && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                        s.setAppIconAssetId(null);
                                        s.setAppIconSource("default");
                                        s.setIconPreviewUrl(null);
                                        s.setImageLoadError(false);
                                    }}
                                >
                                    重置
                                </Button>
                            )}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                aria-expanded={iconExpanded}
                                onClick={() => s.setIconExpanded(!iconExpanded)}
                            >
                                {iconExpanded ? "收起" : "更换图标"}
                            </Button>
                            <WebAppGlyph
                                className="app-dialog-preview-icon flex-none"
                                app={{
                                    name: s.previewName,
                                    url: `https://${s.previewDomain}`,
                                    iconUrl: iconPreviewUrl,
                                }}
                            />
                        </SettingsRow>
                        {iconExpanded && (
                            <Tabs
                                value={s.iconTab}
                                activation="automatic"
                                onValueChange={(val) =>
                                    s.setIconTab(
                                        val as
                                            | "auto"
                                            | "upload"
                                            | "url"
                                            | "ai",
                                    )}
                            >
                                <SettingsRow
                                    title=""
                                    className="settings-row--vertical"
                                >
                                    <TabsList
                                        variant="line"
                                        aria-label="图标来源"
                                    >
                                        <TabsTrigger value="auto">
                                            网站图标
                                        </TabsTrigger>
                                        <TabsTrigger value="ai">
                                            AI 生成
                                        </TabsTrigger>
                                        <TabsTrigger value="upload">
                                            上传图片
                                        </TabsTrigger>
                                        <TabsTrigger value="url">
                                            网络图片
                                        </TabsTrigger>
                                    </TabsList>
                                </SettingsRow>
                                <TabsContent value="auto">
                                    <SettingsRow title="">
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={isAutoLoading ||
                                                !appUrl.trim()}
                                            onClick={() =>
                                                void s.handleRetryFetch()}
                                        >
                                            {isAutoLoading
                                                ? (
                                                    <Loader2
                                                        size="1em"
                                                        className="icon-sm animate-spin"
                                                    />
                                                )
                                                : (
                                                    <ChromeIcon
                                                        name="refresh"
                                                        fallback={RefreshCw}
                                                        size="1em"
                                                        className="icon-sm"
                                                    />
                                                )}
                                            <span>
                                                {isAutoLoading
                                                    ? "获取中…"
                                                    : "重新获取"}
                                            </span>
                                        </Button>
                                    </SettingsRow>
                                </TabsContent>
                                <TabsContent value="upload">
                                    <SettingsRow
                                        title=""
                                        className="settings-row--vertical"
                                    >
                                        <label className="app-upload-dropzone relative flex flex-col items-center justify-center gap-1 w-full p-3 border border-dashed border-[var(--field-border)] rounded-[var(--control-radius)] bg-[var(--surface-code-well)] cursor-pointer text-center">
                                            <ChromeIcon
                                                name="upload"
                                                fallback={Upload}
                                                size="1em"
                                                className="icon-lg text-[var(--muted)]"
                                            />
                                            <span className="text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium text-[var(--foreground)]">
                                                {s.isUploadingIcon
                                                    ? "上传中…"
                                                    : "上传图片"}
                                            </span>
                                            <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                PNG / JPG / WebP / AVIF / SVG /
                                                ICO，≤{" "}
                                                {WEBAPP_ICON_UPLOAD_MAX_MIB} MB
                                            </span>
                                            <input
                                                type="file"
                                                accept="image/png, image/jpeg, image/webp, image/avif, image/svg+xml, image/x-icon"
                                                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                                disabled={s.isUploadingIcon}
                                                onChange={(e) =>
                                                    void s.handleFileUpload(e)}
                                            />
                                        </label>
                                    </SettingsRow>
                                </TabsContent>
                                <TabsContent value="url">
                                    <SettingsRow
                                        title=""
                                        labelFor="app-icon-url-input"
                                        className="settings-row--vertical"
                                    >
                                        <div className="flex items-center gap-[var(--space-control-gap)] w-full">
                                            <Input
                                                id="app-icon-url-input"
                                                type="url"
                                                className="flex-1 m-0"
                                                aria-label="图片网址"
                                                placeholder="https://example.com/icon.png"
                                                value={s.iconImageUrl}
                                                onChange={(e) =>
                                                    s.setIconImageUrl(
                                                        e.target.value,
                                                    )}
                                            />
                                            <Button
                                                type="button"
                                                variant="outline"
                                                disabled={!s.iconImageUrl
                                                    .trim() ||
                                                    s.isFetchingUrlIcon}
                                                onClick={() =>
                                                    void s.handleUseImageUrl()}
                                            >
                                                {s.isFetchingUrlIcon
                                                    ? "获取中…"
                                                    : "使用"}
                                            </Button>
                                        </div>
                                    </SettingsRow>
                                </TabsContent>
                                <TabsContent value="ai">
                                    <LogoCandidatePicker session={s.logo} />
                                </TabsContent>
                            </Tabs>
                        )}
                    </SettingsGroup>
                </div>

                <div className="flex justify-end gap-[var(--space-control-gap)] shrink-0 border-t border-[var(--border)] px-[var(--space-5)] pt-[var(--space-3)] pb-[max(var(--space-3),env(safe-area-inset-bottom))]">
                    <Button
                        variant="outline"
                        type="button"
                        disabled={isSubmitting}
                        onClick={s.onClose}
                    >
                        取消
                    </Button>
                    <Button
                        variant="default"
                        type="submit"
                        disabled={isSubmitting || !appUrl.trim()}
                    >
                        {isSubmitting
                            ? "保存中…"
                            : editingApp
                            ? "保存"
                            : "添加"}
                    </Button>
                </div>
            </form>
            <AlertDialog
                open={s.confirmDialog !== null}
                onOpenChange={(open) => {
                    if (!open && !isSubmitting) s.handleCancelConfirm();
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{confirmCopy.title}</AlertDialogTitle>
                        {confirmCopy.description && (
                            <AlertDialogDescription>
                                {confirmCopy.description}
                            </AlertDialogDescription>
                        )}
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel
                            disabled={isSubmitting}
                            onClick={s.handleCancelConfirm}
                        >
                            取消
                        </AlertDialogCancel>
                        <AlertDialogAction
                            variant="default"
                            disabled={isSubmitting}
                            onClick={s.activeConfirmType === "duplicate"
                                ? s.handleConfirmDuplicate
                                : s.handleConfirmIconUpdate}
                        >
                            {isSubmitting
                                ? confirmCopy.busyLabel
                                : confirmCopy.idleLabel}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
