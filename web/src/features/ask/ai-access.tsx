import { useContext, useMemo, useSyncExternalStore } from "react";
import {
    AccountContext,
    type ConfirmedAccount,
} from "../../app/confirmed-account.tsx";
import {
    aiStage,
    permitted,
    type AiFeature,
    type AiRollout,
    type AiStage,
} from "@shared/ai/rollout.ts";
import { api } from "../../lib/api.ts";

const readOnly = aiStage("read");
function accountPolicy(owner: string | undefined) {
    let value = readOnly;
    const listeners = new Set<() => void>();
    let pending = false;
    const refresh = () => {
        if (!owner || pending) return;
        pending = true;
        void api<AiRollout>("/api/ai/rollout")
            .catch(() => readOnly)
            .then((next) => {
                pending = false;
                if (next === value) return;
                value = next;
                for (const notify of listeners) notify();
            });
    };
    return {
        subscribe(this: void, notify: () => void) {
            listeners.add(notify);
            if (listeners.size === 1) {
                refresh();
                window.addEventListener("focus", refresh);
            }
            return () => {
                listeners.delete(notify);
                if (!listeners.size)
                    window.removeEventListener("focus", refresh);
            };
        },
        snapshot: () => value,
    };
}
// Embedded surfaces without an account provider use the host's own controls.
const unrestricted = aiStage("send");
const hostPolicy = {
    subscribe: (_listener: () => void) => () => {},
    snapshot: () => unrestricted,
};
const policies = new WeakMap<
    ConfirmedAccount,
    ReturnType<typeof accountPolicy>
>();
function policyFor(account: ConfirmedAccount | null) {
    if (!account) return hostPolicy;
    let store = policies.get(account);
    if (!store) {
        store = accountPolicy(account.owner);
        policies.set(account, store);
    }
    return store;
}
export function useAiAccess() {
    const store = policyFor(useContext(AccountContext));
    const policy = useSyncExternalStore(
        store.subscribe,
        store.snapshot,
        store.snapshot,
    );
    return useMemo(
        () => (feature: AiFeature, needed: AiStage) =>
            permitted(policy, feature, needed),
        [policy],
    );
}
