import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { HomeNoteItem } from "../home-layouts/home-notes.ts";
import { homeViewport } from "../home-layouts/home-viewport.ts";
import { setTaskChecked } from "../home-layouts/note-tasks.ts";
import {
    buildMastheadStamp,
    formatRelativeNoteTime,
    MASTHEAD_COMPACT_MIN_WIDTH,
    MASTHEAD_DEFAULT_SEARCH_HEIGHT,
    MASTHEAD_EDGE_INSET_MAX,
    MASTHEAD_MAX_WIDTH,
    MASTHEAD_MIN_WIDTH,
    MASTHEAD_PEEK_FADE_MAX,
    MASTHEAD_PEEK_SEARCH_GAP,
    MASTHEAD_SHEET_SEARCH_GAP,
    MASTHEAD_STAMP_MAX_WIDTH,
    MASTHEAD_VW_RATIO,
    mastheadColumnWidth,
    mastheadDateParts,
    mastheadPeekMetrics,
    mastheadPlacement,
    mastheadSideAnchor,
    mastheadSideCollapsedKey,
    type MastheadStorage,
    readMastheadSideCollapsed,
    resolveMastheadSwipe,
    writeMastheadSideCollapsed,
} from "./masthead-layout.ts";
import {
    aggregateMastheadTasks,
    appendTaskToMarkdown,
    groupMastheadTasks,
    mastheadTaskKey,
    partitionMastheadTasks,
    summarizeMastheadEntry,
} from "./masthead-notes.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";

const noteFixture = (overrides: Partial<HomeNoteItem> = {}): HomeNoteItem =>
    makeDocumentDto({
        id: "note-1",
        title: "示例笔记",
        displayTitle: "示例笔记",
        snippet: "",
        body: "",
        isHomeFixed: true,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        ...overrides,
    });

type SearchBox = { x: number; y: number; width: number; height: number } | null;
const SEARCH_1440 = { x: 400, y: 314, width: 640, height: 56 };
const SEARCH_1920 = { x: 576, y: 360, width: 768, height: 56 };

function place(
    w: number,
    h: number,
    search: SearchBox,
    focalX = 0.5,
    pad = 32,
    dock?: { left?: number; right?: number },
) {
    const { availableRect } = homeViewport(w, h, 56, pad, dock);
    return mastheadPlacement({
        viewportWidth: w,
        availableRect,
        searchRect: search,
        focalX,
    });
}

test("editorial column fits beside centered search, respecting focal side and dock clearance", () => {
    const searchRect = { x: 350, y: 263, width: 580, height: 50 };
    const availableRect = homeViewport(1280, 800, 52, 32).availableRect;
    const input = { viewportWidth: 1280, searchRect, availableRect };
    assertEquals(mastheadPlacement(input).mode, "narrow");
    for (const focalX of [0.25, 0.75]) {
        const placement = mastheadPlacement({ ...input, editorial: true, focalX });
        assertEquals(placement.mode, "side");
        if (placement.mode !== "side") return;
        assertEquals(placement.column.width, 254);
        assertEquals(placement.column.x, focalX < 0.5 ? 970 : 56);
    }
    const docked = homeViewport(1280, 800, 52, 32, { left: 70 }).availableRect;
    const result = mastheadPlacement({ ...input, editorial: true, availableRect: docked });
    assertEquals(result.mode === "side" && result.side, "right");
    assertEquals(mastheadPlacement({
        ...input, editorial: true, availableRect: { ...docked, width: docked.width - 70 },
    }).mode, "narrow");
});

test("editorial inset never consumes more than the fractional space beside search", () => {
    const searchRect = { x: 392, y: 263, width: 580, height: 50 };
    for (const focalX of [0.25, 0.75]) {
        const placement = mastheadPlacement({
            viewportWidth: 1364,
            availableRect: { x: 100, y: 84, width: 1164, height: 680 },
            searchRect,
            editorial: true,
            focalX,
        });
        assertEquals(placement.mode, "side");
        if (placement.mode !== "side") return;
        const { column, side } = placement;
        const gap = side === "left"
            ? searchRect.x - (column.x + column.width)
            : column.x - (searchRect.x + searchRect.width);
        assertEquals(gap >= 32, true);
    }
});

