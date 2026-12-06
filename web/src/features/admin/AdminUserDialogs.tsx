import {
    type FormEvent,
    type RefObject,
    useEffect,
    useRef,
    useState,
} from "react";
import { Link } from "react-router-dom";
import {
    ArrowUpRight,
    KeyRound,
    Lock,
    Trash2,
    UserCheck,
    UserX,
} from "lucide-react";
import type { AdminUserDto } from "@shared/contracts.ts";
import { AUTH_CREDENTIAL_RULES } from "@shared/contracts.ts";
import { routes } from "../../app/routes.ts";
import { errorMessage } from "../../app/state.tsx";
import { ConfirmAlertDialog, useLastDefined } from "../../app/shared-ui.tsx";
import { api, json } from "../../lib/api.ts";
import { UserAvatar } from "../../components/searcher/UserAvatar.tsx";
import {
    FormField,
    FormFields,
    SecretInput,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    AdminPill,
    CopyButton,
    formatAdminTime,
    FormDialogFooter,
    InspectorRow,
    useCopyText,
    UserRolePill,
    UserStatusPills,
} from "./admin-shared.tsx";

const passwordRules = AUTH_CREDENTIAL_RULES.password;
const passwordRule =
    `密码长度须为 ${passwordRules.minLength}–${passwordRules.maxLength} 个字符`;

function isValidPasswordLength(password: string): boolean {
    return password.length >= passwordRules.minLength &&
        password.length <= passwordRules.maxLength;
}

function AdminProtectedNotice({
    isSelf,
    username,
    selfText,
    otherText,
}: {
    isSelf: boolean;
    username: string;
    selfText: string;
    otherText: string;
}) {
    return (
        <div className="admin-protected-notice">
            <Lock
                size="1em"
                className="icon-md admin-protected-notice-icon"
                aria-hidden="true"
            />
            <div className="admin-protected-notice-body">
                {isSelf ? <p>{selfText}</p> : (
                    <>
                        <p>{otherText}</p>
                        <code className="admin-cli-snippet">
                            deno task admin:reset -- {username}
                        </code>
                    </>
                )}
            </div>
        </div>
    );
}

function AccountSecurityLinkButton({ size }: { size?: "sm" }) {
    return (
        <Button
            variant="default"
            size={size}
            render={<Link to={routes.account} />}
        >
            <span>前往账户与安全</span>
            <ArrowUpRight size="1em" className="icon-sm" aria-hidden="true" />
        </Button>
    );
}

export interface CreateUserDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    finalFocus: RefObject<HTMLElement | null>;
    onCreated: (username: string) => Promise<void> | void;
}

const EMPTY_CREATE_FORM = {
    username: "",
    displayName: "",
    email: "",
    password: "",
};

