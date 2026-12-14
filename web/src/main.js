import {
  createPublicClient, createWalletClient, custom, defineChain, formatEther, getAddress, http, isAddress,
  keccak256, parseEther, toBytes,
} from "viem";
import { entryPoint08Abi } from "viem/account-abstraction";
import { newAgentSeed } from "../../shared/pq-signer.js";
import { agentKey } from "./pq-client.js";
import { jsonRpc, openAgentWallet, planWithdrawAll, saltFor } from "../../shared/agent-wallet.js";
import { accountAbi } from "../../shared/abi.js";
import { colorsFor } from "./colors.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
};
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const bnb = (wei, digits = 6) => {
  const v = BigInt(wei);
  if (v > 0n && v < 10n ** BigInt(18 - digits)) return `<0.${"0".repeat(digits - 1)}1`;
  const s = formatEther(v);
  const [i, f = ""] = s.split(".");
  const trimmed = f.slice(0, digits).replace(/0+$/, "");
  return trimmed ? `${i}.${trimmed}` : i;
};

function toast(message, kind = "") {
  const t = el("div", { class: `toast ${kind}` }, message);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), kind === "err" ? 9000 : 5000);
}

function friendlyError(e) {
  const msg = e?.shortMessage ?? e?.details ?? e?.message ?? String(e);
  if (/user rejected|denied/i.test(msg)) return "You rejected the request in your wallet.";
  if (/AA21|AA23.*PrefundFailed/.test(msg)) return "The agent wallet doesn't hold enough BNB for its gas prefund. Fund it and try again.";
  if (/AA24/.test(msg)) return "The ML-DSA-44 signature was rejected on-chain.";
  if (/AA25/.test(msg)) return "Nonce conflict: another UserOperation from this agent landed first. Try again.";
  if (/Rate limit/i.test(msg)) return "Rate limit reached. Wait a minute and try again.";
  if (/does not match the target chain|ChainMismatch|chain mismatch/i.test(msg)) return `Your wallet is on another network. Switch it to ${config.chainName} and try again.`;
  return msg;
}

// ------------------------------------------------------------------ setup

const config = await (await fetch("/api/config")).json().catch(() => null);
if (!config?.factory) {
  document.body.append(el("div", { class: "panel", style: "top:40%;left:50%;transform:translate(-50%,-50%);padding:24px;max-width:420px" },
    el("h3", {}, "Can't reach the agent server"),
    el("p", { class: "muted" }, "The page loaded but /api/config did not answer. Reload in a moment; if it persists, the server is down."),
    el("button", { class: "btn primary", onclick: () => location.reload() }, "Reload")));
  throw new Error("No config");
}

const chainDef = defineChain({
  id: config.chainId,
  name: config.chainName,
  nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
  rpcUrls: { default: { http: [new URL("/rpc", location.href).href] } },
  blockExplorers: { default: { name: "Explorer", url: config.explorer } },
});
const client = createPublicClient({ chain: chainDef, transport: http(new URL("/rpc", location.href).href, { batch: true }), pollingInterval: 1000 });
const bundler = jsonRpc(new URL("/bundler", location.href).href);
const deployment = { entryPoint: config.entryPoint, factory: config.factory };
const explorer = {
  tx: (h) => `${config.explorer}/tx/${h}`,
  addr: (a) => `${config.explorer}/address/${a}`,
};
$("#net-name").textContent = config.chainId === 56 ? "BNB Smart Chain mainnet" : `${config.chainName} (chain ${config.chainId})`;

const STORAGE_KEY = `pq-agents:v1:${config.chainId}:${config.factory.toLowerCase()}`;
const loadMine = () => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
  } catch {
    return [];
  }
};
const saveMine = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(state.mine.map(({ name, seed, salt, address, createdAt }) => ({ name, seed, salt, address, createdAt }))));

const state = {
  mine: loadMine(),
  info: new Map(), // address(lower) -> { balance, deployed }
  world: [], // from /api/agents
  activity: [],
  seenOps: new Set(),
  selected: null,
  wallet: null, // { address, client }
  busy: new Set(),
  gasPrice: null,
  precompileLive: null,
};
const wallets = new Map(); // address(lower) -> opened agent wallet
const isMine = (a) => state.mine.some((m) => m.address.toLowerCase() === a.toLowerCase());
const mineEntry = (a) => state.mine.find((m) => m.address.toLowerCase() === a.toLowerCase());
const nameOf = (a) => mineEntry(a)?.name ?? state.world.find((w) => w.account.toLowerCase() === a.toLowerCase())?.name ?? null;

// Without WebGL the panels still work; the plaza is replaced by a notice.
function createFlatWorld() {
  $("#world").replaceWith(el("div", { id: "world", class: "no-webgl" },
    el("p", {}, "3D view unavailable: this browser has WebGL turned off. Agents, payments and signatures below work as normal.")));
  const noop = () => {};
  return { upsert: noop, remove: noop, select: noop, payment: noop, beam: noop };
}
let world;
try {
  // three.js loads as its own chunk, after the panels can already render.
  const { createWorld } = await import("./scene.js");
  world = createWorld({ canvas: $("#world"), labelRoot: $("#labels"), onSelect: (address) => select(address) });
} catch (e) {
  console.info(`3D view disabled: ${e.message}`);
  world = createFlatWorld();
}

