import {
    type ChangeEvent,
    type DragEvent,
    type RefObject,
    useRef,
    useState,
} from "react";
import {
    Check,
    CheckCircle2,
    Download,
    FileArchive,
    FileCheck,
    FileJson,
    HardDriveDownload,
    KeyRound,
    RefreshCw,
    RotateCcw,
    ShieldAlert,
    ShieldCheck,
    Upload,
} from "lucide-react";
import type { ConfigImportPreviewDto } from "@shared/contracts.ts";
import { Button } from "../components/ui/button.tsx";
import { StatusBanner } from "../components/searcher/semantic.tsx";
import { api, json } from "../lib/api.ts";
import { errorMessage } from "./state.tsx";
import { AdminPanelHeader } from "./AdminShell.tsx";
import { ConfirmAlertDialog } from "./shared-ui.tsx";
import {
    AdminOpsCard,
    AdminPill,
    formatAdminTime,
} from "../features/admin/admin-shared.tsx";
import "../features/admin/admin-ops.css";

interface BackupManifest {
    version: "1.0.0";
    createdAt: number;
    appName: "Searcher";
    counts: {
        users: number;
        webapps: number;
        documents: number;
        auditLogs: number;
        aiProviders: number;
        aiModels: number;
    };
    assets: {
        wallpapersCount: number;
        iconsCount: number;
    };
}

interface ConfigImportResult {
    createdProvidersCount: number;
    updatedProvidersCount: number;
    importedModelsCount: number;
}

interface PendingConfigImport {
    fileName: string;
    config: unknown;
    preview: ConfigImportPreviewDto;
}

interface ZipRestoreState {
    file: File | null;
    manifest: BackupManifest | null;
    validationError: string;
    validationWarnings: string[];
    restoreSuccess: string;
    restoreError: string;
    restoreWarnings: string[];
}

const EMPTY_ZIP_STATE: ZipRestoreState = {
    file: null,
    manifest: null,
    validationError: "",
    validationWarnings: [],
    restoreSuccess: "",
    restoreError: "",
    restoreWarnings: [],
};

const BACKUP_CHECKLIST: readonly { label: string; meta: string }[] = [
    {
        label: "用户与工作区数据",
        meta: "用户账户、应用、笔记、AI 配置与审计记录",
    },
    { label: "系统设置", meta: "全局注册策略、审计保留期与默认偏好" },
    { label: "壁纸与图标文件", meta: "本地存储的壁纸原图与应用图标文件" },
];

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerFileInput(ref: RefObject<HTMLInputElement | null>) {
    if (!ref.current) return;
    ref.current.value = "";
    ref.current.click();
}

/** Names everything the import changes, for the confirmation. */
function describeConfigImport(preview: ConfigImportPreviewDto): string {
    const changes: string[] = [];
    if (preview.changedSettingsCount > 0) {
        changes.push(`覆盖 ${preview.changedSettingsCount} 项系统设置`);
    }
    const providersTouched = preview.createdProvidersCount > 0 ||
        preview.updatedProvidersCount > 0;
    if (providersTouched) {
        const counts = [
            preview.createdProvidersCount > 0
                ? `新建 ${preview.createdProvidersCount} 个`
                : "",
            preview.updatedProvidersCount > 0
                ? `更新 ${preview.updatedProvidersCount} 个`
                : "",
        ].filter(Boolean);
        changes.push(`${counts.join("、")} AI 服务商`);
    }
    if (preview.importedModelsCount > 0) {
        changes.push(`同步 ${preview.importedModelsCount} 个模型`);
    }
    const sentences = [
        changes.length > 0
            ? `将${changes.join("，")}。`
            : "文件与当前配置一致，导入不会改变任何设置。",
    ];
    if (preview.skippedProvidersCount > 0) {
        sentences.push(
            `${preview.skippedProvidersCount} 个同名个人服务商保持不变。`,
        );
    }
    if (providersTouched) sentences.push("文件中未列出的服务商保持不变。");
    return sentences.join("");
}