test("mastheadPlacement: side insets, focal preference, dock fallback, and defaultSearchRect", () => {
    const expectSide = (
        w: number,
        h: number,
        search: SearchBox,
        focalX: number,
        expected: {
            side: "left" | "right";
            x: number;
            width?: number;
            edgeGap?: number;
            stamp?: ReturnType<typeof mastheadSideAnchor>;
            anchor?: ReturnType<typeof mastheadSideAnchor>;
            full?: ReturnType<typeof mastheadPlacement>;
        },
        dock?: { left?: number; right?: number },
    ) => {
        const res = place(w, h, search, focalX, 32, dock);
        if (expected.full) assertEquals(res, expected.full);
        assertEquals(res.mode, "side");
        if (res.mode !== "side") return;
        assertEquals([res.side, res.column.x], [expected.side, expected.x]);
        if (expected.width !== undefined) {
            assertEquals(res.column.width, expected.width);
        }
        if (expected.edgeGap !== undefined) {
            assertEquals(res.edgeGap, expected.edgeGap);
        }
        if (expected.stamp) assertEquals(res.stampAnchor, expected.stamp);
        if (expected.anchor) {
            assertEquals(
                mastheadSideAnchor(w, res.column, res.side),
                expected.anchor,
            );
        }
    };

    const rightX1440 = 1440 - 32 - 296 - 16;
    const maxInsetX = 32 + MASTHEAD_EDGE_INSET_MAX;

    expectSide(1440, 900, SEARCH_1440, 0.5, {
        side: "left",
        x: 48,
        anchor: { left: 48, top: 88 },
        full: {
            mode: "side",
            side: "left",
            column: { x: 48, y: 88, width: 296, height: 780 },
            edgeGap: 48,
            stampAnchor: { left: 32, top: 88 },
        },
    });
    expectSide(1440, 900, SEARCH_1440, 0.72, {
        side: "left",
        x: 48,
        edgeGap: 48,
        stamp: { left: 32, top: 88 },
    });
    expectSide(1440, 900, SEARCH_1440, 0.28, {
        side: "right",
        x: rightX1440,
        anchor: { right: 48, top: 88 },
        full: {
            mode: "side",
            side: "right",
            column: { x: rightX1440, y: 88, width: 296, height: 780 },
            edgeGap: 48,
            stampAnchor: { right: 32, top: 88 },
        },
    });
    expectSide(1920, 1080, SEARCH_1920, 0.5, {
        side: "left",
        x: maxInsetX,
        edgeGap: maxInsetX,
        stamp: { left: 32, top: 88 },
    });
    expectSide(
        1440,
        900,
        SEARCH_1440,
        0.5,
        {
            side: "right",
            x: rightX1440,
            edgeGap: 48,
            stamp: { right: 32, top: 88 },
            anchor: { right: 48, top: 88 },
        },
        { left: 68 },
    );
    expectSide(
        1440,
        900,
        SEARCH_1440,
        0.2,
        { side: "left", x: 48, stamp: { left: 32, top: 88 } },
        { right: 68 },
    );
    expectSide(
        1920,
        1080,
        SEARCH_1920,
        0.2,
        {
            side: "right",
            x: 1920 - 100 - 364.8 - 32,
            edgeGap: 132,
            stamp: { right: 100, top: 88 },
            anchor: { right: 132, top: 88 },
        },
        { right: 68 },
    );
    expectSide(1360, 900, { x: 360, y: 314, width: 640, height: 56 }, 0.5, {
        side: "left",
        x: 32,
        width: 296,
    });
    expectSide(1440, 900, null, 0.5, { side: "left", x: 60 });
    expectSide(1920, 1080, null, 0.5, { side: "left", x: maxInsetX });
});

