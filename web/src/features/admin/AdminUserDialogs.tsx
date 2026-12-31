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
import { SecretInput } from "../../components/searcher/SecretInput.tsx";
import {
    FormField,
    FormFields,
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
        <div className="admin-protected-notice flex items-start gap-3 p-3 rounded-[var(--control-radius)] bg-[var(--warning-soft)] text-[var(--foreground)]">
            <Lock
                size="1em"
                className="icon-md admin-protected-notice-icon mt-[var(--space-half)] shrink-0 text-[var(--muted)]"
                aria-hidden="true"
            />
            <div className="admin-protected-notice-body flex flex-col gap-2 min-w-0 [&_p]:m-0 [&_p]:text-[var(--muted)]">
                {isSelf ? <p>{selfText}</p> : (
                    <>
                        <p>{otherText}</p>
                        <code className="admin-cli-snippet block px-3 py-2 rounded-[var(--radius-sm)] text-[var(--foreground)] overflow-x-auto select-all">
                            pnpm run admin:reset -- {username}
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
            <span>前往账户</span>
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
                    {!isAdminAccount && (
                        <DialogDescription>
                            退出该用户全部设备，下次登录需改密。
                        </DialogDescription>
                    )}
                </DialogHeader>
                {isAdminAccount
                    ? (
                        <>
                            <AdminProtectedNotice
                                isSelf={isSelf}
                                username={activeUser?.username ?? ""}
                                selfText="请前往“账户”验证当前密码后修改。"
                                otherText="应急重置请在服务器终端执行："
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
                                    placeholder="输入临时新密码"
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
                        删除 @{username} 后其数据将无法访问，此操作不可撤销。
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
                        submitLabel={busy ? "删除中…" : "删除"}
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
            description="该用户所有设备会立即退出，可随时重新启用。"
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
    onEditSharedQuota?: (user: AdminUserDto) => void;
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
    onEditSharedQuota,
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
                    <div className="admin-inspector-body flex flex-col gap-4 min-w-0">
                        <div className="admin-inspector-hero flex items-center gap-4 p-3 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] min-w-0">
                            <span
                                className="admin-user-avatar admin-user-avatar--lg inline-flex items-center justify-center shrink-0 rounded-[var(--radius-pill)] font-semibold overflow-hidden select-none"
                                aria-hidden="true"
                            >
                                <UserAvatar user={activeUser} />
                            </span>
                            <div className="admin-inspector-identity flex flex-col gap-1 min-w-0">
                                <div className="admin-inspector-name-row flex flex-wrap items-center gap-2 min-w-0">
                                    <span className="admin-inspector-name font-semibold text-[var(--foreground)] [overflow-wrap:anywhere]">
                                        {activeUser.displayName ||
                                            activeUser.username}
                                    </span>
                                    {isSelf && (
                                        <AdminPill tone="accent">
                                            当前
                                        </AdminPill>
                                    )}
                                </div>
                                <span className="admin-inspector-handle text-[var(--muted)] [overflow-wrap:anywhere]">
                                    @{activeUser.username}
                                </span>
                                <div className="admin-status-group inline-flex flex-wrap items-center gap-1">
                                    <UserRolePill isAdmin={isAdmin} />
                                    <UserStatusPills
                                        user={activeUser}
                                        wrapped={false}
                                    />
                                </div>
                            </div>
                        </div>

                        <dl className="admin-inspector-list flex flex-col m-0 rounded-[var(--control-radius)] overflow-hidden">
                            <InspectorRow
                                label="用户 ID"
                                valueClassName="admin-inspector-copy-cell flex items-center justify-between gap-2 min-w-0"
                            >
                                <code className="admin-mono-value text-[var(--foreground)] [overflow-wrap:anywhere] min-w-0">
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
                                    className="admin-inline-alert m-0 px-3 py-1 text-[var(--danger)]"
                                >
                                    复制失败，请手动复制
                                </p>
                            )}
                            <InspectorRow label="邮箱">
                                {activeUser.email ?? (
                                    <span className="text-[var(--muted)]">
                                        未设置
                                    </span>
                                )}
                            </InspectorRow>
                            <InspectorRow
                                label="创建时间"
                                valueClassName="tabular-nums"
                            >
                                {formatAdminTime(activeUser.createdAt, "full")}
                            </InspectorRow>
                        </dl>

                        {isAdmin && (
                            <AdminProtectedNotice
                                isSelf={isSelf}
                                username={activeUser.username}
                                selfText="当前管理员账户受保护，请在“账户”中修改。"
                                otherText="其他管理员账户受保护。应急重置密码请在终端执行："
                            />
                        )}
                    </div>
                )}

                <DialogFooter className="admin-inspector-footer flex flex-wrap items-center justify-between gap-2">
                    {activeUser && !isAdmin && (
                        <div className="admin-inspector-actions flex flex-wrap items-center gap-1">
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
                                    {activeUser.disabled ? "启用" : "禁用"}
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
                                <span>删除</span>
                            </Button>
                        </div>
                    )}
                    <div className="admin-inspector-close-group flex items-center gap-2 ms-auto">
                        {activeUser && onEditSharedQuota && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-admin-user-action="shared-quota"
                                onClick={() => onEditSharedQuota(activeUser)}
                            >
                                共享 AI 额度
                            </Button>
                        )}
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
