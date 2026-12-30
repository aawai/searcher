import { type SubmitEvent, useEffect, useState } from "react";
import {
    DOCUMENT_LOCK_PASSWORD_MAX_LENGTH,
    DOCUMENT_LOCK_PASSWORD_MIN_LENGTH,
    type DocumentAutoLockPolicy,
    type DocumentLockStatusDto,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogBackdrop,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogPopup,
    DialogPortal,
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
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { errorMessage } from "../../app/state.tsx";
import { useDestructiveAction, useNavigationPending } from "../../app/navigation-guards.tsx";
import {
    changeDocumentLockPassword,
    DOCUMENT_LOCK_POLICY_OPTIONS,
    fetchDocumentLockStatus,
    getCachedDocumentLockStatus,
    relockDocumentLockSession,
    resetDocumentLockPassword,
    setupDocumentLockPassword,
    subscribeDocumentLockStatus,
    updateDocumentLockPolicy,
} from "../documents/document-lock-api.ts";

type DialogMode = "setup" | "change" | "reset" | null;

export function DocumentLockSection({
    isCurrent,
}: {
    isCurrent: () => boolean;
}) {
    const requestAction = useDestructiveAction();
    const navigationPending = useNavigationPending();
    const [status, setStatus] = useState<DocumentLockStatusDto | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [success, setSuccess] = useState("");
    const [dialogMode, setDialogMode] = useState<DialogMode>(null);
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [saving, setSaving] = useState(false);
    const [dialogError, setDialogError] = useState("");

    useEffect(() => {
        let active = true;
        const unsub = subscribeDocumentLockStatus((next) => {
            if (isCurrent()) setStatus(next);
        });
        void fetchDocumentLockStatus({ force: true })
            .then((next) => {
                if (active && isCurrent()) {
                    setStatus(next);
                    setLoading(false);
                }
            })
            .catch((err) => {
                if (active && isCurrent()) {
                    setError(errorMessage(err));
                    setLoading(false);
                }
            });
        return () => {
            active = false;
            unsub();
        };
    }, [isCurrent]);

    const resetDialog = () => {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        setDialogError("");
    };

    const openDialog = (mode: Exclude<DialogMode, null>) => {
        resetDialog();
        setSuccess("");
        setError("");
        setDialogMode(mode);
    };

    const handleSubmit = (e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (saving || !dialogMode) return;
        setDialogError("");

        if (
            newPassword.length < DOCUMENT_LOCK_PASSWORD_MIN_LENGTH ||
            newPassword.length > DOCUMENT_LOCK_PASSWORD_MAX_LENGTH
        ) {
            setDialogError(
                `密码长度须为 ${DOCUMENT_LOCK_PASSWORD_MIN_LENGTH}–${DOCUMENT_LOCK_PASSWORD_MAX_LENGTH} 位字符`,
            );
            return;
        }
        if (newPassword !== confirmPassword) {
            setDialogError("两次输入的密码不一致");
            return;
        }
        if (dialogMode !== "setup" && currentPassword.length === 0) {
            setDialogError(
                dialogMode === "reset"
                    ? "请输入当前账号登录密码"
                    : "请输入原私密文档密码",
            );
            return;
        }

        if (!isCurrent()) return;
        requestAction(savePassword, "private-document");
    };

    const savePassword = async () => {
        if (!isCurrent() || !dialogMode) return;
        setSaving(true);
        try {
            if (dialogMode === "setup") {
                await setupDocumentLockPassword({ password: newPassword });
                if (isCurrent()) setSuccess("私密文档密码已设置");
            } else if (dialogMode === "change") {
                await changeDocumentLockPassword({
                    currentPassword,
                    newPassword,
                });
                if (isCurrent()) setSuccess("私密文档密码已更新");
            } else {
                await resetDocumentLockPassword({
                    accountPassword: currentPassword,
                    newPassword,
                });
                if (isCurrent()) setSuccess("私密文档密码已重置");
            }
            if (isCurrent()) {
                resetDialog();
                setDialogMode(null);
            }
        } catch (err) {
            if (isCurrent()) setDialogError(errorMessage(err));
        } finally {
            if (isCurrent()) setSaving(false);
        }
    };

    const handlePolicyChange = async (value: string) => {
        if (!isCurrent()) return;
        const policy = value as DocumentAutoLockPolicy;
        setError("");
        setSuccess("");
        try {
            await updateDocumentLockPolicy(policy);
            if (isCurrent()) setSuccess("自动锁定策略已更新");
        } catch (err) {
            if (isCurrent()) setError(errorMessage(err));
        }
    };

    const handleRelock = async () => {
        if (!isCurrent()) return;
        setError("");
        setSuccess("");
        try {
            // on_leave may already have completed this exact revocation.
            if (getCachedDocumentLockStatus()?.unlocked !== false) {
                await relockDocumentLockSession();
            }
            if (isCurrent()) setSuccess("已重新锁定私密文档");
        } catch (err) {
            if (isCurrent()) setError(errorMessage(err));
        }
    };

    const selectedPolicyLabel = DOCUMENT_LOCK_POLICY_OPTIONS.find(
        (opt) => opt.value === (status?.autoLockPolicy ?? "idle_10m"),
    )?.label;

    return (
        <SettingsGroup title="私密文档">
            {status && !status.encryptionAvailable && (
                <StatusBanner tone="warning">
                    服务器未配置加密密钥（ENCRYPTION_KEY），暂无法启用文档加密。
                </StatusBanner>
            )}
            {error && <StatusBanner tone="error">{error}</StatusBanner>}
            {success && <StatusBanner tone="success">{success}</StatusBanner>}

            <SettingsRow
                title="私密文档密码"
                description={loading
                    ? "加载中…"
                    : status?.hasPassword
                    ? "已设置，全账号加密文档共用"
                    : "尚未设置"}
            >
                <div className="flex flex-wrap items-center gap-2">
                    {!loading && status && !status.hasPassword && (
                        <Button
                            type="button"
                            size="sm"
                            disabled={!status.encryptionAvailable}
                            onClick={() => openDialog("setup")}
                            data-account-doc-lock-action="setup"
                        >
                            设置密码
                        </Button>
                    )}
                    {!loading && status?.hasPassword && (
                        <>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={!status.encryptionAvailable}
                                onClick={() => openDialog("change")}
                                data-account-doc-lock-action="change"
                            >
                                修改密码
                            </Button>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={!status.encryptionAvailable}
                                onClick={() => openDialog("reset")}
                                data-account-doc-lock-action="reset"
                            >
                                重置
                            </Button>
                        </>
                    )}
                </div>
            </SettingsRow>

            {status?.hasPassword && (
                <SettingsRow
                    title="自动锁定"
                    description="无操作超时或离开文档后需重新输入密码"
                >
                    <Select
                        value={status.autoLockPolicy}
                        onValueChange={(value) => {
                            if (typeof value === "string") {
                                requestAction(() => handlePolicyChange(value), "private-document");
                            }
                        }}
                    >
                        <SelectTrigger
                            className="w-48"
                            aria-label="自动锁定策略"
                            data-account-doc-lock-policy={status.autoLockPolicy}
                        >
                            <SelectValue>{selectedPolicyLabel}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            {DOCUMENT_LOCK_POLICY_OPTIONS.map((opt) => (
                                <SelectItem
                                    key={opt.value}
                                    value={opt.value}
                                    data-account-doc-lock-policy-option={opt.value}
                                >
                                    {opt.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </SettingsRow>
            )}

            {status?.hasPassword && status.unlocked && (
                <SettingsRow title="当前会话" description="已解锁私密文档">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => requestAction(handleRelock, "private-document")}
                        data-account-doc-lock-action="relock"
                    >
                        立即锁定
                    </Button>
                </SettingsRow>
            )}

            <Dialog
                open={dialogMode !== null && !navigationPending}
                onOpenChange={(open) => {
                    if (!open && !saving) {
                        resetDialog();
                        setDialogMode(null);
                    }
                }}
            >
                <DialogPortal>
                    <DialogBackdrop />
                    <DialogPopup className="sm:max-w-md">
                        <form
                            onSubmit={handleSubmit}
                            className="flex flex-col gap-4"
                        >
                            <DialogHeader>
                                <DialogTitle>
                                    {dialogMode === "setup"
                                        ? "设置私密文档密码"
                                        : dialogMode === "change"
                                        ? "修改私密文档密码"
                                        : "重置私密文档密码"}
                                </DialogTitle>
                                <DialogDescription>
                                    {dialogMode === "reset"
                                        ? "验证当前账号登录密码后设置新的私密文档密码。"
                                        : "修改后其他已解锁会话将立即锁定。"}
                                </DialogDescription>
                            </DialogHeader>

                            {dialogError && (
                                <StatusBanner tone="error" role="alert">
                                    {dialogError}
                                </StatusBanner>
                            )}

                            <FormFields>
                                {dialogMode === "change" && (
                                    <FormField label="原私密文档密码">
                                        <SecretInput
                                            value={currentPassword}
                                            onChange={(e) =>
                                                setCurrentPassword(
                                                    e.target.value,
                                                )}
                                            autoComplete="current-password"
                                            disabled={saving}
                                        />
                                    </FormField>
                                )}
                                {dialogMode === "reset" && (
                                    <FormField label="账号登录密码">
                                        <SecretInput
                                            value={currentPassword}
                                            onChange={(e) =>
                                                setCurrentPassword(
                                                    e.target.value,
                                                )}
                                            autoComplete="current-password"
                                            disabled={saving}
                                        />
                                    </FormField>
                                )}
                                <FormField
                                    label="新私密文档密码"
                                    hint={`${DOCUMENT_LOCK_PASSWORD_MIN_LENGTH}–${DOCUMENT_LOCK_PASSWORD_MAX_LENGTH} 位字符`}
                                >
                                    <SecretInput
                                        value={newPassword}
                                        onChange={(e) =>
                                            setNewPassword(e.target.value)}
                                        autoComplete="new-password"
                                        disabled={saving}
                                    />
                                </FormField>
                                <FormField label="确认新密码">
                                    <SecretInput
                                        value={confirmPassword}
                                        onChange={(e) =>
                                            setConfirmPassword(e.target.value)}
                                        autoComplete="new-password"
                                        disabled={saving}
                                    />
                                </FormField>
                            </FormFields>

                            <DialogFooter>
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={saving}
                                    onClick={() => {
                                        resetDialog();
                                        setDialogMode(null);
                                    }}
                                >
                                    取消
                                </Button>
                                <Button
                                    type="submit"
                                    variant="default"
                                    disabled={saving}
                                >
                                    {saving ? "保存中…" : "保存"}
                                </Button>
                            </DialogFooter>
                        </form>
                    </DialogPopup>
                </DialogPortal>
            </Dialog>
        </SettingsGroup>
    );
}