test("mastheadPlacement: narrow fallback boundaries, mobile defaultSearchRect, and column width scaling", () => {
    assertEquals(place(1358, 900, { x: 359, y: 314, width: 640, height: 56 }), {
        mode: "narrow",
        peek: { x: 32, y: 88, width: 1358 - 64, height: 314 - 8 - 88 },
        sheet: { x: 32, y: 88, width: 1358 - 64, height: 780 - 56 - 24 },
        searchDock: { x: 32, y: 88 + 780 - 56, width: 1358 - 64, height: 56 },
    });
    assertEquals(
        place(390, 844, { x: 16, y: 200, width: 358, height: 56 }, 0.5, 16),
        {
            mode: "narrow",
            peek: { x: 16, y: 72, width: 358, height: 200 - 8 - 72 },
            sheet: { x: 16, y: 72, width: 358, height: 756 - 56 - 24 },
            searchDock: { x: 16, y: 72 + 756 - 56, width: 358, height: 56 },
        },
    );

    const cramped = place(
        390,
        844,
        { x: 16, y: 60, width: 358, height: 56 },
        0.5,
        16,
    );
    assertEquals(cramped.mode === "narrow" && cramped.peek.height, 0);

    const mobileDefault = place(390, 844, null, 0.5, 16);
    assertEquals(
        mobileDefault.mode === "narrow" && mobileDefault.searchDock.height,
        MASTHEAD_DEFAULT_SEARCH_HEIGHT,
    );

    assertEquals(mastheadColumnWidth(1440), 296);
    assertEquals(mastheadColumnWidth(2000), 372);
    assertEquals(
        place(1024, 768, { x: 192, y: 264, width: 640, height: 56 }, 0.5, 32, {
            right: 68,
        }).mode,
        "narrow",
    );
});

test("narrow peek fits at the first block boundary independently of the sheet dock", () => {
    const availableRect = { x: 16, y: 68, width: 358, height: 520 };
    const block = 84.3125;
    for (const delta of [-1, 0, 1, 0, -1]) {
        const placement = mastheadPlacement({
            viewportWidth: 390,
            availableRect,
            searchRect: {
                x: 16,
                y: availableRect.y + block + MASTHEAD_PEEK_SEARCH_GAP + delta,
                width: 358,
                height: 50,
            },
        });
        if (placement.mode !== "narrow") throw new Error("expected narrow sheet");
        assertEquals(mastheadPeekMetrics(placement.peek.height, block), {
            hidden: delta < 0,
            height: block + delta,
            fadeTail: 0,
        });
        assertEquals(
            placement.searchDock.y - placement.sheet.y - placement.sheet.height,
            MASTHEAD_SHEET_SEARCH_GAP,
        );
    }
});

test("mastheadPeekMetrics, date parts, and side collapse storage", () => {
    const expectPeek = (
        avail: number,
        block: number | null,
        height: number,
        fadeTail: number,
        hidden = false,
    ) => assertEquals(mastheadPeekMetrics(avail, block), {
        height,
        fadeTail,
        hidden,
    });
    expectPeek(200, null, 200, 16);
    expectPeek(200, 72, 96, 16);
    expectPeek(84, 72, 84, 10);
    expectPeek(74, 72, 74, 0);
    expectPeek(40, 72, 40, 0, true);

    assertEquals(mastheadDateParts(new Date(2026, 10, 3, 9, 5)), {
        day: "3",
        weekday: "星期二",
        month: "十一月",
        time: "09:05",
    });
    assertEquals(mastheadDateParts(new Date(2026, 0, 18, 21, 40)), {
        day: "18",
        weekday: "星期日",
        month: "一月",
        time: "21:40",
    });
    assertEquals(
        mastheadDateParts(new Date(2026, 11, 31, 0, 0)).month,
        "十二月",
    );

    const map = new Map<string, string>();
    const storage: MastheadStorage = {
        getItem: (k) => map.get(k) ?? null,
        setItem: (k, v) => void map.set(k, v),
    };
    assertEquals(
        mastheadSideCollapsedKey(null),
        "home:masthead:sideCollapsed:guest",
    );
    assertEquals(
        mastheadSideCollapsedKey(""),
        "home:masthead:sideCollapsed:guest",
    );
    assertEquals(
        mastheadSideCollapsedKey("user/1"),
        "home:masthead:sideCollapsed:user%2F1",
    );
    assertEquals(readMastheadSideCollapsed(storage, null), false);
    assertEquals(readMastheadSideCollapsed(storage, "u-1"), false);
    writeMastheadSideCollapsed(storage, null, true);
    assertEquals(readMastheadSideCollapsed(storage, null), true);
    assertEquals(readMastheadSideCollapsed(storage, "u-1"), false);
    writeMastheadSideCollapsed(storage, "u-1", true);
    writeMastheadSideCollapsed(storage, "u-2", false);
    assertEquals(readMastheadSideCollapsed(storage, "u-1"), true);
    assertEquals(readMastheadSideCollapsed(storage, "u-2"), false);
    map.set(mastheadSideCollapsedKey("u-2"), "1");
    assertEquals(readMastheadSideCollapsed(storage, "u-2"), false);

    const broken: MastheadStorage = {
        getItem: () => {
            throw new Error("SecurityError");
        },
        setItem: () => {
            throw new Error("QuotaExceededError");
        },
    };
    assertEquals(readMastheadSideCollapsed(broken, "u-1"), false);
    assertEquals(readMastheadSideCollapsed(null, "u-1"), false);
    writeMastheadSideCollapsed(broken, "u-1", true);
});

