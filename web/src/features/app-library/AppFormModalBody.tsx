import type { RefObject } from "react";
import { AppForm } from "../../components/searcher/AppForm.tsx";
import {
    type AppSessionNavigation,
    AppSessionProvider,
} from "../../components/searcher/AppSessionProvider.tsx";
import type { AppSessionOptions } from "../../components/searcher/useAppSession.ts";

export function AppFormModalBody({
    sessionOptions,
    navigationRef,
    onStateChange,
}: {
    sessionOptions: AppSessionOptions;
    navigationRef: RefObject<AppSessionNavigation | null>;
    onStateChange: () => void;
}) {
    return (
        <AppSessionProvider
            options={sessionOptions}
            navigationRef={navigationRef}
            onStateChange={onStateChange}
        >
            <AppForm />
        </AppSessionProvider>
    );
}
