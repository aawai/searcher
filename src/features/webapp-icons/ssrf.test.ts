import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { isPrivateOrRestrictedIp, validateUrlForSafeFetch } from "./ssrf.ts";

test("isPrivateOrRestrictedIp identifies IPv4 private/loopback/link-local/special", () => {
    for (
        const ip of [
            "127.0.0.1",
            "127.255.255.255",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "255.255.255.255",
            "224.0.0.1",
        ]
    ) {
        assertEquals(isPrivateOrRestrictedIp(ip), true, ip);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "142.250.190.46"]) {
        assertEquals(isPrivateOrRestrictedIp(ip), false, ip);
    }
});

test("isPrivateOrRestrictedIp identifies IPv6 loopback/link-local/unique-local", () => {
    for (
        const ip of ["::1", "::", "fe80::1", "fc00::1", "fd12:3456:789a::1"]
    ) {
        assertEquals(isPrivateOrRestrictedIp(ip), true, ip);
    }
    assertEquals(isPrivateOrRestrictedIp("2606:4700:4700::1111"), false);
});

test("validateUrlForSafeFetch rejects non-http/https, localhost, credentials", async () => {
    for (
        const [url, expectedMessage] of [
            ["ftp://example.com", "仅支持 HTTP / HTTPS"],
            ["http://user:pass@example.com", "禁止携带用户名密码"],
            ["http://localhost/icon.png", "禁止访问本地或内部网络"],
            ["http://127.0.0.1:8080/icon.png", "禁止访问私有或保留 IP"],
            ["http://192.168.1.100/test", "禁止访问私有或保留 IP"],
        ] as const
    ) {
        await assertRejects(
            () => validateUrlForSafeFetch(url),
            Error,
            expectedMessage,
        );
    }
});
