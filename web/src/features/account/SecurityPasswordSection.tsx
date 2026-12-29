import { type SubmitEvent, useRef, useState } from "react";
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
import { SecretInput } from "../../components/searcher/SecretInput.tsx";
import {
    FormField,
    FormFields,
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { api, json } from "../../lib/api.ts";
import { captureDraftCleanup } from "../../app/session-drafts.ts";
import { errorMessage } from "../../app/state.tsx";
import { routes } from "../../app/routes.ts";
import { useDestructiveAction, useNavigationPending } from "../../app/navigation-guards.tsx";
import type { PageHost } from "../../app/page-host.tsx";
import {
    handleDialogTabWrap,
    PASSWORD_RULE_TEXT,
    PASSWORD_RULES,
    type PasswordFieldError,
    validatePasswordChange,
} from "./account-helpers.ts";

interface SecurityPasswordSectionProps {
    userId: string;
    host: PageHost;
    isForcedReset: boolean;
    logout: (options: { passwordChanged: true }) => Promise<boolean>;
    isCurrent: () => boolean;
}

export function SecurityPasswordSection({
    userId,
    host,
    isForcedReset,
    logout,
    isCurrent,
}: SecurityPasswordSectionProps) {
    const { navigate } = host;
    const requestDestructiveAction = useDestructiveAction();
    const navigationPending = useNavigationPending();
    const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [passwordSaving, setPasswordSaving] = useState(false);
    const [passwordError, setPasswordError] = useState("");
    // Client checks belong to one field and show in its row; server errors
    // stay in the dialog's banner.
    const [passwordFieldError, setPasswordFieldError] = useState<
        PasswordFieldError | null
    >(null);
    const passwordTriggerRef = useRef<HTMLButtonElement>(null);
    const newPasswordRef = useRef<HTMLInputElement>(null);
    const confirmPasswordRef = useRef<HTMLInputElement>(null);

    const resetPasswordForm = () => {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        setPasswordError("");
        setPasswordFieldError(null);
    };

    const handlePasswordDialogOpenChange = (open: boolean) => {
        if (!open && passwordSaving) return;
        if (!open) resetPasswordForm();
        setPasswordDialogOpen(open);
    };

    const handleChangePassword = (e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        setPasswordError("");
        setPasswordFieldError(null);

        const fieldErr = validatePasswordChange(newPassword, confirmPassword);
        if (fieldErr) {
            setPasswordFieldError(fieldErr);
            if (fieldErr.field === "new") newPasswordRef.current?.focus();
            else confirmPasswordRef.current?.focus();
            return;
        }

        if (!isCurrent() || passwordSaving) return;
        requestDestructiveAction(changePassword);
    };

    const changePassword = async () => {
        if (!isCurrent()) return;
        setPasswordSaving(true);
        const cleanup = captureDraftCleanup(userId);
        let revoked = false;
        try {
            await api(
                "/api/account/password",
                {
                    ...json("PUT", { currentPassword, newPassword }),
                    expectedUserId: userId,
                    onStalePasswordRevocation: () => {
                        revoked = true;
                        cleanup(true);
                    },
                },
            );
        } catch (err) {
            if (!revoked) cleanup(false);
            if (isCurrent()) setPasswordError(errorMessage(err));
            return;
        } finally {
            if (isCurrent()) setPasswordSaving(false);
        }
        cleanup(true);
        // Closing the form cannot leave the revoked account active. The
        // session-bound logout rejects a newer login independently of mount.
        const navigateAfterLogout = isCurrent();
        if (await logout({ passwordChanged: true }) && navigateAfterLogout) {
            navigate(routes.login, { viewTransition: true });
        }
    };

    return (
        <>
            <SettingsGroup title="安全">
                <SettingsRow title="登录密码">
                    <Button
                        ref={passwordTriggerRef}
                        type="button"
                        size="sm"
                        variant={isForcedReset ? "default" : "outline"}
                        onClick={() => setPasswordDialogOpen(true)}
                    >
                        {isForcedReset ? "设置新密码" : "修改密码"}
                    </Button>
                </SettingsRow>
            </SettingsGroup>

            <Dialog
                open={passwordDialogOpen && !navigationPending}
                onOpenChange={handlePasswordDialogOpenChange}
            >
                <DialogPortal>
                    <DialogBackdrop />
                    <DialogPopup
                        className="account-password-dialog"
                        finalFocus={passwordTriggerRef}
                        onKeyDown={handleDialogTabWrap}
                    >
                        <form
                            className="account-password-form flex flex-col gap-4 min-w-0"
                            onSubmit={handleChangePassword}
                        >
                            <DialogHeader>
                                <DialogTitle>
                                    {isForcedReset ? "设置新密码" : "修改密码"}
                                </DialogTitle>
                                <DialogDescription>
                                    修改后所有设备需重新登录，本机未发送的 AI 草稿将被清除。文档草稿和快记保留在本机。
                                </DialogDescription>
                            </DialogHeader>

                            <FormFields>
                                <FormField
                                    label="当前密码"
                                    labelFor="account-current-password"
                                >
                                    <SecretInput
                                        key={passwordDialogOpen
                                            ? "current-open"
                                            : "current-closed"}
                                        id="account-current-password"
                                        name="currentPassword"
                                        required
                                        autoComplete="current-password"
                                        value={currentPassword}
                                        onChange={(e) =>
                                            setCurrentPassword(e.target.value)}
                                    />
                                </FormField>
                                <FormField
                                    label="新密码"
                                    labelFor="account-new-password"
                                    hint={PASSWORD_RULE_TEXT}
                                    error={passwordFieldError?.field === "new"
                                        ? passwordFieldError.message
                                        : undefined}
                                    messageId="account-new-password-hint"
                                    invalid={passwordFieldError?.field ===
                                        "new"}
                                >
                                    <SecretInput
                                        key={passwordDialogOpen
                                            ? "new-open"
                                            : "new-closed"}
                                        ref={newPasswordRef}
                                        id="account-new-password"
                                        name="newPassword"
                                        required
                                        minLength={PASSWORD_RULES.minLength}
                                        maxLength={PASSWORD_RULES.maxLength}
                                        autoComplete="new-password"
                                        aria-describedby="account-new-password-hint"
                                        aria-invalid={passwordFieldError
                                                    ?.field === "new" ||
                                            undefined}
                                        value={newPassword}
                                        onChange={(e) =>
                                            setNewPassword(e.target.value)}
                                    />
                                </FormField>
                                <FormField
                                    label="确认新密码"
                                    labelFor="account-confirm-password"
                                    error={passwordFieldError?.field ===
                                            "confirm"
                                        ? passwordFieldError.message
                                        : undefined}
                                    messageId="account-confirm-password-error"
                                    invalid={passwordFieldError?.field ===
                                        "confirm"}
                                >
                                    <SecretInput
                                        key={passwordDialogOpen
                                            ? "confirm-open"
                                            : "confirm-closed"}
                                        ref={confirmPasswordRef}
                                        id="account-confirm-password"
                                        name="confirmPassword"
                                        required
                                        minLength={PASSWORD_RULES.minLength}
                                        maxLength={PASSWORD_RULES.maxLength}
                                        autoComplete="new-password"
                                        aria-describedby={passwordFieldError
                                                ?.field === "confirm"
                                            ? "account-confirm-password-error"
                                            : undefined}
                                        aria-invalid={passwordFieldError
                                                    ?.field === "confirm" ||
                                            undefined}
                                        value={confirmPassword}
                                        onChange={(e) =>
                                            setConfirmPassword(e.target.value)}
                                    />
                                </FormField>
                            </FormFields>

                            {passwordError && (
                                <StatusBanner tone="error">
                                    {passwordError}
                                </StatusBanner>
                            )}

                            <DialogFooter>
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={passwordSaving}
                                    onClick={() =>
                                        handlePasswordDialogOpenChange(false)}
                                >
                                    取消
                                </Button>
                                <Button
                                    type="submit"
                                    variant="default"
                                    disabled={passwordSaving ||
                                        !currentPassword ||
                                        !newPassword ||
                                        !confirmPassword}
                                >
                                    {passwordSaving ? "更新中…" : "保存"}
                                </Button>
                            </DialogFooter>
                        </form>
                    </DialogPopup>
                </DialogPortal>
            </Dialog>
        </>
    );
}
