import { useRef, useState } from "react";
import {
    KeyRound,
    Lock,
    MoreHorizontal,
    Trash2,
    UserCheck,
    UserPlus,
    UserX,
} from "lucide-react";
import type { AdminUserDto } from "@shared/contracts.ts";
import { AdminPanelHeader } from "../../app/AdminShell.tsx";
import { errorMessage } from "../../app/state.tsx";
import { api, json } from "../../lib/api.ts";
import { UserAvatar } from "../../components/searcher/UserAvatar.tsx";
import { Pagination } from "../../components/searcher/Pagination.tsx";
import {
    ManagementTable,
    SearchField,
    StatusBanner,
    WorkspaceToolbar,
} from "../../components/searcher/semantic.tsx";
import {
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "../../components/ui/table.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    CreateUserDialog,
    DeleteUserDialog,
    DisableUserAlertDialog,
    ResetPasswordDialog,
    UserDetailDialog,
} from "./AdminUserDialogs.tsx";
import { AdminUserSharedQuotaDialog } from "./AdminUserSharedQuotaDialog.tsx";
import {
    AdminListStateCard,
    AdminPill,
    AdminRefreshButton,
    formatAdminTime,
    usePaginatedAdminList,
    UserRolePill,
    UserStatusPills,
} from "./admin-shared.tsx";
import "./admin-users-audit.css";

const USERS_PAGE_SIZE = 20;

type UserFilter = "all" | "admin" | "disabled";
type UserModalKind = "inspect" | "reset" | "delete" | "disable";

const USER_FILTER_OPTIONS: readonly { value: UserFilter; label: string }[] = [
    { value: "all", label: "全部" },
    { value: "admin", label: "管理员" },
    { value: "disabled", label: "已禁用" },
];

function UserIdentityButton({
    user,
    isSelf,
    className,
    showInlineDate = false,
    onInspect,
}: {
    user: AdminUserDto;
    isSelf: boolean;
    className?: string;
    showInlineDate?: boolean;
    onInspect: (user: AdminUserDto, trigger: HTMLElement | null) => void;
}) {
    const label = user.displayName || user.username;
    return (
        <button
            type="button"
            className={className
                ? `admin-user-identity-btn flex items-center gap-3 min-w-0 px-2 py-1 border-0 rounded-[var(--control-radius)] bg-transparent text-inherit text-start cursor-pointer ${className}`
                : "admin-user-identity-btn flex items-center gap-3 min-w-0 px-2 py-1 border-0 rounded-[var(--control-radius)] bg-transparent text-inherit text-start cursor-pointer"}
            onClick={(event) => onInspect(user, event.currentTarget)}
            aria-label={`查看用户 ${label} 详情`}
        >
            <span className="admin-user-avatar inline-flex items-center justify-center shrink-0 rounded-[var(--radius-pill)] font-semibold overflow-hidden select-none" aria-hidden="true">
                <UserAvatar user={user} />
            </span>
            <span className="admin-user-text flex flex-col gap-[var(--space-half)] min-w-0">
                <span className="admin-user-name-line flex flex-wrap items-center gap-2 min-w-0">
                    <span className="admin-user-name font-semibold text-[var(--foreground)] [overflow-wrap:anywhere]">{label}</span>
                    {isSelf && <AdminPill tone="accent">当前</AdminPill>}
                </span>
                <span className="admin-user-handle block text-[var(--muted)] [overflow-wrap:anywhere]">
                    @{user.username}
                    {user.email ? ` · ${user.email}` : ""}
                </span>
                {showInlineDate && (
                    <span className="admin-user-handle admin-ua-user-date-inline text-[var(--muted)] [overflow-wrap:anywhere] tabular-nums">
                        创建于 {formatAdminTime(user.createdAt, "compact")}
                    </span>
                )}
            </span>
        </button>
    );
}

