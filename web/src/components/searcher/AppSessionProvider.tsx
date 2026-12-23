import {
    createContext,
    type ReactNode,
    type RefObject,
    useContext,
    useEffect,
    useRef,
} from "react";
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
    const onStateChangeRef = useRef(onStateChange);
    onStateChangeRef.current = onStateChange;
    navigationRef.current = session;
    useEffect(() => {
        onStateChangeRef.current?.();
    }, [session.isDirty, session.isSubmitting, session.hasDialog]);
    useEffect(() => () => {
        navigationRef.current = null;
        onStateChangeRef.current?.();
    }, [navigationRef]);
    return <SessionContext value={session}>{children}</SessionContext>;
}

export function useAppSessionContext(): AppSession {
    const session = useContext(SessionContext);
    if (!session) throw new Error("AppForm requires AppSessionProvider");
    return session;
}