async function walletFor(entry) {
  const key = entry.address.toLowerCase();
  if (!wallets.has(key)) {
    const pq = await agentKey(entry.seed);
    const w = await openAgentWallet({ client, bundler, deployment, key: pq, salt: entry.salt, name: entry.name });
    if (w.address.toLowerCase() !== key) throw new Error("Stored agent address does not match its key. The local record is corrupt.");
    wallets.set(key, { ...w, pq });
  }
  return wallets.get(key);
}

// ------------------------------------------------------------ chain state

async function refreshMine() {
  if (!state.mine.length) return;
  const results = await Promise.all(state.mine.map(async (m) => {
    const [balance, code] = await Promise.all([client.getBalance({ address: m.address }), client.getCode({ address: m.address })]);
    return [m.address.toLowerCase(), { balance, deployed: Boolean(code && code !== "0x") }];
  }));
  for (const [k, v] of results) state.info.set(k, v);
}

async function refreshWorld() {
  const res = await fetch("/api/agents");
  if (res.ok) state.world = (await res.json()).agents;
}

async function refreshActivity() {
  const res = await fetch("/api/activity");
  if (!res.ok) return;
  const { userOps } = await res.json();
  const fresh = userOps.filter((o) => !state.seenOps.has(o.userOpHash));
  const firstLoad = state.seenOps.size === 0;
  for (const o of userOps) state.seenOps.add(o.userOpHash);
  state.activity = userOps;
  if (!firstLoad) {
    for (const o of fresh.reverse()) {
      if (o.local) continue;
      for (const c of o.calls ?? []) if (BigInt(c.value) > 0n && c.to.toLowerCase() !== o.sender.toLowerCase()) world.payment(o.sender, c.to);
    }
  }
}

async function refreshChainFacts() {
  const [gasPrice, probe] = await Promise.all([
    client.getGasPrice(),
    client.call({ to: "0x0000000000000000000000000000000000000071", data: "0x" }).catch(() => ({ data: undefined })),
  ]);
  state.gasPrice = gasPrice;
  state.precompileLive = Boolean(probe.data && probe.data.length === 66);
  const pill = $("#verifier-path");
  pill.className = `pill ${state.precompileLive ? "live" : "fallback"}`;
  pill.textContent = state.precompileLive
    ? "Verifier: BSC precompile 0x71 (PtolemyPQ live)"
    : "Verifier: Solidity ML-DSA-44 · precompile 0x71 not live yet";
}

async function refreshAll() {
  const results = await Promise.allSettled([refreshMine(), refreshWorld(), refreshActivity(), refreshChainFacts()]);
  const failed = results.filter((r) => r.status === "rejected");
  state.failures = failed.length ? (state.failures ?? 0) + 1 : 0;
  if (state.failures === 2) toast("Can't reach the agent server or BNB Smart Chain right now. Balances may be stale; retrying every few seconds.", "err");
  if (!failed.length && state.offline) toast("Back online.", "ok");
  state.offline = state.failures >= 2;
  render();
}

// ---------------------------------------------------------------- render

function syncWorld() {
  const keep = new Set();
  for (const m of state.mine) {
    const info = state.info.get(m.address.toLowerCase());
    world.upsert({ address: m.address, name: m.name, mine: true, deployed: info?.deployed ?? false });
    keep.add(m.address.toLowerCase());
  }
  for (const w of state.world) {
    if (keep.has(w.account.toLowerCase())) continue;
    world.upsert({ address: w.account, name: w.name, mine: false, deployed: true });
    keep.add(w.account.toLowerCase());
  }
  $("#world-count").textContent = state.world.length ? `${state.world.length} agent${state.world.length === 1 ? "" : "s"} deployed through this server` : "";
}

function statusOf(m) {
  const info = state.info.get(m.address.toLowerCase());
  if (!info) return { label: "loading", cls: "" };
  if (info.deployed) return { label: "deployed", cls: "deployed" };
  if (info.balance > 0n) return { label: "funded", cls: "funded" };
  return { label: "not funded", cls: "" };
}

function renderMine() {
  const list = $("#my-agents");
  list.replaceChildren();
  $("#my-empty").hidden = state.mine.length > 0;
  for (const m of state.mine) {
    const info = state.info.get(m.address.toLowerCase());
    const st = statusOf(m);
    const li = el("li", {
      tabindex: 0, role: "button",
      class: state.selected?.toLowerCase() === m.address.toLowerCase() ? "selected" : "",
      onclick: () => select(m.address),
      onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), select(m.address)),
    },
    el("span", { class: "swatch", style: `background:linear-gradient(135deg, ${colorsFor(m.address).css}, ${colorsFor(m.address).cssAccent})` }),
    el("div", {}, el("div", { class: "name" }, m.name), el("div", { class: "meta" }, `${short(m.address)} · ${info ? `${bnb(info.balance)} BNB` : "…"}`)),
    el("span", { class: `badge ${st.cls}` }, st.label));
    list.append(li);
  }
}

