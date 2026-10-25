// The sealed snapshot store and the deploy record (docs/cloudflare/design.md 9.2 and 9.5). A snapshot sealed with the
// deploy vault key cannot be built twice: its rows carry random vault IVs and key hashes, so every seed gives a new
// snapshot id, and a new id in KV snapshot.version means a full restore of every workspace. pnpm cf:build used to
// leave the sealed files only in its per-commit build dir, which the next build of that commit wiped, and pnpm
// cf:deploy recorded nothing, so a code-only redeploy could not reuse what was deployed and a plain deploy could
// change snapshot.version unnoticed. Now:
//
// - cf:build --deploy-snapshot stores the sealed files under <store>/<id> (with seal.json: the commit, the fingerprint,
//   the journal hash and each file's sha256), and never overwrites an id;
// - cf:build --snapshot-from <id or dir> and --reuse-deployed copy a stored snapshot into the build after checking
//   every file's hash, the id against the digest and journal hash, the deploy key's fingerprint and the build
//   commit's own bundled journal hash and snapshot format version (a code-only redeploy across a migration or a
//   format change is refused);
// - cf:deploy reads the live KV snapshot.version first and refuses a snapshot other than that one unless
//   --new-snapshot is passed, stores what it ships, and records it in <state>/cf-deploy/deployed.json and
//   history.jsonl; cf:deploy rollback puts the earlier snapshot back in KV and in the record.
//
// The store and the record live outside every worktree, in ~/Developer/projects/.weft-cf-state (WEFT_CF_STATE_DIR),
// so they outlive the worktree that made them and every checkout sees the same ones; WEFT_CF_SNAPSHOT_STORE and
// WEFT_CF_DEPLOY_STATE move each on its own. The store holds vault ciphertext (under the deploy key, which never
// enters a repo or .scratch), revoked key hashes, fictional seed data and public stats: the same files
// apps/cf/generated holds. Directories are 0700 and files 0600, a store inside any git work tree must be gitignored
// there, and a local-key snapshot is never stored (its key sits in .scratch).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { REPO_ROOT } from "./env-file";
import { LOCAL_FINGERPRINT_PREFIX } from "./vault-key";

/** The four files a snapshot is (apps/cf/generated, design 4.1). */
export const SNAPSHOT_FILES = ["snapshot-rich.sql.gz", "seed-rows.json.gz", "manifest.json", "stats.json"] as const;
/** Where the store and the deploy record live by default: outside every worktree, beside the cf secrets file. */
export const CF_STATE_DIR = process.env.WEFT_CF_STATE_DIR ?? join(homedir(), "Developer/projects/.weft-cf-state");
export const STORE_DIR = process.env.WEFT_CF_SNAPSHOT_STORE ?? join(CF_STATE_DIR, "snapshots");
export const DEPLOY_STATE_DIR = process.env.WEFT_CF_DEPLOY_STATE ?? join(CF_STATE_DIR, "cf-deploy");
export const DEPLOYED_FILE = join(DEPLOY_STATE_DIR, "deployed.json");
export const HISTORY_FILE = join(DEPLOY_STATE_DIR, "history.jsonl");
export const SEAL_FILE = "seal.json";

/** A snapshot's id: the first 16 hex of sha256(digest|journalHash) (pnpm cf:snapshot). */
export const snapshotId = (digest: string, journalHash: string): string => createHash("sha256").update(`${digest}|${journalHash}`).digest("hex").slice(0, 16);
export const SNAPSHOT_ID_RE = /^[0-9a-f]{16}$/;

export interface SnapshotManifestLike {
  placeholder?: boolean;
  version?: number;
  journalHash?: string;
  digest?: string;
  extra?: { snapshotId?: string; vaultKeyFingerprint?: string | null; createdAt?: string };
}

/** What <store>/<id>/seal.json records. */
export interface SealRecord {
  id: string;
  sha: string | null;
  sealedAt: string;
  vaultKeyFingerprint: string;
  journalHash: string;
  manifestVersion: number | null;
  files: Record<string, string>;
}

/** What <state>/cf-deploy/deployed.json records (and each line of history.jsonl). via: how the record was made, absent
 * for a deploy. */
export interface DeployRecord { sha: string; snapshotId: string; vaultKeyFingerprint: string | null; buildDir: string; deployedAt: string; via?: "record" | "rollback" }

/** A path as messages print it: under the home directory as ~, under the repo relative to it. */
export const shownPath = (p: string): string => p.startsWith(REPO_ROOT + "/") ? p.slice(REPO_ROOT.length + 1) : p.startsWith(homedir() + "/") ? `~${p.slice(homedir().length)}` : p;

