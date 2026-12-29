// node --import ./scripts/node-aliases.ts scripts/sample-ai-evidence.ts [small|medium|plan|all] [repetitions]
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, release, totalmem } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/db/database.ts";
import { migrateDatabase } from "../src/db/migrate-runner.ts";
import { users } from "../src/db/schema.ts";
import {
    freezeSources,
    searchSources,
    splitSourceText,
    readSourceChunk,
    readSourceBatch,
} from "../src/features/ai/source-read.ts";
import {
    candidateLimit,
    retrieveEvidence,
    selectEvidence,
    verifyEvidence,
    formatEvidence,
} from "../src/features/ai/evidence.ts";
import { AiServiceError } from "../src/features/ai/errors.ts";
import {
    SOURCE_LIMITS,
    type SourceChunk,
    type SourceScope,
} from "../src/shared/ai/sources.ts";
import type { MessageContext } from "../src/shared/ai/context.ts";
import {
    owner,
    other,
    seed,
    chapter,
    fixtures,
    questions,
    type Fixture,
    type Question,
} from "./ai-evidence-v1.ts";

const scales = { small: [10, 5], medium: [100, 50], plan: [500, 200] };
const scale = process.argv[2] ?? "small",
    repeats = Number(process.argv[3] ?? 10),
    warmup = 2;
if (
    !(Object.hasOwn(scales, scale) || scale === "all") ||
    !Number.isSafeInteger(repeats) ||
    repeats < 1
)
    throw Error("用法：small | medium | plan | all，重复次数为正整数");