function renderActivity() {
  const list = $("#activity");
  list.replaceChildren();
  $("#activity-empty").hidden = state.activity.length > 0;
  for (const o of state.activity) {
    const who = nameOf(o.sender) ?? short(o.sender);
    const payments = (o.calls ?? []).filter((c) => BigInt(c.value) > 0n && c.to.toLowerCase() !== o.sender.toLowerCase());
    let kind = o.creation ? "deploy" : payments.length ? "transfer" : "call";
    if (!o.success) kind = "failed";
    const what = el("span");
    what.append(el("strong", {}, who), " ", el("span", { class: "muted mono" }, short(o.sender)));
    if (o.creation) what.append(" deployed its post-quantum wallet");
    if (payments.length) {
      what.append(o.creation ? " and paid " : " paid ");
      payments.forEach((c, i) => {
        if (i) what.append(", ");
        what.append(el("strong", {}, nameOf(c.to) ?? short(c.to)), ` ${bnb(c.value)} BNB`);
      });
    }
    if (!o.creation && !payments.length) what.append(" made a contract call");
    list.append(el("li", {},
      el("span", { class: `kind ${kind}` }, kind),
      what,
      el("span", { class: "muted mono" }, o.actualGasUsed ? `${(Number(o.actualGasUsed) / 1e6).toFixed(2)}M gas · ${bnb(o.actualGasCost, 7)} BNB` : ""),
      el("a", { href: explorer.tx(o.txHash), target: "_blank", rel: "noopener" }, "tx ↗")));
  }
}

function svgIcon(d) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

function copyButton(text) {
  return el("button", {
    class: "copy", title: "Copy", "aria-label": "Copy to clipboard",
    onclick: async () => {
      await navigator.clipboard.writeText(text);
      toast("Copied", "ok");
    },
  }, svgIcon("M8 8h11v11H8zM5 16V5h11"));
}

function renderInspector() {
  const pane = $("#inspector");
  const addr = state.selected;
  if (!addr) {
    pane.hidden = true;
    return;
  }
  pane.hidden = false;
  const mine = mineEntry(addr);
  const worldEntry = state.world.find((w) => w.account.toLowerCase() === addr.toLowerCase());
  const info = state.info.get(addr.toLowerCase());
  const name = mine?.name ?? worldEntry?.name ?? "Agent";
  const c = colorsFor(addr);
  const body = el("div", { class: "inspector-body" });

  body.append(el("div", { class: "ins-title" },
    el("span", { class: "swatch", style: `background:linear-gradient(135deg, ${c.css}, ${c.cssAccent})` }),
    el("h3", {}, name),
    mine ? el("span", { class: `badge ${statusOf(mine).cls}` }, statusOf(mine).label) : el("span", { class: "badge deployed" }, "deployed"),
    el("span", { style: "flex:1" }),
    el("button", { class: "copy", "aria-label": "Close details", onclick: () => select(null) }, svgIcon("M6 6l12 12M18 6L6 18"))));

  const kv = el("dl", { class: "kv" });
  const row = (k, v) => kv.append(el("dt", {}, k), el("dd", {}, v));
  row("Wallet", el("span", {}, el("a", { href: explorer.addr(addr), target: "_blank", rel: "noopener", class: "mono" }, short(addr)), copyButton(addr)));
  if (mine) row("Balance", info ? `${bnb(info.balance)} BNB` : el("div", { class: "skeleton", style: "width:90px" }));
  row("Signature", "ML-DSA-44 (FIPS 204), 1,312-byte key, 2,420-byte signature");
  row("Verifier", state.precompileLive ? "BSC precompile 0x71 (10k gas)" : "Solidity MLDSA44Verifier (~1.23M gas); switches to precompile 0x71 at PtolemyPQ");
  if (worldEntry) {
    row("Key blob", el("a", { href: explorer.addr(worldEntry.pkBlob), target: "_blank", rel: "noopener", class: "mono" }, short(worldEntry.pkBlob)));
    row("Deployed in", el("a", { href: explorer.tx(worldEntry.txHash), target: "_blank", rel: "noopener", class: "mono" }, short(worldEntry.txHash)));
  }
  body.append(kv);

  if (mine) {
    const deployed = info?.deployed;
    const funded = (info?.balance ?? 0n) > 0n;
    const steps = el("ol", { class: "steps" });
    const step = (n, done, now, t, d) => steps.append(el("li", { class: done ? "done" : now ? "now" : "" }, el("span", { class: "n" }, done ? "✓" : n), el("div", {}, el("div", { class: "t" }, t), el("div", { class: "d" }, d))));
    step(1, true, false, "Key generated in this browser", "ML-DSA-44 key from a 32-byte seed; the address is derived from it by CREATE2.");
    step(2, funded || deployed, !funded && !deployed, "Fund the wallet", "Send BNB to the address. Deployment draws its gas from this balance.");
    step(3, deployed, funded && !deployed, "Deploy with a post-quantum UserOperation", "Deploys the key blob and the account, verified on-chain with ML-DSA-44.");
    body.append(steps);

    const busy = state.busy.has(addr.toLowerCase());
    const actions = el("div", { class: "actions" });
    const btn = (label, onclick, cls = "btn small", disabled = false) => el("button", { class: cls, onclick, disabled: disabled || busy }, label);
    if (!deployed) actions.append(btn("Fund", () => fundDialog(mine), funded ? "btn small" : "btn primary small"));
    if (!deployed) actions.append(btn(busy ? "Working…" : "Deploy", () => deploy(mine), funded ? "btn primary small" : "btn small", !funded));
    if (deployed) {
      actions.append(btn("Pay", () => payDialog(mine), "btn primary small"));
      actions.append(btn("Fund", () => fundDialog(mine)));
      actions.append(btn("Sign statement", () => signDialog(mine)));
      actions.append(btn("Withdraw", () => withdrawDialog(mine)));
    }
    actions.append(btn("Export key", () => exportAgents([mine]), "btn ghost small"));
    actions.append(btn("Forget", () => forget(mine), "btn danger small"));
    body.append(actions);
    if (busy) body.append(el("p", { class: "note", id: "progress" }, state.progress ?? "Working…"));
    body.append(el("p", { class: "note warn" }, "This browser holds the agent's key. Export it to keep a copy; clearing site data without one loses access to the wallet."));
  } else if (state.mine.some((m) => state.info.get(m.address.toLowerCase())?.deployed)) {
    body.append(el("div", { class: "actions" }, el("button", { class: "btn primary small", onclick: () => payDialog(null, addr) }, "Pay this agent")));
  } else {
    body.append(el("p", { class: "note" }, "Deploy an agent of your own to pay this one."));
  }

  pane.replaceChildren(body);
}

