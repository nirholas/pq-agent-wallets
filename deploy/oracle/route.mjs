// Points a public hostname at the pq-agents container through an existing, remotely
// managed Cloudflare tunnel: adds (or updates) one ingress rule before the catch-all and
// upserts a proxied CNAME to <tunnel id>.cfargotunnel.com. Every other ingress rule and
// tunnel setting is kept as is. Dry run unless --yes.
//
//   CF_API_TOKEN=... CF_ACCOUNT_ID=... node deploy/oracle/route.mjs \
//     --tunnel three-ws-origin --hostname pq.three.ws [--service http://pq-agents:8787] [--yes]
//
// The token needs Account > Cloudflare Tunnel: Edit and Zone > DNS: Edit for the zone.
// Uses only fetch; no dependencies.
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    tunnel: { type: "string" },
    hostname: { type: "string" },
    service: { type: "string", default: "http://pq-agents:8787" },
    yes: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});
if (args.help || !args.tunnel || !args.hostname) {
  console.log("Usage: CF_API_TOKEN=... CF_ACCOUNT_ID=... node deploy/oracle/route.mjs --tunnel <name|id> --hostname <host> [--service http://pq-agents:8787] [--yes]");
  process.exit(args.help ? 0 : 2);
}
const token = process.env.CF_API_TOKEN;
const account = process.env.CF_ACCOUNT_ID;
if (!token || !account) {
  console.error("Set CF_API_TOKEN and CF_ACCOUNT_ID.");
  process.exit(2);
}
const hostname = args.hostname.toLowerCase();
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(hostname)) throw new Error(`Not a hostname: ${args.hostname}`);
if (!/^https?:\/\/[^\s]+$/.test(args.service)) throw new Error(`Service must be an http(s) URL: ${args.service}`);

async function cf(method, path, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    const why = (json.errors ?? []).map((e) => `${e.code} ${e.message}`).join("; ") || `HTTP ${res.status}`;
    throw new Error(`${method} ${path}: ${why}`);
  }
  return json.result;
}

// Tunnel by id or by name.
const isId = /^[0-9a-f-]{36}$/.test(args.tunnel);
const tunnels = await cf("GET", `/accounts/${account}/cfd_tunnel?is_deleted=false${isId ? "" : `&name=${encodeURIComponent(args.tunnel)}`}`);
const tunnel = tunnels.find((t) => (isId ? t.id === args.tunnel : t.name === args.tunnel));
if (!tunnel) throw new Error(`No tunnel ${args.tunnel} in account ${account}.`);
if (tunnel.remote_config === false) throw new Error(`Tunnel ${tunnel.name} is locally managed (config.yml); add the rule there instead.`);

const current = await cf("GET", `/accounts/${account}/cfd_tunnel/${tunnel.id}/configurations`);
const config = current?.config ?? {};
const ingress = Array.isArray(config.ingress) ? [...config.ingress] : [];
const catchAll = ingress.findIndex((r) => !r.hostname);
const existing = ingress.findIndex((r) => r.hostname?.toLowerCase() === hostname);
const rule = { hostname, service: args.service };
let action;
if (existing >= 0) {
  action = ingress[existing].service === args.service ? "unchanged" : `update ${ingress[existing].service} -> ${args.service}`;
  ingress[existing] = { ...ingress[existing], ...rule };
} else {
  action = "add";
  ingress.splice(catchAll >= 0 ? catchAll : ingress.length, 0, rule);
}
if (!ingress.some((r) => !r.hostname)) ingress.push({ service: "http_status:404" });

// DNS: the zone is the longest zone name that is a suffix of the hostname.
const zones = await cf("GET", `/zones?per_page=50&account.id=${account}`);
const zone = zones.filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0];
if (!zone) throw new Error(`No zone in account ${account} covers ${hostname}.`);
const target = `${tunnel.id}.cfargotunnel.com`;
const records = await cf("GET", `/zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}`);
const record = records[0];
if (record && record.type !== "CNAME") throw new Error(`${hostname} already has a ${record.type} record; remove it first.`);
const dnsAction = !record ? "create" : record.content === target && record.proxied ? "unchanged" : `update ${record.content} -> ${target}`;

console.log(`tunnel   ${tunnel.name} (${tunnel.id})`);
console.log(`ingress  ${action}: ${hostname} -> ${args.service}  (${ingress.length} rules, catch-all last)`);
console.log(`dns      ${dnsAction}: ${hostname} CNAME ${target} (proxied) in zone ${zone.name}`);
if (!args.yes) {
  console.log("Dry run. Re-run with --yes to apply.");
  process.exit(0);
}
if (action !== "unchanged") {
  await cf("PUT", `/accounts/${account}/cfd_tunnel/${tunnel.id}/configurations`, { config: { ...config, ingress } });
}
if (dnsAction !== "unchanged") {
  const body = { type: "CNAME", name: hostname, content: target, proxied: true, ttl: 1, comment: "pq-agent-wallets via tunnel" };
  if (record) await cf("PUT", `/zones/${zone.id}/dns_records/${record.id}`, body);
  else await cf("POST", `/zones/${zone.id}/dns_records`, body);
}
console.log(`done: https://${hostname} -> ${args.service}`);
