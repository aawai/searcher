import { useAppSessionContext } from "./AppSessionProvider.tsx";
import { Check, Loader2, RefreshCw, Upload } from "lucide-react";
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
import { Switch } from "../ui/switch.tsx";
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
import { WEBAPP_ICON_UPLOAD_MAX_MIB } from "../../../../src/shared/webapp-icon-limits.ts";

const ICON_SOURCE_LABELS = {
    website: "网站图标",
    upload: "上传图片",
    url: "网络图片",
    ai: "AI 生成",
    default: "首字母",
} as const;

const CONFIRM_COPY = {
    duplicate: {
        title: "该应用已存在，仍要继续添加吗？",
        description:
            "应用窗口中已存在相同网址的应用。重复添加可用于设置不同的名称、图标或文件夹。",
        busyLabel: "添加中…",
        idleLabel: "继续添加",
    },
    icon_update: {
        title: "网址已改变，是否重新获取网站图标？",
        description: "将获取新网址的图标并保存修改。",
        busyLabel: "更新中…",
        idleLabel: "重新获取并保存",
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
            className="app-dialog-url-status"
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
                        <Check size="1em" className="icon-sm" />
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
                : "输入后自动获取名称与图标"}
        </span>
    );
    const groupItems = [
        { value: "", label: "未放入文件夹" },
        ...groups.map((g) => ({ value: g.id, label: g.name })),
    ];
    const confirmCopy = CONFIRM_COPY[s.activeConfirmType];
    const isAutoLoading = urlFetchStatus === "loading";

    return (
        <div className="app-panel-form-container">
            <form onSubmit={s.handleSubmit} className="app-dialog-form">
                <div className="app-dialog-body">
                    {s.formError && (
                        <StatusBanner
                            tone="error"
                            className="app-dialog-form-error"
                        >
                            {s.formError}
                        </StatusBanner>
                    )}

                    <SettingsGroup title="基础信息" headingLevel={3}>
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
                            title="应用名称"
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

                    <SettingsGroup title="行为" headingLevel={3}>
                        {!editingApp && (
                            <SettingsRow
                                title="固定到首页"
                                labelFor="app-home-fixed"
                                description={appGroupId
                                    ? "随所属文件夹显示"
                                    : undefined}
                            >
                                <Switch
                                    id="app-home-fixed"
                                    aria-label="固定到首页"
                                    checked={appGroupId
                                        ? false
                                        : s.appHomeFixed}
                                    disabled={Boolean(appGroupId)}
                                    onCheckedChange={s.setAppHomeFixed}
                                />
                            </SettingsRow>
                        )}
                        <SettingsRow
                            title="打开方式"
                            description={appOpenMode === "global"
                                ? `当前全局：${
                                    s.appearance.target === "new_tab"
                                        ? "新标签页"
                                        : "当前标签页"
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
                                    当前标签页
                                </RadioGroupItem>
                            </RadioGroup>
                        </SettingsRow>
                    </SettingsGroup>

                    <SettingsGroup title="图标" headingLevel={3}>
                        <SettingsRow
                            title="当前图标"
                            description={iconPreviewUrl ||
                                    appIconSource !== "default"
                                ? (
                                    <>
                                        <span>
                                            {ICON_SOURCE_LABELS[appIconSource]}
                                        </span>
                                        {" · "}
                                        <span
                                            title={s.previewName ||
                                                s.previewDomain}
                                        >
                                            {iconPreviewUrl
                                                ? (s.previewName ||
                                                    s.previewDomain)
                                                : "使用首字母"}
                                        </span>
                                    </>
                                )
                                : <span>使用首字母</span>}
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
                                className="app-dialog-preview-icon"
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
                                    title="图标来源"
                                    className="settings-row--vertical"
                                >
                                    <TabsList
                                        variant="line"
                                        aria-label="图标来源"
                                    >
                                        <TabsTrigger value="auto">
                                            网站图标
                                        </TabsTrigger>
                                        <TabsTrigger value="upload">
                                            上传图片
                                        </TabsTrigger>
                                        <TabsTrigger value="url">
                                            网络图片
                                        </TabsTrigger>
                                        <TabsTrigger value="ai">
                                            AI 生成
                                        </TabsTrigger>
                                    </TabsList>
                                </SettingsRow>
                                <TabsContent value="auto">
                                    <SettingsRow title="自动获取">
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
                                                    <RefreshCw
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
                                        title="图片文件"
                                        className="settings-row--vertical"
                                    >
                                        <label className="app-upload-dropzone">
                                            <Upload
                                                size="1em"
                                                className="icon-lg app-upload-icon"
                                            />
                                            <span className="app-upload-text">
                                                {s.isUploadingIcon
                                                    ? "上传中…"
                                                    : "上传图片"}
                                            </span>
                                            <span className="app-upload-hint">
                                                支持
                                                PNG、JPEG、WebP、AVIF、SVG、ICO，
                                                文件不超过{" "}
                                                {WEBAPP_ICON_UPLOAD_MAX_MIB} MB
                                            </span>
                                            <input
                                                type="file"
                                                accept="image/png, image/jpeg, image/webp, image/avif, image/svg+xml, image/x-icon"
                                                className="app-upload-input"
                                                disabled={s.isUploadingIcon}
                                                onChange={(e) =>
                                                    void s.handleFileUpload(e)}
                                            />
                                        </label>
                                    </SettingsRow>
                                </TabsContent>
                                <TabsContent value="url">
                                    <SettingsRow
                                        title="图片网址"
                                        labelFor="app-icon-url-input"
                                        className="settings-row--vertical"
                                    >
                                        <div className="app-input-with-button">
                                            <Input
                                                id="app-icon-url-input"
                                                type="url"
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
                                                    : "使用图片"}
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

                <div className="app-dialog-footer">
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
                            ? "保存修改"
                            : "添加应用"}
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
                        <AlertDialogDescription>
                            {confirmCopy.description}
                        </AlertDialogDescription>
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
