// The cf scripts' logic without the network (design 9.1 to 9.4 and 10): config rendering, idempotent resources with a
// read-only billing check, the build's size limits and import scan, the deploy refusals, and the budget findings.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fingerprint } from "../../../../packages/executor/src/vault/vault";
import { CfApiError, type CfApi } from "../../../../scripts/cf/lib/cf-api";
import { deployConfigs, observabilityProblems, PLACEHOLDER_IDS, readResources, readWranglerConfig, usesMcpPlaceholder, writeDeployConfigs, writeLocalConfigs } from "../../../../scripts/cf/lib/configs";
import { LOG_SECRET_SHAPES, scanEvents } from "../../../../scripts/cf/lib/log-scan";
import { MCP_ENTRY, MCP_PLACEHOLDER, mcpAlias, mergedTracks, TRACK_FILES } from "../../../../scripts/cf/lib/tracks";
import { readEnvValue } from "../../../../scripts/cf/lib/env-file";
import { scanImports } from "../../../../scripts/cf/lib/import-scan";
import { SNAPSHOT_STAND_INS, withSnapshotStandIns } from "../../../../scripts/cf/lib/core-scan";
import { ensureResources, NAMES } from "../../../../scripts/cf/resources";
import { buildDeployable, DEPLOY_ORIGIN, filesWithTestSitekey, parseUploadSize, sizeProblems, snapshotRef, TURNSTILE_TEST_SITEKEY, webBuildEnv, type BuildRecord } from "../../../../scripts/cf/build";
import { deployRecordWarning, FULL_RESTORE_ROWS, loadSnapshot, readDeployed, readHistory, recordDeploy, rollbackTarget, snapshotChangeRefusal, SNAPSHOT_FILES, storedIds, storeIgnoredProblem, storeSnapshot, type DeployRecord } from "../../../../scripts/cf/lib/snapshot-store";
import { TURNSTILE_TEST_SITEKEY as WEB_TEST_SITEKEY } from "../../../web/src/lib/hosted/flags";
import { deployConfigRefusals, deployRefusals, parseKvSnapshotRead, recordDeployed, rollbackArgs, rotationProblem } from "../../../../scripts/cf/deploy";
import { summarize, type BudgetData } from "../../../../scripts/cf/budget";
import { snapshotId, snapshotMemoryProblem, unrevokedSeedKeys, vaultFingerprint } from "../../../../scripts/cf/snapshot";
import { deferredWorlds, devVars, poolRestoreProblem, portInUse, turnstileVerifyUrl } from "../../../../scripts/cf/dev";
import { REPO } from "../support/config-files";
import { pdfRequestHeaders, receiptOcrFailure, receiptOcrMismatches, receiptOcrVerdict, SMOKE_PRINCIPAL, SMOKE_RECEIPT } from "../../../../scripts/cf/smoke";
import { FAKE_OCR_MIN_EDGE_PX, fakeReceiptReply } from "../support/fake-ocr";
import { imageSize, sniff, toBase64 } from "../../../../packages/cf-extras/src/bytes";
import { normalizeReceipt } from "../../../../packages/cf-extras/src/ocr";
import { OCR_MAX_EDGE_PX } from "../../../../packages/contracts/src/ext/cf-extras";
import { parseExtract } from "../../../../packages/core/src/expenses/store";

