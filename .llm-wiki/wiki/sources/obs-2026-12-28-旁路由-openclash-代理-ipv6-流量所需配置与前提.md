---
type: source
title: "Observation: 旁路由 OpenClash 代理 IPv6 流量所需配置与前提"
status: observation
created: 2026-12-28
updated: 2026-12-28
slug: obs-2026-12-28-旁路由-openclash-代理-ipv6-流量所需配置与前提
relevance: high
observed_at: 2026-12-28T09:24:51.763Z
---

# ⭐ Observation: 旁路由 OpenClash 代理 IPv6 流量所需配置与前提

拓扑确认：主路由 192.168.31.1 / fe80::26cf:24ff:fec3:e3b5（24:cf:24:c3:e3:b5）通过 RA 下发 2409:8a55:30c1:de00::/64 与 IPv6 默认路由、RDNSS；旁路由 192.168.31.2 / fe80::8647:9ff:fe3f:10d2（84:47:09:3f:10:d2）仅承担 IPv4 网关与代理（出口 154.23.240.202），当前客户端 IPv6 默认路由指向主路由，完全绕过旁路由。Ubuntu 本机 resolvectl 显示 DNS Servers 为 192.168.31.2 和 fe80::26cf:...，Current DNS Server 为 fe80::26cf:...（主路由 v6 DNS），DNS 也绕过 OpenClash。OpenClash 官方指南（vernesong/OpenClash .github/skills/openclash-user-guide/09-settings-dns-ac-ipv6.md §9.5 与 06-firewall-options-dnsmasq.md）：插件设置→IPv6 设置：ipv6_enable=1、ipv6_mode（TProxy 默认/Redirect/TUN/Mix）、enable_v6_udp_proxy=1、ipv6_dns=1（允许 IPv6 DNS 解析）、fakeip_range6 如 fdfe:dcba:9876::1/64（默认禁用时外网域名无 AAAA 只走 IPv4）、china_ip6_route=1（绕过大陆 IPv6，需 chnr6_custom_url 更新）。旁路由还须：客户端 IPv6 网关指向旁路由（Linux: ip -6 route replace default via <旁路由 v6 地址> dev <iface>，或旁路由中继主路由 RA）；旁路由关闭自身 RA/DHCPv6 或设 relay 避免多 RA 源；回程不可靠时 nat66（bypass_gateway_compatible=1 或 masq6=1），客户端为主路由 GUA 时通常不需要；DNS 不让主路由下发 IPv6 DNS，强制用旁路由 IPv4 DNS，dnsmasq 取消过滤 AAAA；若 fakeip_range6 的 ULA 被 dnsmasq rebind_protection 丢弃，用 enable_redirect_dns=2 或关/白名单重绑定保护。

*Relevance: high*

---
*Observed: 2026-12-28T09:24:51.763Z*
