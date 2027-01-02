import { useContext } from "react";
import {
    AccountContext,
    type ConfirmedAccount,
} from "../../app/confirmed-account.tsx";

const scopes = new WeakMap<ConfirmedAccount, number>();
let nextScope = 0;

export function useAiScope() {
    const account = useContext(AccountContext);
    if (!account) return 0;
    let scope = scopes.get(account);
    if (scope === undefined) {
        scope = ++nextScope;
        scopes.set(account, scope);
    }
    return scope;
}