const dir = mkdtempSync(join(tmpdir(), "weft-cf-tools-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("config rendering", () => {
  it("fills the resource ids, the sitekey and the gateway account id, and keeps placeholders without resources", () => {
    const none = deployConfigs({ resources: null });
    expect((none.core.kv_namespaces as { id: string }[])[0]!.id).toBe(PLACEHOLDER_IDS.kv);
    expect((none.front.vars as Record<string, string>).TURNSTILE_SITEKEY).toBe(PLACEHOLDER_IDS.sitekey);
    const r = { version: 1 as const, kv: { CONFIG: "k".repeat(32) }, d1: { OPS: "d1-id" }, turnstile: { sitekey: "0x4AAA" }, updatedAt: "x" };
    const c = deployConfigs({ resources: r, accountId: "acct", assetsDir: "/tmp/out" });
    expect((c.core.kv_namespaces as { id: string }[])[0]!.id).toBe(r.kv.CONFIG);
    expect((c.front.kv_namespaces as { id: string }[])[0]!.id).toBe(r.kv.CONFIG);
    expect((c.core.d1_databases as { database_id: string }[])[0]!.database_id).toBe("d1-id");
    expect((c.front.vars as Record<string, string>).TURNSTILE_SITEKEY).toBe("0x4AAA");
    expect((c.core.vars as Record<string, string>).WEFT_AIG_ACCOUNT_ID).toBe("acct");
    // The local stand-in for OpenAI's speech endpoint is never part of what is deployed.
    expect(JSON.stringify(c.core)).not.toContain("OPENAI_STANDIN");
    expect((c.front.assets as { directory: string }).directory).toBe("/tmp/out");
    const f = join(dir, "resources.json");
    writeFileSync(f, JSON.stringify(r));
    expect(readResources(f)).toEqual(r);
    writeFileSync(f, "{}");
    expect(readResources(f)).toBeNull();
  });

  it("makes the local configs: fakes for AI, Vectorize, Browser Run and OpenAI's speech endpoint, everything else as deployed", () => {
    const p = writeLocalConfigs({ dir: join(dir, "local"), engine: "fake", origin: "http://localhost:5780", assetsDir: "/tmp/a", poolSize: 3 });
    const core = JSON.parse(readFileSync(p.core, "utf8")) as Record<string, unknown>;
    const front = JSON.parse(readFileSync(p.front, "utf8")) as Record<string, unknown>;
    expect(core).not.toHaveProperty("ai");
    expect(core).not.toHaveProperty("vectorize");
    expect(core).not.toHaveProperty("browser");
    expect((core.services as { binding: string }[]).map((s) => s.binding)).toEqual(["AI", "MEMVEC", "BROWSER", "OPENAI_STANDIN"]);
    expect(core.main).toMatch(/test\/support\/core-entry\.ts$/);
    expect(core.workflows).toEqual([{ name: "weft-reseed", binding: "RESEED", class_name: "ReseedWorkflow" }]);
    expect(core).toHaveProperty("queues");
    expect(core).toHaveProperty("images");
    expect((core.vars as Record<string, string>)).toMatchObject({ WEFT_LLM: "scripted", WEFT_POOL_SIZE: "3", WEFT_PUBLIC_ORIGIN: "http://localhost:5780" });
    expect((front.assets as { directory: string }).directory).toBe("/tmp/a");
    expect((front.vars as Record<string, string>).TURNSTILE_SITEKEY).toBe("1x00000000000000000000AA");
    const real = writeLocalConfigs({ dir: join(dir, "local2"), engine: "real", origin: "http://x", assetsDir: "/tmp/a" });
    expect((JSON.parse(readFileSync(real.core, "utf8")) as { main: string }).main).toMatch(/src\/core\/index\.ts$/);
  });

  it("keeps invocation logs (and so request headers) out of Workers Logs, with console logs and core traces on (design 10)", () => {
    type Obs = { enabled?: boolean; head_sampling_rate?: number; redact_query_string?: boolean; logs?: { enabled?: boolean; head_sampling_rate?: number; invocation_logs?: boolean }; traces?: { enabled?: boolean; head_sampling_rate?: number } };
    const rendered = deployConfigs({ resources: null });
    for (const name of ["core", "front"] as const) {
      const o = readWranglerConfig(name).observability as Obs;
      expect(o.enabled).toBe(true);
      expect(o.redact_query_string).toBe(true);
      expect(o.logs).toMatchObject({ enabled: true, invocation_logs: false });
      // wrangler samples a logs block without its own rate at 1, and the most specific setting wins.
      expect(o.logs!.head_sampling_rate).toBe(o.head_sampling_rate);
      expect(rendered[name].observability).toEqual(o);
      expect(observabilityProblems(name, rendered[name])).toEqual([]);
    }
    expect((readWranglerConfig("core").observability as Obs).traces).toEqual({ enabled: true, head_sampling_rate: 0.05 });
    expect(observabilityProblems("front", { observability: { enabled: true, head_sampling_rate: 0.2 } })).toEqual(["front: observability.logs.invocation_logs is not false, so Workers Logs would store every request's headers"]);
    expect(observabilityProblems("core", { observability: { enabled: true, head_sampling_rate: 0.5, logs: { enabled: true, invocation_logs: false } } })).toEqual(["core: observability.logs.head_sampling_rate differs from observability.head_sampling_rate"]);
    expect(observabilityProblems("core", { observability: { enabled: false } })).toEqual([]);
    expect(observabilityProblems("core", { observability: { logs: { enabled: false } } })).toEqual([]);
    // logs.enabled alone turns Workers Logs on (wrangler reads either flag as on), so the nested form is checked too.
    expect(observabilityProblems("front", { observability: { logs: { enabled: true } } })).toEqual([
      "front: observability.logs.invocation_logs is not false, so Workers Logs would store every request's headers",
      "front: observability.logs sets no head_sampling_rate and there is no top-level one, so every request is logged",
    ]);
    expect(observabilityProblems("core", { observability: { enabled: false, logs: { enabled: true, invocation_logs: true, head_sampling_rate: 0.2 } } })).toEqual(["core: observability.logs.invocation_logs is not false, so Workers Logs would store every request's headers"]);
    expect(observabilityProblems("core", { observability: { logs: { enabled: true, invocation_logs: false, head_sampling_rate: 0.2 } } })).toEqual([]);
    // cf:deploy reads the build's rendered configs and refuses invocation logs.
    const appsCf = join(dir, "deploy-cfg");
    mkdirSync(appsCf, { recursive: true });
    expect(deployConfigRefusals(appsCf)).toHaveLength(2);
    writeDeployConfigs(rendered, "deploy", appsCf);
    expect(deployConfigRefusals(appsCf)).toEqual([]);
    writeDeployConfigs({ ...rendered, front: { ...rendered.front, observability: { enabled: true, head_sampling_rate: 0.2 } } }, "deploy", appsCf);
    expect(deployConfigRefusals(appsCf)).toEqual(["front: observability.logs.invocation_logs is not false, so Workers Logs would store every request's headers"]);
    writeDeployConfigs({ ...rendered, core: { ...rendered.core, observability: { logs: { enabled: true, head_sampling_rate: 0.2 } } } }, "deploy", appsCf);
    expect(deployConfigRefusals(appsCf)).toEqual(["core: observability.logs.invocation_logs is not false, so Workers Logs would store every request's headers"]);
  });

  it("counts the credential shapes in Workers Logs events, a v1. session, grant or ctx token among them", () => {
    const tok = `v1.${"a".repeat(24)}.${"b".repeat(43)}`;
    const c = scanEvents([
      { $workers: { event: { request: { headers: { "x-weft-ctx": tok, cookie: `weft_session=${tok}` } } } } },
      { message: "{\"evt\":\"front.request\",\"path\":\"/api/v1/health\"}" },
      { message: "x-weft-proxy: [redacted]" },
    ]);
    expect(c.events).toBe(3);
    expect(Object.keys(c.shapes)).toEqual(LOG_SECRET_SHAPES.map((s) => s.name));
    expect(c.shapes["session, grant or ctx token (v1.)"]).toEqual({ events: 1, matches: 2 });
    expect(c.shapes["x-weft-* credential header with a value"]).toEqual({ events: 1, matches: 1 });
    expect(c.shapes["sk- provider key"]).toEqual({ events: 0, matches: 0 });
  });

  it("stands the @weft/mcp placeholder in only while cf3-agent's entry is absent", () => {
    const root = mkdtempSync(join(tmpdir(), "weft-cf-tracks-"));
    try {
      expect(mergedTracks(root)).toEqual({ merged: [], missing: ["cf1-db", "cf2-platform", "cf3-agent"] });
      expect(mcpAlias(root)).toEqual({ "@weft/mcp": join(root, MCP_PLACEHOLDER) });
      for (const f of Object.values(TRACK_FILES)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), ""); }
      expect(mergedTracks(root)).toEqual({ merged: ["cf1-db", "cf2-platform", "cf3-agent"], missing: [] });
      expect(mcpAlias(root)).toEqual({});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    // This checkout's own configs follow its apps/mcp.
    const core = deployConfigs({ resources: null }).core;
    expect(usesMcpPlaceholder(core)).toBe(!existsSync(join(REPO, MCP_ENTRY)));
  });
});

/** A fake account: lists, creates and the subscriptions read; records every call. */
function fakeAccount(o: { billingChanges?: boolean } = {}) {
  const calls: string[] = [];
  const state = { kv: [] as { id: string; title: string }[], d1: [] as { uuid: string; name: string }[], r2: [] as string[], queues: [] as string[], index: false, meta: [] as string[], gateways: [] as string[], widgets: [] as { sitekey: string; name: string; secret: string }[] };
  let subs = 0;
  const api: CfApi = {
    accountId: "acct",
    async get<T>(path: string): Promise<T> {
      calls.push(`GET ${path}`);
      if (path.includes("/subscriptions")) { subs += 1; return [{ id: "s1", rate_plan: { id: o.billingChanges && subs > 1 ? "paid" : "free" }, price: 0 }] as T; }
      if (path.includes("/storage/kv/namespaces")) return state.kv as T;
      if (path.includes("/d1/database")) return state.d1 as T;
      if (path.endsWith("/r2/buckets")) return { buckets: state.r2.map((name) => ({ name })) } as T;
      if (path.endsWith("/queues")) return state.queues.map((queue_name) => ({ queue_name })) as T;
      if (path.endsWith("/metadata_index/list")) return { metadataIndexes: state.meta.map((propertyName) => ({ propertyName })) } as T;
      if (path.includes("/vectorize/v2/indexes/")) { if (!state.index) throw new CfApiError(404, [], "not found"); return {} as T; }
      if (path.includes("/ai-gateway/gateways/")) { if (!state.gateways.includes(path.split("/").pop()!)) throw new CfApiError(404, [], "not found"); return {} as T; }
      if (path.includes("/challenges/widgets/")) return { secret: state.widgets[0]!.secret } as T;
      if (path.includes("/challenges/widgets")) return state.widgets.map(({ sitekey, name }) => ({ sitekey, name })) as T;
      throw new Error(`unexpected GET ${path}`);
    },
    async post<T>(path: string, body: unknown): Promise<T> {
      calls.push(`POST ${path}`);
      const b = body as Record<string, string>;
      if (path.endsWith("/storage/kv/namespaces")) { state.kv.push({ id: "kv1", title: b.title! }); return { id: "kv1" } as T; }
      if (path.endsWith("/d1/database")) { state.d1.push({ uuid: "d1-uuid", name: b.name! }); return { uuid: "d1-uuid" } as T; }
      if (path.endsWith("/r2/buckets")) { state.r2.push(b.name!); return {} as T; }
      if (path.endsWith("/queues")) { state.queues.push(b.queue_name!); return {} as T; }
      if (path.endsWith("/vectorize/v2/indexes")) { state.index = true; return {} as T; }
      if (path.endsWith("/metadata_index/create")) { state.meta.push((body as { propertyName: string }).propertyName); return {} as T; }
      if (path.endsWith("/ai-gateway/gateways")) { state.gateways.push(b.id!); return {} as T; }
      if (path.endsWith("/challenges/widgets")) { state.widgets.push({ sitekey: "0xSITE", name: b.name!, secret: "0xSECRET_" + "s".repeat(20) }); return { sitekey: "0xSITE", secret: state.widgets[0]!.secret } as T; }
      throw new Error(`unexpected POST ${path}`);
    },
    async put<T>(path: string): Promise<T> { calls.push(`PUT ${path}`); return {} as T; },
    async graphql<T>(): Promise<T> { throw new Error("no graphql here"); },
  };
  return { api, calls, state };
}