interface UserRowActionsProps {
    user: AdminUserDto;
    isSelf: boolean;
    toggling: boolean;
    onAction: (
        kind: Exclude<UserModalKind, "disable">,
        user: AdminUserDto,
        trigger: HTMLElement | null,
    ) => void;
    onToggleDisable: (user: AdminUserDto, trigger: HTMLElement | null) => void;
}

function UserRowActions({
    user,
    isSelf,
    toggling,
    onAction,
    onToggleDisable,
}: UserRowActionsProps) {
    const menuTriggerRef = useRef<HTMLButtonElement>(null);
    const isAdmin = user.role === "admin";
    const ToggleIcon = user.disabled ? UserCheck : UserX;

    if (isSelf) {
        return (
            <div className="admin-ua-row-actions inline-flex items-center justify-end gap-1 shrink-0">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-admin-user-action="reset"
                    onClick={(event) =>
                        onAction("reset", user, event.currentTarget)}
                >
                    重置密码
                </Button>
            </div>
        );
    }

    if (isAdmin) {
        return (
            <div className="admin-ua-row-actions inline-flex items-center justify-end gap-1 shrink-0">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(event) =>
                        onAction("inspect", user, event.currentTarget)}
                >
                    详情
                </Button>
                <span
                    className="admin-protected-tag inline-flex items-center gap-1 px-2 text-[var(--muted)] font-medium whitespace-nowrap"
                    title="受安全策略保护，不可在后台修改"
                >
                    <Lock size="1em" className="icon-sm" aria-hidden="true" />
                    <span>受保护</span>
                </span>
            </div>
        );
    }

    return (
        <div className="admin-ua-row-actions inline-flex items-center justify-end gap-1 shrink-0">
            <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={(event) =>
                    onAction("inspect", user, event.currentTarget)}
            >
                详情
            </Button>
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={
                        <Button
                            ref={menuTriggerRef}
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`用户 @${user.username} 的更多操作`}
                            title="更多操作"
                        />
                    }
                >
                    <MoreHorizontal size="1em" />
                </DropdownMenuTrigger>
                <DropdownMenuContent sideOffset={4}>
                    <DropdownMenuItem
                        data-admin-user-action="reset"
                        onClick={() =>
                            onAction("reset", user, menuTriggerRef.current)}
                    >
                        <KeyRound
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>重置密码</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        disabled={toggling}
                        onClick={() =>
                            onToggleDisable(user, menuTriggerRef.current)}
                    >
                        <ToggleIcon
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>{user.disabled ? "启用" : "禁用"}</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        variant="destructive"
                        onClick={() =>
                            onAction("delete", user, menuTriggerRef.current)}
                    >
                        <Trash2
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>删除</span>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}

