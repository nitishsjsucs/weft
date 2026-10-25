// pnpm cf:deploy (docs/cloudflare/design.md 9.2 to 9.5). Run it through scripts/cf/with-cf.sh, which puts the account
// token and id in its environment; the Deploy stage runs it, never a track.
//
//   with-cf.sh pnpm cf:deploy secrets     generate the missing generated secrets into ~/Developer/projects/
//                                         .weft.cf.secrets.env (mode 600, never printed) and install every Worker
//                                         secret with put-secret.sh (names only are printed)
//   with-cf.sh pnpm cf:deploy rotate <NAME>
//                                         replace one generated secret (WEFT_PROXY_SECRET after design 10's log
//                                         change) with a new random value in that file, nothing else in it, and put
//                                         it on its Workers back to back, weft-core first
//   with-cf.sh pnpm cf:deploy [--new-snapshot]
//                                         deploy the last pnpm cf:build: D1 migrations, weft-core, then weft, then
//                                         KV snapshot.version; it refuses a build with placeholders, without
//                                         resources, with the test sitekey in its web export, with uncommitted
//                                         changes, with node:fs, node:child_process or node:net reachable from
//                                         weft-core, with a snapshot that has no company memory, sealed with
//                                         another vault key, or with Workers Logs invocation logs on (design 10).
//                                         It reads the live KV snapshot.version first: a snapshot other than that
//                                         one, or any while the key is not set, is refused without --new-snapshot,
//                                         since it means a full restore of every workspace, and a deploy record
//                                         that names another one is warned about. What ships is kept in the
//                                         snapshot store and recorded in deployed.json and history.jsonl
//   with-cf.sh pnpm cf:deploy rollback <core version> <front version> [--snapshot <id>]
//                                         roll both scripts back, then put the snapshot the rolled-back weft-core
//                                         bundles back in KV snapshot.version and in deployed.json: the history
//                                         entry before the current one, or --snapshot (needed when there is no
//                                         earlier entry or the last one is itself a rollback)
//   with-cf.sh pnpm cf:deploy record <snapshot id> <commit>
//                                         record which snapshot is deployed without deploying, for a deploy made
//                                         before the record existed; refused unless KV snapshot.version holds that
//                                         id (a read, nothing is written to the account)
//
// The record and history live in <state>/cf-deploy (scripts/cf/lib/snapshot-store.ts: ~/Developer/projects/
// .weft-cf-state by default, outside every worktree). After a deploy the first step is the transaction conformance
// run (POST /api/_admin/conformance); any failure means pnpm cf:deploy rollback (design 9.2 step 5).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOSTED_CONFIG_KEYS } from "../../packages/contracts/src/ext/cf-hosted";
import type { BuildRecord } from "./build";
import { observabilityProblems, readResources, type WorkerName } from "./lib/configs";
import { CF_SECRETS_FILE, CF_DIR, ensureEnvValue, readEnvValue, REPO_ROOT, WEFT_SECRETS_FILE, WORKER_SECRETS, writeEnvValue } from "./lib/env-file";
import { parseJsonc } from "./lib/jsonc";
import { deployRecordWarning, readDeployed, readHistory, recordDeploy, rollbackTarget, shownPath, snapshotChangeRefusal, SNAPSHOT_ID_RE, storedIds, storeSnapshot, DEPLOYED_FILE } from "./lib/snapshot-store";
import { vaultFingerprint } from "./snapshot";

const LAST_BUILD = join(REPO_ROOT, ".scratch/cf-build/last.json");

/** Why a build may not be deployed (empty when it may). */
export function deployRefusals(b: BuildRecord, deployVaultKey: string | null): string[] {
  const out: string[] = [];
  if (b.placeholders.snapshot) out.push("the build used a placeholder snapshot (no cf1-db snapshot code in that commit)");
  if (b.placeholders.web) out.push("the build used placeholder assets (no static export in that commit)");
  if (b.placeholders.resources) out.push("the build has placeholder resource ids (run pnpm cf:resources, then pnpm cf:build)");
  if (b.placeholders.mcp !== false) out.push("the build used the @weft/mcp placeholder (no cf3-agent apps/mcp/src/index.ts in that commit), so no world could boot");
  if (b.placeholders.sitekey !== false) out.push("the web export carries Turnstile's always-pass test sitekey, which the deployed widget's secret rejects (pnpm cf:resources, then pnpm cf:build)");
  for (const r of b.importScan?.reachable ?? []) out.push(`the import scan reached ${r.module} from the weft-core entry (design 6.4) via ${r.chain.join(" -> ")}`);
  if (!b.snapshot.memoryHead) out.push("the snapshot has no company memory HEAD (pnpm cf:snapshot refuses that; rebuild with the current scripts)");
  if (b.dirty) out.push("the build was made with uncommitted changes in the checkout");
  if (!deployVaultKey) out.push("WEFT_VAULT_KEY is not in the cf secrets file (pnpm cf:deploy secrets)");
  else if (b.snapshot.vaultKeyFingerprint !== vaultFingerprint(deployVaultKey)) out.push("the snapshot was sealed with another vault key (pnpm cf:build --deploy-snapshot)");
  if (b.sizes.front.uploadKiB >= 1024 || b.sizes.core.uploadKiB >= 16 * 1024) out.push("a bundle is over its size limit");
  return out;
}

