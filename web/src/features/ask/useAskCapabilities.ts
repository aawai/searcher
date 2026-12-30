import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api.ts";
import { subscribeAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import type { AiCapabilitiesDto } from "./types.ts";

interface Snapshot {
    owner: string;
    data: AiCapabilitiesDto | null;
    status: "loading" | "ready" | "failed";
    isCurrent: () => boolean;
}

export function useAskCapabilities(accountId: string | null) {
    const revision = useRef(0);
    const [snapshot, setSnapshot] = useState<Snapshot>();
    const retry = useCallback(() => {
        if (!accountId) return;
        const request = ++revision.current;
        // Invalidate pending approvals synchronously, before React commits the loading state.
        const isCurrent = () => request === revision.current;
        setSnapshot(previous => ({
            owner: accountId, isCurrent, status: "loading",
            data: previous?.owner === accountId ? previous.data : null,
        }));
        void api<AiCapabilitiesDto>("/api/ai/capabilities").then(data => {
            if (isCurrent()) setSnapshot({ owner: accountId, data, status: "ready", isCurrent });
        }, () => {
            if (isCurrent()) setSnapshot(previous => previous && { ...previous, status: "failed" });
        });
    }, [accountId]);
    useEffect(() => {
        if (!accountId) return;
        retry();
        const unsubscribe = subscribeAiCapabilitiesChanged(retry);
        return () => {
            revision.current++;
            unsubscribe();
        };
    }, [accountId, retry]);
    const current = snapshot?.owner === accountId ? snapshot : undefined;
    return {
        data: current?.data ?? null,
        status: current?.status ?? "loading",
        isCurrent: current?.isCurrent,
        retry,
    };
}