function render() {
  syncWorld();
  renderMine();
  renderActivity();
  renderInspector();
  const wrong = state.wallet?.chainId && state.wallet.chainId !== CHAIN_HEX;
  const connectBtn = $("#connect");
  connectBtn.textContent = state.wallet ? (wrong ? "Wrong network" : short(state.wallet.address)) : "Connect wallet";
  connectBtn.classList.toggle("danger", Boolean(wrong));
  connectBtn.title = state.wallet ? "Wallet details, switch network or disconnect" : "Connect a wallet to fund agents";
  document.body.classList.toggle("offline", Boolean(state.offline));
}

function select(address) {
  state.selected = address ? getAddress(address) : null;
  world.select(state.selected);
  render();
}

// ---------------------------------------------------------------- wallet

const CHAIN_HEX = `0x${config.chainId.toString(16)}`;
const walletFor0 = (address) => ({
  address: getAddress(address),
  chainId: null,
  client: createWalletClient({ chain: chainDef, transport: custom(window.ethereum), account: getAddress(address) }),
});

/// Puts the wallet on this deployment's chain, adding BNB Smart Chain if the wallet lacks it.
async function ensureChain() {
  const eth = window.ethereum;
  const current = await eth.request({ method: "eth_chainId" });
  if (current?.toLowerCase() === CHAIN_HEX) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
  } catch (e) {
    if (e.code !== 4902 || config.chainId !== 56) throw e;
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: CHAIN_HEX, chainName: "BNB Smart Chain", nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 }, rpcUrls: ["https://bsc-dataseed.bnbchain.org"], blockExplorerUrls: [config.explorer] }],
    });
  }
  if (state.wallet) state.wallet.chainId = CHAIN_HEX;
}

async function connect() {
  const eth = window.ethereum;
  if (!eth) {
    openDialog(el("div", { class: "dlg" },
      el("h3", {}, "No browser wallet found"),
      el("p", { class: "muted" }, "Install a browser wallet that supports BNB Smart Chain to fund agents from here. You can also fund any agent from any wallet or exchange: copy its address and send BNB on BNB Smart Chain."),
      el("div", { class: "buttons" }, el("button", { class: "btn", onclick: closeDialog }, "OK"))));
    return null;
  }
  const [address] = await eth.request({ method: "eth_requestAccounts" });
  if (!address) throw new Error("The wallet returned no account.");
  state.wallet = walletFor0(address);
  state.walletDisconnected = false;
  await ensureChain();
  state.wallet.chainId = (await eth.request({ method: "eth_chainId" }))?.toLowerCase() ?? null;
  if (!state.walletListeners) {
    state.walletListeners = true;
    eth.on?.("accountsChanged", (accs) => {
      if (state.walletDisconnected) return;
      state.wallet = accs[0] ? walletFor0(accs[0]) : null;
      render();
    });
    eth.on?.("chainChanged", (id) => {
      if (state.wallet) state.wallet.chainId = String(id).toLowerCase();
      render();
    });
  }
  render();
  return state.wallet;
}

function disconnect() {
  // Wallets have no standard "disconnect" request; forget the account on this page.
  state.wallet = null;
  state.walletDisconnected = true;
  render();
  toast("Wallet disconnected from this page.", "ok");
}

function walletMenu() {
  const w = state.wallet;
  const wrong = w.chainId && w.chainId !== CHAIN_HEX;
  openDialog(el("div", { class: "dlg" },
    el("h3", {}, "Connected wallet"),
    confirmTable([
      ["Account", el("span", { class: "mono" }, w.address)],
      ["Network", wrong ? el("span", { class: "warn-text" }, `Wrong network (chain ${parseInt(w.chainId, 16)})`) : `${config.chainName} (chain ${config.chainId})`],
    ]),
    el("div", { class: "buttons" },
      el("button", { class: "btn ghost", onclick: () => (closeDialog(), disconnect()) }, "Disconnect"),
      wrong ? el("button", { class: "btn primary", onclick: () => ensureChain().then(() => (closeDialog(), render()), (e) => toast(friendlyError(e), "err")) }, "Switch network") : null,
      el("button", { class: "btn", onclick: closeDialog }, "Close"))));
}

