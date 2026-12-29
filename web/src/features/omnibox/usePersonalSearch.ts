import { useEffect, useMemo, useState } from "react";
import { useAppState } from "../../app/state.tsx";
import { api, ApiError } from "../../lib/api.ts";
import type { PersonalSearchDto } from "@shared/personal-search.ts";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";

/** Invalidate in-flight results too: their permission check predates this event. */
function useSearchInvalidation(
    events: DocumentEventSubscriptions,
    enabled: boolean,
) {
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        if (!enabled) return;
        const invalidate = () => setRevision((value) => value + 1);
        const stopDocuments = events.subscribeAll(invalidate);
        const stopLock = events.subscribeLock(invalidate);
        return () => {
            stopDocuments();
            stopLock();
        };
    }, [events, enabled]);
    return revision;
}

export const PERSONAL_DEBOUNCE_MS = 120;

export function usePersonalSearch(query: string) {
    const { authSession } = useAppState();
    const [denied, setDenied] = useState<typeof authSession | null>(null);
    const personalDenied = authSession === denied;
    const text = authSession.userId && !personalDenied ? query.trim() : "";
    const revision = useSearchInvalidation(
        authSession.documentEvents,
        Boolean(text),
    );
    const request = useMemo(
        () => ({ text, authSession, revision }),
        [text, authSession, revision],
    );
    const [result, setResult] = useState<{
        request: typeof request;
        data: PersonalSearchDto | null;
    } | null>(null);
    useEffect(() => {
        setResult(null);
        if (!request.text) return;
        const controller = new AbortController();
        const { signal } = controller;
        const timer = setTimeout(() => {
            api<PersonalSearchDto>(
                `/api/search/personal?${new URLSearchParams({ q: request.text })}`,
                {
                    signal,
                    expectedUserId: request.authSession.userId ?? undefined,
                },
            )
                .then((data) => {
                    if (signal.aborted || !request.authSession.isCurrent())
                        return;
                    setResult({ request, data });
                })
                .catch((cause) => {
                    if (signal.aborted || !request.authSession.isCurrent())
                        return;
                    if (cause instanceof ApiError && cause.code === 401)
                        setDenied(request.authSession);
                    setResult({ request, data: null });
                });
        }, PERSONAL_DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [request]);
    return {
        personal: result?.request === request ? result.data : null,
        loadingPersonal: Boolean(text) && result?.request !== request,
        personalDenied,
    };
}
