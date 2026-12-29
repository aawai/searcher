import { useEffect, useLayoutEffect, useState } from "react";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    removeHomeContinueSnapshot,
    writeSnapshot,
} from "../../lib/offline-snapshot.ts";
import type { HomeContinueDto } from "@shared/contracts.ts";
import { api } from "../../lib/api.ts";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import { msUntilNextTick } from "./calm-clock.ts";

/**
 * The current local time, re-read exactly when the shown text can change: each
 * minute while the time shows, otherwise at midnight. Returning to the tab
 * re-reads at once because background timers may have been throttled.
 */
export function useCalmClock(unit: "minute" | "day"): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setTimeout(
            () => setNow(new Date()),
            msUntilNextTick(now, unit),
        );
        return () => clearTimeout(timer);
    }, [now, unit]);
    useEffect(() => {
        const refresh = () => {
            if (document.visibilityState === "visible") setNow(new Date());
        };
        document.addEventListener("visibilitychange", refresh);
        return () => document.removeEventListener("visibilitychange", refresh);
    }, []);
    return now;
}

const REFRESH_DEBOUNCE_MS = 1000;
const VISIBILITY_REFRESH_COOLDOWN_MS = 30_000;

/**
 * 继续 candidates for the signed-in owner. Re-read after note changes, when
 * the tab returns (with a 30s cooldown) and when `refreshKey` changes (e.g.
 * the workspace closed); the previous candidates stay shown while a refresh is
 * in flight. Failures keep the line as it was: it is a convenience, not a
 * status surface.
 */
export function useHomeContinue(
    { session, enabled, authConfirmed, refreshKey }: {
        session: {
            userId: string | null;
            documentEvents: DocumentEventSubscriptions;
            isCurrent: () => boolean;
        };
        enabled: boolean;
        authConfirmed: boolean;
        refreshKey: unknown;
    },
): HomeContinueDto | null {
    const [state, setState] = useState<
        { owner: typeof session; data: HomeContinueDto; live: boolean } | null
    >(null);
    // A live read may win the race with session confirmation. Persist it on
    // confirmation even if a later refresh fails; never promote an offline read.
    useLayoutEffect(() => {
        if (session.userId && authConfirmed && state?.owner === session && state.live && session.isCurrent()) {
            void writeSnapshot(session.userId, OFFLINE_SNAPSHOT_KEYS.HOME_CONTINUE, state.data);
        }
    }, [session, authConfirmed, state]);
    useLayoutEffect(() => {
        const { userId, documentEvents } = session;
        if (!userId) {
            setState(null);
            return;
        }
        setState((old) => old?.owner === session ? old : null);
        const key = OFFLINE_SNAPSHOT_KEYS.HOME_CONTINUE;
        let pendingSnapshot = enabled;
        const revoked = new Set<string>();
        let controller: AbortController | null = null;
        let debounce: ReturnType<typeof setTimeout> | undefined;

        let lastLoadedAt = 0;
        const load = (): Promise<void> => {
            controller?.abort();
            const current = new AbortController();
            controller = current;
            lastLoadedAt = Date.now();
            return api<HomeContinueDto>("/api/home/continue", {
                signal: current.signal,
            }).then((data) => {
                if (!current.signal.aborted && session.isCurrent()) {
                    pendingSnapshot = false;
                    setState({ owner: session, data, live: true });
                }
            }).catch(() => {});
        };
        const later = () => {
            clearTimeout(debounce);
            debounce = setTimeout(() => {
                void load();
            }, REFRESH_DEBOUNCE_MS);
        };
        const onVisible = () => {
            if (document.visibilityState !== "visible") return;
            if (Date.now() - lastLoadedAt < VISIBILITY_REFRESH_COOLDOWN_MS) {
                return;
            }
            void load();
        };
        // Subscribe before either read, even when the line is hidden. Only a
        // new server request can safely supply the locked document's title.
        const unsubscribe = documentEvents.subscribeAll((event) => {
            if (!session.isCurrent()) return;
            if (event.restricted) {
                const id = event.documentId;
                controller?.abort();
                if (pendingSnapshot) revoked.add(id);
                setState((old) =>
                    old?.owner === session && old.data.document?.id === id
                        ? { ...old, data: { ...old.data, document: null } }
                        : old
                );
                void removeHomeContinueSnapshot(userId, id);
            }
            if (enabled) later();
        });
        if (enabled) {
            void readSnapshot<HomeContinueDto>(userId, key).then((data) => {
                if (!pendingSnapshot || !session.isCurrent()) return;
                pendingSnapshot = false;
                if (!data) return;
                const visible = data.document && revoked.has(data.document.id)
                    ? { ...data, document: null }
                    : data;
                setState((old) => old ?? { owner: session, data: visible, live: false });
            });
            void load();
            document.addEventListener("visibilitychange", onVisible);
        }
        return () => {
            pendingSnapshot = false;
            controller?.abort();
            clearTimeout(debounce);
            unsubscribe();
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [session, enabled, refreshKey]);
    return enabled && state?.owner === session ? state.data : null;
}