// ---------------------------------------------------------------- dialogs

const dialog = $("#dialog");
function openDialog(content) {
  dialog.replaceChildren(content);
  if (!dialog.open) dialog.showModal();
  content.querySelector("input, select, textarea, button.primary")?.focus();
}
function closeDialog() {
  dialog.close();
}
dialog.addEventListener("click", (e) => e.target === dialog && closeDialog());

function spawnDialog() {
  const input = el("input", { maxlength: 32, required: true, placeholder: "e.g. Atlas", autocomplete: "off" });
  const err = el("p", { class: "muted", style: "margin:0" }, "1 to 32 characters. Stored on-chain in the factory's AgentDeployed event.");
  const form = el("form", { class: "dlg", onsubmit: (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name || new TextEncoder().encode(name).length > 32) {
      err.textContent = "Use 1 to 32 bytes.";
      return;
    }
    closeDialog();
    spawn(name);
  } },
  el("h3", {}, "Spawn an agent"),
  el("label", {}, "Name", input),
  err,
  el("p", { class: "note" }, "Your browser generates a fresh ML-DSA-44 key pair. The agent's BNB Smart Chain address is fixed by that key before any transaction exists."),
  el("div", { class: "buttons" }, el("button", { type: "button", class: "btn ghost", onclick: closeDialog }, "Cancel"), el("button", { class: "btn primary" }, "Generate key")));
  openDialog(form);
}

async function spawn(name) {
  try {
    const seed = newAgentSeed();
    const salt = saltFor(name, seed);
    const pq = await agentKey(seed);
    const w = await openAgentWallet({ client, bundler, deployment, key: pq, salt, name });
    const entry = { name, seed, salt, address: w.address, createdAt: Date.now() };
    wallets.set(w.address.toLowerCase(), { ...w, pq });
    state.mine.push(entry);
    saveMine();
    state.info.set(w.address.toLowerCase(), { balance: 0n, deployed: false });
    toast(`${name} has an address: ${short(w.address)}. Fund it to deploy.`, "ok");
    select(w.address);
  } catch (e) {
    toast(friendlyError(e), "err");
  }
}

function confirmTable(rows) {
  return el("table", { class: "confirm-table" }, el("tbody", {}, rows.map(([k, v]) => el("tr", {}, el("td", {}, k), el("td", {}, v)))));
}

async function fundDialog(m) {
  openDialog(el("div", { class: "dlg" }, el("h3", {}, `Fund ${m.name}`), el("div", { class: "skeleton", style: "width:70%" }), el("div", { class: "skeleton", style: "width:50%" })));
  let w;
  let reserve;
  try {
    w = await walletFor(m);
    reserve = await w.maxGasCost();
  } catch (e) {
    closeDialog();
    toast(`Couldn't read the gas price: ${friendlyError(e)}`, "err");
    return;
  }
  const suggested = reserve * 3n > parseEther("0.002") ? reserve * 3n : parseEther("0.002");
  const amount = el("input", { type: "number", min: "0", step: "0.0001", value: formatEther(suggested), inputmode: "decimal" });
  const err = el("p", { class: "muted", style: "margin:0" });
  const form = el("form", { class: "dlg", onsubmit: async (e) => {
    e.preventDefault();
    let value;
    try {
      value = parseEther(amount.value || "0");
    } catch {
      err.textContent = "Enter an amount in BNB.";
      return;
    }
    if (value <= 0n) {
      err.textContent = "Enter an amount above zero.";
      return;
    }
    const wallet = state.wallet ?? (await connect().catch((x) => (toast(friendlyError(x), "err"), null)));
    if (!wallet) return;
    closeDialog();
    try {
      setBusy(m.address, "Checking your wallet's network…");
      await ensureChain();
      setBusy(m.address, "Confirm the transfer in your wallet…");
      // BSC prices gas with a legacy gasPrice; pass the network's current one rather than leave it to wallet heuristics.
      const gasPrice = await client.getGasPrice();
      const hash = await wallet.client.sendTransaction({ to: m.address, value, type: "legacy", gasPrice });
      setBusy(m.address, "Waiting for the funding transaction…");
      await client.waitForTransactionReceipt({ hash });
      toast(el("span", {}, `Funded ${m.name} with ${amount.value} BNB · `, el("a", { href: explorer.tx(hash), target: "_blank", rel: "noopener" }, "tx ↗")), "ok");
    } catch (x) {
      toast(friendlyError(x), "err");
    } finally {
      clearBusy(m.address);
      await refreshAll();
    }
  } },
  el("h3", {}, `Fund ${m.name}`),
  confirmTable([
    ["To (agent wallet)", el("span", { class: "mono" }, m.address)],
    ["Network", `${config.chainName} (chain ${config.chainId})`],
    ["Gas prefund, upper bound", `${bnb(reserve)} BNB for the next UserOperation (unused prefund stays with the agent)`],
  ]),
  el("label", {}, "Amount (BNB)", amount),
  err,
  el("p", { class: "note" }, "Or send BNB to this address from any wallet or exchange on BNB Smart Chain. The page picks the balance up automatically."),
  el("p", { class: "note warn" }, "Real BNB on mainnet. Until BSC activates its ML-DSA precompile, signatures are checked by an unaudited Solidity verifier: keep balances small. Not financial advice."),
  el("div", { class: "buttons" },
    el("button", { type: "button", class: "btn ghost", onclick: () => navigator.clipboard.writeText(m.address).then(() => toast("Address copied", "ok")) }, "Copy address"),
    el("button", { class: "btn primary" }, state.wallet ? "Send from wallet" : "Connect and send")));
  openDialog(form);
}

