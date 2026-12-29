import { createContext, useMemo, type ReactNode } from "react";

// A sign-out followed by a sign-in must create a fresh scope, even for the same user.
export type ConfirmedAccount = { readonly owner?: string };
export const AccountContext = createContext<ConfirmedAccount | null>(null);

export function ConfirmedAccountProvider({
    owner,
    children,
}: {
    owner?: string;
    children: ReactNode;
}) {
    const account = useMemo(() => ({ owner }), [owner]);
    return (
        <AccountContext.Provider value={account}>
            {children}
        </AccountContext.Provider>
    );
}
