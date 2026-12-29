import { expect, test, vi } from "vitest";
import { withMounted } from "../testing/react.ts";
import { EscapeLayerProvider } from "../components/ui/escape-layer-stack.tsx";
import { SecurityPasswordSection } from "../features/account/SecurityPasswordSection.tsx";
import { setInputValue } from "../features/ask/test-helpers.ts";
import * as network from "../lib/api.ts";
import type { PageHost } from "./page-host.tsx";
import { hasAccountDrafts, ownerPrefix } from "./session-drafts.ts";

test("password success clears only the original account even after its session expires", async () => {
    await withMounted(async ({ env, render, actFlush, mustQuery }) => {
        for (const owner of ["alice", "bob"])
            window.localStorage.setItem(ownerPrefix(owner) + "data:draft", "unsent");
        const request = Promise.withResolvers<void>();
        const api = vi.spyOn(network, "api").mockReturnValue(request.promise);
        const logout = vi.fn();
        let current = true;
        try {
            await render(
                <EscapeLayerProvider>
                    <SecurityPasswordSection
                        host={{ navigate: vi.fn() } as unknown as PageHost}
                        userId="alice"
                        logout={logout}
                        isForcedReset={false}
                        isCurrent={() => current}
                    />
                </EscapeLayerProvider>,
            );
            await actFlush(() => mustQuery("button").click());
            await actFlush(() => {
                for (const field of ["current", "new", "confirm"]) {
                    const input = mustQuery<HTMLInputElement>("#account-" + field + "-password");
                    input.focus();
                    setInputValue(
                        input,
                        field === "current" ? "Previous#3491" : "Updated#67128",
                        env.win,
                    );
                }
            });
            await actFlush(() => {
                mustQuery("form").dispatchEvent(
                    new window.Event("submit", { bubbles: true, cancelable: true }),
                );
            });
            expect(api).toHaveBeenCalledOnce();
            expect(hasAccountDrafts("alice")).toBe(true);
            current = false;
            await actFlush(() => request.resolve());
            expect(hasAccountDrafts("alice")).toBe(false);
            expect(hasAccountDrafts("bob")).toBe(true);
            expect(logout).not.toHaveBeenCalled();
        } finally {
            api.mockRestore();
        }
    });
});
