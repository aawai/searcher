import { type RefObject, useEffect, useRef } from "react";
import type {
    AppSessionNavigation,
    AppSessionRouteIntent,
} from "../components/searcher/AppSessionProvider.tsx";
import {
    type NavigationIntent,
    useNavigationGuard,
} from "./navigation-guards.tsx";

export interface HomeLeaveGuardOptions {
    sessionKey: string;
    navigationRef: RefObject<AppSessionNavigation | null>;
    revision: number;
    onRouteBlocked: (intent: AppSessionRouteIntent | null) => void;
    onRouteCommitted?: () => void;
    isExternalDirty?: () => boolean;
    /** Whether a navigation destroys the app form; defaults to any move. */
    willDestroyContent?: (intent: NavigationIntent) => boolean;
    /** Whether a navigation destroys external content; defaults to the form's rule. */
    externalDestroysContent?: (intent: NavigationIntent) => boolean;
}

/**
 * Navigation and unload guard owned by SearchHome so the heavy app-form
 * session hooks (`useAppSession`, `useLogoSession`) stay out of `$initial`.
 */
export function useHomeLeaveGuard({
    sessionKey,
    navigationRef,
    revision,
    onRouteBlocked,
    onRouteCommitted,
    isExternalDirty,
    willDestroyContent,
    externalDestroysContent,
}: HomeLeaveGuardOptions): void {
    const blocker = useNavigationGuard({
        blocks: (intent) => {
            const destroysForm = willDestroyContent
                ? willDestroyContent(intent)
                : intent.currentLocation.pathname !==
                        intent.nextLocation.pathname ||
                    intent.currentLocation.search !==
                        intent.nextLocation.search;
            const destroysExternal = externalDestroysContent
                ? externalDestroysContent(intent)
                : destroysForm;
            return (destroysForm && Boolean(sessionKey)) ||
                (destroysExternal && Boolean(isExternalDirty?.()));
        },
        warnOnUnload: () =>
            (Boolean(sessionKey) && Boolean(navigationRef.current?.isDirty)) ||
            Boolean(isExternalDirty?.()),
        onCommit: () => {
            if (sessionKey) onRouteCommitted?.();
        },
    });
    const reportedLocationKey = useRef<string | null>(null);
    useEffect(() => {
        if (!blocker) {
            if (reportedLocationKey.current !== null) {
                reportedLocationKey.current = null;
                onRouteBlocked(null);
            }
            return;
        }
        const session = navigationRef.current;
        const appDirty = Boolean(sessionKey) && Boolean(session?.isDirty) &&
            !session?.isSubmitting;
        const externalDirty = Boolean(isExternalDirty?.());
        if (session?.isSubmitting && sessionKey) {
            blocker.reset();
            return;
        }
        if (!appDirty && !externalDirty) {
            blocker.proceed();
            return;
        }
        if (session?.hasDialog) return;

        const key = blocker.location.key;
        if (reportedLocationKey.current === key) return;
        reportedLocationKey.current = key;
        let resolved = false;
        onRouteBlocked({
            proceed: () => {
                if (resolved) return;
                resolved = true;
                blocker.proceed();
            },
            reset: () => {
                if (resolved) return;
                resolved = true;
                blocker.reset();
            },
        });
    }, [
        blocker,
        isExternalDirty,
        navigationRef,
        onRouteBlocked,
        revision,
        sessionKey,
    ]);
}
