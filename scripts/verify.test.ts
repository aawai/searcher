import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import { parseVerifyOptions } from "./verify.ts";

test("parseVerifyOptions: default runs Wave 1 only with bundle", () => {
    assertEquals(parseVerifyOptions([]), {
        e2eSuites: [],
        timeoutMs: null,
        noBundle: false,
    });
    assertEquals(parseVerifyOptions(["--no-bundle"]), {
        e2eSuites: [],
        timeoutMs: null,
        noBundle: true,
    });
});

test("parseVerifyOptions: parses --e2e, default timeout, --no-timeout, --base, and leading --", () => {
    assertEquals(parseVerifyOptions(["--e2e", "layout"]), {
        e2eSuites: ["layout"],
        timeoutMs: 5000,
        noBundle: false,
    });
    assertEquals(parseVerifyOptions(["--e2e=wallpaper,layout,wallpaper"]), {
        e2eSuites: ["wallpaper", "layout"],
        timeoutMs: 5000,
        noBundle: false,
    });
    assertEquals(
        parseVerifyOptions([
            "--",
            "--e2e",
            "affected",
            "--base",
            "HEAD~1",
            "--no-timeout",
        ]),
        {
            e2eSuites: ["affected"],
            timeoutMs: null,
            base: "HEAD~1",
            noBundle: false,
        },
    );
    assertEquals(
        parseVerifyOptions(["--e2e", "layout", "--timeout", "8000"]),
        {
            e2eSuites: ["layout"],
            timeoutMs: 8000,
            noBundle: false,
        },
    );
});

test("parseVerifyOptions: rejects invalid or conflicting options", () => {
    for (
        const args of [
            ["--unknown"],
            ["--e2e"],
            ["--e2e", ""],
            ["--e2e", "layout,"],
            ["--e2e", "ai-window"],
            ["--e2e", "check"],
            ["--e2e", "layout", "--no-bundle"],
            ["--e2e", "layout", "--timeout", "5000", "--no-timeout"],
            ["--e2e", "layout", "--timeout", "0"],
            ["--e2e", "layout", "--base", "HEAD~1"],
            ["--timeout", "5000"],
            ["--no-timeout"],
            ["--no-bundle=true"],
            ["--e2e", "layout", "--e2e", "wallpaper"],
        ]
    ) {
        assertThrows(
            () => parseVerifyOptions(args),
            Error,
            undefined,
            args.join(" "),
        );
    }
});
