import { assertEquals } from "@std/assert";
import {
    checkCssCascadeImportOrder,
    checkFeatureRouteRegistration,
    checkNoDrizzleGet,
    checkNoFrontendImportBackendSrc,
    checkNoHardcodedMatchMediaPx,
    checkNoModuleMutableLet,
    checkNoRawCJsonInRoutes,
    checkNoUnsafeInStoreRun,
    checkNoUnsanitizedMarkdownOrInnerHtml,
} from "./guard.ts";

Deno.test("no-drizzle-get: flags db/tx .get() chains and ignores Hono c.get() and Map.get()", () => {
    const bad = `
        async function load(db: Db, tx: Tx, c: Context, m: Map<string, number>) {
            const u = c.get("user");
            const v = m.get("k");
            const a = await db.select().from(users).limit(1).get();
            const b = await tx.update(users).set({ a: 1 }).returning().get();
            const ok = await db.select().from(users).limit(1).all();
            return [u, v, a, b, ok];
        }
    `;
    const violations = checkNoDrizzleGet("src/features/demo/service.ts", bad);
    assertEquals(violations.length, 2);
    assertEquals(violations.every((v) => v.rule === "no-drizzle-get"), true);
});

Deno.test("no-unsafe-in-store-run: flags nested store.run, fetch, and password hashing inside run()", () => {
    const bad = `
        async function work(store: DatabaseStore) {
            await store.run(async (db) => {
                await store.run(async () => {});
                await fetch("https://example.com");
                await hashPassword("secret");
                await db.select().from(users).all();
            });
            await fetch("https://allowed-outside.com");
        }
    `;
    const violations = checkNoUnsafeInStoreRun(
        "src/features/demo/service.ts",
        bad,
    );
    assertEquals(violations.length, 3);
    assertEquals(
        violations.every((v) => v.rule === "no-unsafe-in-store-run"),
        true,
    );
});

Deno.test("no-module-mutable-let: flags top-level let and allows function-local let and top-level const", () => {
    const bad = `
        const OK = 1;
        let badGlobal = 0;
        export let exportedGlobal = "";
        export function fn() {
            let localOk = 2;
            return OK + localOk;
        }
    `;
    const violations = checkNoModuleMutableLet(
        "src/features/demo/state.ts",
        bad,
    );
    assertEquals(violations.length, 2);
    assertEquals(
        violations.every((v) => v.rule === "no-module-mutable-let"),
        true,
    );
});

Deno.test("feature-route-registration: verifies export and registration in src/app.ts", () => {
    const routes = [
        {
            file: "src/features/a/a.route.ts",
            content: "export function registerARoutes() {}",
        },
        {
            file: "src/features/b/b.route.ts",
            content: "export function registerBRoutes() {}",
        },
        {
            file: "src/features/c/c.route.ts",
            content: "export function notARegistrar() {}",
        },
    ];
    const app = {
        file: "src/app.ts",
        content: `
            import { registerARoutes } from "./features/a/a.route.ts";
            export function createApp() {
                registerARoutes();
            }
        `,
    };
    const violations = checkFeatureRouteRegistration(routes, app);
    assertEquals(violations.length, 2);
    assertEquals(violations[0].snippet, "registerBRoutes");
    assertEquals(violations[1].file, "src/features/c/c.route.ts");
});

Deno.test("no-raw-c-json-in-routes: flags c.json() and allows c.success() / c.fail()", () => {
    const code = `
        export function registerDemoRoutes(routes: Routes) {
            routes.get("/api/ok", (c) => c.success({ ok: true }));
            routes.get("/api/fail", (c) => c.fail(400, "bad"));
            routes.get("/api/raw", (c) => c.json({ ok: false }, 400));
        }
    `;
    const violations = checkNoRawCJsonInRoutes(
        "src/features/demo/demo.route.ts",
        code,
    );
    assertEquals(violations.length, 1);
    assertEquals(violations[0].rule, "no-raw-c-json-in-routes");
});