const sha256File = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const hashes = (dir: string): Record<string, string> => Object.fromEntries(SNAPSHOT_FILES.map((f) => [f, sha256File(join(dir, f))]));

export function readManifest(dir: string): SnapshotManifestLike {
  const f = join(dir, "manifest.json");
  if (!existsSync(f)) throw new Error(`${dir} has no manifest.json`);
  return JSON.parse(readFileSync(f, "utf8")) as SnapshotManifestLike;
}

/**
 * Why a manifest cannot be stored or reused (empty when it can): a placeholder, no id, an id that does not recompute
 * from its digest and journal hash, a local-key seal, and, when given, a directory name, a journal hash or a snapshot
 * format version (packages/db SNAPSHOT_VERSION, which the restore requires exactly) it does not match.
 */
export function manifestProblems(m: SnapshotManifestLike, o: { dirName?: string; journalHash?: string; snapshotVersion?: number } = {}): string[] {
  const out: string[] = [];
  const id = m.extra?.snapshotId;
  if (m.placeholder) out.push("it is a placeholder snapshot");
  if (!id || !SNAPSHOT_ID_RE.test(id)) { out.push("its manifest names no snapshot id"); return out; }
  if (!m.digest || !m.journalHash || snapshotId(m.digest, m.journalHash) !== id) out.push(`its id ${id} does not recompute from the manifest's digest and journal hash`);
  const fp = m.extra?.vaultKeyFingerprint;
  if (!fp) out.push("its manifest records no vault key fingerprint");
  else if (fp.startsWith(LOCAL_FINGERPRINT_PREFIX)) out.push("it is sealed with the local vault key (pnpm cf:build --deploy-snapshot seals with the deploy key)");
  if (o.dirName !== undefined && o.dirName !== id) out.push(`its directory is named ${o.dirName}, not its id ${id}`);
  if (o.journalHash !== undefined && m.journalHash !== o.journalHash) out.push(`it was built under journal hash ${m.journalHash?.slice(0, 12)}, and this commit bundles ${o.journalHash.slice(0, 12)} (a migration in between: build a new snapshot)`);
  if (o.snapshotVersion !== undefined && m.version !== o.snapshotVersion) out.push(`it is in snapshot format version ${m.version ?? "none"}, and this commit restores only version ${o.snapshotVersion} (every restore would fail: build a new snapshot)`);
  return out;
}

/**
 * Why `store` may not hold snapshots (null when it may): a store inside a git work tree, this repo's or any other
 * checkout's, must be gitignored there, or a later `git add -A` in that checkout commits vault ciphertext. The work
 * tree is the store's own (found from its nearest existing ancestor), not this repo's.
 */