test("buildMastheadStamp formats date/time/tasks combinations and never yields an empty stamp", () => {
    const dateParts = mastheadDateParts(new Date(2026, 10, 25, 11, 14));
    const expectStamp = (
        opts: Omit<Parameters<typeof buildMastheadStamp>[0], "dateParts">,
        expected: Partial<ReturnType<typeof buildMastheadStamp>> & {
            primary: string;
            primaryKind: "day" | "time" | "fallback";
            ariaLabel: string;
        },
    ) => assertEquals(buildMastheadStamp({ dateParts, ...opts }), {
        dateMeta: null,
        time: null,
        tasksLabel: null,
        notesLabel: null,
        ...expected,
    });

    expectStamp(
        {
            showDate: true,
            showTime: true,
            signedIn: true,
            openTaskCount: 2,
            notesCount: 3,
        },
        {
            primary: "25",
            primaryKind: "day",
            dateMeta: "十一月 星期三",
            time: "11:14",
            tasksLabel: "2 待办",
            ariaLabel: "展开今日概览，25 十一月 星期三，11:14，2 待办",
        },
    );
    expectStamp(
        {
            showDate: true,
            showTime: false,
            signedIn: false,
            openTaskCount: 4,
            notesCount: 2,
        },
        {
            primary: "25",
            primaryKind: "day",
            dateMeta: "十一月 星期三",
            ariaLabel: "展开今日概览，25 十一月 星期三",
        },
    );
    expectStamp(
        {
            showDate: false,
            showTime: true,
            signedIn: true,
            openTaskCount: 1,
            notesCount: 2,
        },
        {
            primary: "11:14",
            primaryKind: "time",
            tasksLabel: "1 待办",
            ariaLabel: "展开今日概览，11:14，1 待办",
        },
    );
    expectStamp(
        {
            showDate: false,
            showTime: false,
            signedIn: true,
            openTaskCount: 2,
            notesCount: 3,
        },
        {
            primary: "今日",
            primaryKind: "fallback",
            tasksLabel: "2 待办",
            notesLabel: "3 篇文档",
            ariaLabel: "展开今日概览，今日，2 待办，3 篇文档",
        },
    );
    expectStamp(
        {
            showDate: false,
            showTime: false,
            signedIn: true,
            openTaskCount: 0,
            notesCount: 0,
        },
        {
            primary: "今日",
            primaryKind: "fallback",
            ariaLabel: "展开今日概览，今日",
        },
    );
});

