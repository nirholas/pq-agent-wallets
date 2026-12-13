// Builds the static public site from site/ plus llms.txt and llms-full.txt.
//   node scripts/build-site.mjs [outDir]     (default: $TMPDIR/pq-agent-wallets-site)
// Deploy: npx wrangler pages deploy <outDir> --project-name pq-agent-wallets --branch main
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = resolve(process.argv[2] || join(tmpdir(), "pq-agent-wallets-site"));
const REPO = "https://github.com/nirholas/pq-agent-wallets";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, "site"), out, { recursive: true });
cpSync(join(root, "llms.txt"), join(out, "llms.txt"));
cpSync(join(root, "llms.txt"), join(out, ".well-known/llms.txt"));

const docs = ["README.md", "AGENTS.md", "SECURITY.md", "skills/pq-agent-wallet/SKILL.md", "contracts/helpers/README.md"];
const full = [
  `# pq-agent-wallets: full documentation\n\nSource: ${REPO}\nSite: https://pq-agent-wallets.pages.dev/\n`,
  ...docs.map((d) => `\n\n---\n\n<!-- ${REPO}/blob/main/${d} -->\n\n${readFileSync(join(root, d), "utf8")}`),
].join("");
writeFileSync(join(out, "llms-full.txt"), full);
console.log(`site built in ${out}`);
