import { test } from "vitest";
import { assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import { CryptoVault, vault } from "./vault.ts";

const TEST_MASTER_KEY = "test-master-secret-key-123456";

async function withEnv(
    overrides: Record<string, string | undefined>,
    fn: () => Promise<void>,
) {
    const saved = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(overrides)) {
        saved.set(key, process.env[key]);
        if (value === undefined) (delete process.env[key]);
        else (process.env[key] = value);
    }
    try {
        await fn();
    } finally {
        for (const [key, orig] of saved) {
            if (orig === undefined) (delete process.env[key]);
            else (process.env[key] = orig);
        }
    }
}

test("CryptoVault: passwords.hash 与 passwords.verify 正确验证与防碰撞", async () => {
    const customVault = new CryptoVault({ masterKey: TEST_MASTER_KEY });
    const plain = "mySecretPassword#2026";
    const hash1 = await customVault.passwords.hash(plain);
    const hash2 = await customVault.passwords.hash(plain);

    assertNotEquals(hash1, hash2);
    assertEquals(await customVault.passwords.verify(plain, hash1), true);
    assertEquals(await customVault.passwords.verify(plain, hash2), true);
    assertEquals(
        await customVault.passwords.verify("wrongPassword", hash1),
        false,
    );

    // 非法格式哈希安全拒绝（包括奇数长度 hex、非 hex 字符与截断字段）
    for (
        const invalidHash of [
            "invalid-hash-format",
            "pbkdf2:v1:1000:00112233445566778899aabbccddeeff:0",
            "pbkdf2:v1:1000:0:00112233445566778899aabbccddeeff",
            "pbkdf2:v1:1000:not-hex-chars:00112233445566778899aabbccddeeff",
        ]
    ) {
        assertEquals(
            await customVault.passwords.verify(plain, invalidHash),
            false,
        );
    }
});

test("CryptoVault: fields.encrypt 与 fields.decrypt 保证加解密正确性与 UTF-8 支持", async () => {
    const customVault = new CryptoVault({ masterKey: TEST_MASTER_KEY });
    const secretText =
        "用户敏感信息：身份证 110101199003072345 📱+86-13800138000 🚀";
    const { cipher: cipher1 } = await customVault.fields.encrypt(secretText);
    const { cipher: cipher2 } = await customVault.fields.encrypt(secretText);

    assertNotEquals(cipher1, cipher2);
    assertEquals(await customVault.fields.decrypt(cipher1), secretText);
    assertEquals(await customVault.fields.decrypt(cipher2), secretText);
});

test("CryptoVault: fields.decrypt 拒绝篡改密文与非法格式", async () => {
    const customVault = new CryptoVault({ masterKey: TEST_MASTER_KEY });
    const { cipher } = await customVault.fields.encrypt("confidential-data");
    const parts = cipher.split(":");
    const changedByte = (Number.parseInt(parts[2].slice(-2), 16) ^ 1)
        .toString(16).padStart(2, "0");
    const tampered = `${parts[0]}:${parts[1]}:${
        parts[2].slice(0, -2)
    }${changedByte}`;

    await assertRejects(
        () => customVault.fields.decrypt(tampered),
        Error,
        "Decryption failed",
    );
    await assertRejects(
        () => customVault.fields.decrypt("invalid:cipher"),
        Error,
        "Invalid cipher envelope",
    );
});

test("CryptoVault: fields.blindIndex 提供确定性索引供可搜索加密查询与独立密钥缓存隔离", async () => {
    const customVault = new CryptoVault({ masterKey: TEST_MASTER_KEY });
    const email = "alice@example.com";

    const index1 = await customVault.fields.blindIndex(email);
    const index2 = await customVault.fields.blindIndex(email);
    const indexOther = await customVault.fields.blindIndex("bob@example.com");

    assertEquals(index1, index2);
    assertNotEquals(index1, indexOther);

    const result = await customVault.fields.encrypt(email, { withIndex: true });
    assertEquals(result.index, index1);
    assertEquals(await customVault.fields.decrypt(result.cipher), email);
});

test("CryptoVault: HMAC 盲索引密钥与 AES 密钥在环境变量动态切换时互不污染", async () => {
    await withEnv({ APP_KEY: "key-A" }, async () => {
        await vault.fields.encrypt("test-data");
        (process.env["APP_KEY"] = "key-B");
        const indexB = await vault.fields.blindIndex("alice@example.com");
        (process.env["APP_KEY"] = "key-A");
        const indexA = await vault.fields.blindIndex("alice@example.com");

        assertNotEquals(indexA, indexB);
        const freshVaultA = new CryptoVault({ masterKey: "key-A" });
        assertEquals(
            indexA,
            await freshVaultA.fields.blindIndex("alice@example.com"),
        );
    });
});

test("CryptoVault: 默认从 APP_KEY 环境变量解析 masterKey 并支持开箱即用单例", async () => {
    await withEnv({ APP_KEY: "env-provided-app-key-987654" }, async () => {
        const plain = "auto-env-secret";
        const { cipher } = await vault.fields.encrypt(plain);
        assertEquals(await vault.fields.decrypt(cipher), plain);
    });
});

test("CryptoVault: 缺少 APP_KEY/APP_SECRET 且未显式指定 masterKey 时抛错（拒绝回退到 JWT_SECRET）", async () => {
    await withEnv(
        {
            APP_KEY: undefined,
            APP_SECRET: undefined,
            JWT_SECRET: "should-not-be-used-as-master-key",
        },
        async () => {
            await assertRejects(
                () => new CryptoVault().fields.encrypt("data"),
                Error,
                "CryptoVault: masterKey is required. Provide it in constructor options or set APP_KEY / APP_SECRET environment variable.",
            );
        },
    );
});

test("CryptoVault: 拒绝非规范迭代次数及超限密码记录", async () => {
    const customVault = new CryptoVault({ passwordIterations: 1000 });
    const hash = await customVault.passwords.hash("password");
    assertEquals(
        await customVault.passwords.verify(
            "password",
            hash.replace(":1000:", ":1000junk:"),
        ),
        false,
    );
    for (const iterations of [0, -1, 1.5, NaN, Infinity, 1_000_001]) {
        await assertRejects(
            () =>
                new CryptoVault({ passwordIterations: iterations }).passwords
                    .hash("password"),
            RangeError,
        );
    }
    const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode("password"),
        "PBKDF2",
        false,
        ["deriveBits"],
    );
    // 使用数学上有效的哈希，确保拒绝来自策略限制，而非密码不匹配。
    for (
        const [iterations, saltLength, bits] of [
            [1_000_001, 16, 256],
            [1000, 17, 256],
            [1000, 16, 512],
        ]
    ) {
        const derived = await crypto.subtle.deriveBits(
            {
                name: "PBKDF2",
                hash: "SHA-256",
                salt: new Uint8Array(saltLength),
                iterations,
            },
            key,
            bits,
        );
        const hex = Array.from(
            new Uint8Array(derived),
            (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
        assertEquals(
            await customVault.passwords.verify(
                "password",
                `pbkdf2:v1:${iterations}:${"00".repeat(saltLength)}:${hex}`,
            ),
            false,
        );
    }
});