test("summarizeMastheadEntry handles code, tasks-only, prose, and untitled notes", () => {
    const check = (
        title: string | null,
        displayTitle: string,
        body: string,
        expected: ReturnType<typeof summarizeMastheadEntry>,
    ) => assertEquals(
        summarizeMastheadEntry({ title, displayTitle, body }),
        expected,
    );

    check(
        "omp auth",
        "omp auth",
        "```bash\nssh -L 51121:127.0.0.1:51121 aawei@192.168.31.5\necho connected\n```\n\n后续说明",
        {
            kind: "code",
            text: "ssh -L 51121:127.0.0.1:51121 aawei@192.168.31.5",
            code:
                "ssh -L 51121:127.0.0.1:51121 aawei@192.168.31.5\necho connected",
            lang: "bash",
        },
    );
    check("快速启动", "快速启动", "`deno task dev`", {
        kind: "code",
        text: "deno task dev",
        code: "deno task dev",
        lang: null,
    });
    check(
        "带说明的命令",
        "带说明的命令",
        "生产环境端口转发：\n\n```sh\n# 仅内网可用\nssh -N -L 8080:localhost:8080 prod\n```",
        {
            kind: "code",
            text: "ssh -N -L 8080:localhost:8080 prod",
            code: "# 仅内网可用\nssh -N -L 8080:localhost:8080 prod",
            lang: "sh",
        },
    );
    check(
        "部署",
        "部署",
        "`deno task build`  后以 **production** 启动，再看 `logs`",
        {
            kind: "text",
            segments: [
                { text: "deno task build", code: true },
                { text: " 后以 production 启动，再看 ", code: false },
                { text: "logs", code: true },
            ],
        },
    );
    check(
        "本周",
        "本周",
        "- [x] 笔记底栏对齐\n- [ ] 首页笔记效果图\n- [ ] 玻璃档位实页\n",
        {
            kind: "tasks-only",
            text: "待办 1 / 3",
            total: 3,
            done: 1,
        },
    );
    check(
        "UI Refactor",
        "UI Refactor",
        "**是否引入** [HeroUI v3](https://example.com) ![预览图](https://example.com/a.png) <span>与迁移风险</span>",
        {
            kind: "text",
            segments: [{ text: "是否引入 HeroUI v3 与迁移风险", code: false }],
        },
    );
    check(null, "少一点干扰，多一点专注。", "少一点干扰，多一点专注。", {
        kind: "text",
        segments: [],
    });
    check(null, "启动服务", "启动服务 用 `deno task dev`", {
        kind: "text",
        segments: [
            { text: "用 ", code: false },
            { text: "deno task dev", code: true },
        ],
    });
    check("   ", "周会纪要", "# 周会纪要\n\n讨论排期与迁移风险。", {
        kind: "text",
        segments: [{ text: "讨论排期与迁移风险。", code: false }],
    });
    check(
        null,
        "隧道命令",
        "隧道命令\n\n```sh\nssh -N -L 8080:localhost:8080 host\n```",
        {
            kind: "code",
            text: "ssh -N -L 8080:localhost:8080 host",
            code: "ssh -N -L 8080:localhost:8080 host",
            lang: "sh",
        },
    );
    assertEquals(
        summarizeMastheadEntry({
            title: "显式片段",
            displayTitle: "显式片段",
            body: "普通说明文字",
            kind: "snippet",
            primaryCommand: "# 注释\ndeno task check:ui",
            primaryCommandLang: "sh",
        }),
        {
            kind: "code",
            text: "deno task check:ui",
            code: "# 注释\ndeno task check:ui",
            lang: "sh",
        },
    );
});

test("masthead projections distinguish same-version edits and restored snapshots", () => {
    const note = noteFixture({ title: "计划", body: "- [ ] 原任务" });
    const edited = { ...note, body: "- [x] 临时任务" };
    const redacted = { ...note, body: "", isLocked: true, locked: true };
    for (const [source, text, done] of [
        [note, "原任务", 0],
        [edited, "临时任务", 1],
        [note, "原任务", 0],
    ] as const) {
        assertEquals(summarizeMastheadEntry(source), {
            kind: "tasks-only", text: `待办 ${done} / 1`, total: 1, done,
        });
        const model = aggregateMastheadTasks([source]);
        assertEquals(model.done, done);
        assertEquals(model.items.map((task) => task.text), [text]);
    }
    assertEquals(aggregateMastheadTasks([redacted]).items, []);
    assertEquals(summarizeMastheadEntry(redacted), { kind: "text", segments: [] });
});