function setBusy(address, progress) {
  state.busy.add(address.toLowerCase());
  state.progress = progress;
  renderInspector();
  renderMine();
}
function clearBusy(address) {
  state.busy.delete(address.toLowerCase());
  state.progress = null;
  renderInspector();
}

const STEP_TEXT = {
  "sign-draft": "Signing a draft with ML-DSA-44…",
  estimate: "Bundler is simulating the UserOperation on BNB Smart Chain…",
  sign: "Signing the final UserOperation with ML-DSA-44…",
  submit: "Submitted. Waiting for it to land in a block…",
  mined: "Mined.",
};

async function runUserOp(m, calls, { label, withdrawAllTo } = {}) {
  const w = await walletFor(m);
  setBusy(m.address, "Preparing…");
  try {
    const run = withdrawAllTo ? (opts) => w.withdrawAll(withdrawAllTo, opts) : (opts) => w.send(calls, opts);
    const result = await run({
      onStep: (s) => {
        state.progress = STEP_TEXT[s] ?? s;
        const p = document.getElementById("progress");
        if (p) p.textContent = state.progress;
      },
    });
    const r = result.receipt;
    toast(el("span", {}, `${label} · ${(Number(BigInt(r.actualGasUsed)) / 1e6).toFixed(2)}M gas · ${bnb(BigInt(r.actualGasCost), 7)} BNB · `,
      el("a", { href: explorer.tx(r.receipt.transactionHash), target: "_blank", rel: "noopener" }, "tx ↗")), "ok");
    return result;
  } finally {
    clearBusy(m.address);
  }
}

async function deploy(m) {
  try {
    await runUserOp(m, [{ to: m.address, value: 0n }], { label: `${m.name} deployed` });
    await refreshAll();
  } catch (e) {
    toast(friendlyError(e), "err");
    await refreshAll();
  }
}

async function payDialog(from, presetTo) {
  const deployedMine = state.mine.filter((m) => state.info.get(m.address.toLowerCase())?.deployed);
  if (!deployedMine.length) return toast("Deploy one of your agents first.", "err");
  const fromSel = el("select", {}, deployedMine.map((m) => el("option", { value: m.address, selected: from && m.address === from.address }, `${m.name} · ${bnb(state.info.get(m.address.toLowerCase()).balance)} BNB`)));
  const recipients = [
    ...state.mine.map((m) => [m.address, `${m.name} (yours)`]),
    ...state.world.filter((w) => !isMine(w.account)).map((w) => [w.account, w.name]),
  ];
  const toSel = el("select");
  const custom = el("input", { placeholder: "0x…", hidden: true, autocomplete: "off", spellcheck: "false" });
  const fillRecipients = () => {
    const payer = fromSel.value.toLowerCase();
    const keep = toSel.value;
    toSel.replaceChildren(
      ...recipients.filter(([a]) => a.toLowerCase() !== payer).map(([a, n]) => el("option", { value: a }, `${n} · ${short(a)}`)),
      ...(state.wallet ? [el("option", { value: state.wallet.address }, `Your connected wallet · ${short(state.wallet.address)}`)] : []),
      el("option", { value: "custom" }, "Another address…"));
    const want = presetTo && presetTo.toLowerCase() !== payer ? presetTo : keep;
    const match = [...toSel.options].find((o) => o.value.toLowerCase() === String(want).toLowerCase());
    if (match) toSel.value = match.value;
    custom.hidden = toSel.value !== "custom";
  };
  fillRecipients();
  fromSel.addEventListener("change", fillRecipients);
  toSel.addEventListener("change", () => (custom.hidden = toSel.value !== "custom"));
  const amount = el("input", { type: "number", min: "0", step: "0.0001", value: "0.0001", inputmode: "decimal" });
  const err = el("p", { class: "muted", style: "margin:0" });

  const form = el("form", { class: "dlg", onsubmit: (e) => {
    e.preventDefault();
    const payer = mineEntry(fromSel.value);
    const to = toSel.value === "custom" ? custom.value.trim() : toSel.value;
    if (!isAddress(to)) return (err.textContent = "Enter a valid address.");
    if (to.toLowerCase() === payer.address.toLowerCase()) return (err.textContent = "Pick a different recipient.");
    let value;
    try {
      value = parseEther(amount.value || "0");
    } catch {
      return (err.textContent = "Enter an amount in BNB.");
    }
    if (value <= 0n) return (err.textContent = "Enter an amount above zero.");
    confirmSpend(payer, getAddress(to), value);
  } },
  el("h3", {}, "Agent payment"),
  el("label", {}, "From", fromSel),
  el("label", {}, "To", toSel, custom),
  el("label", {}, "Amount (BNB)", amount),
  err,
  el("div", { class: "buttons" }, el("button", { type: "button", class: "btn ghost", onclick: closeDialog }, "Cancel"), el("button", { class: "btn primary" }, "Review")));
  openDialog(form);
}

