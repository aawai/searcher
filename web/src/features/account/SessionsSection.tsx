import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import {
    EmptyState,
    LoadingState,
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { api } from "../../lib/api.ts";
import { cn } from "../../lib/utils.ts";
import { errorMessage, LOGOUT_DRAFT_WARNING } from "../../app/state.tsx";
import { routes } from "../../app/routes.ts";
import { useDestructiveAction } from "../../app/navigation-guards.tsx";
import type { PageHost } from "../../app/page-host.tsx";
import {
    describeDevice,
    formatSessionTime,
    type SessionDevice,
} from "./account-helpers.ts";

function SessionConfirmDialog(
    { open, pending, title, description, pendingLabel, onCancel, onConfirm }: {
        open: boolean;
        pending: boolean;
        title: string;
        description?: string;
        pendingLabel: string;
        onCancel: () => void;
        onConfirm: () => void | Promise<void>;
    },
) {
    return (
        <AlertDialog
            open={open}
            onOpenChange={(next) => {
                if (!next && !pending) onCancel();
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    {description && (
                        <AlertDialogDescription>
                            {description}
                        </AlertDialogDescription>
                    )}
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={pending}>
                        取消
                    </AlertDialogCancel>
                    <AlertDialogAction
                        variant="destructive"
                        disabled={pending}
                        data-agent-confirm="退出所选设备的登录会话"
                        onClick={onConfirm}
                    >
                        {pending ? pendingLabel : "退出"}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

interface SessionsSectionProps {
    host: PageHost;
    userId: string;
    authSession: { generation: number; isCurrent: () => boolean };
    logout: (options?: { force?: boolean }) => Promise<boolean>;
    mountedRef: RefObject<boolean>;
    isCurrent: () => boolean;
}

export function SessionsSection(props: SessionsSectionProps) {
    return <SessionList key={props.authSession.generation} {...props} />;
}

function SessionList({
    host,
    userId,
    authSession,
    logout,
    mountedRef,
    isCurrent,
}: SessionsSectionProps) {
    const { navigate } = host;
    const requestDestructiveAction = useDestructiveAction();
    const [devices, setDevices] = useState<SessionDevice[]>([]);
    // Signed-in users fetch on mount; start in the loading state so the first
    // frame does not flash the empty-list copy.
    const [devicesLoading, setDevicesLoading] = useState(true);
    const [devicesError, setDevicesError] = useState("");
    const [devicesActionMsg, setDevicesActionMsg] = useState("");

    const [revokeDeviceId, setRevokeDeviceId] = useState<string | null>(null);
    const [revokeDevicePending, setRevokeDevicePending] = useState(false);

    const [logoutCurrentOpen, setLogoutCurrentOpen] = useState(false);
    const [logoutCurrentPending, setLogoutCurrentPending] = useState(false);

    const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);
    const [revokeOthersPending, setRevokeOthersPending] = useState(false);

    const pendingLoad = useRef<AbortController | null>(null);
    const loadDevices = useCallback(async () => {
        if (!authSession.isCurrent()) return;
        pendingLoad.current?.abort();
        const request = new AbortController();
        pendingLoad.current = request;
        const active = () => !request.signal.aborted && isCurrent();
        setDevicesLoading(true);
        setDevicesError("");
        try {
            const res = await api<{ devices: SessionDevice[] }>(
                "/api/auth/devices",
                { expectedUserId: userId, signal: request.signal },
            );
            if (active()) setDevices(res.devices);
        } catch (err) {
            if (active()) setDevicesError(errorMessage(err));
        } finally {
            if (active()) setDevicesLoading(false);
            if (pendingLoad.current === request) pendingLoad.current = null;
        }
    }, [authSession, isCurrent, userId]);

    useEffect(() => {
        void loadDevices();
        return () => pendingLoad.current?.abort();
    }, [loadDevices]);

    const handleRevokeDevice = (device: SessionDevice) => {
        if (device.isCurrent) setLogoutCurrentOpen(true);
        else setRevokeDeviceId(device.id);
    };

    const handleConfirmRevokeDevice = async () => {
        if (!revokeDeviceId || !isCurrent()) return;
        setRevokeDevicePending(true);
        setDevicesError("");
        setDevicesActionMsg("");
        try {
            await api(`/api/auth/devices/${revokeDeviceId}`, {
                method: "DELETE",
                expectedUserId: userId,
            });
            if (!isCurrent()) return;
            setDevicesActionMsg("已退出该设备");
            setRevokeDeviceId(null);
            await loadDevices();
        } catch (err) {
            if (!isCurrent()) return;
            setDevicesError(errorMessage(err));
            setRevokeDeviceId(null);
        } finally {
            if (isCurrent()) setRevokeDevicePending(false);
        }
    };

    const handleConfirmLogoutCurrent = async () => {
        if (!isCurrent()) return;
        setDevicesError("");
        setDevicesActionMsg("");
        setLogoutCurrentPending(true);
        try {
            const loggedOut = await logout({ force: true });
            if (!mountedRef.current || !loggedOut || authSession.isCurrent()) {
                return;
            }
            setLogoutCurrentOpen(false);
            navigate(routes.login, { viewTransition: true });
        } catch (err) {
            if (!isCurrent()) return;
            setDevicesError(errorMessage(err));
            setLogoutCurrentOpen(false);
        } finally {
            setLogoutCurrentPending(false);
        }
    };

    const handleConfirmRevokeOthers = async () => {
        if (!isCurrent()) return;
        setRevokeOthersPending(true);
        setDevicesLoading(true);
        setDevicesError("");
        setDevicesActionMsg("");
        try {
            await api("/api/auth/devices/revoke-others", {
                method: "POST",
                expectedUserId: userId,
            });
            if (!isCurrent()) return;
            setDevicesActionMsg("已退出其他设备");
            setRevokeOthersOpen(false);
            await loadDevices();
        } catch (err) {
            if (!isCurrent()) return;
            setDevicesError(errorMessage(err));
            setRevokeOthersOpen(false);
        } finally {
            if (isCurrent()) {
                setRevokeOthersPending(false);
                setDevicesLoading(false);
            }
        }
    };

    const hasOtherDevices = devices.some((device) => !device.isCurrent);

    return (
        <>
            <SettingsGroup
                title="登录设备"
                actions={
                    <>
                        {hasOtherDevices && (
                            <Button
                                type="button"
                                variant="ghost-danger"
                                size="sm"
                                disabled={devicesLoading ||
                                    revokeDevicePending ||
                                    revokeOthersPending ||
                                    logoutCurrentPending}
                                onClick={() => setRevokeOthersOpen(true)}
                            >
                                退出其他设备
                            </Button>
                        )}
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={devicesLoading}
                            onClick={() => void loadDevices()}
                        >
                            <RefreshCw
                                size="1em"
                                className={cn(
                                    "icon-sm account-refresh-icon",
                                    devicesLoading && "animate-spin",
                                )}
                            />
                            <span>
                                {devicesLoading ? "刷新中…" : "刷新"}
                            </span>
                        </Button>
                    </>
                }
            >
                {devicesLoading && devices.length === 0
                    ? (
                        <LoadingState
                            density="compact"
                            className="account-device-empty px-[var(--space-card-padding)] py-3 text-start"
                        >
                            加载中…
                        </LoadingState>
                    )
                    : devices.length === 0
                    ? (
                        <EmptyState
                            density="inline"
                            headingLevel={3}
                            title="暂无登录设备"
                            className="account-device-empty px-[var(--space-card-padding)] py-3 text-start"
                        />
                    )
                    : (
                        <div className="account-device-list">
                            {devices.map((device) => (
                                <SettingsRow
                                    key={device.id}
                                    className="account-device-item [overflow-wrap:anywhere]"
                                    title={describeDevice(device.userAgent)}
                                    description={
                                        <span className="account-device-meta flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                                            {device.isCurrent && (
                                                <span className="account-device-current inline-flex items-center gap-1 text-[var(--accent)] font-medium">
                                                    <span
                                                        className="account-device-dot w-1.5 h-1.5 rounded-[var(--radius-pill)] bg-[var(--accent)] shrink-0"
                                                        aria-hidden="true"
                                                    />
                                                    当前设备
                                                </span>
                                            )}
                                            <span>
                                                {device.ip || "未知 IP"}
                                            </span>
                                            <span>
                                                登录 {formatSessionTime(
                                                    device.createdAt,
                                                )}
                                            </span>
                                            {device.lastActiveAt && (
                                                <span>
                                                    活跃 {formatSessionTime(
                                                        device.lastActiveAt,
                                                    )}
                                                </span>
                                            )}
                                        </span>
                                    }
                                >
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost-danger"
                                        disabled={devicesLoading ||
                                            revokeDevicePending ||
                                            logoutCurrentPending ||
                                            revokeOthersPending}
                                        onClick={() =>
                                            handleRevokeDevice(device)}
                                    >
                                        退出
                                    </Button>
                                </SettingsRow>
                            ))}
                        </div>
                    )}
            </SettingsGroup>

            {devicesActionMsg && (
                <StatusBanner tone="success" className="account-status mt-3">
                    {devicesActionMsg}
                </StatusBanner>
            )}
            {devicesError && (
                <StatusBanner tone="error" className="account-status mt-3">
                    {devicesError}
                </StatusBanner>
            )}

            <SessionConfirmDialog
                open={revokeDeviceId !== null}
                pending={revokeDevicePending}
                title="退出该设备"
                description="该设备需重新登录。"
                pendingLabel="退出中…"
                onCancel={() => setRevokeDeviceId(null)}
                onConfirm={handleConfirmRevokeDevice}
            />
            <SessionConfirmDialog
                open={logoutCurrentOpen}
                pending={logoutCurrentPending}
                title="退出当前设备"
                description={LOGOUT_DRAFT_WARNING}
                pendingLabel="退出中…"
                onCancel={() => setLogoutCurrentOpen(false)}
                onConfirm={() => {
                    setLogoutCurrentOpen(false);
                    requestDestructiveAction(handleConfirmLogoutCurrent);
                }}
            />
            <SessionConfirmDialog
                open={revokeOthersOpen}
                pending={revokeOthersPending}
                title="退出其他设备"
                description="其他设备均需重新登录。"
                pendingLabel="退出中…"
                onCancel={() => setRevokeOthersOpen(false)}
                onConfirm={handleConfirmRevokeOthers}
            />
        </>
    );
}