describe("pnpm cf:resources", () => {
  it("creates every resource once, then finds them all, and never prints the Turnstile secret or the gateway name", async () => {
    const acct = fakeAccount();
    const secretsFile = join(dir, "res.secrets.env");
    const resourcesFile = join(dir, "res.json");
    const lines: string[] = [];
    const first = await ensureResources(acct.api, { plan: false, secretsFile, resourcesFile, log: (l) => lines.push(l) });
    expect(first.steps.filter((s) => s.action === "create").map((s) => s.resource)).toEqual([
      `KV ${NAMES.kv}`, `D1 ${NAMES.d1}`, `R2 ${NAMES.r2}`, "Queue weft-jobs", "Queue weft-render", "Queue weft-dlq", `Vectorize ${NAMES.vectorize}`,
      "Vectorize metadata index gen", "Vectorize metadata index tainted", "Vectorize metadata index kind", "AI Gateway (secret name)", `Turnstile widget ${NAMES.turnstile}`,
    ]);
    expect(first.resources).toMatchObject({ kv: { CONFIG: "kv1" }, d1: { OPS: "d1-uuid" }, turnstile: { sitekey: "0xSITE" } });
    expect(JSON.parse(readFileSync(resourcesFile, "utf8"))).toMatchObject({ kv: { CONFIG: "kv1" } });
    const secret = readEnvValue(secretsFile, "TURNSTILE_SECRET")!;
    const gateway = readEnvValue(secretsFile, "WEFT_AIG_GATEWAY")!;
    expect(secret).toMatch(/^0xSECRET_/);
    expect(gateway).toMatch(/^weft-[0-9a-f]{12}$/);
    const printed = lines.join("\n") + JSON.stringify(first);
    expect(printed).not.toContain(secret);
    expect(printed).not.toContain(gateway);
    expect(acct.calls.filter((c) => c.includes("subscriptions"))).toHaveLength(2);

    const again = await ensureResources(acct.api, { plan: false, secretsFile, resourcesFile, log: () => undefined });
    expect(again.steps.filter((s) => s.action === "create")).toEqual([]);
  });

  it("only reads with --plan", async () => {
    const acct = fakeAccount();
    const r = await ensureResources(acct.api, { plan: true, secretsFile: join(dir, "plan.env"), resourcesFile: join(dir, "plan.json"), log: () => undefined });
    expect(acct.calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
    expect(r.resources).toBeNull();
    expect(readEnvValue(join(dir, "plan.env"), "WEFT_AIG_GATEWAY")).toBeNull();
  });

  it("stops when the subscriptions changed", async () => {
    const acct = fakeAccount({ billingChanges: true });
    await expect(ensureResources(acct.api, { plan: true, secretsFile: join(dir, "b.env"), resourcesFile: join(dir, "b.json"), log: () => undefined })).rejects.toThrow(/STOP/);
  });
});

describe("pnpm cf:build", () => {
  it("reads wrangler's upload size and holds the limits", () => {
    expect(parseUploadSize("Total Upload: 7027.79 KiB / gzip: 1429.41 KiB\n")).toEqual({ uploadKiB: 7027.79, gzipKiB: 1429.41 });
    expect(parseUploadSize("Total Upload: 1.50 MiB / gzip: 0.50 MiB")).toEqual({ uploadKiB: 1536, gzipKiB: 512 });
    expect(parseUploadSize("nothing")).toBeNull();
    expect(sizeProblems({ front: { uploadKiB: 40, gzipKiB: 12 }, core: { uploadKiB: 7000, gzipKiB: 1400 } })).toEqual([]);
    expect(sizeProblems({ front: { uploadKiB: 1024, gzipKiB: 1 }, core: { uploadKiB: 16 * 1024, gzipKiB: 1 } })).toHaveLength(2);
  });

  it("builds the web export with the resources' sitekey and the deployed origin, and finds the test sitekey in an export", () => {
    const resources = { version: 1 as const, kv: { CONFIG: "k" }, d1: { OPS: "d" }, turnstile: { sitekey: "0x4AAAAAAAweftsitekey" }, updatedAt: "t" };
    const withKey = webBuildEnv({ PATH: "/bin" }, { resources, publicOrigin: DEPLOY_ORIGIN });
    expect(withKey).toMatchObject({ PATH: "/bin", WEFT_STATIC_EXPORT: "1", NEXT_PUBLIC_WEFT_HOSTED: "1", WEFT_PUBLIC_ORIGIN: "https://weft.nitish-ratakonda.workers.dev", NEXT_PUBLIC_WEFT_TURNSTILE_SITEKEY: "0x4AAAAAAAweftsitekey" });
    // Without resources the sitekey never comes from the shell: the export falls back to the test sitekey.
    const without = webBuildEnv({ NEXT_PUBLIC_WEFT_TURNSTILE_SITEKEY: "from-the-shell" }, { resources: null, publicOrigin: DEPLOY_ORIGIN });
    expect(without).not.toHaveProperty("NEXT_PUBLIC_WEFT_TURNSTILE_SITEKEY");
    expect(without.WEFT_PUBLIC_ORIGIN).toBe(DEPLOY_ORIGIN);
    // The shell's fallback is the key the scan looks for.
    expect(TURNSTILE_TEST_SITEKEY).toBe(WEB_TEST_SITEKEY);
    const out = join(dir, "export");
    mkdirSync(join(out, "_next/static/chunks"), { recursive: true });
    writeFileSync(join(out, "index.html"), "<!doctype html><p>Weft</p>");
    writeFileSync(join(out, "_next/static/chunks/a.js"), `const k="0x4AAAAAAAweftsitekey";`);
    writeFileSync(join(out, "favicon.png"), TURNSTILE_TEST_SITEKEY);
    expect(filesWithTestSitekey(out)).toEqual([]);
    writeFileSync(join(out, "_next/static/chunks/b.js"), `const k="${TURNSTILE_TEST_SITEKEY}";`);
    expect(filesWithTestSitekey(out)).toEqual(["_next/static/chunks/b.js"]);
    expect(filesWithTestSitekey(join(dir, "no-export"))).toEqual([]);
  });

  it("finds node:fs and friends reachable from the entry, through dynamic imports, with the chain", () => {
    const meta = {
      inputs: {
        "src/core/index.ts": { imports: [{ path: "src/core/lazy.ts", kind: "dynamic-import" }, { path: "cloudflare:workers", kind: "import-statement", external: true }] },
        "src/core/lazy.ts": { imports: [{ path: "../api/assemble.ts", kind: "import-statement" }] },
        "../api/assemble.ts": { imports: [{ path: "node:fs", kind: "import-statement", external: true }, { path: "node:crypto", kind: "import-statement", external: true }] },
        "src/front/index.ts": { imports: [{ path: "node:net", kind: "import-statement", external: true }] },
      },
    };
    const r = scanImports(meta, (p) => p === "src/core/index.ts");
    expect(r.reachable).toEqual([{ module: "node:fs", chain: ["src/core/index.ts", "src/core/lazy.ts", "../api/assemble.ts"] }]);
    expect(r.inputs).toBe(3);
  });

  it("bundles for the scan without a snapshot: stand-ins only for the missing files, removed afterwards", () => {
    const gen = join(dir, "generated");
    mkdirSync(gen, { recursive: true });
    writeFileSync(join(gen, "manifest.json"), "{\"real\":true}\n");
    const seen = withSnapshotStandIns(gen, () => Object.keys(SNAPSHOT_STAND_INS).filter((f) => existsSync(join(gen, f))));
    expect(seen.sort()).toEqual(["manifest.json", "seed-rows.json.gz", "snapshot-rich.sql.gz"]);
    expect(existsSync(join(gen, "snapshot-rich.sql.gz"))).toBe(false);
    expect(existsSync(join(gen, "seed-rows.json.gz"))).toBe(false);
    expect(readFileSync(join(gen, "manifest.json"), "utf8")).toBe("{\"real\":true}\n");
    // Removed on a throw as well.
    expect(() => withSnapshotStandIns(gen, () => { throw new Error("dry run failed"); })).toThrow(/dry run failed/);
    expect(existsSync(join(gen, "seed-rows.json.gz"))).toBe(false);
  });

  it("lets through only the named third-party reach: puppeteer's guarded dynamic fs/promises, never a static one or Weft's", () => {
    const util = "../../node_modules/.pnpm/@cloudflare+puppeteer@1.4.0/node_modules/@cloudflare/puppeteer/lib/esm/puppeteer/common/util.js";
    const meta = (kind: string, importer = util) => ({
      inputs: {
        "src/core/index.ts": { imports: [{ path: importer, kind: "dynamic-import" }] },
        [importer]: { imports: [{ path: "fs/promises", kind, external: true }] },
      },
    });
    expect(scanImports(meta("dynamic-import"), (p) => p === "src/core/index.ts").reachable).toEqual([]);
    expect(scanImports(meta("import-statement"), (p) => p === "src/core/index.ts").reachable.map((x) => x.module)).toEqual(["fs/promises"]);
    expect(scanImports(meta("dynamic-import", "../../packages/cf-extras/src/pdf.ts"), (p) => p === "src/core/index.ts").reachable.map((x) => x.module)).toEqual(["fs/promises"]);
  });
});

describe("pnpm cf:deploy", () => {
  const key = "a".repeat(64);
  const good: BuildRecord = {
    sha: "f".repeat(40), dirty: false, dir: "/x", createdAt: "t", placeholders: { snapshot: false, web: false, resources: false, mcp: false, sitekey: false },
    sizes: { front: { uploadKiB: 40, gzipKiB: 12 }, core: { uploadKiB: 7000, gzipKiB: 1400 } }, importScan: { reachable: [], inputs: 1 },
    snapshot: { id: "snap", vaultKeyFingerprint: vaultFingerprint(key), memoryHead: "a".repeat(40) }, deployable: true,
  };
  it("deploys only a complete build sealed with the deploy vault key", () => {
    expect(deployRefusals(good, key)).toEqual([]);
    expect(buildDeployable(good)).toBe(true);
    expect(deployRefusals({ ...good, placeholders: { snapshot: true, web: true, resources: true, mcp: true, sitekey: true } }, key)).toHaveLength(5);
    // A build record from before the MCP and sitekey placeholders existed is refused for both.
    const old = deployRefusals({ ...good, placeholders: { snapshot: false, web: false, resources: false } as BuildRecord["placeholders"] }, key);
    expect(old).toHaveLength(2);
    expect(old.join("\n")).toMatch(/@weft\/mcp placeholder[\s\S]*always-pass test sitekey/);
    expect(buildDeployable({ ...good, placeholders: { snapshot: false, web: false, resources: false, mcp: false } as BuildRecord["placeholders"] })).toBe(false);
    expect(deployRefusals({ ...good, dirty: true }, key)).toHaveLength(1);
    expect(deployRefusals(good, "b".repeat(64))).toEqual(["the snapshot was sealed with another vault key (pnpm cf:build --deploy-snapshot)"]);
    expect(deployRefusals({ ...good, snapshot: { ...good.snapshot, id: "s", vaultKeyFingerprint: "local:" + vaultFingerprint(key) } }, key)).toHaveLength(1);
    expect(deployRefusals(good, null)).toHaveLength(1);
  });

  it("refuses a build whose web export carries Turnstile's always-pass test sitekey", () => {
    const testKey = { ...good, placeholders: { ...good.placeholders, sitekey: true } };
    expect(buildDeployable(testKey)).toBe(false);
    expect(deployRefusals(testKey, key)).toEqual(["the web export carries Turnstile's always-pass test sitekey, which the deployed widget's secret rejects (pnpm cf:resources, then pnpm cf:build)"]);
  });

  it("refuses a build whose import scan reached node:fs, node:child_process or node:net (design 6.4)", () => {
    const scanned = { ...good, importScan: { reachable: [{ module: "node:fs", chain: ["src/core/index.ts", "../../packages/executor/src/index.ts"] }], inputs: 9 } };
    expect(buildDeployable(scanned)).toBe(false);
    expect(deployRefusals(scanned, key)).toEqual(["the import scan reached node:fs from the weft-core entry (design 6.4) via src/core/index.ts -> ../../packages/executor/src/index.ts"]);
  });

  it("refuses a snapshot without company memory, and the snapshot script refuses to write one", () => {
    const empty = { ...good, snapshot: { ...good.snapshot, memoryHead: null } };
    expect(buildDeployable(empty)).toBe(false);
    expect(deployRefusals(empty, key)).toHaveLength(1);
    expect(snapshotMemoryProblem({ memoryHead: "a".repeat(40), memory: { objects: 150, commits: 36, refs: 1 } })).toBeNull();
    expect(snapshotMemoryProblem({ memoryHead: null, memory: { objects: 0, commits: 0, refs: 0 } })).toMatch(/no company memory/);
    expect(snapshotMemoryProblem({ memoryHead: "a".repeat(40), memory: { objects: 0, commits: 0, refs: 1 } })).toMatch(/mem_objects 0/);
    expect(snapshotMemoryProblem({ memoryHead: "a".repeat(40) })).toMatch(/no company memory/);
  });

  it("refuses a snapshot whose seed rows hold an API key that is not revoked", () => {
    const columns = ["id", "company_id", "principal_id", "prefix", "hash", "label", "scope", "surface", "created_at", "revoked_at"];
    const row = (rowid: number, id: string, revoked: string | null) => [rowid, id, "cmp_larkspur", "usr_dana", "wk_x", "h", "demo", "admin", "api", "2026-10-26T15:30:00.000Z", revoked];
    expect(unrevokedSeedKeys({ api_keys: { columns, rowid: true, rows: [row(1, "key_0001", "2026-10-26T15:30:00.000Z"), row(2, "key_0002", "2026-10-26T15:30:00.000Z")] } })).toEqual([]);
    expect(unrevokedSeedKeys({ api_keys: { columns, rowid: true, rows: [row(1, "key_0001", "2026-10-26T15:30:00.000Z"), row(2, "key_0002", null)] } })).toEqual(["key_0002"]);
    expect(unrevokedSeedKeys({ api_keys: { columns, rowid: false, rows: [row(1, "key_0001", null).slice(1)] } })).toEqual(["key_0001"]);
    expect(unrevokedSeedKeys({ workers: { columns: ["id"], rowid: true, rows: [] } })).toEqual([]);
    expect(() => unrevokedSeedKeys({ api_keys: { columns: ["id"], rowid: true, rows: [] } })).toThrow(/revoked_at/);
  });

  it("calls only a snapshot sealed with a deploy key deployable in the build record", () => {
    expect(buildDeployable({ ...good, snapshot: { ...good.snapshot, vaultKeyFingerprint: "local:" + vaultFingerprint(key) } })).toBe(false);
    expect(buildDeployable({ ...good, snapshot: { ...good.snapshot, vaultKeyFingerprint: null } })).toBe(false);
  });

  it("fingerprints the vault key exactly as the vault does", () => {
    expect(vaultFingerprint(key)).toBe(fingerprint(key));
    expect(snapshotId("d", "j")).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("the sealed snapshot store (cf:build and cf:deploy)", () => {
  const J = "a".repeat(64);
  /** A fake sealed snapshot in its own directory: small files, an id that recomputes from its digest and journal hash. */
  function sealed(name: string, o: { digest?: string; journalHash?: string; fingerprint?: string; placeholder?: boolean; bytes?: string } = {}): { dir: string; id: string } {
    const d = join(dir, "snap-src", name);
    mkdirSync(d, { recursive: true });
    const digest = o.digest ?? `digest-${name}`;
    const journalHash = o.journalHash ?? J;
    const id = snapshotId(digest, journalHash);
    writeFileSync(join(d, "snapshot-rich.sql.gz"), o.bytes ?? `chunks of ${name}`);
    writeFileSync(join(d, "seed-rows.json.gz"), `seed rows of ${name}`);
    writeFileSync(join(d, "manifest.json"), JSON.stringify({ version: 1, journalHash, digest, ...(o.placeholder ? { placeholder: true } : {}), extra: { snapshotId: id, vaultKeyFingerprint: o.fingerprint ?? "fp_0123456789ab", createdAt: "2026-10-25T03:00:00Z" } }));
    writeFileSync(join(d, "stats.json"), "{}\n");
    return { dir: d, id };
  }
  const mode = (p: string) => statSync(p).mode & 0o777;

  it("keeps a deploy-sealed snapshot under its id, private and whole, and never overwrites it", () => {
    const store = join(dir, "store-1");
    const a = sealed("a");
    const r = storeSnapshot(a.dir, { store, sha: "d68ad880e6c8", now: () => new Date("2026-10-25T03:10:00Z") });
    expect(r).toEqual({ id: a.id, dir: join(store, a.id), created: true });
    expect(mode(store)).toBe(0o700);
    expect(mode(r.dir)).toBe(0o700);
    for (const f of [...SNAPSHOT_FILES, "seal.json"]) expect(mode(join(r.dir, f))).toBe(0o600);
    const seal = JSON.parse(readFileSync(join(r.dir, "seal.json"), "utf8")) as { id: string; sha: string; journalHash: string; vaultKeyFingerprint: string; files: Record<string, string> };
    expect(seal).toMatchObject({ id: a.id, sha: "d68ad880e6c8", journalHash: J, vaultKeyFingerprint: "fp_0123456789ab", sealedAt: "2026-10-25T03:10:00.000Z" });
    expect(Object.keys(seal.files)).toEqual([...SNAPSHOT_FILES]);
    // The same bytes again: nothing to do. Other bytes under the same id: refused, the stored copy untouched.
    expect(storeSnapshot(a.dir, { store }).created).toBe(false);
    writeFileSync(join(a.dir, "snapshot-rich.sql.gz"), "other bytes");
    expect(() => storeSnapshot(a.dir, { store })).toThrow(/already holds snapshot .* never overwritten/);
    expect(readFileSync(join(r.dir, "snapshot-rich.sql.gz"), "utf8")).toBe("chunks of a");
    expect(storedIds(store)).toEqual([a.id]);
  });

  it("refuses to store a local-key, placeholder or inconsistent snapshot, or into a store git would commit", () => {
    const store = join(dir, "store-2");
    expect(() => storeSnapshot(sealed("local", { fingerprint: "local:fp_0123456789ab" }).dir, { store })).toThrow(/local vault key/);
    expect(() => storeSnapshot(sealed("ph", { placeholder: true }).dir, { store })).toThrow(/placeholder/);
    const bad = sealed("bad");
    const m = JSON.parse(readFileSync(join(bad.dir, "manifest.json"), "utf8")) as { digest: string };
    writeFileSync(join(bad.dir, "manifest.json"), JSON.stringify({ ...m, digest: "edited" }));
    expect(() => storeSnapshot(bad.dir, { store })).toThrow(/does not recompute/);
    expect(storedIds(store)).toEqual([]);
    // A gitignored directory in this repo, or one in no git work tree, may hold snapshots; a directory in this repo
    // that is not ignored is refused before anything is written.
    expect(storeIgnoredProblem(join(REPO, ".scratch/snapshots"))).toBeNull();
    expect(storeIgnoredProblem(join(dir, "anywhere", "deeper"))).toBeNull();
    const tracked = join(REPO, "scripts/cf/snapshot-store-test");
    expect(storeIgnoredProblem(tracked)).toMatch(/not gitignored/);
    expect(() => storeSnapshot(sealed("c").dir, { store: tracked })).toThrow(/not gitignored/);
    expect(existsSync(tracked)).toBe(false);
    // So is one in another checkout (WEFT_CF_SNAPSHOT_STORE pointed at the main checkout, say), checked in that work
    // tree: before 2026-10-25 anything outside this repo passed, and a `git add -A` there would commit the ciphertext.
    const other = join(dir, "other-checkout");
    mkdirSync(other, { recursive: true });
    execFileSync("git", ["init", "-q", other]);
    const there = join(other, "cf-snapshots");
    expect(storeIgnoredProblem(there)).toMatch(/inside the git work tree .*other-checkout and not gitignored there/);
    expect(() => storeSnapshot(sealed("d").dir, { store: there })).toThrow(/not gitignored there/);
    expect(existsSync(there)).toBe(false);
    writeFileSync(join(other, ".gitignore"), "cf-snapshots/\n");
    expect(storeIgnoredProblem(there)).toBeNull();
  });

  it("reuses a stored snapshot by id or directory only when every file, the id, the key and the journal hash hold", () => {
    const store = join(dir, "store-3");
    const a = sealed("reuse");
    const { dir: storedDir } = storeSnapshot(a.dir, { store });
    const V = 1;
    expect(loadSnapshot(a.id, { store, journalHash: J, snapshotVersion: V })).toEqual({ id: a.id, dir: storedDir, sealed: true });
    expect(loadSnapshot(storedDir, { store, journalHash: J, snapshotVersion: V })).toMatchObject({ id: a.id, sealed: true });
    // The older form: a directory of the four files without a seal (as .scratch/snapshot-f66999a3 is).
    const loose = sealed("loose");
    expect(loadSnapshot(loose.dir, { store, journalHash: J, snapshotVersion: V })).toEqual({ id: loose.id, dir: loose.dir, sealed: false });
    expect(() => loadSnapshot("0123456789abcdef", { store, journalHash: J, snapshotVersion: V })).toThrow(new RegExp(`not in the store .*stored: ${a.id}`));
    // A migration since the snapshot was built: a code-only redeploy is refused.
    expect(() => loadSnapshot(a.id, { store, journalHash: "b".repeat(64), snapshotVersion: V })).toThrow(/journal hash .*a migration in between/);
    // A commit that bumps packages/db SNAPSHOT_VERSION without a migration: the restore would refuse the old format.
    expect(() => loadSnapshot(a.id, { store, journalHash: J, snapshotVersion: 2 })).toThrow(/format version 1, and this commit restores only version 2 .*build a new snapshot/);
    expect(() => loadSnapshot(sealed("lk", { fingerprint: "local:fp_0123456789ab" }).dir, { store, journalHash: J, snapshotVersion: V })).toThrow(/local vault key/);
    const gone = sealed("gone");
    rmSync(join(gone.dir, "seed-rows.json.gz"));
    expect(() => loadSnapshot(gone.dir, { store, journalHash: J, snapshotVersion: V })).toThrow(/has no seed-rows\.json\.gz/);
    // A byte changed after it was stored.
    writeFileSync(join(storedDir, "snapshot-rich.sql.gz"), "flipped");
    expect(() => loadSnapshot(a.id, { store, journalHash: J, snapshotVersion: V })).toThrow(/snapshot-rich\.sql\.gz no longer match/);
  });

  it("picks the snapshot to reuse from the flags and the deploy record", () => {
    const deployed: DeployRecord = { sha: "d68ad880e6c8", snapshotId: "fcd265e1beb22381", vaultKeyFingerprint: "fp_f08504db2046", buildDir: "/x", deployedAt: "2026-10-25T03:20:00Z" };
    expect(snapshotRef({ from: null, reuseDeployed: false, deploySnapshot: true }, deployed)).toBeNull();
    expect(snapshotRef({ from: null, reuseDeployed: true, deploySnapshot: false }, deployed)).toBe("fcd265e1beb22381");
    expect(snapshotRef({ from: "fcd265e1beb22381", reuseDeployed: false, deploySnapshot: false }, null)).toBe("fcd265e1beb22381");
    expect(() => snapshotRef({ from: null, reuseDeployed: true, deploySnapshot: false }, null)).toThrow(/nothing records which snapshot is deployed/);
    expect(() => snapshotRef({ from: "x", reuseDeployed: false, deploySnapshot: true }, null)).toThrow(/--deploy-snapshot seals a new snapshot/);
    expect(() => snapshotRef({ from: "x", reuseDeployed: true, deploySnapshot: false }, deployed)).toThrow(/not both/);
  });

  it("refuses to change the live KV snapshot without --new-snapshot, and records each deploy", () => {
    const deployed: DeployRecord = { sha: "d68ad880e6c8aaaa", snapshotId: "fcd265e1beb22381", vaultKeyFingerprint: "fp_f08504db2046", buildDir: "/b", deployedAt: "2026-10-25T03:20:00Z" };
    const O = "fcd265e1beb22381", N = "26e43049f3ba15af";
    const no = { newSnapshot: false };
    expect(snapshotChangeRefusal(O, { live: O, deployed, stored: [O] }, no)).toBeNull();
    const other = snapshotChangeRefusal(N, { live: O, deployed, stored: [O] }, no)!;
    expect(other).toContain(`the build carries snapshot ${N}, and KV snapshot.version is ${O}`);
    expect(other).toContain(`${FULL_RESTORE_ROWS.toLocaleString("en-US")} Durable Object rows`);
    expect(other).toContain("pnpm cf:build --reuse-deployed");
    expect(snapshotChangeRefusal(N, { live: O, deployed, stored: [O] }, { newSnapshot: true })).toBeNull();
    // A manual KV rollback to O left deployed.json naming N: a --reuse-deployed build of N matches the record but not
    // KV, and is refused (before 2026-10-25 it passed and KV flipped back to N unasked). The way out reuses O itself.
    const stale = { ...deployed, snapshotId: N };
    const flip = snapshotChangeRefusal(N, { live: O, deployed: stale, stored: [O, N] }, no)!;
    expect(flip).toContain(`KV snapshot.version is ${O}`);
    expect(flip).toContain(`pnpm cf:build --snapshot-from ${O}`);
    expect(flip).not.toContain("--reuse-deployed");
    expect(deployRecordWarning(O, stale)).toMatch(new RegExp(`names snapshot ${N} .*KV snapshot.version is ${O}: the record is stale`));
    expect(deployRecordWarning(O, deployed)).toBeNull();
    expect(deployRecordWarning(O, null)).toMatch(/nothing records which snapshot is deployed/);
    expect(deployRecordWarning(null, deployed)).toBeNull();
    // KV holds what the record says even when the record is stale or missing: a code-only deploy passes.
    expect(snapshotChangeRefusal(O, { live: O, deployed: stale, stored: [] }, no)).toBeNull();
    expect(snapshotChangeRefusal(O, { live: O, deployed: null, stored: [] }, no)).toBeNull();
    // The live snapshot's files are in no store (fcd265e1's, wiped on 2026-10-24): --reuse-deployed cannot work, so it
    // is not offered, and --new-snapshot is the only way through.
    const lost = snapshotChangeRefusal(N, { live: O, deployed, stored: [N] }, no)!;
    expect(lost).toMatch(new RegExp(`Snapshot ${O}'s files are not in the snapshot store .*a code-only deploy is not possible: pass --new-snapshot`));
    expect(lost).not.toContain("--reuse-deployed");
    expect(snapshotChangeRefusal(N, { live: null, deployed: null, stored: [] }, no)).toMatch(/KV snapshot.version is not set, so shipping snapshot .* sets it/);
    expect(snapshotChangeRefusal(N, { live: null, deployed: null, stored: [] }, { newSnapshot: true })).toBeNull();
    // What `wrangler kv key get` answered: an id, a 404 (the key is not set), or a failure the gate never guesses past.
    expect(parseKvSnapshotRead({ status: 0, stdout: `${O}`, stderr: "" })).toBe(O);
    expect(parseKvSnapshotRead({ status: 1, stdout: "", stderr: "X [ERROR] Failed to fetch https://api.cloudflare.com/client/v4/accounts/a/storage/kv/namespaces/n/values/snapshot.version - 404: Not Found" })).toBeNull();
    expect(() => parseKvSnapshotRead({ status: 1, stdout: "", stderr: "X [ERROR] Authentication error [code: 10000]" })).toThrow(/could not read KV snapshot.version: .*Authentication error/);
    expect(() => parseKvSnapshotRead({ status: 0, stdout: "placeholder", stderr: "" })).toThrow(/not a 16-hex snapshot id/);
    const file = join(dir, "cf-deploy", "deployed.json");
    expect(readDeployed(file)).toBeNull();
    recordDeploy(deployed, { file });
    recordDeploy({ ...deployed, snapshotId: N, deployedAt: "2026-10-26T00:00:00Z" }, { file });
    expect(readDeployed(file)).toMatchObject({ snapshotId: N });
    const lines = readFileSync(join(dir, "cf-deploy", "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as DeployRecord);
    expect(lines.map((l) => l.snapshotId)).toEqual([O, N]);
    expect(readHistory(join(dir, "cf-deploy", "history.jsonl")).map((l) => l.snapshotId)).toEqual([O, N]);
    expect(mode(file)).toBe(0o600);
    // A deploy made before the record existed is recorded by hand, and only with the id KV holds: a mistyped id never
    // becomes the record a later --reuse-deployed or rollback trusts.
    const boot = join(dir, "cf-deploy-2", "deployed.json");
    expect(recordDeployed([O, "d68ad880e6c8"], { live: O, file: boot })).toContain(`recorded snapshot ${O}`);
    expect(readDeployed(boot)).toMatchObject({ snapshotId: O, sha: "d68ad880e6c8", via: "record" });
    expect(() => recordDeployed([N, "d68ad880e6c8"], { live: O, file: boot })).toThrow(new RegExp(`holds ${O}, not ${N}`));
    expect(() => recordDeployed([O, "d68ad880e6c8"], { live: null, file: boot })).toThrow(/is not set/);
    expect(() => recordDeployed(["fcd265e1", "d68ad880e6c8"], { live: O, file: boot })).toThrow(/usage/);
  });

  it("rolls back to the snapshot the earlier deploy set, and refuses when nothing says which that is", () => {
    const rec = (snapshotId: string, sha: string, via?: DeployRecord["via"]): DeployRecord => ({ sha, snapshotId, vaultKeyFingerprint: null, buildDir: "", deployedAt: "t", ...(via ? { via } : {}) });
    const O = rec("fcd265e1beb22381", "d68ad880e6c8", "record"), X = rec("0123456789abcdef", "9d608de00000");
    // Tomorrow's deploy of X fails conformance: the rollback puts O back in KV and in deployed.json, so the rolled-back
    // weft-core's restores match KV (no restore loop) and the next --reuse-deployed build carries O, not X.
    expect(rollbackTarget([O, X], null)).toBe(O);
    expect(() => rollbackTarget([X], null)).toThrow(/no deploy before the current one.*pass --snapshot <id>/);
    expect(() => rollbackTarget([], null)).toThrow(/pass --snapshot <id>/);
    expect(() => rollbackTarget([O, X, { ...O, via: "rollback" }], null)).toThrow(/itself a rollback.*pass --snapshot <id>/);
    expect(rollbackTarget([O, X], "fcd265e1beb22381")).toBe(O);
    expect(rollbackTarget([X], "fcd265e1beb22381")).toMatchObject({ snapshotId: "fcd265e1beb22381", sha: "unknown" });
    expect(() => rollbackTarget([O, X], "fcd265e1")).toThrow(/16-hex/);
    expect(rollbackArgs(["c1", "f1"])).toEqual({ core: "c1", front: "f1", snapshot: null });
    expect(rollbackArgs(["c1", "--snapshot", "fcd265e1beb22381", "f1"])).toEqual({ core: "c1", front: "f1", snapshot: "fcd265e1beb22381" });
    expect(() => rollbackArgs(["c1"])).toThrow(/usage/);
  });

  it("rotates one generated secret, never the vault key or a secret made elsewhere", () => {
    expect(rotationProblem("WEFT_PROXY_SECRET")).toBeNull();
    expect(rotationProblem("WEFT_CTX_SECRET")).toBeNull();
    expect(rotationProblem("WEFT_VAULT_KEY")).toMatch(/seals every stored snapshot/);
    expect(rotationProblem("TURNSTILE_SECRET")).toMatch(/not generated here/);
    expect(rotationProblem("OPENAI_API_KEY")).toMatch(/not generated here/);
    expect(rotationProblem(undefined)).toMatch(/usage: .*WEFT_PROXY_SECRET/);
    expect(rotationProblem(undefined)).not.toMatch(/WEFT_VAULT_KEY/);
  });
});

describe("pnpm cf:smoke", () => {
  const PNG_1PX = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  const ask = (png: Uint8Array) => ({ messages: [{ role: "user", content: [{ type: "text", text: "read" }, { type: "image_url", image_url: { url: `data:image/png;base64,${toBase64(png)}` } }] }] });

  it("uploads a legible receipt that the OCR path reads whole, where the old 1x1 PNG read as no extract at all", () => {
    const png = new Uint8Array(readFileSync(SMOKE_RECEIPT.file));
    expect(sniff(png)).toBe("png");
    const size = imageSize(png)!;
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(FAKE_OCR_MIN_EDGE_PX);
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(OCR_MAX_EDGE_PX);
    expect(png.byteLength).toBeLessThan(32 * 1024);
    // The local stand-in reads the fixture, and reads the 1x1 PNG as the real model did on 2026-10-24: all nulls,
    // which the write-back stores and GET /v1/expenses/:id (parseExtract) reports as no extract.
    expect(normalizeReceipt(fakeReceiptReply(ask(png)))).toMatchObject({ totalCents: 1062, date: "2026-10-20" });
    const blank = normalizeReceipt(fakeReceiptReply(ask(PNG_1PX)));
    expect(blank).toEqual({ merchant: null, date: null, totalCents: null, currency: null, confidence: 0 });
    expect(parseExtract(JSON.stringify({ ...blank, source: "ocr", read: true }))).toBeNull();
  });

  it("fails the OCR check as soon as the write-back is in the trail without an extract, and notes a misread total", () => {
    const writeBack = { command: "expenses.attach_receipt_extract" };
    expect(receiptOcrVerdict({ receiptExtract: null, trail: [{ command: "expenses.submit" }] })).toEqual({ state: "waiting" });
    expect(receiptOcrVerdict({ receiptExtract: null })).toEqual({ state: "waiting" });
    expect(receiptOcrVerdict({ receiptExtract: null, trail: [{ command: "expenses.submit" }, writeBack] })).toEqual({ state: "unreadable", failedRead: false, summary: null });
    const read = { totalCents: 1062, date: "2026-10-20", merchant: "Smoke Cafe" };
    expect(receiptOcrVerdict({ receiptExtract: read, trail: [writeBack] })).toEqual({ state: "read", extract: read });
    expect(receiptOcrMismatches(read)).toEqual([]);
    expect(receiptOcrMismatches({ totalCents: 1026, date: "2026-10-02" })).toEqual(["total 1026 cents, the receipt prints 1062", "date 2026-10-02, the receipt prints 2026-10-20"]);
  });

  it("tells a failed OCR read (no extract written back) from a model that read no total or date", () => {
    // attachReceiptExtract's summary: "(unreadable)" only when the job wrote back no extract, as after OCR_UNSUPPORTED
    // (the Images binding could not prepare the upload) or OCR_UNREADABLE (the reply held no JSON).
    const failed = receiptOcrVerdict({ receiptExtract: null, trail: [{ command: "expenses.attach_receipt_extract", summary: "Receipt extract for exp_0042: attached (unreadable)" }] });
    expect(failed).toEqual({ state: "unreadable", failedRead: true, summary: "Receipt extract for exp_0042: attached (unreadable)" });
    const failLine = receiptOcrFailure("exp_0042", failed as Extract<typeof failed, { state: "unreadable" }>);
    expect(failLine).toMatch(/the OCR read itself failed.*Images binding.*reply held no JSON.*D1 weft-ops jobs \(attached:<code>\)/);
    expect(failLine).not.toMatch(/the model read no total or date/);
    const blank = receiptOcrVerdict({ receiptExtract: null, trail: [{ command: "expenses.attach_receipt_extract", summary: "Receipt extract for exp_0042: attached" }] });
    expect(blank).toEqual({ state: "unreadable", failedRead: false, summary: "Receipt extract for exp_0042: attached" });
    expect(receiptOcrFailure("exp_0042", blank as Extract<typeof blank, { state: "unreadable" }>)).toMatch(/the model read no total or date from the receipt/);
  });

  it("sends the hosted PDF request as Dana, signed over GET and its path", async () => {
    const calls: [string, string][] = [];
    const sign = { smoke: async (method: string, path: string) => { calls.push([method, path]); return `sig:${method}:${path}`; } };
    const path = "/api/_hosted/pdf/offer_letter/doc_0007";
    expect(await pdfRequestHeaders(sign, path)).toEqual({ "x-weft-smoke": `sig:GET:${path}`, "x-weft-principal": "usr_dana" });
    expect(SMOKE_PRINCIPAL).toBe("usr_dana");
    expect(calls).toEqual([["GET", path]]);
  });
});

describe("pnpm cf:budget", () => {
  const data: BudgetData = {
    workers: [
      { dimensions: { scriptName: "weft", status: "success" }, sum: { requests: 900, errors: 0, subrequests: 0 }, quantiles: { cpuTimeP50: 600, cpuTimeP99: 2400 } },
      { dimensions: { scriptName: "weft-core", status: "success" }, sum: { requests: 10, errors: 0, subrequests: 0 }, quantiles: { cpuTimeP50: 300, cpuTimeP99: 900 } },
    ],
    objects: [{ dimensions: { namespaceId: "n1" }, sum: { cpuTime: 12_000_000, rowsRead: 50_000, rowsWritten: 3_000, exceededCpuErrors: 0, exceededMemoryErrors: 0 } }],
    gateway: [{ dimensions: { gateway: "weft-x", provider: "openai" }, count: 10, sum: { cost: 0.012, cachedRequests: 1 } }],
  };
  it("is quiet within the targets and the ledger", () => {
    const s = summarize("2026-10-26", data, 0.0121, "weft-x");
    expect(s.findings).toEqual([]);
    expect(s.scripts.weft).toMatchObject({ requests: 900, cpuP99Ms: 2.4 });
    expect(s.objects).toMatchObject({ rowsWritten: 3000, rowsRead: 50_000, cpuMs: 12_000 });
  });
  it("reports CPU over target, exceeded resources, rows over the share and a ledger gap", () => {
    const bad: BudgetData = {
      workers: [...data.workers, { dimensions: { scriptName: "weft", status: "exceededResources" }, sum: { requests: 2, errors: 2, subrequests: 0 }, quantiles: { cpuTimeP50: 1, cpuTimeP99: 9_000 } }],
      objects: [{ dimensions: { namespaceId: "n" }, sum: { cpuTime: 1, rowsRead: 4_000_000, rowsWritten: 70_000, exceededCpuErrors: 1, exceededMemoryErrors: 1 } }],
      gateway: data.gateway,
    };
    const f = summarize("2026-10-26", bad, 0.5, "weft-x").findings.join("\n");
    for (const s of ["front CPU p99 9.0 ms", "2 exceededResources", "exceeded CPU", "exceeded memory", "rows written 70000", "rows read 4000000", "gap"]) expect(f).toContain(s);
  });
});

describe("pnpm cf:dev helpers", () => {
  it("generates the local secrets once and checks the port", () => {
    const a = devVars(join(dir, "dev"));
    const b = devVars(join(dir, "dev"));
    expect(a).toEqual(b);
    expect(a.WEFT_VAULT_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(a.TURNSTILE_SECRET).toBe("1x0000000000000000000000000000000AA");
    expect(portInUse(5799)).toBe(false);
  });

  it("refuses a pool one day's restore budget cannot provision, before starting anything", () => {
    // 90,000 rows written / 20,556 per full restore: 4 worlds, so the showcase, slot-smoke and 2 slots.
    expect(poolRestoreProblem(1)).toBeNull();
    expect(poolRestoreProblem(2)).toBeNull();
    expect(poolRestoreProblem(3)).toBe("--pool 3 needs 5 full restores (the showcase, slot-smoke and 3 slots, 20,556 rows each), but one day's restore budget (90,000 rows written) fits 4: use --pool 2 or less");
    expect(poolRestoreProblem(4, { rowsWrittenShare: 60_000, provisionRowsCeiling: 400_000, fullRestoreRows: 20_556 })).toBeNull();
    expect(poolRestoreProblem(0)).toMatch(/not a whole number/);
    expect(poolRestoreProblem(Number.NaN)).toMatch(/not a whole number/);
    expect(deferredWorlds([
      { name: "showcase", state: "ready", error: null },
      { name: "slot-2", state: "new", error: "restore deferred (first)" },
      { name: "slot-1", state: "failed", error: "restore deferred (verify)" },
      { name: "slot-3", state: "failed", error: "workflow create failed" },
    ])).toEqual(["slot-2", "slot-1"]);
  });

  it("points siteverify at a local stand-in only when asked", () => {
    expect(turnstileVerifyUrl([], {})).toBeNull();
    expect(turnstileVerifyUrl(["--turnstile-verify-url", "http://127.0.0.1:5809/siteverify"], {})).toBe("http://127.0.0.1:5809/siteverify");
    expect(turnstileVerifyUrl([], { WEFT_CF_DEV_TURNSTILE_VERIFY_URL: "http://127.0.0.1:5809/x" })).toBe("http://127.0.0.1:5809/x");
    expect(turnstileVerifyUrl(["--turnstile-verify-url", "http://127.0.0.1:1/a"], { WEFT_CF_DEV_TURNSTILE_VERIFY_URL: "http://127.0.0.1:2/b" })).toBe("http://127.0.0.1:1/a");
    expect(() => turnstileVerifyUrl(["--turnstile-verify-url", "nope"], {})).toThrow(/not a URL/);
    expect(() => turnstileVerifyUrl([], { WEFT_CF_DEV_TURNSTILE_VERIFY_URL: "file:///etc/passwd" })).toThrow(/not an http/);
  });
});
