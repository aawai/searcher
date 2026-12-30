import { expect, test, vi } from "vitest";
import { withMounted } from "../testing/react.ts";
import { useServiceWorkerUpdate } from "./service-worker.ts";

test("已在安装的更新也会提示，替换或卸载后不再探测失效的 worker", () =>
    withMounted(async ({ env, render, host, actFlush }) => {
        function worker() {
            const target = new env.win.EventTarget();
            return Object.assign(target, {
                state: "installing",
                postMessage: vi.fn((_message: unknown, [reply]: MessagePort[]) => {
                    reply.postMessage({ version: "next", shellAssets: ["/assets/next.js"] });
                }),
                finish() {
                    this.state = "installed";
                    target.dispatchEvent(new env.win.Event("statechange"));
                },
            });
        }
        const initial = worker();
        const registration = Object.assign(new env.win.EventTarget(), { installing: initial });
        const serviceWorker = Object.assign(new env.win.EventTarget(), {
            controller: {},
            register: async () => registration,
        });
        Object.defineProperty(navigator, "serviceWorker", { value: serviceWorker, configurable: true });
        vi.stubEnv("PROD", true);
        vi.stubGlobal("location", env.win.location);
        function Update() {
            const { updateReady } = useServiceWorkerUpdate();
            return <output>{updateReady ? "有新版本" : "当前版本"}</output>;
        }
        const install = () => {
            registration.installing = worker();
            registration.dispatchEvent(new env.win.Event("updatefound"));
            return registration.installing;
        };
        try {
            await render(<Update />);
            expect(host.textContent).toBe("当前版本");
            await actFlush(() => initial.finish());
            expect(host.textContent).toBe("有新版本");
            const superseded = install();
            const pending = install();
            superseded.finish();
            await render(null);
            pending.finish();
            expect(superseded.postMessage).not.toHaveBeenCalled();
            expect(pending.postMessage).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        }
    }));
