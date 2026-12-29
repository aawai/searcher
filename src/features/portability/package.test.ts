import { eq } from "drizzle-orm";
import { strToU8, unzipSync } from "fflate";
import { expect, test } from "vitest";
import { documentAssets } from "../../db/schema.ts";
import { withTestApp } from "../../testing/helpers.ts";
import { checkDocumentCount, PackageBudget } from "./archive.ts";
import { plan, render } from "./import-plan.ts";
import { destinations, digest, type Manifest } from "./package.ts";

const options = { batchId: crypto.randomUUID() };

test("migration distinguishes each bound occurrence and refuses an omitted binding", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("occurrences");
        const create = (title: string, body: string) =>
            ctx.ok<{ id: string }>("/api/documents", {
                token,
                method: "POST",
                body: { title, body },
            });
        const b = await create("B", "目标");
        const ordinary = "[普通](./B.md) [折扣](100%.html) [相对](../../outside)";
        await create("A", `${ordinary} [绑定](/documents/${b.id})`);
        const res = await ctx.request("/api/portability/export", { token });
        const files = new Map(
            Object.entries(unzipSync(new Uint8Array(await res.arrayBuffer()))),
        );
        const { sources } = plan(files, options);
        const source = sources.get("notes/A.md")!;
        const target = sources.get("notes/B.md")!;
        expect(source.item.dependencies).toEqual([target.item.path]);
        expect(render(source, sources, new Map())).toBe(
            `${ordinary} [绑定](/documents/${target.item.targetId})`,
        );
        const manifest: Manifest = JSON.parse(
            new TextDecoder().decode(files.get("documents.json")),
        );
        const a = manifest.documents.find((doc) => doc.title === "A")!;
        const original = new TextDecoder().decode(files.get(a.path));
        for (const url of ["/documents/old", "asset://old", "/api/documents/old/assets/id"]) {
            const bytes = strToU8(original.replace("100%.html", url));
            files.set(a.path, bytes);
            a.sha256 = digest(bytes);
            files.set("documents.json", strToU8(JSON.stringify(manifest)));
            expect(plan(files, options).sources.get(a.path)?.item.message).toMatch(/原账户/);
        }
        a.links = [];
        files.set("documents.json", strToU8(JSON.stringify(manifest)));
        expect(plan(files, options).preview.manifest).toBe("invalid");
    });
});

test("only personal exports reserve the assets directory for Markdown files", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("markdown-assets");
        const { id } = await ctx.ok<{ id: string }>("/api/documents", {
            token,
            method: "POST",
            body: { title: "Parent" },
        });
        const form = new FormData();
        form.set("file", new File(["# child"], "readme.md", { type: "text/markdown" }));
        await ctx.ok(`/api/documents/${id}/assets`, { token, method: "POST", body: form });
        const res = await ctx.request("/api/portability/export", { token });
        const files = new Map(
            Object.entries(unzipSync(new Uint8Array(await res.arrayBuffer()))),
        );
        const personal = new Map(files);
        const previous = files.get("documents.json")!;
        const marker = files.get("bookmarks.html")!;
        personal.set("conversations/assets/documents.json", previous);
        personal.set("conversations/assets/bookmarks.html", marker);
        personal.set("sources/documents.json", previous);
        personal.set("conversations/chat.md", strToU8("private chat"));
        const expected = ["notes/Parent.md"];
        expect([...plan(personal, options).sources.keys()]).toEqual(expected);
        const plainOptions = { ...options, plain: true };
        personal.delete("bookmarks.html");
        expect([...plan(personal, plainOptions).sources.keys()]).toEqual(expected);
        personal.set("bookmarks.html", marker);
        personal.delete("documents.json");
        expect([...plan(personal, options).sources.keys()]).toEqual(expected);
        personal.set("notes/nested/bookmarks.html", marker);
        expect(() => plan(personal, plainOptions)).toThrow(/不能嵌套/);
        const wrapped = new Map<string, Uint8Array>([
            [".DS_Store", strToU8("metadata")],
            ["导出/conversations/chat.md", strToU8("private chat")],
            ["导出/sources/original.md", strToU8("private source")],
        ]);
        for (const [path, bytes] of files) wrapped.set(`导出/${path}`, bytes);
        expect(() => plan(wrapped, options)).toThrow(/不能嵌套/);
        wrapped.delete("导出/bookmarks.html");
        expect(() => plan(wrapped, options)).toThrow(/不能嵌套/);
        wrapped.set("导出/bookmarks.html", files.get("bookmarks.html")!);
        wrapped.delete("导出/documents.json");
        expect(() => plan(wrapped, { ...options, plain: true })).toThrow(/不能嵌套/);
        wrapped.set("导出/bookmarks.html", strToU8("ordinary bookmarks"));
        wrapped.set("导出/documents.json", strToU8("{}"));
        expect(plan(wrapped, options).sources.get("导出/conversations/chat.md")?.body)
            .toBe("private chat");
        files.delete("documents.json");
        const { sources } = plan(files, options);
        expect([...sources.keys()]).toEqual(["notes/Parent.md"]);
        const parent = sources.get("notes/Parent.md")!;
        expect(parent.item).toMatchObject({ status: "ready", dependencies: [], attachments: 1 });
        const [path] = parent.assets.keys();
        expect(parent.assets.get(path)?.bytes).toEqual(strToU8("# child"));
        expect(render(parent, sources, new Map([[path, "copy"]]))).toContain(
            "[readme.md](asset://copy)",
        );
        files.delete("bookmarks.html");
        const plain = plan(files, options);
        expect(plain.sources.get("notes/Parent.md")?.item.dependencies).toEqual([path]);
        expect(plain.sources.get(path)?.body).toBe("# child");
    });
});

