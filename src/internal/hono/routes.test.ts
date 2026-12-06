import { assertEquals, assertThrows } from "@std/assert";
import { Hono } from "hono";
import { HTTPException as HonoHTTPException } from "hono/http-exception";
import type { Context, MiddlewareHandler } from "hono";
import * as v from "@valibot/valibot";
import { BadRequest } from "@internal/http/error.ts";
import { query, validator } from "@internal/validator/mod.ts";
import { Routes } from "./routes.ts";
import type { DefaultVariables } from "./type.ts";
import { responseMiddleware } from "./middleware/response.ts";
import { errorResponse } from "./error.ts";

const noopAuth: MiddlewareHandler<DefaultVariables> = (_c, next) => next();

function createRoutesApp(withErrorHandling = false) {
    const app = new Hono<DefaultVariables>();
    if (withErrorHandling) {
        app.use(responseMiddleware);
        app.onError(errorResponse);
    }
    return { app, routes: new Routes<DefaultVariables>() };
}

async function assertText(
    app: Hono<DefaultVariables>,
    path: string,
    expected: string,
    init?: RequestInit,
) {
    const res = await app.request(`http://localhost${path}`, init);
    assertEquals(res.status, 200, path);
    assertEquals(await res.text(), expected, path);
}

async function assertAll404(app: Hono<DefaultVariables>, paths: string[]) {
    for (const path of paths) {
        assertEquals(
            (await app.request(`http://localhost${path}`)).status,
            404,
            path,
        );
    }
}

Deno.test("Routes 按访问策略挂载认证中间件", async () => {
    const { app, routes } = createRoutesApp();
    const auth: MiddlewareHandler<DefaultVariables> = async (c, next) => {
        c.header("x-authenticated", "yes");
        await next();
    };
    routes.public.get("/", (c: Context<DefaultVariables>) => c.text("public"));
    routes.get("/private", (c) => c.text("private"));
    routes.mount(app, [auth]);

    const pub = await app.request("http://localhost/");
    assertEquals(pub.status, 200);
    assertEquals(pub.headers.get("x-authenticated"), null);
    assertEquals(await pub.text(), "public");

    const priv = await app.request("http://localhost/private");
    assertEquals(priv.status, 200);
    assertEquals(priv.headers.get("x-authenticated"), "yes");
    assertEquals(await priv.text(), "private");
});

Deno.test("Routes 挂载后禁止继续注册", () => {
    const { app, routes } = createRoutesApp();
    routes.get("/private", (c) => c.text("private"));
    routes.mount(app, [noopAuth]);
    assertThrows(
        () => routes.get("/another", (c) => c.text("another")),
        Error,
        "Routes already mounted",
    );
});

Deno.test("Routes 在挂载时拒绝重复的 method 和 path", () => {
    const { app, routes } = createRoutesApp();
    routes.public.get("/duplicate", (c) => c.text("first"));
    routes.public.get("/duplicate", (c) => c.text("second"));
    assertThrows(
        () => routes.mount(app),
        Error,
        "Duplicate route: GET /duplicate",
    );
});

Deno.test("Routes 重复路由校验失败时不挂载任何路由", async () => {
    const { app, routes } = createRoutesApp();
    routes.public.get("/a", (c) => c.text("before"));
    routes.public.get("/b", (c) => c.text("first"));
    routes.public.get("/b", (c) => c.text("duplicate"));
    routes.public.get("/c", (c) => c.text("after"));
    assertThrows(() => routes.mount(app), Error, "Duplicate route: GET /b");
    await assertAll404(app, ["/a", "/b", "/c"]);
});

Deno.test("Routes 挂载后禁止重复 mount", () => {
    const { app, routes } = createRoutesApp();
    routes.get("/private", (c) => c.text("private"));
    routes.mount(app, [noopAuth]);
    assertThrows(
        () => routes.mount(new Hono<DefaultVariables>(), [noopAuth]),
        Error,
        "Routes already mounted",
    );
});