export function AdminUsersView() {
    const [userFilter, setUserFilter] = useState<UserFilter>("all");
    const [userSuccess, setUserSuccess] = useState("");
    const [createModalOpen, setCreateModalOpen] = useState(false);
    const [quotaTarget, setQuotaTarget] = useState<AdminUserDto | null>(null);
    const [activeModal, setActiveModal] = useState<
        { kind: UserModalKind; user: AdminUserDto } | null
    >(null);
    const [togglingId, setTogglingId] = useState<string | null>(null);

    const modalTriggerRef = useRef<HTMLElement | null>(null);
    const createTriggerRef = useRef<HTMLButtonElement>(null);

    const list = usePaginatedAdminList<AdminUserDto>({
        pageSize: USERS_PAGE_SIZE,
        buildUrl: (page, q) => {
            const qs = new URLSearchParams({
                page: String(page),
                filter: userFilter,
            });
            if (q.trim()) qs.set("q", q);
            return `/api/admin/users?${qs}`;
        },
    });

    function openModal(
        kind: UserModalKind,
        user: AdminUserDto,
        trigger?: HTMLElement | null,
    ) {
        if (trigger !== undefined) modalTriggerRef.current = trigger;
        setActiveModal({ kind, user });
    }

    function modalUser(kind: UserModalKind): AdminUserDto | null {
        return activeModal?.kind === kind ? activeModal.user : null;
    }

    function resetFilters() {
        setUserFilter("all");
        list.clearSearch();
    }

    async function setUserDisabled(
        targetUser: AdminUserDto,
        disabled: boolean,
    ) {
        setTogglingId(targetUser.id);
        list.setError("");
        setUserSuccess("");
        try {
            await api(
                `/api/admin/users/${targetUser.id}`,
                json("PATCH", { disabled }),
            );
            setUserSuccess(
                `已${disabled ? "禁用" : "启用"}用户 @${targetUser.username}`,
            );
            await list.load();
        } catch (err) {
            list.setError(errorMessage(err));
        } finally {
            setTogglingId(null);
        }
    }

    /** Enabling is harmless and immediate; disabling signs the user out everywhere, so it is confirmed first. */
    function requestToggleDisable(
        targetUser: AdminUserDto,
        trigger?: HTMLElement | null,
    ) {
        if (targetUser.disabled) {
            void setUserDisabled(targetUser, false);
            return;
        }
        openModal("disable", targetUser, trigger);
    }

    async function confirmDisable(targetUser: AdminUserDto) {
        await setUserDisabled(targetUser, true);
        setActiveModal(null);
    }

    const inspectUser = modalUser("inspect");
    const hasFilters = Boolean(list.submittedSearch || userFilter !== "all");
    const showStateCard = (!list.initialized && list.loading) ||
        list.items.length === 0;

    return (
        <div className="semantic-section">
            <AdminPanelHeader
                title="用户"
                meta={list.initialized ? `共 ${list.total} 位` : undefined}
                actions={
                    <>
                        <AdminRefreshButton
                            loading={list.loading}
                            onRefresh={() => void list.load()}
                        />
                        <Button
                            ref={createTriggerRef}
                            type="button"
                            variant="default"
                            onClick={(event) => {
                                modalTriggerRef.current = event.currentTarget;
                                setCreateModalOpen(true);
                            }}
                        >
                            <UserPlus
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>新建用户</span>
                        </Button>
                    </>
                }
            />

            {list.error && (
                <StatusBanner tone="error" density="compact">
                    {list.error}
                </StatusBanner>
            )}
            {userSuccess && (
                <StatusBanner tone="success" density="compact">
                    {userSuccess}
                </StatusBanner>
            )}

            <WorkspaceToolbar className="admin-ua-toolbar justify-between gap-3 py-0">
                <form
                    role="search"
                    className="admin-ua-search-field"
                    onSubmit={list.handleSearchSubmit}
                >
                    <SearchField
                        name="userSearch"
                        aria-label="搜索用户"
                        placeholder="搜索用户名、名称或邮箱"
                        value={list.search}
                        onValueChange={list.handleSearchValueChange}
                    />
                </form>
                <RadioGroup
                    variant="segmented"
                    aria-label="筛选用户"
                    value={userFilter}
                    onValueChange={(value) => {
                        if (
                            value === "all" || value === "admin" ||
                            value === "disabled"
                        ) {
                            setUserFilter(value);
                            list.setPage(1);
                        }
                    }}
                >
                    {USER_FILTER_OPTIONS.map(({ value, label }) => (
                        <RadioGroupItem key={value} value={value}>
                            {label}
                        </RadioGroupItem>
                    ))}
                </RadioGroup>
            </WorkspaceToolbar>

            {showStateCard
                ? (
                    <AdminListStateCard
                        initialized={list.initialized}
                        loading={list.loading}
                        error={list.error}
                        empty={list.items.length === 0}
                        loadingLabel="加载中…"
                        errorTitle="加载失败"
                        emptyTitle={list.submittedSearch
                            ? `没有匹配“${list.submittedSearch}”的用户`
                            : userFilter !== "all"
                            ? "暂无匹配用户"
                            : "暂无用户"}
                        onRetry={() => void list.load()}
                        emptyAction={hasFilters
                            ? (
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={list.submittedSearch
                                        ? list.clearSearch
                                        : resetFilters}
                                >
                                    {list.submittedSearch
                                        ? "清除搜索"
                                        : "查看全部"}
                                </Button>
                            )
                            : undefined}
                    />
                )
                : (
                    <>
                        <div className="admin-ua-desktop admin-surface ui-surface-card admin-ua-table-surface min-w-0 overflow-hidden">
                            <ManagementTable
                                caption="用户列表"
                                className="admin-ua-table admin-ua-users-table"
                            >
                                <TableHeader>
                                    <TableRow>
                                        <TableHead scope="col">用户</TableHead>
                                        <TableHead
                                            scope="col"
                                            className="admin-ua-hide-narrow"
                                        >
                                            角色
                                        </TableHead>
                                        <TableHead scope="col">状态</TableHead>
                                        <TableHead
                                            scope="col"
                                            className="admin-ua-user-date-col"
                                        >
                                            创建时间
                                        </TableHead>
                                        <TableHead
                                            scope="col"
                                            className="admin-ua-cell-actions whitespace-nowrap text-end"
                                        >
                                            <span className="sr-only">
                                                操作
                                            </span>
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {list.items.map((u) => {
                                        const isSelf =
                                            u.id === list.currentUser?.id;
                                        return (
                                            <TableRow key={u.id}>
                                                <TableCell>
                                                    <div className="admin-user-cell flex items-center min-w-0">
                                                        <UserIdentityButton
                                                            user={u}
                                                            isSelf={isSelf}
                                                            showInlineDate
                                                            onInspect={(
                                                                target,
                                                                trigger,
                                                            ) => openModal(
                                                                "inspect",
                                                                target,
                                                                trigger,
                                                            )}
                                                        />
                                                    </div>
                                                </TableCell>
                                                <TableCell className="admin-ua-hide-narrow whitespace-nowrap">
                                                    <UserRolePill
                                                        isAdmin={u.role ===
                                                            "admin"}
                                                    />
                                                </TableCell>
                                                <TableCell className="whitespace-nowrap">
                                                    <UserStatusPills user={u} />
                                                </TableCell>
                                                <TableCell
                                                    className="admin-ua-user-date-col text-[var(--muted)] tabular-nums whitespace-nowrap"
                                                    title={formatAdminTime(
                                                        u.createdAt,
                                                        "full",
                                                    )}
                                                >
                                                    {formatAdminTime(
                                                        u.createdAt,
                                                        "compact",
                                                    )}
                                                </TableCell>
                                                <TableCell className="admin-ua-cell-actions whitespace-nowrap text-end">
                                                    <UserRowActions
                                                        user={u}
                                                        isSelf={isSelf}
                                                        toggling={togglingId ===
                                                            u.id}
                                                        onAction={openModal}
                                                        onToggleDisable={requestToggleDisable}
                                                    />
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </ManagementTable>
                        </div>

                        <div
                            className="admin-ua-mobile-list admin-surface ui-surface-card min-w-0 overflow-hidden"
                            role="list"
                            aria-label="用户列表"
                        >
                            {list.items.map((u) => {
                                const isSelf = u.id === list.currentUser?.id;
                                return (
                                    <article
                                        role="listitem"
                                        className="admin-ua-user-card flex flex-col gap-2 px-4 py-3 min-w-0"
                                        key={u.id}
                                    >
                                        <div className="admin-ua-user-card-head flex items-start justify-between gap-2 min-w-0">
                                            <UserIdentityButton
                                                user={u}
                                                isSelf={isSelf}
                                                className="admin-ua-user-card-identity flex-auto"
                                                onInspect={(target, trigger) =>
                                                    openModal(
                                                        "inspect",
                                                        target,
                                                        trigger,
                                                    )}
                                            />
                                        </div>
                                        <div className="admin-ua-user-card-meta flex flex-wrap items-center justify-between gap-2">
                                            <div className="admin-status-group inline-flex flex-wrap items-center gap-1">
                                                <UserRolePill
                                                    isAdmin={u.role === "admin"}
                                                />
                                                <UserStatusPills user={u} />
                                            </div>
                                            <time
                                                className="admin-ua-muted text-[var(--muted)] tabular-nums admin-ua-card-time"
                                                title={formatAdminTime(
                                                    u.createdAt,
                                                    "full",
                                                )}
                                            >
                                                {formatAdminTime(
                                                    u.createdAt,
                                                    "compact",
                                                )}
                                            </time>
                                        </div>
                                        <div className="admin-ua-user-card-actions flex items-center justify-end pt-2 [&>.admin-ua-row-actions]:w-full">
                                            <UserRowActions
                                                user={u}
                                                isSelf={isSelf}
                                                toggling={togglingId === u.id}
                                                onAction={openModal}
                                                onToggleDisable={requestToggleDisable}
                                            />
                                        </div>
                                    </article>
                                );
                            })}
                        </div>

                        {list.totalPages > 1 && (
                            <Pagination
                                label="用户列表分页"
                                total={`共 ${list.total} 位`}
                                page={list.page}
                                pageCount={list.totalPages}
                                busy={list.loading}
                                onPageChange={list.setPage}
                            />
                        )}
                    </>
                )}

            <CreateUserDialog
                open={createModalOpen}
                onOpenChange={setCreateModalOpen}
                finalFocus={modalTriggerRef}
                onCreated={async (username) => {
                    setUserSuccess(`已创建用户 @${username}`);
                    await list.load(1);
                }}
            />

            <UserDetailDialog
                user={inspectUser}
                isSelf={Boolean(
                    inspectUser && inspectUser.id === list.currentUser?.id,
                )}
                toggling={Boolean(
                    inspectUser && togglingId === inspectUser.id,
                )}
                onClose={() => setActiveModal(null)}
                finalFocus={modalTriggerRef}
                onResetPassword={(target) => openModal("reset", target)}
                onToggleDisable={(target) => {
                    if (target.disabled) {
                        setActiveModal(null);
                        void setUserDisabled(target, false);
                    } else {
                        openModal("disable", target);
                    }
                }}
                onDelete={(target) => openModal("delete", target)}
                onEditSharedQuota={(target) => setQuotaTarget(target)}
            />

            <AdminUserSharedQuotaDialog
                userId={quotaTarget?.id ?? null}
                username={quotaTarget?.username}
                open={Boolean(quotaTarget)}
                onClose={() => setQuotaTarget(null)}
            />

            <ResetPasswordDialog
                user={modalUser("reset")}
                currentUserId={list.currentUser?.id}
                onClose={() => setActiveModal(null)}
                finalFocus={modalTriggerRef}
                onResetSuccess={async (username) => {
                    setUserSuccess(
                        `已重置 @${username} 的密码，已退出全部设备，下次登录需改密`,
                    );
                    await list.load();
                }}
            />

            <DeleteUserDialog
                user={modalUser("delete")}
                onClose={() => setActiveModal(null)}
                finalFocus={modalTriggerRef}
                onDeleteSuccess={async (username) => {
                    setUserSuccess(`已删除用户 @${username}`);
                    modalTriggerRef.current = createTriggerRef.current;
                    setActiveModal(null);
                    await list.load();
                }}
            />

            <DisableUserAlertDialog
                user={modalUser("disable")}
                busy={Boolean(togglingId)}
                onClose={() => setActiveModal(null)}
                onConfirm={confirmDisable}
                finalFocus={modalTriggerRef}
            />
        </div>
    );
}
