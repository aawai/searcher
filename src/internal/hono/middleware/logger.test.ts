import { assertEquals } from "@std/assert";
import { Hono } from "hono";
import type { ConsoleOptions } from "@logger";
import { loggerMiddleware } from "./logger.ts";

function createLoggedApp() {
    const records: Array<{ obj: Record<string, unknown>; msg: string }> = [];
    const app = new Hono();
    app.use(
        loggerMiddleware({
            output: "console",
            hooks: {
                logMethod(args, method) {
                    if (args.length > 0 && typeof args[0] === "object") {
                        records.push({
                            obj: args[0] as Record<string, unknown>,
                            msg: String(args[1] ?? ""),
                        });
                    }
                    method.apply(this, args);
                },
            },
        }),
    );
    return { app, records };
}

Deno.test("logger 在无 Deno 连接信息的 app.request 下仍成功执行下游且不伪造 IP", async () => {
    const { app, records } = createLoggedApp();
    app.get("/ping", (c) => c.text("pong"));

    const res = await app.request("http://localhost/ping");
    assertEquals(res.status, 200);
    assertEquals(await res.text(), "pong");
    assertEquals(records.length, 1);
    assertEquals(records[0].obj.ip, undefined);
    assertEquals(records[0].msg.includes("127.0.0.1"), false);
});

Deno.test("logger 记录元数据且不暴露 query/body/headers/token/password", async () => {
    const { app, records } = createLoggedApp();
    app.post("/login", (c) => c.text("authenticated", 201));

    const res = await app.fetch(
        new Request(
            "http://localhost/login?token=sensitive-query-token&code=123456",
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: "Bearer super-secret-jwt-token",
                    "x-api-key": "secret-api-key",
                    host: "localhost",
                },
                body: JSON.stringify({
                    password: "synthetic-password-do-not-leak",
                    username: "alice",
                }),
            },
        ),
        {
            remoteAddr: {
                hostname: "192.168.1.100",
                port: 8080,
                transport: "tcp",
            },
        },
    );

    assertEquals(res.status, 201);
    assertEquals(await res.text(), "authenticated");
    assertEquals(records.length, 1);

    const { obj: record } = records[0];
    assertEquals(record.method, "POST");
    assertEquals(record.path, "/login");
    assertEquals(record.status, 201);
    assertEquals(typeof record.duration, "number");
    assertEquals(record.ip, "192.168.1.100");
    assertEquals(record.host, "localhost");

    for (const forbidden of ["querys", "query", "body", "headers"]) {
        assertEquals(forbidden in record, false);
    }
    const serialized = JSON.stringify(record);
    for (
        const secret of [
            "sensitive-query-token",
            "synthetic-password-do-not-leak",
            "super-secret-jwt-token",
            "secret-api-key",
        ]
    ) {
        assertEquals(serialized.includes(secret), false);
    }
});

Deno.test("logger 优先使用直接连接地址且不信任代理头", async () => {
    const { app, records } = createLoggedApp();
    app.get("/test-ip", (c) => c.text("ok"));

    const res = await app.fetch(
        new Request("http://localhost/test-ip", {
            headers: {
                "x-forwarded-for": "10.0.0.1, 10.0.0.2",
                "x-real-ip": "10.0.0.3",
            },
        }),
        {
            remoteAddr: {
                hostname: "172.16.0.5",
                port: 54321,
                transport: "tcp",
            },
        },
    );

    assertEquals(res.status, 200);
    assertEquals(records.length, 1);
    assertEquals(records[0].obj.ip, "172.16.0.5");
});

Deno.test("logger 规范化 options 不修改已冻结调用方对象", async () => {
    const callerOptions: ConsoleOptions = Object.freeze({
        output: "console",
        consolePrettyOptions: Object.freeze({ colorize: false }),
    });
    const snapshot = structuredClone(callerOptions);

    const app = new Hono();
    app.use(loggerMiddleware(callerOptions));
    app.get("/frozen", (c) => c.text("ok"));

    assertEquals((await app.request("http://localhost/frozen")).status, 200);
    assertEquals(callerOptions, snapshot);
});

Deno.test("logger 不主动读取或解析 request body，保持 body 未读契约", async () => {
    const app = new Hono();
    let rawBodyUsedBeforeHandler = false;
    let bodyReadByHandler = false;

    app.use(loggerMiddleware("console"));
    app.post("/stream", async (c) => {
        rawBodyUsedBeforeHandler = c.req.raw.bodyUsed;
        const text = await c.req.text();
        bodyReadByHandler = true;
        return c.text(text);
    });

    const payload = JSON.stringify({ message: "unconsumed by logger" });
    const res = await app.fetch(
        new Request("http://localhost/stream", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: payload,
        }),
        { remoteAddr: { hostname: "127.0.0.1", port: 1234, transport: "tcp" } },
    );

    assertEquals(res.status, 200);
    assertEquals(await res.text(), payload);
    assertEquals(rawBodyUsedBeforeHandler, false);
    assertEquals(bodyReadByHandler, true);
});

Deno.test("logger 在生产环境跳过成功的 /assets/*、/icons/*、/textures/* 访问日志，保留错误、API 和非生产日志", async () => {
    const previousEnv = Deno.env.get("NODE_ENV");
    try {
        Deno.env.set("NODE_ENV", "production");
        const { app, records } = createLoggedApp();
        app.get("/assets/app.js", (c) => c.text("ok", 200));
        app.get("/assets/missing.js", (c) => c.text("missing", 404));
        app.get("/icons/icon.svg", (c) => c.body(null, 304));
        app.get("/icons/error.svg", (c) => c.text("boom", 500));
        app.get("/textures/paper.webp", (c) => c.text("ok", 200));
        app.get("/api/ping", (c) => c.text("pong", 200));
        app.get("/sw.js", (c) => c.text("sw", 200));

        await (await app.request("http://localhost/assets/app.js")).text();
        await (await app.request("http://localhost/icons/icon.svg")).text();
        await (await app.request("http://localhost/textures/paper.webp"))
            .text();
        assertEquals(records.length, 0);

        await (await app.request("http://localhost/assets/missing.js")).text();
        await (await app.request("http://localhost/icons/error.svg")).text();
        await (await app.request("http://localhost/api/ping")).text();
        await (await app.request("http://localhost/sw.js")).text();
        assertEquals(
            records.map((entry) => [entry.obj.path, entry.obj.status]),
            [
                ["/assets/missing.js", 404],
                ["/icons/error.svg", 500],
                ["/api/ping", 200],
                ["/sw.js", 200],
            ],
        );

        Deno.env.set("NODE_ENV", "development");
        await (await app.request("http://localhost/assets/app.js")).text();
        await (await app.request("http://localhost/icons/icon.svg")).text();
        await (await app.request("http://localhost/textures/paper.webp"))
            .text();
        assertEquals(
            records.slice(4).map((entry) => [entry.obj.path, entry.obj.status]),
            [
                ["/assets/app.js", 200],
                ["/icons/icon.svg", 304],
                ["/textures/paper.webp", 200],
            ],
        );
    } finally {
        if (previousEnv === undefined) {
            Deno.env.delete("NODE_ENV");
        } else {
            Deno.env.set("NODE_ENV", previousEnv);
        }
    }
});
