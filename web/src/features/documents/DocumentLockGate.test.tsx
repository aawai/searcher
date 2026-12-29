import { afterEach, test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import { DocumentLockGate } from "./DocumentLockGate.tsx";

const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
});

test("DocumentLockGate: displays title and awaits server authorization before reporting success", async () => {
    let unlockedCount = 0;

    globalThis.fetch = ((_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
            password?: string;
        };
        if (body.password === "right-pass") {
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        code: 200,
                        status: true,
                        data: {
                            hasPassword: true,
                            autoLockPolicy: "idle_10m",
                            unlocked: true,
                            expiresAt: Date.now() + 600_000,
                            unlockedDocumentId: null,
                            encryptionAvailable: true,
                        },
                    }),
                    {
                        status: 200,
                        headers: { "Content-Type": "application/json" },
                    },
                ),
            );
        }
        return Promise.resolve(
            new Response(
                JSON.stringify({
                    code: 403,
                    status: false,
                    message: "密码不正确",
                }),
                {
                    status: 403,
                    headers: { "Content-Type": "application/json" },
                },
            ),
        );
    }) as typeof fetch;

    await withMounted(async ({ env, host, render, actFlush, mustQuery }) => {
        await render(
            <DocumentLockGate
                documentId="doc-secret"
                displayTitle="财务记录"
                verifyGrant={async (authorize) => {
                    await authorize();
                    unlockedCount++;
                }}
            />,
        );

        assert(host.textContent?.includes("财务记录"));
        const input = mustQuery<HTMLInputElement>(
            '[data-doc-lock-input="password"]',
            host,
        );
        const button = mustQuery<HTMLButtonElement>(
            '[data-doc-lock-action="unlock"]',
            host,
        );
        const form = mustQuery<HTMLFormElement>("form", host);
        assertEquals(button.disabled, true);

        const setInputValue = (value: string) => {
            const setter = Object.getOwnPropertyDescriptor(
                env.win.HTMLInputElement.prototype,
                "value",
            )?.set;
            setter?.call(input, value);
            const propsKey = Object.keys(input).find((k) =>
                k.startsWith("__reactProps$")
            );
            const props = propsKey
                ? (input as unknown as Record<
                    string,
                    { onChange?: (e: { target: HTMLInputElement }) => void }
                >)[propsKey]
                : undefined;
            if (props?.onChange) {
                props.onChange({ target: input });
            } else {
                input.dispatchEvent(new Event("input", { bubbles: true }));
            }
        };

        await actFlush(() => {
            setInputValue("wrong-pass");
        }, 10);
        assertEquals(
            button.disabled,
            false,
            `Expected button enabled, input.value=${input.value}, aria-disabled=${button.getAttribute("aria-disabled")}, html=${button.outerHTML}`,
        );

        await actFlush(() => {
            form.dispatchEvent(
                new Event("submit", { bubbles: true, cancelable: true }),
            );
        }, 20);
        assert(
            host.querySelector('[role="alert"]')?.textContent?.includes(
                "密码不正确",
            ),
        );
        assertEquals(unlockedCount, 0);

        await actFlush(() => {
            setInputValue("right-pass");
        }, 10);
        await actFlush(() => {
            form.dispatchEvent(
                new Event("submit", { bubbles: true, cancelable: true }),
            );
        }, 20);
        assertEquals(unlockedCount, 1);
    });
});
