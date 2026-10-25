// Narrated tasks: the caption fields the scene captions read (contracts ext/present.ts CAPTION_FIELDS) against the
// registry. No caption ever reads a field its tool lists as untrusted, and every number-like or name-like token a
// caption shows comes from the step's own outcome data. Also the new reads' shape: R0 company reads, hidden from MCP
// and the sandbox, never a task agent's.
import { describe, expect, it } from "vitest";
import { commands } from "@weft/core";
import { createRegistry } from "../src/index";
import { taskCommands } from "../src/tasks";
import { builtinCommands } from "../src/builtins";
import type { Engine } from "../src/engine";
import { CAPTIONS, CAPTION_FIELDS, captionFor, taintWords } from "../../contracts/src/ext/present";
import { sourceOf } from "../src/pipeline";
import { RECORD_READS } from "../../contracts/src/ext/assist";

const engine = {} as Engine;
const own = [...builtinCommands(engine), ...taskCommands(engine)];
const registry = createRegistry([...commands.filter((c) => !own.some((o) => o.name === c.name)), ...own]);

/** Whether two dotted paths overlap: one is the other or lies under it ("*" matches any one segment). */
function overlaps(a: string, b: string): boolean {
  const x = a.split("."), y = b.split(".");
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i] && x[i] !== "*" && y[i] !== "*" && !/^[0-9]+$/.test(x[i]!) && !/^[0-9]+$/.test(y[i]!)) return false;
  return true;
}

/** A small deterministic generator, so the property runs the same every time. */
function rng(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }
const WORDS = ["Lena", "Brooks", "Ruth", "Okoro", "meals", "travel", "pending", "approved", "Payroll", "Hollis", "Grant", "denied"];

function setPath(o: Record<string, unknown>, path: string, v: unknown) {
  const parts = path.split(".");
  let cur: Record<string, unknown> | unknown[] = o;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i]!, next = parts[i + 1]!;
    const want = /^[0-9]+$/.test(next) ? [] : {};
    const holder = cur as Record<string, unknown>;
    if (!holder[k]) holder[k] = want;
    cur = holder[k] as Record<string, unknown>;
  }
  (cur as Record<string, unknown>)[parts.at(-1)!] = v;
}

describe("caption fields", () => {
  it("name tools the registry has, and never a field the tool lists as untrusted", () => {
    for (const [tool, fields] of Object.entries(CAPTION_FIELDS)) {
      const def = registry.def(tool);
      expect(def, tool).toBeTruthy();
      for (const path of Object.values(fields)) for (const u of def!.untrustedFields) expect(overlaps(path, u), `${tool} ${path} vs ${u}`).toBe(false);
    }
    // records.get reads through each kind's own read, so each one's captions are checked above when it has any.
    for (const r of Object.values(RECORD_READS)) expect(registry.def(r.command), r.command).toBeTruthy();
  });

  it("show only numbers and names that the step's outcome data holds (a property over random field values)", () => {
    const next = rng(7);
    for (let round = 0; round < 50; round++) {
      for (const [tool, fields] of Object.entries(CAPTION_FIELDS)) {
        const data: Record<string, unknown> = {};
        for (const path of Object.values(fields)) {
          const r = next();
          setPath(data, path, r < 0.4 ? Math.floor(next() * 10_000) : r < 0.5 ? `$${Math.floor(next() * 9_999)}.${String(Math.floor(next() * 99)).padStart(2, "0")}` : `${WORDS[Math.floor(next() * WORDS.length)]} ${WORDS[Math.floor(next() * WORDS.length)]}`);
        }
        const caption = captionFor(tool, data);
        const template = new Set((CAPTIONS[tool]!.text + " " + CAPTIONS[tool]!.plain).replace(/\{\w+\}/g, " ").split(/[^A-Za-z0-9$.,']+/).filter(Boolean));
        const held = JSON.stringify(data);
        for (const token of caption.split(/[\s:,]+/).map((t) => t.replace(/'s$/, "").replace(/[.]$/, "")).filter(Boolean)) {
          if (template.has(token)) continue;
          const numberLike = /[0-9]/.test(token);
          const nameLike = /^[A-Z][a-z]+$/.test(token);
          if (numberLike || nameLike) expect(held, `${tool}: ${caption} (${token})`).toContain(token);
        }
      }
    }
  });
});

describe("the new reads", () => {
  it("are R0 company reads that need view, hidden from MCP and the sandbox, never a task agent's", () => {
    for (const name of ["proposals.get", "proposals.list", "records.get", "tasks.brief", "actions.get_entry", "time_off.get_request", "documents.get_offer", "routines.get", "routines.get_run"]) {
      const d = registry.def(name)!;
      expect(d, name).toBeTruthy();
      expect({ effect: d.effect, approval: d.approval, needs: d.needs, mcp: d.mcp, sandbox: d.sandbox, main: d.tiers.main }, name).toEqual({ effect: "read", approval: "never", needs: "view", mcp: "hidden", sandbox: "hidden", main: "executable" });
      expect(d.risk({} as never), name).toBe("R0");
    }
    // Each declares the free text it returns as untrusted.
    expect(registry.def("time_off.get_request")!.untrustedFields).toEqual(["request.reason"]);
    expect(registry.def("documents.get_offer")!.untrustedFields).toEqual(["offer.candidate_name"]);
    expect(registry.def("routines.get")!.untrustedFields).toEqual(["routine.instructions"]);
    expect(registry.def("routines.get_run")!.untrustedFields).toEqual(["run.summary"]);
  });
});

describe("the taint sources the new reads can record", () => {
  const OUTSIDE = taintWords("no_such_kind:x_0001");
  it("each read in words where the text came from, never as text from outside Weft", () => {
    // A tainted card read through proposals.get, proposals.list or tasks.brief (withTaint) taints the run proposal:<id>.
    expect(taintWords("proposal:prp_0001")).not.toBe(OUTSIDE);
    // Every read records.get resolves to that declares untrusted fields, and the narrated tasks' own reads, record the
    // source the pipeline derives from the record they return (its id, or the one record they wrap).
    const reads = [...new Set([...Object.values(RECORD_READS).map((r) => r.command), "time_off.get_request", "documents.get_offer", "routines.get", "routines.get_run"])];
    let checked = 0;
    for (const name of reads) {
      const def = registry.def(name)!;
      if (!def.untrustedFields.length) continue;
      const r = Object.entries(RECORD_READS).find(([, x]) => x.command === name);
      const prefix = r?.[0] ?? { "time_off.get_request": "tor_", "documents.get_offer": "offr_", "routines.get": "rt_", "routines.get_run": "rtr_" }[name]!;
      const id = `${prefix}0001`;
      const wrapper = def.untrustedFields[0]!.split(".")[0]!;
      for (const data of [{ id }, { [wrapper]: { id } }]) {
        const src = sourceOf(def, data, { [r?.[1].argName ?? "id"]: id });
        expect(taintWords(src), `${name} -> ${src}`).not.toBe(OUTSIDE);
      }
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(4);
    expect(taintWords("routines:rt_0001")).toBe("a routine's instructions or a routine run's summary");
    expect(taintWords("routines:rtr_0001")).toBe("a routine's instructions or a routine run's summary");
  });
});