/** Why the build's rendered wrangler configs may not be deployed (empty when they may): today, invocation logs. */
export function deployConfigRefusals(appsCf: string): string[] {
  const out: string[] = [];
  for (const name of ["core", "front"] as WorkerName[]) {
    const f = join(appsCf, `wrangler.${name}.deploy.json`);
    if (!existsSync(f)) { out.push(`the build has no ${f}`); continue; }
    out.push(...observabilityProblems(name, parseJsonc(readFileSync(f, "utf8"))));
  }
  return out;
}

function needToken(): void {
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
    console.error("cf:deploy: run it through scripts/cf/with-cf.sh (CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not set)");
    process.exit(1);
  }
}

const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, stdio: "inherit", env: process.env });

function secrets(): void {
  needToken();
  for (const s of WORKER_SECRETS) if (s.source === "generated" && s.make) ensureEnvValue(CF_SECRETS_FILE, s.name, s.make);
  const putSecret = join(CF_DIR, "put-secret.sh");
  for (const s of WORKER_SECRETS) {
    const file = s.source === "weft" ? WEFT_SECRETS_FILE : CF_SECRETS_FILE;
    if (!readEnvValue(file, s.name)) {
      if (s.source === "optional") { console.log(`cf:deploy secrets: ${s.name} not set (optional)`); continue; }
      console.error(`cf:deploy secrets: ${s.name} is missing (${s.source === "resources" ? "pnpm cf:resources writes it" : "add it to the secrets file"})`);
      process.exit(1);
    }
    for (const w of s.workers) {
      const config = join(REPO_ROOT, "apps/cf", w === "weft-core" ? "wrangler.core.jsonc" : "wrangler.front.jsonc");
      execFileSync(putSecret, [s.name, file, s.name, config], { cwd: REPO_ROOT, stdio: ["ignore", "inherit", "inherit"], env: process.env });
    }
  }
}

/** Where a KV command finds the CONFIG namespace: a build's rendered deploy config, or apps/cf/resources.json's id. */
type KvTarget = { cwd: string; config: string } | { cwd: string; namespaceId: string };
const kvWhere = (t: KvTarget): string[] => ("config" in t ? ["--binding", "CONFIG", "-c", t.config] : ["--namespace-id", t.namespaceId]);

function checkoutKv(): KvTarget {
  const r = readResources();
  if (!r) throw new Error("apps/cf/resources.json names no KV CONFIG namespace (pnpm cf:resources)");
  return { cwd: join(REPO_ROOT, "apps/cf"), namespaceId: r.kv.CONFIG };
}

/**
 * The live KV snapshot.version from one `wrangler kv key get` (null: the key is not set, which the API answers 404).
 * Anything else that fails, or a value that is not a 16-hex id, throws: the deploy gate never guesses its baseline.
 */
export function parseKvSnapshotRead(r: { status: number | null; stdout: string; stderr: string }): string | null {
  const text = `${r.stdout}\n${r.stderr}`;
  if (r.status !== 0) {
    if (/ - 404: |Value not found/.test(text)) return null;
    const why = r.stderr.trim().split("\n").filter(Boolean).at(-1) ?? `exit ${r.status}`;
    throw new Error(`could not read KV ${HOSTED_CONFIG_KEYS.snapshotVersion}: ${why.slice(0, 300)}`);
  }
  const v = r.stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
  if (v === "Value not found") return null;
  if (!SNAPSHOT_ID_RE.test(v)) throw new Error(`KV ${HOSTED_CONFIG_KEYS.snapshotVersion} holds ${JSON.stringify(v.slice(0, 40))}, not a 16-hex snapshot id`);
  return v;
}