export function CreateUserDialog({
    open,
    onOpenChange,
    finalFocus,
    onCreated,
}: CreateUserDialogProps) {
    const [form, setForm] = useState(EMPTY_CREATE_FORM);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [passwordError, setPasswordError] = useState("");
    const passwordRef = useRef<HTMLInputElement>(null);

    const setField = (key: keyof typeof EMPTY_CREATE_FORM, value: string) =>
        setForm((prev) => ({ ...prev, [key]: value }));

    useEffect(() => {
        if (open) {
            setError("");
            setPasswordError("");
        }
    }, [open]);

    async function handleSubmit(event: FormEvent) {
        event.preventDefault();
        setError("");
        setPasswordError("");
        if (!isValidPasswordLength(form.password)) {
            setPasswordError(passwordRule);
            passwordRef.current?.focus();
            return;
        }
        const normalizedUsername = form.username.trim().toLowerCase();
        setBusy(true);
        try {
            await api(
                "/api/admin/users",
                json("POST", {
                    username: normalizedUsername,
                    displayName: form.displayName.trim(),
                    email: form.email.trim() || undefined,
                    password: form.password,
                }),
            );
            setForm(EMPTY_CREATE_FORM);
            onOpenChange(false);
            await onCreated(normalizedUsername);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!busy) onOpenChange(nextOpen);
            }}
        >
            <DialogContent finalFocus={finalFocus}>
                <DialogHeader>
                    <DialogTitle>新建用户</DialogTitle>
                </DialogHeader>
                <form className="admin-form" onSubmit={handleSubmit}>
                    {error && (
                        <StatusBanner tone="error" density="compact">
                            {error}
                        </StatusBanner>
                    )}
                    <FormFields>
                        <FormField
                            label="用户名"
                            labelFor="create-username"
                            hint="3–32 位字母、数字或下划线"
                            messageId="create-username-hint"
                        >
                            <Input
                                id="create-username"
                                name="username"
                                type="text"
                                required
                                autoFocus
                                autoComplete="off"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                pattern="^[a-zA-Z0-9_]{3,32}$"
                                aria-describedby="create-username-hint"
                                value={form.username}
                                onChange={(e) =>
                                    setField("username", e.target.value)}
                            />
                        </FormField>
                        <FormField
                            label="显示名称"
                            labelFor="create-display-name"
                        >
                            <Input
                                id="create-display-name"
                                name="displayName"
                                type="text"
                                required
                                maxLength={40}
                                autoComplete="off"
                                value={form.displayName}
                                onChange={(e) =>
                                    setField("displayName", e.target.value)}
                            />
                        </FormField>
                        <FormField
                            label="邮箱（可选）"
                            labelFor="create-email"
                        >
                            <Input
                                id="create-email"
                                name="email"
                                type="email"
                                autoComplete="off"
                                spellCheck={false}
                                placeholder="alice@example.com"
                                value={form.email}
                                onChange={(e) =>
                                    setField("email", e.target.value)}
                            />
                        </FormField>
                        <FormField
                            label="初始密码"
                            labelFor="create-password"
                            hint={passwordRule}
                            error={passwordError || undefined}
                            messageId="create-password-hint"
                            invalid={Boolean(passwordError)}
                        >
                            <SecretInput
                                key={open ? "create-open" : "create-closed"}
                                ref={passwordRef}
                                id="create-password"
                                name="password"
                                required
                                minLength={passwordRules.minLength}
                                maxLength={passwordRules.maxLength}
                                autoComplete="new-password"
                                aria-describedby="create-password-hint"
                                aria-invalid={Boolean(passwordError) ||
                                    undefined}
                                value={form.password}
                                onChange={(e) => {
                                    setField("password", e.target.value);
                                    if (passwordError) setPasswordError("");
                                }}
                            />
                        </FormField>
                    </FormFields>
                    <FormDialogFooter
                        busy={busy}
                        submitDisabled={busy || !form.username.trim() ||
                            !form.displayName.trim() || !form.password}
                        submitLabel={busy ? "创建中…" : "创建"}
                        onCancel={() => onOpenChange(false)}
                    />
                </form>
            </DialogContent>
        </Dialog>
    );
}

export interface ResetPasswordDialogProps {
    user: AdminUserDto | null;
    currentUserId: string | undefined;
    onClose: () => void;
    finalFocus: RefObject<HTMLElement | null>;
    onResetSuccess: (username: string) => Promise<void> | void;
}

