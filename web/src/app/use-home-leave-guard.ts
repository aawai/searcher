import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { DocumentsRoute } from "../features/workspace/workspace-state.ts";
import type { PrivateDocumentLeave } from "../features/documents/use-private-document-leave.tsx";
import type {
    AppSessionNavigation,
    AppSessionRouteIntent,
} from "../components/searcher/AppSessionProvider.tsx";
import {
    type NavigationIntent,
    PRIVATE_LOCK_ACTION_KEY,
    useNavigationGuard,
} from "./navigation-guards.tsx";

/** A relock receipt can only authorize the request and editor that started it. */
export function useNotesLeaveIntent(
    node: HTMLElement | null,
    route: DocumentsRoute,
    session: { isCurrent(): boolean },
) {
    const sequence = useRef(0);
    const closing = useRef<number | null>(null);
    useLayoutEffect(() => () => {
        sequence.current++;
        closing.current = null;
    }, [node, route, session]);
    return useCallback((guard: PrivateDocumentLeave | null, kind?: "close") => {
        // Consume duplicate close clicks even after a local purge unregisters
        // the guard. Only the first click owns the eventual close side effect.
        if (kind === "close" && closing.current === sequence.current) {
            return Promise.resolve(false);
        }
        const ticket = ++sequence.current;
        if (!guard) return null;
        if (kind === "close") closing.current = ticket;
        return guard.leave().then((accepted) => {
            if (closing.current === ticket) closing.current = null;
            return accepted && sequence.current === ticket && session.isCurrent();
        });
    }, [session]);
}

/** Lock settings revoke private grants without discarding app forms or AI drafts. */
export function usePrivateLockGuard(
    owner: RefObject<PrivateDocumentLeave | null>,
    requestLeave: ReturnType<typeof useNotesLeaveIntent>,
) {
    const blocker = useNavigationGuard({
        blocks: ({ nextLocation }) => nextLocation.key === PRIVATE_LOCK_ACTION_KEY &&
            owner.current !== null,
        warnOnUnload: () => false,
    });
    const deciding = useRef<NavigationIntent["nextLocation"] | null>(null);
    useEffect(() => {
        if (!blocker) {
            deciding.current = null;
            return;
        }
        if (deciding.current === blocker.location) return;
        deciding.current = blocker.location;
        const decision = requestLeave(owner.current);
        if (!decision) blocker.reset();
        else void decision.then((accepted) => {
            if (accepted) blocker.proceed();
            else blocker.reset();
        });
    }, [blocker, owner, requestLeave]);
}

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
        // A private leave can clear the dirty flag before its relock settles.
        // Only the owner of this outstanding decision can approve or cancel it.
        const key = blocker.location.key;
        if (reportedLocationKey.current === key) return;
        if (!appDirty && !externalDirty) {
            blocker.proceed();
            return;
        }
        if (session?.hasDialog) return;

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
