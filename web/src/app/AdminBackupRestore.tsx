import {
    type ChangeEvent,
    type DragEvent,
    type RefObject,
    useEffect,
    useRef,
    useState,
} from "react";
import {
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
import { Checkbox } from "../components/ui/checkbox.tsx";
import { StatusBanner } from "../components/searcher/semantic.tsx";
import { api, json } from "../lib/api.ts";
import { errorMessage } from "./state.tsx";
import { AdminPanelHeader } from "./AdminShell.tsx";
import { ConfirmAlertDialog } from "./shared-ui.tsx";
import {
    AdminOpsCard,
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

interface RecoveryBlock {
    revision: string;
    snapshotAt: number;
    blockedAt: number;
}

function AiRecovery({ restoring }: { restoring: boolean }) {
    const [block, setBlock] = useState<RecoveryBlock | null>(null);
    const [verified, setVerified] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [released, setReleased] = useState(false);
    const endpoint = "/api/admin/system/ai-recovery";
    useEffect(() => {
        setVerified(false);
        setReleased(false);
        if (restoring) return;
        let current = true;
        void api<{ block: RecoveryBlock | null }>(endpoint).then(({ block }) => {
            if (current) setBlock(block);
        }).catch(() => {
            if (current) setError("无法读取 AI 恢复状态，请刷新页面或重新登录。");
        });
        return () => { current = false; };
    }, [restoring]);

    async function release() {
        if (!verified || !block) return;
        setBusy(true);
        setError("");
        try {
            await api(endpoint, json("POST", { revision: block.revision, verified }));
            setBlock(null);
            setReleased(true);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }
    if (released) return <StatusBanner tone="success">已放行新的 AI 调用。旧任务不会重发。</StatusBanner>;
    if (!block && !error) return null;
    return (
        <div className="flex flex-col items-start gap-3">
            {block && <>
                <StatusBanner tone="warning">
                    AI 调用已暂停。从备份时间 {formatAdminTime(block.snapshotAt, "compact")} 到还原时间 {formatAdminTime(block.blockedAt, "compact")}，派发、删除和费用记录可能不完整。放行不会补回缺失记录或重新发送旧任务。
                </StatusBanner>
                <label className="flex items-start gap-2">
                    <Checkbox checked={verified} disabled={busy || restoring}
                        onCheckedChange={setVerified} />
                    已核实服务商账单、未决请求和账户归属，并检查个人与共享限额。
                </label>
                <Button variant="outline" disabled={!verified || busy || restoring} onClick={release}>
                    {busy ? "正在放行…" : "批准恢复 AI 调用"}
                </Button>
            </>}
            {error && <StatusBanner tone="error">{error}</StatusBanner>}
        </div>
    );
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
                setConfigError("JSON 格式不正确");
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
            patchZip({ validationError: "请选择 .zip 备份文件" });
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
                patchZip({ validationError: "备份校验未通过" });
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
                    "备份已还原，刷新页面生效；如登录失效请重新登录。",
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
            { label: "文档", value: zip.manifest.counts.documents },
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
        <div className="admin-ops-section flex flex-col gap-5 min-w-0 [&>.admin-panel-header]:mb-0">
            <AdminPanelHeader title="备份" />
            <AiRecovery key={String(restoring)} restoring={restoring} />

            <div className="admin-backup-grid grid gap-5 items-stretch min-w-0">
                <AdminOpsCard
                    headingId="admin-backup-export-heading"
                    title="导出备份"
                    description="导出数据库、设置与资源"
                    icon={<HardDriveDownload size="1.1em" />}
                    iconTone="accent"
                >
                    <div className="admin-ops-card-body admin-ops-card-body--padded flex flex-col flex-1 gap-4 px-5 py-4 min-w-0">
                        <div className="admin-ops-callout flex items-start gap-2 p-3 rounded-[var(--control-radius)] text-[var(--muted)]">
                            <KeyRound
                                className="admin-ops-callout-icon shrink-0 text-[var(--muted)]"
                                aria-hidden="true"
                            />
                            <span>
                                备份不含 <code>ENCRYPTION_KEY</code>
                                ，跨部署还原须使用相同密钥，否则 AI API Key
                                无法解密。
                            </span>
                        </div>

                        <div className="admin-ops-card-actions flex items-center flex-wrap gap-2 mt-auto pt-2">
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
                                <span>下载 ZIP</span>
                            </Button>
                        </div>
                    </div>
                </AdminOpsCard>

                <AdminOpsCard
                    headingId="admin-backup-restore-heading"
                    title="还原备份"
                    description="覆盖当前数据、壁纸与图标"
                    icon={<ShieldAlert size="1.1em" />}
                    iconTone="danger"
                    className="admin-danger-surface"
                >
                    <div className="admin-ops-card-body admin-ops-card-body--padded flex flex-col flex-1 gap-4 px-5 py-4 min-w-0">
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
                                    className="admin-ops-dropzone flex flex-col flex-1 items-center justify-center text-center gap-2 px-4 py-5 rounded-[var(--control-radius)] cursor-pointer"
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
                                        className="admin-ops-dropzone-icon icon-lg text-[var(--muted)]"
                                        aria-hidden="true"
                                    />
                                    <p className="admin-ops-dropzone-title m-0 font-medium text-[var(--foreground)]">
                                        拖入或选择 ZIP 备份（最大 50 MB）
                                    </p>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={zipBusy}
                                        onClick={openZipPicker}
                                    >
                                        选择文件
                                    </Button>
                                </div>
                            )
                            : (
                                <div className="admin-ops-file-card flex items-center justify-between flex-wrap gap-3 p-3 rounded-[var(--control-radius)] min-w-0">
                                    <div className="admin-ops-file-info flex items-center gap-3 min-w-0">
                                        <span
                                            className="admin-ops-icon-chip inline-flex items-center justify-center shrink-0"
                                            aria-hidden="true"
                                        >
                                            <FileArchive size="1.05em" />
                                        </span>
                                        <div className="admin-ops-file-meta flex flex-col gap-px min-w-0">
                                            <span className="admin-ops-file-name font-medium text-[var(--foreground)] [overflow-wrap:anywhere]">
                                                {zip.file.name}
                                            </span>
                                            <span className="admin-ops-file-size text-[var(--muted)] tabular-nums">
                                                {formatFileSize(zip.file.size)}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="admin-ops-file-actions flex items-center gap-1 shrink-0">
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
                            <div className="admin-ops-action-row flex items-center flex-wrap gap-2">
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
                                    className="admin-ops-verified-strip flex items-center gap-2 px-3 py-2 rounded-[var(--control-radius)] font-medium"
                                    role="status"
                                >
                                    <CheckCircle2
                                        size="1em"
                                        aria-hidden="true"
                                    />
                                    <span>校验通过</span>
                                </div>

                                {zip.validationWarnings.length > 0 && (
                                    <StatusBanner
                                        tone="warning"
                                        density="compact"
                                    >
                                        {zip.validationWarnings.join(" ")}
                                    </StatusBanner>
                                )}

                                <dl className="admin-ops-manifest-grid grid gap-2 m-0">
                                    {manifestCells.map(({ label, value }) => (
                                        <div
                                            key={label}
                                            className="admin-ops-manifest-cell flex flex-col gap-[var(--space-half)] px-3 py-2 rounded-[var(--control-radius)] min-w-0"
                                        >
                                            <dt className="m-0 text-[var(--muted)]">{label}</dt>
                                            <dd className="m-0 font-semibold text-[var(--foreground)] tabular-nums [overflow-wrap:anywhere]">{value}</dd>
                                        </div>
                                    ))}
                                </dl>

                                <div className="admin-ops-restore-box flex flex-col gap-3 pt-3">
                                    <p className="admin-ops-reassurance flex items-start gap-2 m-0 text-[var(--muted)]">
                                        <ShieldCheck
                                            className="admin-ops-reassurance-icon shrink-0"
                                            aria-hidden="true"
                                        />
                                        <span>
                                            还原前自动保存当前快照，失败时回滚。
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

                                    <div className="admin-ops-action-row flex items-center flex-wrap gap-2">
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
                                                    : "开始还原"}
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
                                                <span>刷新页面</span>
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
                title="配置导入与导出"
                description="系统设置与系统级 AI 配置（不含用户数据与 API Key）"
                icon={<FileJson size="1.1em" />}
            >
                {(configSuccess || configError) && (
                    <div className="admin-ops-config-feedback px-5 pt-3">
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

                <div className="admin-ops-config-split grid min-w-0">
                    <div className="admin-ops-config-pane flex flex-col gap-3 px-5 py-4 min-w-0">
                        <h4 className="admin-ops-config-pane-title m-0 font-medium text-[var(--foreground)]">
                            导出配置
                        </h4>
                        <div className="admin-ops-action-row flex items-center flex-wrap gap-2">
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

                    <div className="admin-ops-config-pane flex flex-col gap-3 px-5 py-4 min-w-0">
                        <h4 className="admin-ops-config-pane-title m-0 font-medium text-[var(--foreground)]">
                            导入配置
                        </h4>
                        <div className="admin-ops-action-row flex items-center flex-wrap gap-2">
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
                                <span className="admin-ops-file-size text-[var(--muted)] tabular-nums">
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
                description={`将用“${zip.file?.name}”覆盖当前数据、设置、图标和壁纸。AI 任务不会重发，已清理的正文和附件不会恢复。若无法核对备份后的用量，将暂停 AI 调用，直至管理员核实放行。`}
                confirmLabel={restoring ? "还原中…" : "还原备份"}
                agentConfirm="用所选备份覆盖当前数据库、系统设置、图标和壁纸"
                busy={restoring}
                onConfirm={handleExecuteRestore}
            />
        </div>
    );
}