test("aggregateMastheadTasks aligns ordinals with setTaskChecked", () => {
    const noteA = noteFixture({
        id: "n-a",
        displayTitle: "本周",
        body:
            "- [x] 已完成旧任务\n- [ ] 待办一\n\n```\n- [ ] 代码块内假任务\n```\n\n- [ ] 待办二\n",
    });
    const noteB = noteFixture({
        id: "n-b",
        displayTitle: "发布",
        body: "1. [ ] 检查构建\n2. [x] 更新迁移\n",
    });

    const initial = aggregateMastheadTasks([noteA, noteB]);
    assertEquals([initial.done, initial.total, initial.open], [2, 5, 3]);
    assertEquals(
        initial.items.map((
            i,
        ) => [i.key, i.noteId, i.noteTitle, i.index, i.text, i.checked]),
        [
            [mastheadTaskKey("n-a", 0), "n-a", "本周", 0, "已完成旧任务", true],
            [mastheadTaskKey("n-a", 1), "n-a", "本周", 1, "待办一", false],
            [mastheadTaskKey("n-a", 2), "n-a", "本周", 2, "待办二", false],
            [mastheadTaskKey("n-b", 0), "n-b", "发布", 0, "检查构建", false],
            [mastheadTaskKey("n-b", 1), "n-b", "发布", 1, "更新迁移", true],
        ],
    );

    const brief = (res: ReturnType<typeof aggregateMastheadTasks>) =>
        res.items.map((i) => [i.key, i.text, i.checked]);

    const checkedBodyA = setTaskChecked(noteA.body, 2, true)!;
    const afterCheck = aggregateMastheadTasks([
        { ...noteA, body: checkedBodyA },
        noteB,
    ]);
    assertEquals([afterCheck.done, afterCheck.total, afterCheck.open], [
        3,
        5,
        2,
    ]);
    assertEquals(brief(afterCheck), [
        ["n-a:0", "已完成旧任务", true],
        ["n-a:1", "待办一", false],
        ["n-a:2", "待办二", true],
        ["n-b:0", "检查构建", false],
        ["n-b:1", "更新迁移", true],
    ]);

    const uncheckedBodyA = setTaskChecked(checkedBodyA, 0, false)!;
    const afterUncheck = aggregateMastheadTasks([
        { ...noteA, body: uncheckedBodyA },
        noteB,
    ]);
    assertEquals([afterUncheck.done, afterUncheck.total, afterUncheck.open], [
        2,
        5,
        3,
    ]);
    assertEquals(brief(afterUncheck), [
        ["n-a:0", "已完成旧任务", false],
        ["n-a:1", "待办一", false],
        ["n-a:2", "待办二", true],
        ["n-b:0", "检查构建", false],
        ["n-b:1", "更新迁移", true],
    ]);
});

test("formatRelativeNoteTime, resolveMastheadSwipe, and appendTaskToMarkdown", () => {
    const now = new Date(2026, 10, 3, 14, 0, 0);
    assertEquals(formatRelativeNoteTime(now.getTime() - 20_000, now), "刚刚");
    assertEquals(
        formatRelativeNoteTime(now.getTime() - 15 * 60_000, now),
        "15 分钟前",
    );
    assertEquals(
        formatRelativeNoteTime(now.getTime() - 2 * 3_600_000, now),
        "2 小时前",
    );
    assertEquals(
        formatRelativeNoteTime(new Date(2026, 10, 2, 18, 0).getTime(), now),
        "昨天",
    );
    assertEquals(
        formatRelativeNoteTime(new Date(2026, 9, 30, 12, 0).getTime(), now),
        "10月30日",
    );

    assertEquals(
        resolveMastheadSwipe({ deltaX: 10, deltaY: 48, collapsed: true }),
        "expand",
    );
    assertEquals(
        resolveMastheadSwipe({ deltaX: 60, deltaY: 50, collapsed: true }),
        null,
    );
    assertEquals(
        resolveMastheadSwipe({
            deltaX: 8,
            deltaY: -52,
            collapsed: false,
            panelScrollTop: 0,
        }),
        "collapse",
    );
    assertEquals(
        resolveMastheadSwipe({
            deltaX: 8,
            deltaY: -52,
            collapsed: false,
            panelScrollTop: 24,
        }),
        null,
    );

    assertEquals(appendTaskToMarkdown("", "   \n\t "), null);
    assertEquals(appendTaskToMarkdown("", "买咖啡"), "- [ ] 买咖啡");
    assertEquals(
        appendTaskToMarkdown("已有内容", "整理周报"),
        "已有内容\n- [ ] 整理周报",
    );
    assertEquals(
        appendTaskToMarkdown("- [x] 旧任务\n", "多行\n待办  内容"),
        "- [x] 旧任务\n- [ ] 多行 待办 内容",
    );
});