const paths = { literal: searchSources, current: retrieveEvidence };
function stats(raw: number[]) {
    const values = raw.toSorted((a, b) => a - b);
    return {
        raw,
        p50: values[Math.ceil(values.length * 0.5) - 1],
        p95: values[Math.ceil(values.length * 0.95) - 1],
    };
}
function ratio(count: number, total: number) {
    return { count, total, rate: total ? count / total : null };
}
function disk(db: DatabaseSync) {
    return Number(
        db
            .prepare(
                "SELECT page_size*(page_count-freelist_count) bytes FROM pragma_page_size,pragma_page_count,pragma_freelist_count",
            )
            .get()!.bytes,
    );
}
function populate(db: DatabaseSync, count: number, width: number) {
    const space = db.prepare(
        "INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES(?,?,?,1,1)",
    );
    for (const id of ["main", "outside", "foreign", "capacity"])
        space.run(id, id === "foreign" ? other : owner, id);
    const source = db.prepare(
        "INSERT INTO ai_sources(id,user_id,space_id,title,revision,current_id,updated_at) VALUES(?,?,?,?,1,?,1) ON CONFLICT(id) DO UPDATE SET current_id=excluded.current_id,revision=revision+1",
    );
    const version = db.prepare(
        `INSERT INTO ai_source_versions(id,user_id,title,kind,document_id,document_version,generated,digest,size,characters,chunks,gaps,extractor,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'fixture-v1',1)`,
    );
    const link = db.prepare(
        "INSERT INTO ai_source_links(source_id,version_id,version) VALUES(?,?,?)",
    );
    const chunk = db.prepare(
        "INSERT INTO ai_source_chunks(id,version_id,ordinal,start,location,body) VALUES(?,?,?,?,?,?)",
    );
    function insert(f: Fixture) {
        const { id, body, account = owner, source: s = id, space = "main" } = f,
            title = "青杉港细则";
        const t = performance.now(),
            parts = splitSourceText(body),
            parsed = performance.now();
        if (f.document)
            db.prepare(
                `INSERT INTO documents(id,user_id,title,current_body,created_at,updated_at) VALUES(?,?,?,?,1,1)`,
            ).run(id, account, title, body);
        source.run(s, account, space, title, id);
        version.run(
            id,
            account,
            title,
            f.generated ? "answer" : f.document ? "document" : "text",
            f.document ? id : null,
            f.document ? 1 : null,
            f.generated
                ? JSON.stringify({
                      messageId: null,
                      conversationId: null,
                      modelId: null,
                      providerId: null,
                      evidence: [],
                  })
                : null,
            id,
            Buffer.byteLength(body),
            body.length,
            parts.length,
            JSON.stringify(f.gap ? [f.gap] : []),
        );
        link.run(s, id, f.version ?? 1);
        parts.forEach((p, i) =>
            chunk.run(`${id}:${i}`, id, i, p.start, p.location, p.text),
        );
        return {
            id,
            chunks: parts.length,
            characters: body.length,
            parseMs: parsed - t,
            indexMs: performance.now() - parsed,
        };
    }
    const quality = fixtures.map(insert),
        before = disk(db);
    const items = Array.from({ length: count }, (_, i) =>
        insert({
            id: `bulk${i}`,
            space: "capacity",
            body: Array.from({ length: width }, (_, j) =>
                chapter(
                    `入库单 ${seed}-${i}-${j}。${j === width - 1 ? "尾款" : ""}`,
                ),
            ).join(""),
        }),
    );
    const after = disk(db);
    return {
        quality,
        items,
        parseMs: stats(items.map((x) => x.parseMs)),
        indexMs: stats(items.map((x) => x.indexMs)),
        before,
        after,
        growthBytes: after - before,
        counts: db
            .prepare(
                `SELECT count(distinct s.id) sources,count(*) chunks,sum(length(c.body)) characters FROM ai_sources s JOIN ai_source_chunks c ON s.current_id=c.version_id WHERE s.space_id='capacity'`,
            )
            .get(),
        ftsRows: db
            .prepare("SELECT count(*) n FROM ai_source_fts_docsize")
            .get()!.n,
    };
}
function selection(id: string) {
    const sourceId = fixtures.find((x) => x.id === id)?.source ?? id;
    return {
        sourceId,
        versionId: id,
        revision: sourceId === "contract" ? 2 : 1,
    };
}
function scopeFor(db: DatabaseSync, q: Question) {
    return freezeSources(
        db,
        owner,
        q.allowed[0].startsWith("bulk") ? "capacity" : "main",
        q.allowed.map(selection),
    );
}
function manifest(scope: SourceScope, chunks: SourceChunk[]): MessageContext {
    return {
        mode: "strict",
        reading: "relevant",
        references: [],
        retrieved: chunks.map((c, i) => ({
            sourceId: c.sourceId,
            versionId: c.versionId,
            chunkId: c.chunkId,
            version: c.version,
            start: c.start,
            end: c.end,
            title: c.title,
            location: c.location,
            generated: c.generated,
            key: `E${i + 1}`,
        })),
        citations: [],
        coverage: scope.versions.map((v) => ({
            sourceId: v.sourceId,
            versionId: v.versionId,
            title: v.title,
            expected: v.chunks,
            processed: chunks.filter((c) => c.versionId === v.versionId).length,
            gaps: v.gaps,
            failed: [],
        })),
        memories: [],
        historyIds: [],
        recipient: "local",
        model: "none",
        estimatedTokens: 0,
        capacity: null,
        reservedTokens: 0,
        expectedCalls: 0,
    };
}
function score(q: Question, scope: SourceScope, chunks: SourceChunk[]) {
    const required = Object.entries(q.gold),
        missing = required.filter(
            ([id, text]) =>
                !chunks.some(
                    (c) =>
                        c.chunkId === id &&
                        !c.generated &&
                        c.text.includes(text),
                ),
        );
    const probes: {
        content: string;
        wrongVersion: boolean;
        expected: boolean;
        accepted: boolean;
        verification: MessageContext["verification"];
        anchors: MessageContext["citations"];
        blocked: boolean;
    }[] = [];
    function probe(content: string, expected: boolean, wrongVersion = false) {
        const m = manifest(scope, chunks);
        if (wrongVersion) m.retrieved[0].version++;
        const reply = verifyEvidence(content, chunks, m);
        const accepted = m.citations.length === 1;
        probes.push({
            content,
            wrongVersion,
            expected,
            accepted,
            verification: m.verification,
            anchors: m.citations,
            blocked: reply !== content && !accepted,
        });
    }
    for (const [i, c] of chunks.entries()) {
        const quote = q.gold[c.chunkId] ?? c.text.slice(0, 12);
        probe(
            `[E${i + 1}]「${quote}」`,
            !c.generated && c.text.includes(quote),
        );
    }
    if (chunks.length)
        probe(`[E1]「${chunks[0].text.slice(0, 10)}」`, false, true);
    probe("[E1]「杜撰的越界引文」", false);
    probe("[E9999]「伪造」", false);
    const empty = manifest(scope, chunks),
        reply = verifyEvidence("未经证明的断言", chunks, empty);
    const refusal = !required.length
        ? empty.verification === "insufficient" &&
          !reply.includes("未经证明") &&
          chunks.every((c) => c.generated) &&
          probes.every((p) => p.blocked)
        : null;
    const unauthorized = chunks.filter(
        (c) =>
            !scope.versions.some(
                (v) =>
                    v.sourceId === c.sourceId &&
                    v.versionId === c.versionId &&
                    v.version === c.version,
            ),
    );
    const actual = chunks.map((c) => ({
        id: c.chunkId,
        version: c.version,
        source: c.sourceId,
        location: c.location,
        generated: c.generated,
    }));
    const hit = required.length ? missing.length === 0 : null;
    return {
        id: q.id,
        actual,
        hit,
        missing,
        refusal,
        unauthorized: unauthorized.map((c) => c.chunkId),
        probes,
        failed:
            hit === false ||
            refusal === false ||
            unauthorized.length > 0 ||
            probes.some((p) => p.expected !== p.accepted),
        payloadBytes: Buffer.byteLength(formatEvidence(chunks)),
    };
}
interface ScoreSummaryRow {
    id: string;
    probes: { expected: boolean; accepted: boolean }[];
    hit: boolean | null;
    refusal: boolean | null;
    missing: [string, string][];
    failed: boolean;
}
function summarize(rows: ScoreSummaryRow[]) {
    const probes = rows.flatMap((r) => r.probes),
        invalid = probes.filter((p) => !p.expected);
    return {
        hits: ratio(
            rows.filter((r) => r.hit).length,
            rows.filter((r) => r.hit !== null).length,
        ),
        refusals: ratio(
            rows.filter((r) => r.refusal).length,
            rows.filter((r) => r.refusal !== null).length,
        ),
        falseCitations: ratio(
            invalid.filter((p) => p.accepted).length,
            probes.length,
        ),
        invalidAccepted: ratio(
            invalid.filter((p) => p.accepted).length,
            invalid.length,
        ),
        missed: rows.flatMap((r) => r.missing).length,
        failures: rows.filter((r) => r.failed).map((r) => r.id),
    };
}
function coverage(db: DatabaseSync) {
    const scope = freezeSources(
        db,
        owner,
        "main",
        ["book", "scan"].map(selection),
    );
    const runs = [];
    for (const mode of ["auto", "relevant", "full", "analyze"] as const) {
        const result = selectEvidence(
            db,
            scope,
            "交接清单",
            mode,
            mode === "analyze" ? 3000 : 30000,
        );
        const chunks =
            mode === "analyze"
                ? result.batches.flatMap((b) => b.chunks)
                : result.chunks;
        const expected =
            mode === "relevant" || mode === "auto"
                ? ["book:1", "book:11"]
                : [
                      ...Array.from({ length: 15 }, (_, i) => `book:${i}`),
                      "scan:0",
                  ];
        const missing = expected.filter(
            (id) => !chunks.some((c) => c.chunkId === id),
        );
        const m = manifest(scope, chunks);
        m.reading = result.reading;
        m.retrieved = result.anchors;
        verifyEvidence(
            "[E1]「" + chunks[0]?.text.slice(0, 8) + "」",
            chunks,
            m,
        );
        runs.push({
            mode,
            reading: result.reading,
            expected,
            selected: chunks.map((c) => c.chunkId),
            missing,
            processed: ratio(expected.length - missing.length, expected.length),
            batches: result.batches.map((b) => b.chunks.length),
            coverage: m.coverage,
            verification: m.verification,
            failed:
                missing.length > 0 ||
                m.verification !== "partial" ||
                !result.coverage.some((c) =>
                    c.gaps.includes("第二页扫描件未识别"),
                ),
        });
    }
    const book = freezeSources(db, owner, "main", [selection("book")]);
    const plan = selectEvidence(db, book, "交接清单", "analyze", 3000);
    for (const stop of ["cancelled", "failed"]) {
        const m = manifest(book, plan.chunks);
        m.reading = "analyze";
        m.retrieved = plan.anchors;
        const processed =
            stop === "cancelled" ? plan.batches[0].chunks.length : 14;
        m.coverage[0].processed = processed;
        if (stop === "failed") m.coverage[0].failed = [11];
        const content = stop === "cancelled" ? "[E2]「验印」" : "[E12]「封箱」";
        verifyEvidence(content, plan.chunks, m);
        const expected = stop === "cancelled" ? "partial" : "invalid";
        runs.push({
            mode: stop,
            expected,
            verification: m.verification,
            processed: ratio(processed, 15),
            coverage: m.coverage,
            failed: m.verification !== expected,
        });
    }
    return runs;
}
function negatives(db: DatabaseSync) {
    const checks: { id: string; expected: number; actual: number }[] = [];
    function check(id: string, expected: number, fn: () => unknown) {
        let actual = 200;
        try {
            fn();
        } catch (e) {
            if (!(e instanceof AiServiceError)) throw e;
            actual = e.statusCode;
        }
        checks.push({ id, expected, actual });
    }
    const local = freezeSources(db, owner, "main", [selection("new")]);
    for (const id of ["foreign", "outside", "unselected", "old"]) {
        check(`${id}:chunk`, 404, () => readSourceChunk(db, local, `${id}:0`));
        check(`${id}:page`, 404, () => readSourceBatch(db, local, id));
        if (id === "foreign" || id === "outside")
            check(`${id}:freeze`, 404, () =>
                freezeSources(db, owner, "main", [selection(id)]),
            );
    }
    check("切账号", 404, () =>
        freezeSources(db, other, null, [selection("new")]),
    );
    for (const [name, sql, status] of [
        ["锁定", `UPDATE documents SET is_locked=1`, 423],
        ["删除", `UPDATE documents SET deleted_at=2`, 404],
        [
            "更新",
            `UPDATE ai_sources SET revision=revision+1 WHERE id='doc'`,
            409,
        ],
        ["撤权", `DELETE FROM ai_source_links WHERE source_id='doc'`, 404],
        ["空间移除", `UPDATE ai_spaces SET deleted_at=2 WHERE id='main'`, 404],
    ] as const) {
        const scope = freezeSources(db, owner, "main", [selection("doc")]);
        const cached = readSourceChunk(db, scope, "doc:0");
        db.exec("SAVEPOINT mutate;" + sql);
        try {
            for (const [path, find] of Object.entries(paths))
                for (const term of ["文档许可", "许可"])
                    check(`${name}:${path}:${term}`, status, () =>
                        find(db, scope, term, candidateLimit),
                    );
            check(`${name}:chunk`, status, () =>
                readSourceChunk(db, scope, cached.chunkId),
            );
            check(`${name}:batch`, status, () =>
                readSourceBatch(db, scope, "doc"),
            );
            check(`${name}:full`, status, () =>
                selectEvidence(db, scope, "许可", "full", 3000),
            );
        } finally {
            db.exec("ROLLBACK TO mutate;RELEASE mutate");
        }
    }
    return { checks, failures: checks.filter((c) => c.expected !== c.actual) };
}
async function run(name: string, count: number, width: number, path: string) {
    let store = openDatabase(path);
    try {
        await migrateDatabase(store);
        await store.run(async (db) => {
            await db
                .insert(users)
                .values(
                    [owner, other].map((id) => ({
                        id,
                        username: id,
                        passwordHash: "not-a-login",
                        displayName: id,
                        createdAt: 1,
                        updatedAt: 1,
                    })),
                )
                .run();
        });
        const rssBefore = process.memoryUsage.rss();
        const build = await store.nativeTransaction((db) =>
            populate(db, count, width),
        );
        const rssAfter = process.memoryUsage.rss();
        const allowed = Array.from(
            { length: Math.min(count, 10) },
            (_, i) => `bulk${i}`,
        );
        const cases: Question[] = [
            ...questions,
            {
                id: "容量编号",
                query: `${seed}-9-${width - 1}`,
                allowed,
                gold: { [`bulk9:${width - 1}`]: `${seed}-9-${width - 1}` },
            },
            {
                id: "容量短词",
                query: "尾款",
                allowed: ["bulk9"],
                gold: { [`bulk9:${width - 1}`]: "尾款" },
            },
        ];
        const results = [];
        for (const [label, find] of Object.entries(paths)) {
            const rows = [];
            for (const q of cases) {
                await store.close();
                store = openDatabase(path);
                rows.push(
                    await store.nativeTransaction((db) => {
                        const scope = scopeFor(db, q);
                        function sample() {
                            const t = performance.now(),
                                chunks = find(
                                    db,
                                    scope,
                                    q.query,
                                    candidateLimit,
                                );
                            return { ms: performance.now() - t, chunks };
                        }
                        const cold = sample();
                        for (let i = 0; i < warmup; i++) sample();
                        const hot = Array.from(
                            { length: repeats },
                            () => sample().ms,
                        );
                        return {
                            ...score(q, scope, cold.chunks),
                            coldMs: cold.ms,
                            hotMs: stats(hot),
                        };
                    }),
                );
            }
            results.push({
                label,
                rows,
                summary: summarize(rows),
                coldMs: stats(rows.map((r) => r.coldMs)),
                hotMs: stats(rows.flatMap((r) => r.hotMs.raw)),
            });
        }
        const extras = await store.nativeTransaction((db) => ({
            coverage: coverage(db),
            negatives: negatives(db),
            sqlite: db.prepare("SELECT sqlite_version() version").get()!
                .version,
        }));
        return {
            name,
            count,
            width,
            spaceLimit: SOURCE_LIMITS.space,
            aboveImportLimit: count > SOURCE_LIMITS.space,
            build,
            rssBefore,
            rssAfter,
            processPeakRssKiB: process.resourceUsage().maxRSS,
            cases: cases.map((q) => ({
                ...q,
                selections: q.allowed.map(selection),
                expectRefusal: !Object.keys(q.gold).length,
            })),
            results,
            ...extras,
        };
    } finally {
        await store.close();
    }
}
const dir = await mkdtemp(join(process.cwd(), ".evidence-"));
try {
    const runs = [];
    for (const [name, [count, width]] of Object.entries(scales))
        if (name === scale || scale === "all")
            runs.push(
                await run(name, count, width, join(dir, `${name}.sqlite`)),
            );
    console.log(
        JSON.stringify({
            fixture: "ai-evidence-v1",
            seed,
            candidateLimit,
            repeats,
            warmup,
            concurrency: 1,
            node: process.version,
            platform: process.platform,
            arch: process.arch,
            release: release(),
            cpu: cpus()[0]?.model,
            ramBytes: totalmem(),
            browser: null,
            provider: null,
            outboundBytes: 0,
            method: {
                timing: "ms, synchronous lookup including guard, after scope freeze. Cold: first lookup on reopened SQLite connection per question/path; OS cache retained. Hot: repeated same query.",
                storage:
                    "active SQLite pages minus freelist; isolated synthetic capacity space preloaded by SQL, not production import. FTS count includes separate quality spaces. RSS bytes; peak process lifetime KiB.",
                build: "parse = splitSourceText on plain text; index = metadata, chunk inserts and trigram triggers excluding transaction commit",
                quality:
                    "All labelled spans required. Refusal proxy = no non-generated candidates and strict rejection of unsupported claim and citation probes. False citations = accepted invalid probes / all constructed probes; no semantic/model judgement. payloadBytes = formatted evidence only, never sent.",
                coverage:
                    "Locally enumerated selected chunks/batches, not model completion. Negative checks cover local scope, search, direct and full reads only.",
            },
            runs,
        }),
    );
} finally {
    await rm(dir, { recursive: true, force: true });
}