export function ResetPasswordDialog({
    user,
    currentUserId,
    onClose,
    finalFocus,
    onResetSuccess,
}: ResetPasswordDialogProps) {
    const [newPassword, setNewPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const activeUser = useLastDefined(user);

    useEffect(() => {
        if (user) {
            setNewPassword("");
            setError("");
        }
    }, [user]);

    const isAdminAccount = activeUser?.role === "admin";
    const isSelf = Boolean(
        activeUser && currentUserId && activeUser.id === currentUserId,
    );

    async function handleSubmit(event: FormEvent) {
        event.preventDefault();
        if (!user || user.role === "admin") return;
        setError("");
        if (!isValidPasswordLength(newPassword)) {
            setError(passwordRule);
            return;
        }
        setBusy(true);
        try {
            await api(
                `/api/admin/users/${user.id}/password`,
                json("PUT", { password: newPassword }),
            );
            setNewPassword("");
            onClose();
            await onResetSuccess(user.username);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog
            open={Boolean(user)}
            onOpenChange={(open) => {
                if (!busy && !open) onClose();
            }}
        >
            <DialogContent finalFocus={finalFocus}>
                <DialogHeader>
                    <DialogTitle>
                        重置密码：@{activeUser?.username ?? ""}
                    </DialogTitle>
                    <DialogDescription>
                        {isAdminAccount
                            ? (isSelf
                                ? "管理员密码受安全策略保护，不能在管理后台直接重置。"
                                : "其他管理员账户密码受安全策略保护，不能通过管理后台重置。")
                            : "将退出该用户的全部登录设备，并要求其下次登录时修改密码。"}
                    </DialogDescription>
                </DialogHeader>
                {isAdminAccount
                    ? (
                        <>
                            <AdminProtectedNotice
                                isSelf={isSelf}
                                username={activeUser?.username ?? ""}
                                selfText="请前往“账户与安全”验证当前密码后修改密码，修改后其他设备上的登录将自动失效。"
                                otherText="如需应急重置该管理员密码，请在服务器终端运行以下命令："
                            />
                            <DialogFooter>
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={onClose}
                                >
                                    关闭
                                </Button>
                                {isSelf && <AccountSecurityLinkButton />}
                            </DialogFooter>
                        </>
                    )
                    : (
                        <form className="admin-form" onSubmit={handleSubmit}>
                            <FormField
                                label={`新密码（${passwordRules.minLength}–${passwordRules.maxLength} 个字符）`}
                                labelFor="reset-password-input"
                                error={error || undefined}
                                messageId="reset-password-error"
                                invalid={Boolean(error)}
                            >
                                <SecretInput
                                    key={user?.id ?? "reset-closed"}
                                    id="reset-password-input"
                                    name="password"
                                    required
                                    autoFocus
                                    minLength={passwordRules.minLength}
                                    maxLength={passwordRules.maxLength}
                                    autoComplete="new-password"
                                    placeholder="输入该用户的临时新密码"
                                    aria-invalid={Boolean(error) || undefined}
                                    aria-describedby={error
                                        ? "reset-password-error"
                                        : undefined}
                                    value={newPassword}
                                    onChange={(e) => {
                                        setNewPassword(e.target.value);
                                        if (error) setError("");
                                    }}
                                />
                            </FormField>
                            <FormDialogFooter
                                busy={busy}
                                submitDisabled={busy || !newPassword}
                                submitLabel={busy ? "重置中…" : "重置密码"}
                                onCancel={onClose}
                            />
                        </form>
                    )}
            </DialogContent>
        </Dialog>
    );
}

export interface DeleteUserDialogProps {
    user: AdminUserDto | null;
    onClose: () => void;
    finalFocus: RefObject<HTMLElement | null>;
    onDeleteSuccess: (username: string) => Promise<void> | void;
}

export function DeleteUserDialog({
    user,
    onClose,
    finalFocus,
    onDeleteSuccess,
}: DeleteUserDialogProps) {
    const [confirmText, setConfirmText] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const activeUser = useLastDefined(user);
    const username = activeUser?.username ?? "";

    useEffect(() => {
        if (user) {
            setConfirmText("");
            setError("");
        }
    }, [user]);

    async function handleSubmit(event: FormEvent) {
        event.preventDefault();
        if (!user) return;
        setError("");
        if (confirmText !== user.username) {
            setError(`输入用户名 ${user.username}（不含 @）以确认删除`);
            return;
        }
        setBusy(true);
        try {
            await api(`/api/admin/users/${user.id}?confirm=true`, {
                method: "DELETE",
            });
            setConfirmText("");
            await onDeleteSuccess(user.username);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog
            open={Boolean(user)}
            onOpenChange={(open) => {
                if (!busy && !open) onClose();
            }}
        >
            <DialogContent finalFocus={finalFocus}>
                <DialogHeader>
                    <DialogTitle>删除用户</DialogTitle>
                    <DialogDescription>
                        删除 @{username}{" "}
                        后，其登录状态将立即失效，笔记、应用和偏好将无法访问。此操作不可撤销。
                    </DialogDescription>
                </DialogHeader>
                <form className="admin-form" onSubmit={handleSubmit}>
                    <FormField
                        label={`输入用户名 ${username}（不含 @）以确认`}
                        labelFor="delete-confirm-input"
                        error={error || undefined}
                        messageId="delete-confirm-error"
                        invalid={Boolean(error)}
                    >
                        <Input
                            id="delete-confirm-input"
                            name="confirmUsername"
                            type="text"
                            required
                            autoFocus
                            autoComplete="off"
                            placeholder="输入用户名"
                            aria-invalid={Boolean(error) || undefined}
                            aria-describedby={error
                                ? "delete-confirm-error"
                                : undefined}
                            value={confirmText}
                            onChange={(e) => {
                                setConfirmText(e.target.value);
                                if (error) setError("");
                            }}
                        />
                    </FormField>
                    <FormDialogFooter
                        busy={busy}
                        submitDisabled={busy || confirmText !== username}
                        submitLabel={busy ? "删除中…" : "删除用户"}
                        submitVariant="destructive"
                        onCancel={onClose}
                    />
                </form>
            </DialogContent>
        </Dialog>
    );
}

export interface DisableUserAlertDialogProps {
    user: AdminUserDto | null;
    busy: boolean;
    onClose: () => void;
    onConfirm: (user: AdminUserDto) => Promise<void>;
    finalFocus: RefObject<HTMLElement | null>;
}

export function DisableUserAlertDialog({
    user,
    busy,
    onClose,
    onConfirm,
    finalFocus,
}: DisableUserAlertDialogProps) {
    const activeUser = useLastDefined(user);
    return (
        <ConfirmAlertDialog
            open={Boolean(user)}
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
            finalFocus={finalFocus}
            title={`禁用 @${activeUser?.username ?? ""}？`}
            description="该用户的所有登录设备会立即退出，之后可以随时重新启用。"
            confirmLabel={busy ? "禁用中…" : "禁用"}
            agentConfirm="禁用该用户并使其所有登录设备立即退出"
            busy={busy}
            onConfirm={() => {
                if (user) void onConfirm(user);
            }}
        />
    );
}

export interface UserDetailDialogProps {
    user: AdminUserDto | null;
    isSelf: boolean;
    toggling: boolean;
    onClose: () => void;
    finalFocus: RefObject<HTMLElement | null>;
    onResetPassword: (user: AdminUserDto) => void;
    onToggleDisable: (user: AdminUserDto) => void;
    onDelete: (user: AdminUserDto) => void;
}

export function UserDetailDialog({
    user,
    isSelf,
    toggling,
    onClose,
    finalFocus,
    onResetPassword,
    onToggleDisable,
    onDelete,
}: UserDetailDialogProps) {
    const activeUser = useLastDefined(user);
    const { copied, copyError, copy } = useCopyText(user?.id ?? "");
    const isAdmin = activeUser?.role === "admin";
    const ToggleIcon = activeUser?.disabled ? UserCheck : UserX;

    return (
        <Dialog
            open={Boolean(user)}
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <DialogContent size="md" finalFocus={finalFocus}>
                <DialogHeader>
                    <DialogTitle>用户详情</DialogTitle>
                </DialogHeader>
                {activeUser && (
                    <div className="admin-inspector-body">
                        <div className="admin-inspector-hero">
                            <span
                                className="admin-user-avatar admin-user-avatar--lg"
                                aria-hidden="true"
                            >
                                <UserAvatar user={activeUser} />
                            </span>
                            <div className="admin-inspector-identity">
                                <div className="admin-inspector-name-row">
                                    <span className="admin-inspector-name">
                                        {activeUser.displayName ||
                                            activeUser.username}
                                    </span>
                                    {isSelf && (
                                        <AdminPill tone="accent">
                                            当前登录
                                        </AdminPill>
                                    )}
                                </div>
                                <span className="admin-inspector-handle">
                                    @{activeUser.username}
                                </span>
                                <div className="admin-status-group">
                                    <UserRolePill isAdmin={isAdmin} />
                                    <UserStatusPills
                                        user={activeUser}
                                        wrapped={false}
                                    />
                                </div>
                            </div>
                        </div>

                        <dl className="admin-inspector-list">
                            <InspectorRow
                                label="用户 ID"
                                valueClassName="admin-inspector-copy-cell"
                            >
                                <code className="admin-mono-value">
                                    {activeUser.id}
                                </code>
                                <CopyButton
                                    copied={copied}
                                    label="用户 ID"
                                    onCopy={() => void copy(activeUser.id)}
                                />
                            </InspectorRow>
                            {copyError && (
                                <p
                                    role="alert"
                                    className="admin-inline-alert"
                                >
                                    复制失败，请手动选择并复制用户 ID。
                                </p>
                            )}
                            <InspectorRow label="邮箱">
                                {activeUser.email ?? (
                                    <span className="admin-ua-muted">
                                        未设置
                                    </span>
                                )}
                            </InspectorRow>
                            <InspectorRow
                                label="创建时间"
                                valueClassName="admin-tabular"
                            >
                                {formatAdminTime(activeUser.createdAt, "full")}
                            </InspectorRow>
                            <InspectorRow label="密码状态">
                                {activeUser.mustChangePassword
                                    ? (
                                        <AdminPill tone="warning">
                                            下次登录需改密
                                        </AdminPill>
                                    )
                                    : "正常"}
                            </InspectorRow>
                        </dl>

                        {isAdmin && (
                            <AdminProtectedNotice
                                isSelf={isSelf}
                                username={activeUser.username}
                                selfText="当前登录管理员账户受保护。修改密码或个人资料请前往“账户与安全”。"
                                otherText="其他管理员账户不能在后台禁用、删除或重置密码。如需重置密码，请在服务器终端执行："
                            />
                        )}
                    </div>
                )}

                <DialogFooter className="admin-inspector-footer">
                    {activeUser && !isAdmin && (
                        <div className="admin-inspector-actions">
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => onResetPassword(activeUser)}
                            >
                                <KeyRound
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>重置密码</span>
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={toggling}
                                onClick={() => onToggleDisable(activeUser)}
                            >
                                <ToggleIcon
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>
                                    {activeUser.disabled
                                        ? "启用用户"
                                        : "禁用用户"}
                                </span>
                            </Button>
                            <Button
                                type="button"
                                variant="ghost-danger"
                                size="sm"
                                onClick={() => onDelete(activeUser)}
                            >
                                <Trash2
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>删除用户</span>
                            </Button>
                        </div>
                    )}
                    <div className="admin-inspector-close-group">
                        {isSelf && <AccountSecurityLinkButton size="sm" />}
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={onClose}
                        >
                            关闭
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
