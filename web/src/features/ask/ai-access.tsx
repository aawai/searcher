import { useContext, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import {
    AccountContext,
    type ConfirmedAccount,
} from "../../app/confirmed-account.tsx";
import {
    aiFeatures,
    aiStage,
    permitted,
    type AiFeature,
    type AiRolloutResponse,
    type AiStage,
} from "@shared/ai/rollout.ts";
import { api } from "../../lib/api.ts";

const readOnly = aiStage("read");
interface Snapshot {
    state: "loading" | "failed" | "ready";
    policy: AiRolloutResponse;
}
const loading: Snapshot = { state: "loading", policy: readOnly };
const failed: Snapshot = { state: "failed", policy: readOnly };
let nextScope = 0;

function accountPolicy(account: ConfirmedAccount | null) {
    // Embedded surfaces without an account provider use the host's own controls.
    let value: Snapshot = account ? loading : { state: "ready", policy: aiStage("send") };
    const listeners = new Set<() => void>();
    let pending: Promise<Snapshot> | undefined;
    const publish = (next: Snapshot) => {
        value = next;
        for (const notify of listeners) notify();
    };
    const refresh = (): Promise<Snapshot> => {
        if (!account || !account.owner) return Promise.resolve(value);
        if (pending) return pending;
        if (value.state === "failed") publish(loading);
        const request = api<AiRolloutResponse>("/api/ai/rollout")
            .then((policy): Snapshot =>
                (policy.reason === undefined || ["account", "deployment", "invalid", "production"].includes(policy.reason)) &&
                aiFeatures.every((key) => ["read", "write", "send"].includes(policy[key]))
                    ? { state: "ready", policy } : failed,
            )
            .catch(() => failed)
            .then((next) => {
                if (pending !== request) return failed;
                pending = undefined;
                if (next.state !== value.state || next.policy.reason !== value.policy.reason ||
                    aiFeatures.some((key) => value.policy[key] !== next.policy[key])) {
                    publish(next);
                }
                return value;
            });
        pending = request;
        return request;
    };
    return {
        scope: ++nextScope,
        refresh,
        subscribe(this: void, notify: () => void) {
            if (!account?.owner) return () => {};
            listeners.add(notify);
            if (listeners.size === 1) {
                void refresh();
                window.addEventListener("focus", refresh);
            }
            return () => {
                listeners.delete(notify);
                if (!listeners.size) {
                    window.removeEventListener("focus", refresh);
                    pending = undefined;
                    value = loading;
                }
            };
        },
        snapshot: () => value,
    };
}
const hostPolicy = accountPolicy(null);
const policies = new WeakMap<ConfirmedAccount, typeof hostPolicy>();
function policyFor(account: ConfirmedAccount | null) {
    if (!account) return hostPolicy;
    let store = policies.get(account);
    if (!store) {
        store = accountPolicy(account);
        policies.set(account, store);
    }
    return store;
}
export function useAiScope() {
    return policyFor(useContext(AccountContext)).scope;
}
function usePolicySnapshot() {
    const store = policyFor(useContext(AccountContext));
    const snapshot = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
    const can = useMemo(
        () => (feature: AiFeature, needed: AiStage) => permitted(snapshot.policy, feature, needed),
        [snapshot],
    );
    return { store, snapshot, can };
}
export function useAiAccess() {
    return usePolicySnapshot().can;
}

export function useAiPolicy() {
    const { store, snapshot, can } = usePolicySnapshot();
    const lifetime = useMemo(() => ({ active: false }), [store]);
    useLayoutEffect(() => {
        lifetime.active = true;
        return () => { lifetime.active = false; };
    }, [lifetime]);
    async function authorize(stage: "write" | "send", additional?: "spaces" | "images") {
        const next = await store.refresh();
        return lifetime.active && next.state === "ready" && store.snapshot() === next &&
            permitted(next.policy, "models", stage) &&
            (!additional || permitted(next.policy, additional, stage));
    }
    return {
        can, authorize, refresh: store.refresh,
        state: snapshot.state, reason: snapshot.policy.reason,
    };
}
