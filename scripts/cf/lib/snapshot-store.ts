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
//   commit's own bundled journal hash (a code-only redeploy across a migration is refused);
// - cf:deploy refuses a snapshot other than the deployed one unless --new-snapshot is passed, stores what it ships,
//   and records it in .scratch/cf-deploy/deployed.json and history.jsonl.
//
// The store holds vault ciphertext (under the deploy key, which never enters the repo or .scratch), revoked key
// hashes, fictional seed data and public stats: the same files apps/cf/generated holds. Directories are 0700 and
// files 0600, a store inside the repo must be gitignored, and a local-key snapshot is never stored (its key sits in
// .scratch). WEFT_CF_SNAPSHOT_STORE moves the store outside the worktree, so it can outlive it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { REPO_ROOT } from "./env-file";
import { LOCAL_FINGERPRINT_PREFIX } from "./vault-key";

/** The four files a snapshot is (apps/cf/generated, design 4.1). */
export const SNAPSHOT_FILES = ["snapshot-rich.sql.gz", "seed-rows.json.gz", "manifest.json", "stats.json"] as const;
export const STORE_DIR = process.env.WEFT_CF_SNAPSHOT_STORE ?? join(REPO_ROOT, ".scratch/snapshots");
export const DEPLOY_STATE_DIR = join(REPO_ROOT, ".scratch/cf-deploy");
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

/** What .scratch/cf-deploy/deployed.json records (and each line of history.jsonl). */
export interface DeployRecord { sha: string; snapshotId: string; vaultKeyFingerprint: string | null; buildDir: string; deployedAt: string }

const sha256File = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const hashes = (dir: string): Record<string, string> => Object.fromEntries(SNAPSHOT_FILES.map((f) => [f, sha256File(join(dir, f))]));

export function readManifest(dir: string): SnapshotManifestLike {
  const f = join(dir, "manifest.json");
  if (!existsSync(f)) throw new Error(`${dir} has no manifest.json`);
  return JSON.parse(readFileSync(f, "utf8")) as SnapshotManifestLike;
}

/**
 * Why a manifest cannot be stored or reused (empty when it can): a placeholder, no id, an id that does not recompute
 * from its digest and journal hash, a local-key seal, and, when given, a directory name or a journal hash it does not
 * match.
 */
export function manifestProblems(m: SnapshotManifestLike, o: { dirName?: string; journalHash?: string } = {}): string[] {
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
  return out;
}

/** Why `store` may not hold snapshots (null when it may): a store inside the repo must be gitignored. */
export function storeIgnoredProblem(store: string, repoRoot = REPO_ROOT): string | null {
  const rel = relative(repoRoot, store);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  try {
    execFileSync("git", ["-C", repoRoot, "check-ignore", "-q", join(store, "x", "manifest.json")], { stdio: "ignore" });
    return null;
  } catch {
    return `${rel || store} is inside the repo and not gitignored, so a stored snapshot (vault ciphertext) could be committed`;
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
export function storeSnapshot(genDir: string, o: { store?: string; sha?: string | null; now?: () => Date; repoRoot?: string } = {}): { id: string; dir: string; created: boolean } {
  const store = o.store ?? STORE_DIR;
  const ignored = storeIgnoredProblem(store, o.repoRoot ?? REPO_ROOT);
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
 * match its hash; the manifest must pass manifestProblems against the build commit's bundled journal hash.
 */
export function loadSnapshot(ref: string, o: { store?: string; journalHash: string }): { id: string; dir: string; sealed: boolean } {
  const store = o.store ?? STORE_DIR;
  const byId = SNAPSHOT_ID_RE.test(ref);
  const dir = byId ? join(store, ref) : ref;
  if (byId && !existsSync(dir)) {
    const ids = storedIds(store);
    throw new Error(`snapshot ${ref} is not in the store ${store} (stored: ${ids.length ? ids.join(", ") : "none"})`);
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
  const problems = manifestProblems(m, { journalHash: o.journalHash, ...(byId || seal ? { dirName: dir.split("/").filter(Boolean).at(-1)! } : {}) });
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

/** Rows a full restore of every workspace writes (design 9.2 step 6: three restores of 20,556 on day 1). */
export const FULL_RESTORE_ROWS = 61_668;

/**
 * Why cf:deploy may not ship `snapshot` (null when it may): a snapshot other than the deployed one, or any snapshot
 * while nothing records what is deployed, needs --new-snapshot, since it sets KV snapshot.version and every workspace
 * then takes a full restore.
 */
export function snapshotChangeRefusal(snapshot: string | null, deployed: DeployRecord | null, o: { newSnapshot: boolean }): string | null {
  if (!snapshot || o.newSnapshot) return null;
  if (deployed?.snapshotId === snapshot) return null;
  const cost = `every workspace then takes a full restore (about ${FULL_RESTORE_ROWS.toLocaleString("en-US")} Durable Object rows written of the free plan's 100,000 a day, spread over provisioning days, design 9.2 step 6)`;
  if (!deployed) {
    return `nothing records which snapshot is deployed (${DEPLOYED_FILE.replace(REPO_ROOT + "/", "")}), so shipping snapshot ${snapshot} may change KV snapshot.version: ${cost}. `
      + "Pass --new-snapshot to accept that, or record the deployed one with pnpm cf:deploy record <snapshot id> <commit> and rebuild with pnpm cf:build --reuse-deployed";
  }
  return `the build carries snapshot ${snapshot}, and ${deployed.snapshotId} is deployed (commit ${deployed.sha.slice(0, 12)}): ${cost}. `
    + "Rebuild with pnpm cf:build --reuse-deployed for a code-only deploy, or pass --new-snapshot to accept the restores";
}
