import { useState, useEffect, useCallback } from "react";
import { api, ApiError } from "../../lib/api.ts";
export function useSpaceResource<T>(
    path: string | null,
    epoch: number,
    owner = "",
    revalidate?: number,
) {
    const [retry, setRetry] = useState(0);
    const refresh = useCallback(() => setRetry((previous) => previous + 1), []);
    const key = JSON.stringify([owner, path, epoch, retry]);
    const [snapshot, setSnapshot] = useState<{
        key: string;
        data?: T;
        error?: string;
        unavailable?: boolean;
    }>();
    useEffect(() => {
        if (!path) {
            setSnapshot(undefined);
            return;
        }
        const controller = new AbortController();
        const { signal } = controller;
        void api<T>(path, { signal, cache: "no-store" }).then(
            (data) => {
                if (!signal.aborted) setSnapshot({ key, data });
            },
            (error) => {
                if (!signal.aborted)
                    setSnapshot({
                        key,
                        unavailable: error instanceof ApiError && [401, 403, 404].includes(error.code),
                        error:
                            error instanceof Error ? error.message : "加载失败",
                    });
            },
        );
        return () => controller.abort();
    }, [path, key, revalidate]);
    const current = snapshot?.key === key ? snapshot : undefined;
    return {
        key,
        data: current?.data,
        error: current?.error,
        unavailable: current?.unavailable,
        loading: !!path && !current,
        refresh,
    };
}
export function spaceUrl(id: string) {
    return "/api/ai/spaces/" + encodeURIComponent(id);
}