test("standalone mounted images survive; incomplete files and internal API destinations are reported", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("mounted");
        const api = "/api/documents/private-source/assets/source-id";
        const { id } = await ctx.ok<{ id: string }>("/api/documents", {
            token,
            method: "POST",
            body: { title: "A\u0085B" },
        });
        const form = new FormData();
        form.set(
            "file",
            new File(
                [
                    Buffer.from(
                        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                        "base64",
                    ),
                ],
                "photo.png",
                { type: "image/png" },
            ),
        );
        const { assetId } = await ctx.ok<{ assetId: string }>(
            `/api/documents/${id}/assets`,
            { token, method: "POST", body: form },
        );
        const download = async () => {
            const res = await ctx.request("/api/portability/export", { token });
            expect(res.status).toBe(200);
            const files = new Map(
                Object.entries(
                    unzipSync(new Uint8Array(await res.arrayBuffer())),
                ),
            );
            return { files, missing: res.headers.get("X-Missing-Assets") };
        };
        await ctx.ok(`/api/documents/${id}`, {
            token,
            method: "PATCH",
            body: { version: 1, body: `[附件]: asset://${assetId}` },
        });
        const clean = await download();
        expect(clean.missing).toBe("0");
        const { sources } = plan(clean.files, options);
        const source = sources.get("notes/A B.md")!;
        expect(source.item.status).toBe("ready");
        const path = source.manifestDoc!.assets[0].path;
        expect(path).not.toContain(assetId);
        expect(render(source, sources, new Map([[path, "copy"]]))).toBe(
            "[附件]: asset://copy",
        );
        source.body = "[附件]\n\n" + source.body;
        expect(() => render(source, sources, new Map([[path, "copy"]]))).toThrow(
            /清单附件引用不符/,
        );
        expect(source.assets.get(path)).toMatchObject({
            mounted: true,
            kind: "image",
        });
        await ctx.store.run((db) =>
            db
                .update(documentAssets)
                .set({ sha256: "0".repeat(64) })
                .where(eq(documentAssets.id, assetId)),
        );
        await ctx.ok("/api/documents", {
            token,
            method: "POST",
            body: { body: `<https://a${api}>` },
        });
        const broken = await download();
        expect(broken.missing).toBe("2");
        expect(new TextDecoder().decode(broken.files.get("notes/附件.md"))).toBe(
            "[附件](#missing-asset)",
        );
        const metadata = new TextDecoder().decode(broken.files.get("documents.json"));
        expect(metadata).not.toMatch(/private-source|source-id/);
        expect(metadata).not.toContain(assetId);
        const result = plan(broken.files, options);
        expect(
            result.sources.get("notes/A B.md")?.manifestDoc?.assets[0].problem,
        ).toBe("checksum");
        expect(result.preview.items.map((i) => i.status)).toEqual([
            "failed",
            "failed",
        ]);
    });
});

test("entity destinations round-trip; detached unused definitions stay inert", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("entities");
        const { id } = await ctx.ok<{ id: string }>("/api/documents", {
            token,
            method: "POST",
            body: { title: "Entities" },
        });
        const api = `/api/documents/${id}`;
        const form = new FormData();
        form.set("file", new File(["test"], "one.txt", { type: "text/plain" }));
        const { assetId } = await ctx.ok<{ assetId: string }>(`${api}/assets`, {
            token,
            method: "POST",
            body: form,
        });
        const download = async () => {
            const res = await ctx.request("/api/portability/export", { token });
            expect(res.status).toBe(200);
            expect(res.headers.get("X-Missing-Assets")).toBe("0");
            const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
            const { sources } = plan(new Map(Object.entries(files)), options);
            const source = sources.get("notes/Entities.md")!;
            expect(source.item.status).toBe("ready");
            expect(source.body).not.toContain(assetId);
            const ids = new Map<string, string>();
            for (const path of source.assets.keys()) ids.set(path, "copy");
            return render(source, sources, ids);
        };
        const definition = `[file]: <asset&colon;//${assetId}> "title"`;
        const { version } = await ctx.ok<{ version: number }>(api, {
            token,
            method: "PATCH",
            body: {
                version: 1,
                body: `[A](asset&#58;//${assetId}&#32; "title") [file]\n\n${definition}\n[file]: asset://shadow`,
            },
        });
        expect(await download()).toBe(
            '[A](asset://copy "title") [file]\n\n[file]: <asset://copy> "title"\n[file]: #missing-asset',
        );
        await ctx.ok(api, {
            token,
            method: "PATCH",
            body: { version, body: definition },
        });
        await ctx.ok(`${api}/assets/${assetId}`, { token, method: "DELETE" });
        expect(await download()).toBe('[file]: <#missing-asset> "title"');
    });
});

