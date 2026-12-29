---
type: source
title: "Observation: Ubuntu 26.04 IPv6 直连绕过代理导致 auth.openai.com 403"
status: observation
created: 2026-12-28
updated: 2026-12-28
slug: obs-2026-12-28-ubuntu-26-04-ipv6-直连绕过代理导致-auth-openai-com-403
relevance: high
observed_at: 2026-12-28T09:21:19.512Z
---

# ⭐ Observation: Ubuntu 26.04 IPv6 直连绕过代理导致 auth.openai.com 403

本机（Ubuntu 26.04，systemd-networkd，enp1s0）无 HTTP(S)_PROXY 环境变量、无本地代理/TUN；IPv4 默认走网关 192.168.31.2，出口 154.23.240.202（Los Angeles AS8796）；IPv6 经路由器 RA 直连，出口 2409:8a55:30c1:de00::8e2（中国移动）。curl 默认优先 AAAA 访问 auth.openai.com 返回 HTTP 403（连续 5 次），强制 -4 走代理返回 HTTP 200。chatgpt.com 的系统 DNS 返回异常地址（156.233.67.243 / 2a03:2880:f10d:83:face:b00c:0:25de），其 IPv6 连接失败后回退 IPv4 才 200。结论：禁用 IPv6（/etc/sysctl.d/99-disable-ipv6.conf 设 all/default/lo disable_ipv6=1）可让全部流量回落 IPv4 代理链路；但根因是网关代理只接管 IPv4，需路由器侧接管 IPv6 或关闭 RA 才治本。副作用：NetBird wt0 的 ULA fd65:ff67:e59f:ed23:56a1:7c20:8e96:c2e6 会消失，IPv4 100.78.0.2 不受影响。

*Relevance: high*

---
*Observed: 2026-12-28T09:21:19.512Z*