Deno.test("Routes 挂载 protected 路由时缺失 authMiddleware 抛错", () => {
    const { app, routes } = createRoutesApp();
    routes.get("/private", (c) => c.text("private"));
    assertThrows(
        () => routes.mount(app),
        Error,
        "protected route requires authMiddleware",
    );
});

Deno.test("Routes 在挂载时拒绝同 path 下 ALL 与具体 Method 冲突", () => {
    const { app, routes } = createRoutesApp();
    routes.public.all("/resource", (c) => c.text("all"));
    routes.public.get("/resource", (c) => c.text("get"));
    assertThrows(
        () => routes.mount(app),
        Error,
        "Conflicting route: ALL and GET on /resource",
    );
});

Deno.test("Routes 冲突路由校验失败时不挂载任何路由", async () => {
    const { app, routes } = createRoutesApp();
    routes.public.get("/a", (c) => c.text("before"));
    routes.public.all("/b", (c) => c.text("all"));
    routes.public.post("/b", (c) => c.text("post"));
    routes.public.get("/c", (c) => c.text("after"));
    assertThrows(
        () => routes.mount(app),
        Error,
        "Conflicting route: ALL and POST on /b",
    );
    await assertAll404(app, ["/a", "/b", "/c"]);
});

Deno.test("Routes 注册时自动包装普通 handler，并交给全局 errorResponse", async () => {
    const { app, routes } = createRoutesApp(true);
    routes.public.get("/error", () => {
        throw new BadRequest("invalid parameter");
    });
    routes.public.get("/success", (c) => c.success({ text: "ok" }));
    routes.mount(app);

    const errRes = await app.request("http://localhost/error");
    assertEquals(errRes.status, 400);
    assertEquals(await errRes.json(), {
        code: 400,
        message: "invalid parameter",
        status: false,
    });

    const okRes = await app.request("http://localhost/success");
    assertEquals(okRes.status, 200);
    assertEquals(await okRes.json(), {
        code: 200,
        data: { text: "ok" },
        status: true,
    });
});

Deno.test("Routes 将 Hono 与普通异常交给全局 error handler", async () => {
    const { app, routes } = createRoutesApp(true);
    routes.public.get("/forbidden", () => {
        throw new HonoHTTPException(403, { message: "forbidden" });
    });
    routes.public.get("/error", () => {
        throw new Error("unexpected failure");
    });
    routes.mount(app);

    const forbiddenRes = await app.request("http://localhost/forbidden");
    assertEquals(forbiddenRes.status, 403);
    assertEquals(await forbiddenRes.json(), {
        code: 403,
        message: "forbidden",
        status: false,
    });

    const errRes = await app.request("http://localhost/error");
    assertEquals(errRes.status, 500);
    assertEquals(await errRes.json(), {
        code: 500,
        message: "服务器内部错误，请稍后重试",
        status: false,
    });
});

Deno.test("Routes 将 Handler 异常交给应用级 error handler", async () => {
    const { app, routes } = createRoutesApp();
    app.onError((_error, c) => c.text("handled globally", 500));
    routes.public.get("/global-error", () => {
        throw new Error("boom");
    });
    routes.mount(app);

    const res = await app.request("http://localhost/global-error");
    assertEquals(res.status, 500);
    assertEquals(await res.text(), "handled globally");
});

Deno.test("Routes 支持前置路由中间件与 Validator 及普通 Handler 组合", async () => {
    const { app, routes } = createRoutesApp();
    app.use(responseMiddleware);
    const customMw: MiddlewareHandler<DefaultVariables> = async (c, next) => {
        c.header("x-custom-trace", "trace-101");
        await next();
    };
    const nameSchema = validator({
        name: query(v.pipe(v.string(), v.minLength(2))),
    });
    routes.public.get(
        "/trace-greet",
        customMw,
        nameSchema,
        (c: Context<DefaultVariables>, data) => c.success({ name: data.name }),
    );
    routes.mount(app);

    const res = await app.request("http://localhost/trace-greet?name=bob");
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("x-custom-trace"), "trace-101");
    assertEquals(await res.json(), {
        code: 200,
        data: { name: "bob" },
        status: true,
    });
});