Deno.test("no-unsanitized-markdown-or-innerhtml: flags dangerouslySetInnerHTML and unsanitized react-markdown", () => {
    const badMd = `
        import ReactMarkdown from "react-markdown";
        export function View() {
            return <div dangerouslySetInnerHTML={{ __html: "<b>x</b>" }}><ReactMarkdown>hi</ReactMarkdown></div>;
        }
    `;
    const violations = checkNoUnsanitizedMarkdownOrInnerHtml(
        "web/src/features/demo/View.tsx",
        badMd,
    );
    assertEquals(violations.length, 2);

    const goodMd = `
        import ReactMarkdown from "react-markdown";
        import rehypeSanitize from "rehype-sanitize";
        export function View() {
            return <ReactMarkdown rehypePlugins={[rehypeSanitize]}>hi</ReactMarkdown>;
        }
    `;
    assertEquals(
        checkNoUnsanitizedMarkdownOrInnerHtml(
            "web/src/features/demo/View.tsx",
            goodMd,
        ).length,
        0,
    );
});

Deno.test("no-hardcoded-matchmedia-px: flags numeric px matchMedia outside breakpoints.ts", () => {
    const bad = `
        export function isNarrow() {
            return window.matchMedia("(max-width: 767px)").matches;
        }
    `;
    assertEquals(
        checkNoHardcodedMatchMediaPx("web/src/features/demo/useNarrow.ts", bad)
            .length,
        1,
    );
    assertEquals(
        checkNoHardcodedMatchMediaPx(
            "web/src/design-system/breakpoints.ts",
            bad,
        ).length,
        0,
    );
    const good = `
        export function isCoarse() {
            return window.matchMedia("(pointer: coarse)").matches;
        }
    `;
    assertEquals(
        checkNoHardcodedMatchMediaPx("web/src/features/demo/useCoarse.ts", good)
            .length,
        0,
    );
});

Deno.test("css-cascade-import-order: enforces home-layouts -> global -> launcher order", () => {
    const good = `
        import "./features/home-layouts/home-layouts.css";
        import "./styles/global.css";
        import "./components/searcher/launcher.css";
    `;
    assertEquals(
        checkCssCascadeImportOrder("web/src/main.tsx", good).length,
        0,
    );

    const bad = `
        import "./styles/global.css";
        import "./features/home-layouts/home-layouts.css";
        import "./components/searcher/launcher.css";
    `;
    assertEquals(checkCssCascadeImportOrder("web/src/main.tsx", bad).length, 1);
});

Deno.test("no-frontend-import-backend-src: blocks backend src/*, @internal/*, @logger in both app and test files; allows @shared/*", () => {
    const bad = `
        import type { AiModelDto } from "../../../../src/features/ai/types.ts";
        import { openDatabase } from "../../../../src/db/database.ts";
        import { Routes } from "@internal/hono/routes.ts";
        import { logger } from "@logger";
        export { foo } from "../../../../src/shared/contracts.ts";
        const lazy = () => import("../../../../src/internal/tool/read-dir.ts");
        type T = import("../../../../src/serve/env.ts").AppEnv;
        export { lazy };
        export type { T };
    `;
    const prodViolations = checkNoFrontendImportBackendSrc(
        "web/src/features/ask/View.tsx",
        bad,
    );
    assertEquals(prodViolations.length, 7);
    assertEquals(
        prodViolations.every((v) =>
            v.rule === "no-frontend-import-backend-src"
        ),
        true,
    );

    // Must NOT exempt test files (zero whitelist)
    const testViolations = checkNoFrontendImportBackendSrc(
        "web/src/features/ask/View.test.ts",
        bad,
    );
    assertEquals(testViolations.length, 7);

    const good = `
        import type { AiModelDto } from "@shared/ai/types.ts";
        import { documentDisplayTitle } from "@shared/markdown.ts";
        import { api } from "../../lib/api.ts";
        export { api, documentDisplayTitle };
        export type { AiModelDto };
    `;
    assertEquals(
        checkNoFrontendImportBackendSrc(
            "web/src/features/ask/View.tsx",
            good,
        ).length,
        0,
    );
});