async function confirmSpend(payer, to, value, { title = "Confirm payment", label, withdrawAll = false, amountText } = {}) {
  const w = await walletFor(payer);
  const reserve = await w.maxGasCost();
  const toName = nameOf(to) ?? (state.wallet && to === state.wallet.address ? "your connected wallet" : null);
  openDialog(el("div", { class: "dlg" },
    el("h3", {}, title),
    confirmTable([
      ["From", el("span", {}, `${payer.name} `, el("span", { class: "mono muted" }, short(payer.address)))],
      ["To", el("span", {}, toName ? `${toName} ` : "", el("span", { class: "mono" }, to))],
      ["Amount", amountText ?? `${formatEther(value)} BNB`],
      ["Network", `${config.chainName} (chain ${config.chainId})`],
      ["Gas, upper bound", `${bnb(reserve)} BNB prefund; you pay only what is used`],
      ["Signed with", "ML-DSA-44 in this browser"],
    ]),
    el("p", { class: "note warn" }, "This is a real BNB transfer on mainnet. It cannot be undone."),
    el("div", { class: "buttons" },
      el("button", { class: "btn ghost", onclick: closeDialog }, "Cancel"),
      el("button", { class: "btn primary", onclick: async () => {
        closeDialog();
        world.payment(payer.address, to, { color: 0xf3ba2f });
        try {
          await runUserOp(payer, [{ to, value }], {
            label: label ?? `${payer.name} paid ${toName ?? short(to)} ${formatEther(value)} BNB`,
            withdrawAllTo: withdrawAll ? to : undefined,
          });
        } catch (e) {
          toast(friendlyError(e), "err");
        }
        await refreshAll();
      } }, "Sign and send"))));
}

async function withdrawDialog(m) {
  if (!state.wallet && !(await connect().catch((e) => (toast(friendlyError(e), "err"), null)))) return;
  const w = await walletFor(m);
  const [balance, deposit, prefund] = await Promise.all([
    client.getBalance({ address: m.address }),
    client.readContract({ address: config.entryPoint, abi: entryPoint08Abi, functionName: "balanceOf", args: [m.address] }),
    w.maxGasCost(),
  ]);
  // The upper-bound prefund gives a lower bound on what arrives; the real op uses less gas.
  const plan = planWithdrawAll({ balance, deposit, prefund });
  if (plan.total <= 0n) {
    return toast(`${m.name} holds ${bnb(balance + deposit)} BNB, which only covers its own gas. Nothing to withdraw.`, "err");
  }
  confirmSpend(m, state.wallet.address, plan.total, {
    title: `Withdraw everything from ${m.name}`,
    withdrawAll: true,
    amountText: `At least ${bnb(plan.total)} BNB: the wallet balance${plan.fromDeposit > 0n ? " plus its EntryPoint deposit" : ""}, minus this operation's gas`,
    label: `Withdrew everything from ${m.name}`,
  });
}

function signDialog(m) {
  const text = el("textarea", { rows: 3, maxlength: 500 }, `I am ${m.name}, a post-quantum agent on BNB Smart Chain.`);
  const out = el("div", { class: "note" }, "The agent signs keccak256 of this text, bound to its address and chain (ERC-1271). The wallet contract then checks the signature on-chain in a free eth_call.");
  const go = el("button", { class: "btn primary" }, "Sign and verify");
  go.addEventListener("click", async () => {
    go.disabled = true;
    go.replaceChildren(el("span", { class: "spin" }), "Verifying");
    try {
      const w = await walletFor(m);
      const hash = keccak256(toBytes(text.value));
      const digest = await client.readContract({ address: m.address, abi: accountAbi, functionName: "erc1271Digest", args: [hash] });
      const t0 = performance.now();
      const signature = await w.pq.sign(digest);
      const signMs = performance.now() - t0;
      const verdict = await client.readContract({ address: m.address, abi: accountAbi, functionName: "isValidSignature", args: [hash, signature] });
      const ok = verdict === "0x1626ba7e";
      out.className = ok ? "note" : "error-box";
      out.replaceChildren(
        el("div", {}, el("strong", {}, ok ? "Valid. " : "Rejected. "), ok ? `The ${m.name} contract accepted the ML-DSA-44 signature on-chain.` : "The contract returned 0xffffffff."),
        el("div", {}, `Signed in ${signMs.toFixed(1)} ms · ${(signature.length - 2) / 2} bytes (1,312-byte key + 2,420-byte signature)`),
        el("div", { class: "mono", style: "overflow-wrap:anywhere;max-height:60px;overflow:auto" }, `${signature.slice(0, 180)}…`));
    } catch (e) {
      out.className = "error-box";
      out.textContent = friendlyError(e);
    } finally {
      go.disabled = false;
      go.textContent = "Sign and verify";
    }
  });
  openDialog(el("div", { class: "dlg" },
    el("h3", {}, `${m.name} signs a statement`),
    el("label", {}, "Statement", text),
    out,
    el("div", { class: "buttons" }, el("button", { class: "btn ghost", onclick: closeDialog }, "Close"), go)));
}