export function AdminBackupRestore() {
    const configInputRef = useRef<HTMLInputElement>(null);
    const configTriggerRef = useRef<HTMLButtonElement>(null);
    const zipInputRef = useRef<HTMLInputElement>(null);
    const restoreTriggerRef = useRef<HTMLButtonElement>(null);

    const [configBusy, setConfigBusy] = useState(false);
    const [configSuccess, setConfigSuccess] = useState("");
    const [configError, setConfigError] = useState("");
    const [configFileName, setConfigFileName] = useState("");
    const [pendingImport, setPendingImport] = useState<
        PendingConfigImport | null
    >(null);

    const [zip, setZip] = useState<ZipRestoreState>(EMPTY_ZIP_STATE);
    const [isDraggingZip, setIsDraggingZip] = useState(false);
    const [validating, setValidating] = useState(false);
    const [restoring, setRestoring] = useState(false);
    const [restoreModalOpen, setRestoreModalOpen] = useState(false);

    const patchZip = (patch: Partial<ZipRestoreState>) =>
        setZip((prev) => ({ ...prev, ...patch }));

    const zipBusy = validating || restoring;
    const restoreSteps: {
        num: string;
        label: string;
        state: "pending" | "active" | "done";
    }[] = [
        { num: "1", label: "选择文件", state: zip.file ? "done" : "active" },
        {
            num: "2",
            label: "校验备份",
            state: zip.manifest ? "done" : zip.file ? "active" : "pending",
        },
        {
            num: "3",
            label: "确认还原",
            state: zip.restoreSuccess
                ? "done"
                : zip.manifest
                ? "active"
                : "pending",
        },
    ];

    function openZipPicker() {
        if (!zipBusy) triggerFileInput(zipInputRef);
    }

    async function handleConfigFileChange(file: File) {
        setConfigFileName(file.name);
        setConfigError("");
        setConfigSuccess("");
        setConfigBusy(true);
        try {
            let config: unknown;
            try {
                config = JSON.parse(await file.text());
            } catch {
                setConfigError("无法解析 JSON 文件，格式不正确");
                return;
            }
            const preview = await api<ConfigImportPreviewDto>(
                "/api/admin/system/config/preview",
                json("POST", config),
            );
            setPendingImport({ fileName: file.name, config, preview });
        } catch (err) {
            setConfigError(errorMessage(err));
        } finally {
            setConfigBusy(false);
        }
    }

    function handleConfigInputChange(e: ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (file) void handleConfigFileChange(file);
        e.target.value = "";
    }

    async function handleConfirmImport() {
        if (!pendingImport) return;
        setConfigBusy(true);
        try {
            const res = await api<ConfigImportResult>(
                "/api/admin/system/config/import",
                json("POST", pendingImport.config),
            );
            const keyNote = res.createdProvidersCount > 0
                ? "新服务商默认禁用，在 AI 设置中配置 API Key 后启用。"
                : "";
            setConfigSuccess(`已导入“${pendingImport.fileName}”。${keyNote}`);
            setPendingImport(null);
        } catch (err) {
            setConfigError(errorMessage(err));
            setPendingImport(null);
        } finally {
            setConfigBusy(false);
        }
    }

    function selectZipFile(file: File | null) {
        setZip({ ...EMPTY_ZIP_STATE, file });
    }

    function handleZipInputChange(e: ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (file) selectZipFile(file);
        e.target.value = "";
    }

    function handleZipDragOver(e: DragEvent<HTMLDivElement>) {
        e.preventDefault();
        if (!zipBusy) setIsDraggingZip(true);
    }

    function handleZipDragLeave(e: DragEvent<HTMLDivElement>) {
        e.preventDefault();
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsDraggingZip(false);
        }
    }

    function handleZipDrop(e: DragEvent<HTMLDivElement>) {
        e.preventDefault();
        setIsDraggingZip(false);
        if (zipBusy) return;
        const file = e.dataTransfer.files?.[0];
        if (!file) return;
        if (
            !file.name.toLowerCase().endsWith(".zip") &&
            file.type !== "application/zip" &&
            file.type !== "application/x-zip-compressed"
        ) {
            patchZip({ validationError: "请选择扩展名为 .zip 的备份文件" });
            return;
        }
        selectZipFile(file);
    }

    function buildZipFormData(file: File): FormData {
        const formData = new FormData();
        formData.append("backup", file);
        return formData;
    }

    async function handlePreValidate() {
        if (!zip.file) return;
        setValidating(true);
        patchZip({
            validationError: "",
            manifest: null,
            validationWarnings: [],
        });
        try {
            const res = await api<{
                valid: boolean;
                manifest: BackupManifest;
                warnings: string[];
            }>("/api/admin/backup/validate", {
                method: "POST",
                body: buildZipFormData(zip.file),
            });
            if (res.valid && res.manifest) {
                patchZip({
                    manifest: res.manifest,
                    validationWarnings: res.warnings,
                });
            } else {
                patchZip({ validationError: "备份文件校验未通过" });
            }
        } catch (err) {
            patchZip({ validationError: errorMessage(err) });
        } finally {
            setValidating(false);
        }
    }

    async function handleExecuteRestore() {
        if (!zip.file) return;
        setRestoring(true);
        patchZip({ restoreError: "", restoreSuccess: "", restoreWarnings: [] });
        try {
            const restored = await api<{
                manifest: BackupManifest;
                snapshotCreated: boolean;
                snapshotPath: string;
                warnings: string[];
            }>("/api/admin/backup/restore", {
                method: "POST",
                body: buildZipFormData(zip.file),
            });
            patchZip({
                restoreWarnings: restored.warnings,
                restoreSuccess:
                    "备份已还原（已保留还原前快照），重新加载页面后生效；如登录已失效，请重新登录。",
            });
            setRestoreModalOpen(false);
        } catch (err) {
            patchZip({ restoreError: `还原失败：${errorMessage(err)}` });
            setRestoreModalOpen(false);
        } finally {
            setRestoring(false);
        }
    }

    const manifestCells = zip.manifest
        ? [
            {
                label: "生成时间",
                value: formatAdminTime(zip.manifest.createdAt, "compact"),
            },
            { label: "用户", value: zip.manifest.counts.users },
            { label: "应用", value: zip.manifest.counts.webapps },
            { label: "笔记", value: zip.manifest.counts.documents },
            {
                label: "AI 服务商 · 模型",
                value:
                    `${zip.manifest.counts.aiProviders} · ${zip.manifest.counts.aiModels}`,
            },
            {
                label: "壁纸 · 图标",
                value:
                    `${zip.manifest.assets.wallpapersCount} · ${zip.manifest.assets.iconsCount}`,
            },
        ]
        : [];

    return (
        <div className="admin-ops-section">
            <AdminPanelHeader title="备份" />

            <div className="admin-backup-grid">
                <AdminOpsCard
                    headingId="admin-backup-export-heading"
                    title="下载完整备份"
                    description="导出数据库、设置与本地资源（不中断服务）"
                    icon={<HardDriveDownload size="1.1em" />}
                    iconTone="accent"
                >
                    <div className="admin-ops-card-body admin-ops-card-body--padded">
                        <ul className="admin-ops-checklist">
                            {BACKUP_CHECKLIST.map(({ label, meta }) => (
                                <li key={label}>
                                    <Check
                                        className="admin-ops-check-icon"
                                        aria-hidden="true"
                                    />
                                    <div className="admin-ops-check-text">
                                        <span className="admin-ops-check-label">
                                            {label}
                                        </span>
                                        <span className="admin-ops-check-meta">
                                            {meta}
                                        </span>
                                    </div>
                                </li>
                            ))}
                        </ul>

                        <div className="admin-ops-callout">
                            <KeyRound
                                className="admin-ops-callout-icon"
                                aria-hidden="true"
                            />
                            <span>
                                备份不含 <code>ENCRYPTION_KEY</code>
                                ，跨部署还原时须使用相同的加密密钥，否则已保存的
                                AI 服务商 API Key 无法解密。
                            </span>
                        </div>

                        <div className="admin-ops-card-actions">
                            <Button
                                variant="default"
                                render={
                                    <a
                                        href="/api/admin/backup/export"
                                        download
                                    />
                                }
                            >
                                <Download size="1em" aria-hidden="true" />
                                <span>下载备份（ZIP）</span>
                            </Button>
                        </div>
                    </div>
                </AdminOpsCard>

                <AdminOpsCard
                    headingId="admin-backup-restore-heading"
                    title="从备份还原"
                    description="校验后覆盖当前数据、壁纸与图标"
                    icon={<ShieldAlert size="1.1em" />}
                    iconTone="danger"
                    className="admin-danger-surface"
                    badge={
                        <AdminPill tone="danger" dot>
                            <span>覆盖当前数据</span>
                        </AdminPill>
                    }
                >
                    <div className="admin-ops-card-body admin-ops-card-body--padded">
                        <ol
                            className="admin-ops-steps"
                            aria-label="备份还原步骤"
                        >
                            {restoreSteps.map(({ num, label, state }) => (
                                <li
                                    key={num}
                                    className="admin-ops-step"
                                    data-state={state}
                                    aria-current={state === "active"
                                        ? "step"
                                        : undefined}
                                >
                                    <span
                                        className="admin-ops-step-num"
                                        aria-hidden="true"
                                    >
                                        {state === "done"
                                            ? <Check size="0.8em" />
                                            : num}
                                    </span>
                                    <span className="admin-ops-step-label">
                                        {label}
                                    </span>
                                </li>
                            ))}
                        </ol>

                        <input
                            ref={zipInputRef}
                            id="backup-restore-file"
                            type="file"
                            accept=".zip,application/zip"
                            onChange={handleZipInputChange}
                            disabled={zipBusy}
                            className="sr-only"
                            tabIndex={-1}
                            aria-hidden="true"
                        />

                        {!zip.file
                            ? (
                                <div
                                    className="admin-ops-dropzone"
                                    data-dragging={isDraggingZip || undefined}
                                    data-disabled={zipBusy || undefined}
                                    onDragEnter={handleZipDragOver}
                                    onDragOver={handleZipDragOver}
                                    onDragLeave={handleZipDragLeave}
                                    onDrop={handleZipDrop}
                                    onClick={(e) => {
                                        if (
                                            (e.target as HTMLElement).closest(
                                                "button",
                                            )
                                        ) return;
                                        openZipPicker();
                                    }}
                                >
                                    <Upload
                                        className="admin-ops-dropzone-icon"
                                        aria-hidden="true"
                                    />
                                    <p className="admin-ops-dropzone-title">
                                        拖入 ZIP 备份文件，或点击选择
                                    </p>
                                    <p className="admin-ops-dropzone-hint">
                                        支持 Searcher 导出的 ZIP 备份（最大 50
                                        MB）
                                    </p>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={zipBusy}
                                        onClick={openZipPicker}
                                    >
                                        选择 ZIP 文件
                                    </Button>
                                </div>
                            )
                            : (
                                <div className="admin-ops-file-card">
                                    <div className="admin-ops-file-info">
                                        <span
                                            className="admin-ops-icon-chip"
                                            aria-hidden="true"
                                        >
                                            <FileArchive size="1.05em" />
                                        </span>
                                        <div className="admin-ops-file-meta">
                                            <span className="admin-ops-file-name">
                                                {zip.file.name}
                                            </span>
                                            <span className="admin-ops-file-size">
                                                {formatFileSize(zip.file.size)}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="admin-ops-file-actions">
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={zipBusy}
                                            onClick={openZipPicker}
                                        >
                                            更换
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            disabled={zipBusy}
                                            onClick={() => selectZipFile(null)}
                                        >
                                            清除
                                        </Button>
                                    </div>
                                </div>
                            )}

                        {zip.validationError && (
                            <StatusBanner
                                id="backup-validate-error"
                                tone="error"
                                density="compact"
                            >
                                校验失败：{zip.validationError}
                            </StatusBanner>
                        )}

                        {zip.file && !zip.manifest && (
                            <div className="admin-ops-action-row">
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={handlePreValidate}
                                    disabled={zipBusy}
                                    aria-describedby={zip.validationError
                                        ? "backup-validate-error"
                                        : undefined}
                                >
                                    <FileCheck size="1em" aria-hidden="true" />
                                    <span>
                                        {validating ? "校验中…" : "校验备份"}
                                    </span>
                                </Button>
                            </div>
                        )}

                        {zip.manifest && (
                            <>
                                <div
                                    className="admin-ops-verified-strip"
                                    role="status"
                                >
                                    <CheckCircle2
                                        size="1em"
                                        aria-hidden="true"
                                    />
                                    <span>校验通过，备份文件完整可用</span>
                                </div>

                                {zip.validationWarnings.length > 0 && (
                                    <StatusBanner
                                        tone="warning"
                                        density="compact"
                                    >
                                        {zip.validationWarnings.join(" ")}
                                    </StatusBanner>
                                )}

                                <dl className="admin-ops-manifest-grid">
                                    {manifestCells.map(({ label, value }) => (
                                        <div
                                            key={label}
                                            className="admin-ops-manifest-cell"
                                        >
                                            <dt>{label}</dt>
                                            <dd>{value}</dd>
                                        </div>
                                    ))}
                                </dl>

                                <div className="admin-ops-restore-box">
                                    <p className="admin-ops-reassurance">
                                        <ShieldCheck
                                            className="admin-ops-reassurance-icon"
                                            aria-hidden="true"
                                        />
                                        <span>
                                            还原前会自动保存当前数据快照，失败时尝试回滚。
                                        </span>
                                    </p>

                                    {zip.restoreError && (
                                        <StatusBanner
                                            tone="error"
                                            density="compact"
                                        >
                                            {zip.restoreError}
                                        </StatusBanner>
                                    )}
                                    {zip.restoreWarnings.length > 0 && (
                                        <StatusBanner
                                            tone="warning"
                                            density="compact"
                                        >
                                            {zip.restoreWarnings.join(" ")}
                                        </StatusBanner>
                                    )}
                                    {zip.restoreSuccess && (
                                        <StatusBanner
                                            tone="success"
                                            density="compact"
                                        >
                                            {zip.restoreSuccess}
                                        </StatusBanner>
                                    )}

                                    <div className="admin-ops-action-row">
                                        <Button
                                            ref={restoreTriggerRef}
                                            type="button"
                                            variant="destructive"
                                            disabled={restoring}
                                            onClick={() =>
                                                setRestoreModalOpen(true)}
                                        >
                                            <RotateCcw
                                                size="1em"
                                                aria-hidden="true"
                                            />
                                            <span>
                                                {restoring
                                                    ? "还原中…"
                                                    : "还原此备份"}
                                            </span>
                                        </Button>

                                        {zip.restoreSuccess && (
                                            <Button
                                                type="button"
                                                variant="outline"
                                                onClick={() =>
                                                    globalThis.location
                                                        .reload()}
                                            >
                                                <RefreshCw
                                                    size="1em"
                                                    aria-hidden="true"
                                                />
                                                <span>重新加载页面</span>
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            </>
                        )}
                    </div>
                </AdminOpsCard>
            </div>

            <AdminOpsCard
                headingId="admin-backup-config-heading"
                title="系统配置导入与导出（JSON）"
                description="系统设置与系统级 AI 配置（不含用户数据与 API Key）"
                icon={<FileJson size="1.1em" />}
            >
                {(configSuccess || configError) && (
                    <div className="admin-ops-config-feedback">
                        {configSuccess && (
                            <StatusBanner tone="success" density="compact">
                                {configSuccess}
                            </StatusBanner>
                        )}
                        {configError && (
                            <StatusBanner
                                id="config-import-error"
                                tone="error"
                                density="compact"
                            >
                                {configError}
                            </StatusBanner>
                        )}
                    </div>
                )}

                <div className="admin-ops-config-split">
                    <div className="admin-ops-config-pane">
                        <h4 className="admin-ops-config-pane-title">
                            导出配置
                        </h4>
                        <p className="admin-ops-config-pane-desc">
                            导出当前策略与 AI 服务商配置。
                        </p>
                        <div className="admin-ops-action-row">
                            <Button
                                variant="outline"
                                render={
                                    <a
                                        href="/api/admin/system/config/export"
                                        download
                                    />
                                }
                            >
                                <Download size="1em" aria-hidden="true" />
                                <span>导出 JSON</span>
                            </Button>
                        </div>
                    </div>

                    <div className="admin-ops-config-pane">
                        <h4 className="admin-ops-config-pane-title">
                            导入配置
                        </h4>
                        <p className="admin-ops-config-pane-desc">
                            导入前预览变更并确认。
                        </p>
                        <div className="admin-ops-action-row">
                            <input
                                ref={configInputRef}
                                id="config-import-file"
                                type="file"
                                accept=".json,application/json"
                                onChange={handleConfigInputChange}
                                disabled={configBusy}
                                className="sr-only"
                                tabIndex={-1}
                                aria-hidden="true"
                            />
                            <Button
                                ref={configTriggerRef}
                                type="button"
                                variant="outline"
                                disabled={configBusy}
                                aria-describedby={configError
                                    ? "config-import-error"
                                    : undefined}
                                onClick={() => triggerFileInput(configInputRef)}
                            >
                                <Upload size="1em" aria-hidden="true" />
                                <span>
                                    {configBusy ? "读取中…" : "导入 JSON"}
                                </span>
                            </Button>
                            {configFileName && !pendingImport && (
                                <span className="admin-ops-file-size">
                                    {configFileName}
                                </span>
                            )}
                        </div>
                    </div>
                </div>
            </AdminOpsCard>

            <ConfirmAlertDialog
                open={pendingImport !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setPendingImport(null);
                        setConfigFileName("");
                    }
                }}
                finalFocus={configTriggerRef}
                title={`导入“${pendingImport?.fileName}”？`}
                description={pendingImport &&
                    describeConfigImport(pendingImport.preview)}
                confirmLabel={configBusy ? "导入中…" : "导入"}
                confirmVariant="default"
                agentConfirm="导入所选配置文件并覆盖对应系统设置"
                busy={configBusy}
                onConfirm={handleConfirmImport}
            />

            <ConfirmAlertDialog
                open={restoreModalOpen}
                onOpenChange={setRestoreModalOpen}
                finalFocus={restoreTriggerRef}
                title="还原此备份？"
                description={`将用“${zip.file?.name}”覆盖当前的数据库、系统设置、图标和壁纸。`}
                confirmLabel={restoring ? "还原中…" : "还原备份"}
                agentConfirm="用所选备份覆盖当前数据库、系统设置、图标和壁纸"
                busy={restoring}
                onConfirm={handleExecuteRestore}
            />
        </div>
    );
}
