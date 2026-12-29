import type * as dnsModule from "node:dns";
import { isIP } from "node:net";
import { expect, test, vi } from "vitest";
import { lookupProviderHost, providerFetch } from "./provider-fetch.ts";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns", async (importOriginal) => {
    const dns = await importOriginal<typeof dnsModule>();
    return { ...dns, default: { ...dns.default, lookup } };
});

function resolveTo(...answers: string[]) {
    lookup.mockImplementationOnce((_host, _options, callback) => {
        callback(null, answers.map((address) => ({ address, family: isIP(address) })));
    });
}

function connectAddresses(all: boolean) {
    const { promise, resolve, reject } = Promise.withResolvers<string | dnsModule.LookupAddress[]>();
    lookupProviderHost("provider.example", { all }, (error, result) => {
        if (error) reject(error);
        else resolve(result);
    });
    return promise;
}

test("HTTP provider sockets receive only the original public DNS answers", async () => {
    const v4 = "1.1.1.1";
    const v6 = "2606:4700:4700::1111";
    resolveTo(v4, v6);
    expect(await connectAddresses(true)).toEqual([
        { address: v4, family: 4 }, { address: v6, family: 6 },
    ]);
    resolveTo(v4);
    expect(await connectAddresses(false)).toBe(v4);
    resolveTo();
    await expect(connectAddresses(true)).rejects.toThrow("公网地址");
});

test("HTTP requests reject mixed private and public DNS answers before connecting", async () => {
    for (const address of ["10.0.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:7f00:1"]) {
        resolveTo("1.1.1.1", address);
        await expect(providerFetch(fetch, "http://provider.example/v1/models"))
            .rejects.toMatchObject({ cause: { message: "服务商域名必须解析到公网地址" } });
    }
});
