import { Fragment, useCallback, useEffect, useRef } from "react";
import { buttonVariants } from "../components/ui/button.tsx";
import { EmptyState, StatusBanner } from "../components/searcher/semantic.tsx";
import { useAppState } from "./state.tsx";
import { authPath } from "./routes.ts";
import { SettingsShell } from "./SettingsShell.tsx";
import { type PageHost, usePagePresenter } from "./page-host.tsx";
import { ProfileSection } from "../features/account/ProfileSection.tsx";
import { SecurityPasswordSection } from "../features/account/SecurityPasswordSection.tsx";
import { DocumentLockSection } from "../features/account/DocumentLockSection.tsx";
import { SessionsSection } from "../features/account/SessionsSection.tsx";
import "./account.css";

export function AccountPage() {
    return <AccountContent host={usePagePresenter()} />;
}

export function AccountPanel({ host }: { host: PageHost }) {
    return <AccountContent host={host} embeddedInShell />;
}

export function AccountContent(
    { host, embeddedInShell = false }: {
        host: PageHost;
        embeddedInShell?: boolean;
    },
) {
    const { user, authSession, updateProfile, logout } = useAppState();
    const { location, Link } = host;
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const isCurrent = useCallback(
        () => mounted.current && authSession.isCurrent(),
        [authSession],
    );

    if (!user) {
        const emptyContent = (
            <EmptyState
                illustration="auth-required"
                title="未登录"
                action={
                    <Link
                        to={authPath("login", location)}
                        viewTransition
                        className={buttonVariants({
                            variant: "default",
                        })}
                    >
                        登录
                    </Link>
                }
            />
        );
        return embeddedInShell
            ? emptyContent
            : (
                <SettingsShell current="account" host={host}>
                    {emptyContent}
                </SettingsShell>
            );
    }

    const isForcedReset = Boolean(user.mustChangePassword);

    const accountBody = (
        <Fragment key={authSession.generation}>
            {isForcedReset && (
                <StatusBanner
                    tone="warning"
                    className="account-forced-banner"
                >
                    管理员已重置密码，请先设置新密码。
                </StatusBanner>
            )}

            <ProfileSection
                host={host}
                user={user}
                authSession={authSession}
                updateProfile={updateProfile}
                isCurrent={isCurrent}
            />

            <SecurityPasswordSection
                userId={user.id}
                host={host}
                isForcedReset={isForcedReset}
                logout={logout}
                isCurrent={isCurrent}
            />

            <DocumentLockSection isCurrent={isCurrent} />

            <SessionsSection
                host={host}
                userId={user.id}
                authSession={authSession}
                logout={logout}
                mountedRef={mounted}
                isCurrent={isCurrent}
            />
        </Fragment>
    );

    return embeddedInShell ? accountBody : (
        <SettingsShell
            host={host}
            current="account"
        >
            {accountBody}
        </SettingsShell>
    );
}
