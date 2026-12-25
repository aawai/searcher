import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    adminTab,
    askConversationId,
    authDestination,
    authPath,
    routes,
} from "./routes.ts";

test("auth return destination preserves page context and rejects external redirects", () => {
    for (
        const next of [
            "/ask?q=foo",
            "/ask/conv-1",
            "/trash",
            "/account?section=password#security",
        ]
    ) {
        const entry = authPath("login", {
            pathname: next.split("?")[0],
            search: next.includes("?") ? `?${next.split("?")[1]}` : "",
        });
        assertEquals(
            authDestination(new URL(entry, "http://localhost").search),
            next,
        );
    }
    assertEquals(authDestination(""), "/");
    for (
        const next of [
            "https://evil.example",
            "http://evil.example",
            "//evil.example",
            "/\\evil.example",
            "/safe/..//evil.example",
            "/safe/../login",
            " /ask",
            "/\nevil.example",
            "/login",
            "/register?next=/ask",
        ]
    ) {
        assertEquals(authDestination(`?next=${encodeURIComponent(next)}`), "/");
    }
});

test("ask conversation deep links round-trip ids, including reserved characters", () => {
    assertEquals(routes.askConversation("conv_1"), "/ask/conv_1");
    for (const id of ["conv_1", "a b/c", "中文#1"]) {
        assertEquals(
            askConversationId(routes.askConversation(id)),
            id,
        );
    }
    assertEquals(askConversationId(routes.ask), null);
    assertEquals(askConversationId("/ask/"), null);
    assertEquals(askConversationId("/settings/ai"), null);
    assertEquals(askConversationId("/ask/a/b"), null);
});

test("admin routes map overview canonically to /admin and reject unknown paths", () => {
    assertEquals(routes.admin(), "/admin");
    assertEquals(routes.admin("overview"), "/admin");
    assertEquals(routes.admin("users"), "/admin/users");
    assertEquals(adminTab("/admin"), "overview");
    assertEquals(adminTab("/admin/overview"), null);
    assertEquals(adminTab("/admin/users"), "users");
    assertEquals(adminTab("/admin/settings"), "settings");
    assertEquals(adminTab("/admin/audit"), "audit");
    assertEquals(adminTab("/admin/backup"), "backup");
    assertEquals(adminTab("/admin/nope"), null);
});