test("masthead layout constants and frameless ambient cushion tokens mirror design tokens", async () => {
    const css = await readFile(
        new URL("../../design-system/tokens.css", import.meta.url), "utf8");
    const vw = Math.round(MASTHEAD_VW_RATIO * 100);
    assertEquals(MASTHEAD_DEFAULT_SEARCH_HEIGHT, 50);
    assertEquals(MASTHEAD_PEEK_FADE_MAX, 16);

    for (
        const removed of [
            "--layout-masthead-veil-fade",
            "--masthead-veil-light",
            "--masthead-veil-dark",
            "--masthead-veil-filter",
            "--masthead-peek-veil-opacity",
            "--masthead-folio-fill",
            "--masthead-folio-filter",
            "--font-masthead-folio-day-size",
            "--shape-masthead-radius",
            "--masthead-stamp-dark-fill",
            "--masthead-stamp-dark-bg",
        ]
    ) {
        assertEquals(css.includes(removed), false, `stale token: ${removed}`);
    }

    for (
        const expected of [
            `--layout-masthead-col: clamp(${MASTHEAD_MIN_WIDTH}px, ${vw}vw, ${MASTHEAD_MAX_WIDTH}px);`,
            `--layout-masthead-compact-min: ${MASTHEAD_COMPACT_MIN_WIDTH}px;`,
            `--layout-masthead-stamp-max: ${MASTHEAD_STAMP_MAX_WIDTH}px;`,
            `--search-height: ${MASTHEAD_DEFAULT_SEARCH_HEIGHT}px;`,
            "--layout-home-search-max: 580px;",
            "--layout-home-search-max: clamp(580px, 32vw, 620px);",
            "--font-masthead-day-size: 7.25rem;",
            "--font-masthead-day-line-height: 5.9rem;",
            "--font-masthead-day-size: 8rem;",
            "--font-masthead-day-line-height: 6.5rem;",
            "--font-masthead-entry-size: 1.25rem;",
            "--font-masthead-entry-line-height: 1.65rem;",
            "--masthead-display-ink: #18181B;",
            "--masthead-textured-muted: #4D4D54;",
            "--masthead-textured-muted: #BEBEC6;",
            "--masthead-muted: #2F2F34;",
            "--masthead-muted: #D4D4D8;",
            "--masthead-cushion-textured-light: 20%;",
            "--masthead-cushion-textured-dark: 14%;",
            "--masthead-cushion-contrast-light: 42%;",
            "--masthead-cushion-contrast-dark: 24%;",
            "--masthead-cushion-textured-compact-scale: 0.70;",
            "--masthead-cushion-textured-compact-scale: 0.56;",
            "--masthead-cushion-contrast-compact-scale: 0.84;",
            "--masthead-cushion-contrast-compact-scale: 0.60;",
            "--masthead-textured-text-shadow:",
            "--masthead-contrast-text-shadow:",
            "--masthead-icon-shadow:",
            "--masthead-entry-hover: rgb(255 255 255 / 0.30);",
            "--masthead-collapse-hover: rgb(255 255 255 / 0.38);",
            "--glass-obsidian-fill: 62%;",
            "--glass-pearl-fill: 58%;",
            '[data-ink-polarity="light"]',
            '[data-ink-polarity="dark"]',
        ]
    ) {
        assertEquals(
            css.includes(expected),
            true,
            `missing token: ${expected}`,
        );
    }
});

test("home masthead css: day numeral reserves bottom glyph room without negative block-end margin", async () => {
    const css = await readFile(
        new URL("./home-masthead.css", import.meta.url), "utf8");
    assertEquals(
        /\.home-masthead__day\s*\{[^}]*padding-block-end:\s*0\.14em;/.test(css),
        true,
    );
    assertEquals(css.includes("margin-block-end: -0.12em;"), false);
});

test("partitionMastheadTasks and groupMastheadTasks split historical completed tasks and group by source note", () => {
    const noteA = noteFixture({
        id: "n-a",
        displayTitle: "文档甲",
        body: "- [x] 历史完成\n- [ ] 未完成A\n- [x] 刚勾选",
    });
    const noteB = noteFixture({
        id: "n-b",
        displayTitle: "文档乙",
        body: "- [ ] 未完成B",
    });
    const model = aggregateMastheadTasks([noteA, noteB]);
    const justCompleted = new Set([mastheadTaskKey("n-a", 2)]);
    const { activeItems, completedItems } = partitionMastheadTasks(
        model.items,
        justCompleted,
    );
    assertEquals(
        activeItems.map((item) => item.text),
        ["未完成A", "刚勾选", "未完成B"],
    );
    assertEquals(completedItems.map((item) => item.text), ["历史完成"]);

    const groups = groupMastheadTasks(activeItems);
    assertEquals(
        groups.map((g) => [g.noteId, g.noteTitle, g.items.map((i) => i.text)]),
        [
            ["n-a", "文档甲", ["未完成A", "刚勾选"]],
            ["n-b", "文档乙", ["未完成B"]],
        ],
    );
});
