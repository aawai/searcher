import dns from "node:dns";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";

const globalIpv6 = ipaddr.IPv6.parseCIDR("2000::/3");

export function isPublicProviderIp(address: string): boolean {
    const ip = ipaddr.parse(address);
    return ip.range() === "unicast" &&
        (ip.kind() === "ipv4" || ip.match(globalIpv6));
}

// Resolve inside net.connect: the socket uses these exact answers, not a second lookup.
export const lookupProviderHost: LookupFunction = (hostname, options, callback) => {
    dns.lookup(hostname, { all: true }, (error, addresses) => {
        if (error) return callback(error, []);
        if (!addresses.length || addresses.some(({ address }) => !isPublicProviderIp(address))) {
            return callback(new Error("服务商域名必须解析到公网地址"), []);
        }
        if (options.all) return callback(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
    });
};

const httpAgent = new Agent({ connect: { lookup: lookupProviderHost } });

export function providerFetch(
    fetchFn: typeof fetch,
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
): Promise<Response> {
    const url = new URL(input instanceof Request ? input.url : input);
    // Literal IPs are checked by normalizeBaseUrl; localhost is an explicit exception.
    if (url.protocol !== "http:" || url.hostname === "localhost") return fetchFn(input, init);
    const options = { ...init, dispatcher: httpAgent };
    return fetchFn(input, options);
}