function exportAgents(list) {
  const data = {
    format: "pq-agent-wallets/v1",
    chainId: config.chainId,
    factory: config.factory,
    note: "Each seed is a FIPS 204 ML-DSA-44 KeyGen seed. Anyone with it controls the agent wallet.",
    agents: list.map(({ name, seed, salt, address, createdAt }) => ({ name, seed, salt, address, createdAt })),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: list.length === 1 ? `agent-${list[0].name}-${short(list[0].address)}.json` : "pq-agents.json" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importAgents(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== "pq-agent-wallets/v1" || !Array.isArray(data.agents)) throw new Error("Not a pq-agent-wallets export.");
    if (data.chainId !== config.chainId || data.factory.toLowerCase() !== config.factory.toLowerCase()) {
      throw new Error("This export belongs to a different network or factory.");
    }
    // Check every entry before importing any, so a bad file changes nothing.
    for (const a of data.agents) {
      if (typeof a?.name !== "string" || !a.name || new TextEncoder().encode(a.name).length > 32) throw new Error("An agent in the file has an invalid name.");
      if (!/^0x[0-9a-fA-F]{64}$/.test(a.seed ?? "") || !/^0x[0-9a-fA-F]{64}$/.test(a.salt ?? "")) throw new Error(`${a.name}: the seed or salt is not 32 bytes of hex.`);
      if (!isAddress(a.address ?? "")) throw new Error(`${a.name}: the address is invalid.`);
    }
    const adopted = [];
    for (const a of data.agents) {
      if (isMine(a.address) || adopted.some((x) => x.address.toLowerCase() === a.address.toLowerCase())) continue;
      const pq = await agentKey(a.seed);
      const w = await openAgentWallet({ client, bundler, deployment, key: pq, salt: a.salt, name: a.name });
      if (w.address.toLowerCase() !== a.address.toLowerCase()) throw new Error(`${a.name}: seed and address do not match.`);
      adopted.push({ name: a.name, seed: a.seed, salt: a.salt, address: w.address, createdAt: a.createdAt ?? Date.now(), wallet: { ...w, pq } });
    }
    for (const a of adopted) wallets.set(a.address.toLowerCase(), a.wallet);
    state.mine.push(...adopted.map(({ wallet, ...rest }) => rest));
    const added = adopted.length;
    saveMine();
    toast(added ? `Imported ${added} agent${added === 1 ? "" : "s"}.` : "Those agents are already here.", "ok");
    await refreshAll();
  } catch (e) {
    toast(friendlyError(e), "err");
  }
}

async function forget(m) {
  const info = state.info.get(m.address.toLowerCase());
  openDialog(el("div", { class: "dlg" },
    el("h3", {}, `Forget ${m.name}?`),
    el("p", { class: "muted" }, "This removes the agent's key from this browser. Without an exported copy, nobody can move its funds again."),
    info?.balance ? el("p", { class: "error-box" }, el("strong", {}, "It still holds "), `${bnb(info.balance)} BNB.`) : null,
    el("div", { class: "buttons" },
      el("button", { class: "btn ghost", onclick: closeDialog }, "Cancel"),
      el("button", { class: "btn ghost", onclick: () => exportAgents([m]) }, "Export first"),
      el("button", { class: "btn danger", onclick: () => {
        state.mine = state.mine.filter((x) => x !== m);
        saveMine();
        wallets.get(m.address.toLowerCase())?.pq.close();
        wallets.delete(m.address.toLowerCase());
        world.remove(m.address);
        closeDialog();
        select(null);
      } }, "Forget"))));
}

// ---------------------------------------------------------------- wire up

// Another tab spawned, imported or forgot an agent: adopt its list so neither tab overwrites the other.
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY) return;
  state.mine = loadMine();
  for (const [k, w] of [...wallets]) {
    if (isMine(k)) continue;
    w.pq.close();
    wallets.delete(k);
  }
  refreshAll().catch(() => {});
});

$("#spawn").addEventListener("click", spawnDialog);
$("#connect").addEventListener("click", () => (state.wallet ? walletMenu() : connect().catch((e) => toast(friendlyError(e), "err"))));
$("#import").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", (e) => e.target.files[0] && importAgents(e.target.files[0]).finally(() => (e.target.value = "")));
window.addEventListener("keydown", (e) => e.key === "Escape" && !dialog.open && select(null));

// Initial skeleton rows while the first load runs.
$("#activity").replaceChildren(...[0, 1, 2].map(() => el("li", {}, el("div", { class: "skeleton" }), el("div", { class: "skeleton" }), el("span"), el("span"))));
$("#activity-empty").hidden = true;
syncWorld();
renderMine();
await refreshAll();
setInterval(() => refreshAll().catch(() => {}), 6000);