export function storeIgnoredProblem(store: string): string | null {
  let anc = resolve(store);
  while (!existsSync(anc) && dirname(anc) !== anc) anc = dirname(anc);
  const real = join(realpathSync(anc), relative(anc, resolve(store)));
  let top: string;
  try {
    top = execFileSync("git", ["-C", anc, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;   // in no git work tree
  }
  if (!top) return null;
  const probe = relative(top, join(real, "x", "manifest.json"));
  try {
    execFileSync("git", ["-C", top, "check-ignore", "-q", probe], { stdio: "ignore" });
    return null;
  } catch {
    return `${shownPath(store)} is inside the git work tree ${shownPath(top)} and not gitignored there, so a stored snapshot (vault ciphertext) could be committed`;
  }
}

/** The ids in a store, sorted. */
export function storedIds(store = STORE_DIR): string[] {
  if (!existsSync(store)) return [];
  return readdirSync(store, { withFileTypes: true }).filter((e) => e.isDirectory() && SNAPSHOT_ID_RE.test(e.name)).map((e) => e.name).sort();
}

/**
 * Keeps the deploy-sealed snapshot in `genDir` under <store>/<id>. Storing an id again with the same bytes does
 * nothing; with other bytes it throws and leaves the stored one as it was. Written to a temporary directory first
 * and renamed, so a stored id is always whole.
 */
export function storeSnapshot(genDir: string, o: { store?: string; sha?: string | null; now?: () => Date } = {}): { id: string; dir: string; created: boolean } {
  const store = o.store ?? STORE_DIR;
  const ignored = storeIgnoredProblem(store);
  if (ignored) throw new Error(`snapshot store: ${ignored}`);
  for (const f of SNAPSHOT_FILES) if (!existsSync(join(genDir, f))) throw new Error(`snapshot store: ${genDir} has no ${f}`);
  const m = readManifest(genDir);
  const problems = manifestProblems(m);
  if (problems.length) throw new Error(`snapshot store: not storing the snapshot in ${genDir}: ${problems.join("; ")}`);
  const id = m.extra!.snapshotId!;
  const dir = join(store, id);
  const files = hashes(genDir);
  if (existsSync(dir)) {
    const seal = readSeal(dir);
    const same = seal && SNAPSHOT_FILES.every((f) => seal.files[f] === files[f]);
    if (!same) throw new Error(`snapshot store: ${dir} already holds snapshot ${id} with other bytes; it is never overwritten`);
    return { id, dir, created: false };
  }
  mkdirSync(store, { recursive: true, mode: 0o700 });
  chmodSync(store, 0o700);
  const tmp = join(store, `${id}.tmp-${process.pid}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { mode: 0o700 });
  for (const f of SNAPSHOT_FILES) { copyFileSync(join(genDir, f), join(tmp, f)); chmodSync(join(tmp, f), 0o600); }
  const seal: SealRecord = {
    id, sha: o.sha ?? null, sealedAt: (o.now ?? (() => new Date()))().toISOString(), vaultKeyFingerprint: m.extra!.vaultKeyFingerprint!,
    journalHash: m.journalHash!, manifestVersion: typeof m.version === "number" ? m.version : null, files,
  };
  writeFileSync(join(tmp, SEAL_FILE), JSON.stringify(seal, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, dir);
  return { id, dir, created: true };
}

function readSeal(dir: string): SealRecord | null {
  const f = join(dir, SEAL_FILE);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as SealRecord) : null;
}

/**
 * A stored snapshot to build with: a 16-hex ref is an id in the store, anything else a directory holding the four
 * files (the older `--snapshot-from <dir>` form). Each file must be present and, when the directory has a seal,
 * match its hash; the manifest must pass manifestProblems against the build commit's bundled journal hash and snapshot
 * format version.
 */
export function loadSnapshot(ref: string, o: { store?: string; journalHash: string; snapshotVersion: number }): { id: string; dir: string; sealed: boolean } {
  const store = o.store ?? STORE_DIR;
  const byId = SNAPSHOT_ID_RE.test(ref);
  const dir = byId ? join(store, ref) : ref;
  if (byId && !existsSync(dir)) {
    const ids = storedIds(store);
    throw new Error(`snapshot ${ref} is not in the store ${shownPath(store)} (stored: ${ids.length ? ids.join(", ") : "none"})`);
  }
  const missing = SNAPSHOT_FILES.filter((f) => !existsSync(join(dir, f)));
  if (missing.length) throw new Error(`snapshot ${ref}: ${dir} has no ${missing.join(", ")}`);
  const seal = readSeal(dir);
  if (seal) {
    const now = hashes(dir);
    const changed = SNAPSHOT_FILES.filter((f) => seal.files[f] !== now[f]);
    if (changed.length) throw new Error(`snapshot ${ref}: ${changed.join(", ")} no longer match the hashes in ${SEAL_FILE}`);
  }
  const m = readManifest(dir);
  const problems = manifestProblems(m, { journalHash: o.journalHash, snapshotVersion: o.snapshotVersion, ...(byId || seal ? { dirName: dir.split("/").filter(Boolean).at(-1)! } : {}) });
  if (problems.length) throw new Error(`snapshot ${ref} cannot be reused: ${problems.join("; ")}`);
  return { id: m.extra!.snapshotId!, dir, sealed: !!seal };
}

/** Copies a snapshot's four files into apps/cf/generated of a build. */
export function copySnapshot(fromDir: string, genDir: string): void {
  mkdirSync(genDir, { recursive: true });
  for (const f of SNAPSHOT_FILES) copyFileSync(join(fromDir, f), join(genDir, f));
}

export function readDeployed(file = DEPLOYED_FILE): DeployRecord | null {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as DeployRecord;
    return typeof r.snapshotId === "string" && SNAPSHOT_ID_RE.test(r.snapshotId) ? r : null;
  } catch {
    return null;
  }
}

/** Writes deployed.json and appends the same record to history.jsonl. */
export function recordDeploy(rec: DeployRecord, o: { file?: string; history?: string } = {}): void {
  const file = o.file ?? DEPLOYED_FILE;
  const history = o.history ?? join(dirname(file), "history.jsonl");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(rec, null, 2) + "\n", { mode: 0o600 });
  appendFileSync(history, JSON.stringify(rec) + "\n", { mode: 0o600 });
}

/** history.jsonl's records, oldest first (lines that do not parse as a record are skipped). */
export function readHistory(file = HISTORY_FILE): DeployRecord[] {
  if (!existsSync(file)) return [];
  const out: DeployRecord[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l) as DeployRecord;
      if (typeof r.snapshotId === "string" && SNAPSHOT_ID_RE.test(r.snapshotId)) out.push(r);
    } catch { /* skipped */ }
  }
  return out;
}

/**
 * The record a rollback returns to, and so the snapshot it puts back in KV: `--snapshot <id>` when given (with the
 * latest history entry for that id, if any), otherwise the history entry before the last one. With no earlier entry,
 * or when the last entry is itself a rollback (the entry before it is then the deploy that was rolled back from),
 * only an explicit id says which snapshot the rolled-back weft-core bundles.
 */
export function rollbackTarget(history: readonly DeployRecord[], explicit: string | null): DeployRecord {
  if (explicit !== null) {
    if (!SNAPSHOT_ID_RE.test(explicit)) throw new Error(`--snapshot takes a 16-hex snapshot id, not ${explicit.slice(0, 20)}`);
    const known = [...history].reverse().find((r) => r.snapshotId === explicit);
    return known ?? { sha: "unknown", snapshotId: explicit, vaultKeyFingerprint: null, buildDir: "", deployedAt: "" };
  }
  const last = history.at(-1);
  if (!last || history.length < 2) throw new Error("history.jsonl has no deploy before the current one, so nothing says which snapshot the rolled-back weft-core bundles: pass --snapshot <id>");
  if (last.via === "rollback") throw new Error("the last record is itself a rollback, so the entry before it is the deploy that was rolled back from: pass --snapshot <id>");
  return history.at(-2)!;
}

/** Rows a full restore of every workspace writes (design 9.2 step 6: three restores of 20,556 on day 1). */
export const FULL_RESTORE_ROWS = 61_668;

/** What cf:deploy compares a build's snapshot with: the live KV snapshot.version (null: the key is not set), the local
 * record and the ids the store holds. */
export interface SnapshotBaseline { live: string | null; deployed: DeployRecord | null; stored: readonly string[] }

/**
 * Why cf:deploy may not ship `snapshot` (null when it may): a snapshot other than the one live in KV snapshot.version,
 * or any snapshot while the key is not set, needs --new-snapshot, since deploying it sets snapshot.version and every
 * workspace then takes a full restore. The baseline is KV, not deployed.json: after a manual KV rollback, a deploy
 * from another checkout or a hand-recorded id, the record is stale, and a build reusing it would flip KV unasked.
 * The way out it names is one that works: --reuse-deployed only when the record names the live id and the store
 * holds it, --snapshot-from when only the store does, and otherwise --new-snapshot alone.
 */
export function snapshotChangeRefusal(snapshot: string | null, base: SnapshotBaseline, o: { newSnapshot: boolean }): string | null {
  if (!snapshot || o.newSnapshot) return null;
  if (base.live === snapshot) return null;
  const cost = `every workspace then takes a full restore (about ${FULL_RESTORE_ROWS.toLocaleString("en-US")} Durable Object rows written of the free plan's 100,000 a day, spread over provisioning days, design 9.2 step 6)`;
  if (!base.live) return `KV snapshot.version is not set, so shipping snapshot ${snapshot} sets it: ${cost}. Pass --new-snapshot to accept that`;
  const head = `the build carries snapshot ${snapshot}, and KV snapshot.version is ${base.live}: ${cost}. `;
  if (!base.stored.includes(base.live)) {
    return head + `Snapshot ${base.live}'s files are not in the snapshot store (${shownPath(STORE_DIR)}), so no build can carry it again and a code-only deploy is not possible: pass --new-snapshot to accept the restores`;
  }
  const rebuild = base.deployed?.snapshotId === base.live ? "pnpm cf:build --reuse-deployed" : `pnpm cf:build --snapshot-from ${base.live}`;
  return head + `Rebuild with ${rebuild} for a code-only deploy, or pass --new-snapshot to accept the restores`;
}

/** A warning when deployed.json does not name the live KV snapshot (null when it does, or KV holds none). */
export function deployRecordWarning(live: string | null, deployed: DeployRecord | null): string | null {
  if (!live) return null;
  if (!deployed) return `nothing records which snapshot is deployed (${shownPath(DEPLOYED_FILE)}); KV snapshot.version is ${live}`;
  if (deployed.snapshotId === live) return null;
  return `${shownPath(DEPLOYED_FILE)} names snapshot ${deployed.snapshotId} (commit ${deployed.sha.slice(0, 12)}), but KV snapshot.version is ${live}: the record is stale (a manual KV change, a deploy from elsewhere or a hand-recorded id); the deploy compares with KV`;
}