test("raw entity delimiters never consume titles or adjacent text", () => {
    const body = String.raw`[A](x(a)\)&rpar;.md "x") ![B](<x &gt;.png> 'y')`;
    expect(destinations(body, (_, i) => `./copy-${i}`)).toBe(
        `[A](./copy-0 "x") ![B](<./copy-1> 'y')`,
    );
});

test("escaped destinations migrate, unowned references and source account URLs cannot publish", () => {
    const { sources } = plan(
        new Map([
            ["A.md", strToU8(String.raw`[报告](报告\(1\).pdf)`)],
            ["B.md", strToU8('<a href="报告(1).pdf">报告</a>')],
            ["C.md", strToU8("[报告](/api/documents/old/assets/file)")],
            ["D.md", strToU8("<asset://old>")],
            ["报告(1).pdf", strToU8("%PDF-1.7\ntext\n")],
        ]),
        options,
    );
    const ids = new Map([["报告(1).pdf", "copy"]]);
    expect(render(sources.get("A.md")!, sources, ids)).toBe(
        "[报告](asset://copy)",
    );
    expect(() => render(sources.get("B.md")!, sources, ids)).toThrow(/持有/);
    for (const path of ["C.md", "D.md"])
        expect(sources.get(path)?.item.status).toBe("failed");
    expect(destinations("<asset://old>", () => "./copy.pdf")).toBe(
        "[附件](./copy.pdf)",
    );
});

test("nested and escaped image labels survive destination rewrites", () => {
    const label = String.raw`图[1[2]]\[3\].png`;
    const image = `![${label}](asset://old "说明")`;
    expect(destinations(image, () => "./copy.png")).toBe(
        `![${label}](./copy.png "说明")`,
    );
});

test("section fragments bind exactly once; unsupported document forms fail", () => {
    const { sources } = plan(
        new Map([
            ["A.md", strToU8("[章节](<B.md#第一 章>) [二](B.md#%23%2520)")],
            ["B.md", strToU8("目标")],
            ["C.md", strToU8("[乙][b]\n\n[b]: B.md")],
            ["D.md", strToU8("[乙](B.md#%ff)")],
            ["E.md", strToU8("[乙](B.md) ![乙](B.md)")],
        ]),
        options,
    );
    const href = `/documents/${sources.get("B.md")!.item.targetId}`;
    const migrate = (path: string) => render(sources.get(path)!, sources, new Map());
    expect(migrate("A.md")).toBe(
        `[章节](<${href}#${encodeURIComponent("第一 章")}>) [二](${href}#%23%2520)`,
    );
    expect(() => migrate("C.md")).toThrow(/无法绑定/);
    expect(() => migrate("D.md")).toThrow(/编码无效/);
    expect(() => migrate("E.md")).toThrow(/无法绑定/);
});

test("long percent-encoded paths are shortened before final body length validation", () => {
    const name = "测".repeat(80) + ".md";
    const text = "x".repeat(999900) + ` [目标](${encodeURIComponent(name)})`;
    const { sources } = plan(
        new Map([
            ["A.md", strToU8(text)],
            [name, strToU8("目标")],
        ]),
        options,
    );
    const source = sources.get("A.md")!;
    expect(source.item.status).toBe("ready");
    expect(render(source, sources, new Map()).length).toBeLessThan(1000000);
});

test("migration budget rejects excessive document counts, inflated bytes and path conflicts", () => {
    expect(() => checkDocumentCount(2001)).toThrow(/2000/);
    const budget = new PackageBudget();
    budget.reserve("notes/A.md", 500 * 1024 * 1024);
    expect(() => budget.reserve("documents.json", 1)).toThrow(/500 MB/);
    const paths = new PackageBudget();
    paths.reserve("notes/B.md", 1);
    expect(() => paths.reserve("notes/b.md/C.md", 1)).toThrow(/冲突/);
});