Deno.test("Routes 在挂载前拒绝 public /users/:id 与 protected /users/admin 跨 access 重叠", () => {
    const { app, routes } = createRoutesApp();
    routes.public.get("/users/:id", (c) => c.text("public user"));
    routes.get("/users/admin", (c) => c.text("protected admin"));
    assertThrows(
        () => routes.mount(app, [noopAuth]),
        Error,
        "Overlapping cross-access route conflict: public GET /users/:id and protected GET /users/admin",
    );
});

Deno.test("Routes 跨 access 重叠校验失败时原子拒绝挂载（无部分挂载）", async () => {
    const { app, routes } = createRoutesApp();
    routes.public.get("/a", (c) => c.text("public a"));
    routes.public.get("/users/:id", (c) => c.text("public user"));
    routes.get("/users/admin", (c) => c.text("protected admin"));
    routes.public.get("/z", (c) => c.text("public z"));
    assertThrows(
        () => routes.mount(app, [noopAuth]),
        Error,
        "Overlapping cross-access route conflict",
    );
    await assertAll404(app, ["/a", "/users/123", "/users/admin", "/z"]);
});

Deno.test("Routes 允许合法的非相交跨 access 路由共存并成功挂载", async () => {
    const { app, routes } = createRoutesApp();
    routes.public.get("/users", (c) => c.text("public users list"));
    routes.get("/orders/:id", (c) => c.text("protected order"));
    routes.public.post("/auth/login", (c) => c.text("login"));
    routes.get("/auth/me", (c) => c.text("me"));
    routes.public.get("/resource", (c) => c.text("read resource"));
    routes.post("/resource", (c) => c.text("create resource"));
    routes.mount(app, [noopAuth]);

    await assertText(app, "/users", "public users list");
    await assertText(app, "/orders/42", "protected order");
    await assertText(app, "/resource", "read resource");
    await assertText(app, "/resource", "create resource", { method: "POST" });
});

Deno.test("Routes 按照特异度排序：普通 static 优于 param 优于 wildcard", async () => {
    const { app, routes } = createRoutesApp();
    // 故意以颠倒的顺序注册：wildcard -> param -> static
    routes.public.get("/api/*", (c) => c.text("wildcard"));
    routes.public.get("/api/v1", (c) => c.text("v1-static"));
    routes.public.get("/users/:id", (c) => c.text("user-param"));
    routes.public.get("/users/settings", (c) => c.text("user-settings-static"));
    routes.mount(app);

    await assertText(app, "/users/settings", "user-settings-static");
    await assertText(app, "/users/42", "user-param");
    await assertText(app, "/api/v1", "v1-static");
    await assertText(app, "/api/other", "wildcard");
});

Deno.test("Routes 挂载前拒绝同 access 无法可靠定序的复杂歧义路由", () => {
    for (
        const [first, second, message] of [
            [
                "/api/:cat/items",
                "/api/books/:id",
                "Ambiguous route overlap: public GET /api/books/:id and GET /api/:cat/items",
            ],
            [
                "/users/:id",
                "/users/:name",
                "Ambiguous route overlap: public GET /users/:id and GET /users/:name",
            ],
            [
                "/api/:id{[0-9]+}",
                "/api/:id",
                "Ambiguous route overlap",
            ],
        ] as const
    ) {
        const { app, routes } = createRoutesApp();
        routes.public.get(first, (c) => c.text("first"));
        routes.public.get(second, (c) => c.text("second"));
        assertThrows(() => routes.mount(app), Error, message);
    }
});

Deno.test("Routes 歧义路由拒绝时原子保证零挂载", async () => {
    const { app, routes } = createRoutesApp();
    routes.public.get("/health", (c) => c.text("ok"));
    routes.public.get("/users/:id", (c) => c.text("id"));
    routes.public.get("/users/:name", (c) => c.text("name"));
    assertThrows(() => routes.mount(app), Error, "Ambiguous route overlap");
    await assertAll404(app, ["/health"]);
});
