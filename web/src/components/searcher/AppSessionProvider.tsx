import {
    createContext,
    type ReactNode,
    type RefObject,
    useContext,
    useEffect,
    useLayoutEffect,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    type AppSession,
    type AppSessionOptions,
    useAppSession,
} from "./useAppSession.ts";

export interface AppSessionNavigation {
    readonly isDirty: boolean;
    readonly isSubmitting: boolean;
    readonly hasDialog: boolean;
    dismissDialog: () => void;
}

export interface AppSessionRouteIntent {
    proceed: () => void;
    reset: () => void;
}

const SessionContext = createContext<AppSession | null>(null);

export interface AppSessionProviderProps {
    options: AppSessionOptions;
    navigationRef: RefObject<AppSessionNavigation | null>;
    /** Fires whenever navigation-guard-relevant session flags change or unmount. */
    onStateChange?: () => void;
    children: ReactNode;
}

export function AppSessionProvider({
    options,
    navigationRef,
    onStateChange,
    children,
}: AppSessionProviderProps) {
    const session = useAppSession(options);
    const onStateChangeRef = useCommittedRef(onStateChange);
    // A Suspense fallback hides the form but must not remove its leave guard.
    useLayoutEffect(() => {
        navigationRef.current = session;
    }, [navigationRef, session]);
    useEffect(() => {
        onStateChangeRef.current?.();
    }, [session.isDirty, session.isSubmitting, session.hasDialog, onStateChangeRef]);
    useEffect(() => () => {
        navigationRef.current = null;
        onStateChangeRef.current?.();
    }, [navigationRef, onStateChangeRef]);
    return <SessionContext value={session}>{children}</SessionContext>;
}

export function useAppSessionContext(): AppSession {
    const session = useContext(SessionContext);
    if (!session) throw new Error("AppForm requires AppSessionProvider");
    return session;
}
