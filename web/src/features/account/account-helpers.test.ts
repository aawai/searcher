import { assertEquals, assertStringIncludes } from "@std/assert";
import { AVATAR_UPLOAD_MAX_BYTES } from "@shared/avatar.ts";
import {
    buildProfilePatch,
    describeDevice,
    formatSessionTime,
    isProfileUnchanged,
    PASSWORD_RULE_TEXT,
    PASSWORD_RULES,
    validateAvatarFile,
    validatePasswordChange,
} from "./account-helpers.ts";

Deno.test("describeDevice identifies common OS and browser combinations", () => {
    assertEquals(describeDevice(null), "未知设备");
    assertEquals(
        describeDevice(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0",
        ),
        "Microsoft Edge (Windows 10/11)",
    );
    assertEquals(
        describeDevice(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
        ),
        "Safari (macOS)",
    );
    assertEquals(
        describeDevice(
            "Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0",
        ),
        "Firefox (Linux)",
    );
    assertEquals(
        describeDevice(
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36",
        ),
        "Chrome (Android)",
    );
    assertEquals(describeDevice("CustomClient/1.0"), "浏览器 (未知系统)");
});

Deno.test("formatSessionTime handles empty and valid timestamps", () => {
    assertEquals(formatSessionTime(null), "-");
    assertEquals(formatSessionTime(undefined), "-");
    assertEquals(formatSessionTime(0), "-");
    const formatted = formatSessionTime(Date.UTC(2026, 0, 15, 8, 30));
    assertStringIncludes(formatted, "2026");
});

Deno.test("validateAvatarFile checks mime type and size bounds", () => {
    assertEquals(
        validateAvatarFile({ type: "image/png", size: 1024 }),
        null,
    );
    assertEquals(
        validateAvatarFile({ type: "image/gif", size: 1024 }),
        "仅支持 PNG、JPEG、WebP 或 AVIF 格式图片",
    );
    assertEquals(
        validateAvatarFile({ type: "image/webp", size: 0 }) !== null,
        true,
    );
    assertEquals(
        validateAvatarFile({
            type: "image/jpeg",
            size: AVATAR_UPLOAD_MAX_BYTES + 1,
        }) !== null,
        true,
    );
});

Deno.test("validatePasswordChange validates length and confirmation match", () => {
    const tooShort = "a".repeat(Math.max(0, PASSWORD_RULES.minLength - 1));
    assertEquals(validatePasswordChange(tooShort, tooShort), {
        field: "new",
        message: PASSWORD_RULE_TEXT,
    });

    const valid = "a".repeat(PASSWORD_RULES.minLength);
    assertEquals(validatePasswordChange(valid, `${valid}x`), {
        field: "confirm",
        message: "两次输入的新密码不一致",
    });
    assertEquals(validatePasswordChange(valid, valid), null);
});

Deno.test("isProfileUnchanged & buildProfilePatch handle trimming and null email", () => {
    const user = { displayName: "Alice", email: null };
    assertEquals(isProfileUnchanged("Alice", "", user), true);
    assertEquals(isProfileUnchanged("Alice ", "", user), false);
    assertEquals(isProfileUnchanged("Alice", "a@b.com", user), false);

    assertEquals(buildProfilePatch("  Alice  ", "   "), {
        displayName: "Alice",
        email: null,
    });
    assertEquals(buildProfilePatch("  Alice  ", " alice@example.com "), {
        displayName: "Alice",
        email: "alice@example.com",
    });
});