function liveSnapshot(t: KvTarget): string | null {
  const r = spawnSync("pnpm", ["exec", "wrangler", "kv", "key", "get", HOSTED_CONFIG_KEYS.snapshotVersion, ...kvWhere(t), "--remote"], { cwd: t.cwd, encoding: "utf8", env: process.env });
  return parseKvSnapshotRead({ status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" });
}

const putSnapshotVersion = (t: KvTarget, id: string) => run("pnpm", ["exec", "wrangler", "kv", "key", "put", HOSTED_CONFIG_KEYS.snapshotVersion, id, ...kvWhere(t), "--remote"], t.cwd);

function deploy(argv: string[]): void {
  needToken();
  const i = argv.indexOf("--build");
  const recordFile = i >= 0 ? join(argv[i + 1]!, "apps/cf/dist/build.json") : LAST_BUILD;
  if (!existsSync(recordFile)) { console.error("cf:deploy: no build record; run pnpm cf:build first"); process.exit(1); }
  const b = JSON.parse(readFileSync(recordFile, "utf8")) as BuildRecord;
  const cf = join(b.dir, "apps/cf");
  const kv: KvTarget = { cwd: cf, config: "wrangler.core.deploy.json" };
  const refusals = [...deployRefusals(b, readEnvValue(CF_SECRETS_FILE, "WEFT_VAULT_KEY")), ...deployConfigRefusals(cf)];
  // The snapshot gate's baseline is what KV holds now, read before anything is deployed (a read only).
  if (b.snapshot.id && existsSync(join(cf, kv.config))) {
    const live = liveSnapshot(kv);
    const deployed = readDeployed();
    const warning = deployRecordWarning(live, deployed);
    if (warning) console.warn(`cf:deploy: warning: ${warning}`);
    const change = snapshotChangeRefusal(b.snapshot.id, { live, deployed, stored: storedIds() }, { newSnapshot: argv.includes("--new-snapshot") });
    if (change) refusals.push(change);
  }
  if (refusals.length) { console.error(`cf:deploy: refusing build ${b.sha.slice(0, 12)}:\n  ${refusals.join("\n  ")}`); process.exit(1); }
  // What ships is kept before anything is deployed: the store gets it from the build dir if the build did not.
  if (b.snapshot.id) {
    const s = storeSnapshot(join(cf, "generated"), { sha: b.sha });
    if (s.id !== b.snapshot.id) { console.error(`cf:deploy: the build dir holds snapshot ${s.id}, but its record says ${b.snapshot.id}`); process.exit(1); }
    console.log(`cf:deploy: snapshot ${s.id} ${s.created ? "stored in" : "kept in"} ${shownPath(s.dir)}`);
  }
  if (existsSync(join(cf, "d1"))) run("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "weft-ops", "--remote", "-c", "wrangler.core.deploy.json"], cf);
  run("pnpm", ["exec", "wrangler", "deploy", "-c", "wrangler.core.deploy.json"], cf);
  run("pnpm", ["exec", "wrangler", "deploy", "-c", "wrangler.front.deploy.json"], cf);
  if (b.snapshot.id) {
    putSnapshotVersion(kv, b.snapshot.id);
    recordDeploy({ sha: b.sha, snapshotId: b.snapshot.id, vaultKeyFingerprint: b.snapshot.vaultKeyFingerprint, buildDir: b.dir, deployedAt: new Date().toISOString() });
  }
  console.log(`cf:deploy: deployed ${b.sha.slice(0, 12)} (snapshot ${b.snapshot.id}). Next: POST /api/_admin/conformance, then POST /api/_admin/provision.`);
}

/**
 * pnpm cf:deploy record <snapshot id> <commit>: what is deployed, for a deploy made before deployed.json existed.
 * `live` is KV snapshot.version as read just before: an id KV does not hold is refused, so a mistyped id never
 * becomes the record a later --reuse-deployed or rollback trusts.
 */
export function recordDeployed(argv: string[], o: { live: string | null; file?: string }): string {
  const [id, sha] = argv;
  const file = o.file ?? DEPLOYED_FILE;
  if (!id || !SNAPSHOT_ID_RE.test(id) || !sha || !/^[0-9a-f]{7,40}$/.test(sha)) throw new Error("usage: with-cf.sh pnpm cf:deploy record <snapshot id (16 hex)> <commit sha>");
  if (o.live !== id) throw new Error(`KV ${HOSTED_CONFIG_KEYS.snapshotVersion} ${o.live ? `holds ${o.live}` : "is not set"}, not ${id}: record names the snapshot that is live`);
  recordDeploy({ sha, snapshotId: id, vaultKeyFingerprint: null, buildDir: "", deployedAt: new Date().toISOString(), via: "record" }, { file });
  return `cf:deploy: recorded snapshot ${id} (commit ${sha.slice(0, 12)}) as deployed in ${shownPath(file)}`;
}

/** Splits rollback's arguments: the two versions and an optional --snapshot <id>. */
export function rollbackArgs(argv: string[]): { core: string; front: string; snapshot: string | null } {
  const i = argv.indexOf("--snapshot");
  const snapshot = i >= 0 ? argv[i + 1] ?? "" : null;
  const rest = i >= 0 ? [...argv.slice(0, i), ...argv.slice(i + 2)] : argv;
  const [core, front] = rest;
  if (!core || !front || rest.length !== 2) throw new Error("usage: with-cf.sh pnpm cf:deploy rollback <weft-core version> <weft version> [--snapshot <id>]");
  return { core, front, snapshot };
}

function rollback(argv: string[]): void {
  needToken();
  const a = rollbackArgs(argv);
  // Decided before anything is rolled back: with no snapshot to return to, nothing is.
  const target = rollbackTarget(readHistory(), a.snapshot);
  const kv = checkoutKv();
  const cf = join(REPO_ROOT, "apps/cf");
  run("pnpm", ["exec", "wrangler", "rollback", a.front, "--name", "weft", "-y"], cf);
  run("pnpm", ["exec", "wrangler", "rollback", a.core, "--name", "weft-core", "-y"], cf);
  // The rolled-back weft-core restores worlds with the snapshot it bundles; KV must name that one, or every idle slot
  // is restored again on each sweep, and the record must too, or the next --reuse-deployed build flips KV back.
  putSnapshotVersion(kv, target.snapshotId);
  recordDeploy({ ...target, deployedAt: new Date().toISOString(), via: "rollback" });
  console.log(`cf:deploy: rolled back to weft-core ${a.core} and weft ${a.front}; KV ${HOSTED_CONFIG_KEYS.snapshotVersion} and ${shownPath(DEPLOYED_FILE)} name snapshot ${target.snapshotId} (commit ${target.sha.slice(0, 12)})`);
}

/** Why `name` cannot be rotated (null when it can): only a generated secret, and never the vault key, which every
 * sealed snapshot's ciphertext depends on. */
export function rotationProblem(name: string | undefined): string | null {
  const s = WORKER_SECRETS.find((x) => x.name === name);
  if (!name || !s) return `usage: with-cf.sh pnpm cf:deploy rotate <NAME>, one of ${WORKER_SECRETS.filter((x) => !rotationProblem(x.name)).map((x) => x.name).join(", ")}`;
  if (name === "WEFT_VAULT_KEY") return "WEFT_VAULT_KEY seals every stored snapshot; a new one means pnpm cf:build --deploy-snapshot and a full restore, not a rotation";
  if (s.source !== "generated" || !s.make) return `${name} is not generated here (${s.source}); change it where it comes from`;
  return null;
}

function rotate(argv: string[]): void {
  needToken();
  const name = argv[0];
  const problem = rotationProblem(name);
  if (problem) { console.error(`cf:deploy rotate: ${problem}`); process.exit(2); }
  const s = WORKER_SECRETS.find((x) => x.name === name)!;
  // Only this line of the file changes; the new value is never printed.
  writeEnvValue(CF_SECRETS_FILE, s.name, s.make!());
  const putSecret = join(CF_DIR, "put-secret.sh");
  for (const w of s.workers) {
    const config = join(REPO_ROOT, "apps/cf", w === "weft-core" ? "wrangler.core.jsonc" : "wrangler.front.jsonc");
    try {
      execFileSync(putSecret, [s.name, CF_SECRETS_FILE, s.name, config], { cwd: REPO_ROOT, stdio: ["ignore", "inherit", "inherit"], env: process.env });
    } catch {
      console.error(`cf:deploy rotate: putting ${s.name} on ${w} failed; the cf secrets file already holds the new value, so with-cf.sh pnpm cf:deploy secrets puts it on every Worker`);
      process.exit(1);
    }
  }
  const window = s.workers.length > 1 ? `; between the two puts the Workers held different values for a few seconds${s.name === "WEFT_PROXY_SECRET" ? ", so hosted /api requests answered 401" : ""}` : "";
  console.log(`cf:deploy rotate: ${s.name} replaced and put on ${s.workers.join(", then ")}${window}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === "secrets") secrets();
    else if (cmd === "rotate") rotate(rest);
    else if (cmd === "rollback") rollback(rest);
    else if (cmd === "record") { needToken(); console.log(recordDeployed(rest, { live: liveSnapshot(checkoutKv()) })); }
    else deploy(process.argv.slice(2));
  } catch (e) {
    console.error(`cf:deploy: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
