// The frozen prompts after wave 4 FG4 (docs/evals/error-analysis.md FM1, FM2, FM4, FM5) and round 2 FG3
// (docs/evals/round1-analysis.md R4, R5): the chat tools guide comes from the frozen chat allowlists, the chat role has
// a clarifying rule, a memory rule for decisions, policies and habits, and a change rule for figures,
// the routine role shows an escalation, and no dev task literal reaches a prompt (fixes are mechanisms, not answers).
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CHAT_ACT_TOOLS, CHAT_TOOLS_W3 } from "@weft/contracts";
import { CHAT_HIDDEN_TOOLS } from "../src/loop";
import { chatToolsGuide, frozenPrompt, PROMPT_REVISION, TASK_PROMPT_REVISION } from "../src/prompts/index";

const KINDS = ["chat", "routine", "routine_draft"] as const;
const wire = (n: string) => n.replace(".", "__");
const chatOffered = new Set([...CHAT_TOOLS_W3, ...CHAT_ACT_TOOLS].map(wire).filter((n) => !CHAT_HIDDEN_TOOLS.has(n)));
const guideOf = (p: string) => p.slice(p.indexOf("<tools_guide>"), p.indexOf("</tools_guide>"));
const guideNamespaces = (g: string) => [...g.matchAll(/^- ([a-z_]+) \(/gm)].map((m) => m[1]!);

describe("chat tools guide (FM2)", () => {
  it("lists exactly the namespaces chat is offered, from the frozen allowlists, and never a hidden tool", () => {
    const g = guideOf(frozenPrompt("chat"));
    const expected = [...new Set([...chatOffered].map((n) => n.split("__")[0]!))];
    expect(guideNamespaces(g).sort()).toEqual(expected.sort());
    for (const hidden of CHAT_HIDDEN_TOOLS) expect(g).not.toContain(hidden.split("__")[1]!);
    expect(guideNamespaces(g)).not.toContain("comms");
    expect(guideNamespaces(g)).not.toContain("onboarding");
  });

  it("renders whatever the lists hold: a read added to the allowlist appears, an act-only tool is marked", () => {
    const g = chatToolsGuide(["people.get", "onboarding.get_checklist", "comms.post_update"], ["expenses.get"], new Set(["comms__post_update"]));
    expect(guideNamespaces(g)).toEqual(["people", "onboarding", "expenses"]);
    expect(g).toContain("- onboarding (get_checklist): a new hire's checklist and its tasks.");
    expect(g).toContain("- expenses (when your tool list has them: get):");
    expect(g).not.toContain("comms");
  });

  it("every namespace__action the chat prompt names is a tool chat can be offered", () => {
    const named = [...frozenPrompt("chat").matchAll(/\b([a-z]+(?:_[a-z]+)*__[a-z_]+)\b/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((n) => n !== "namespace__action" && !chatOffered.has(n))).toEqual([]);
  });

  it("the routine prompts keep the full namespace guide", () => {
    for (const kind of ["routine", "routine_draft"] as const) {
      const g = guideOf(frozenPrompt(kind));
      for (const ns of ["onboarding", "it", "comms", "notices", "memory"]) expect(g, `${kind} ${ns}`).toContain(`- ${ns}:`);
    }
  });
});

describe("chat role rules (FM4, FM5)", () => {
  const chat = frozenPrompt("chat");
  it("asks one direct question naming the options when no single change follows or a name matches several records", () => {
    expect(chat).toContain("no single record or change follows from it");
    expect(chat).toContain("a name in it matches more than one record");
    // am.r3 (2026-10-27): the options are named in words, not by their short ids. An answer holds no record id, and the
    // choice buttons that read them are archived: the person types or says the name instead.
    expect(chat).toContain("one direct question, with a question mark, that names the options in words");
    expect(chat).not.toContain("short ids");
    const ex = /<example name="unclear_change">[\s\S]*?Good answer shape: "([^"]+)"/.exec(chat)?.[1] ?? "";
    expect(ex.endsWith("?")).toBe(true);
    expect((ex.match(/\?/g) ?? []).length).toBe(1);
    // The old pointer-only line that pulled answers toward a digest plus "which screen does it" is gone.
    expect(chat).not.toContain("explain which routine or screen does it");
  });

  it("sends decision, policy and habit questions to memory with distinctive words and asks for the note id or path", () => {
    expect(chat).toContain("Decisions, policies and habits use memory.");
    expect(chat).toContain("memory__search with one or two distinctive words from the question");
    expect(chat).toContain("never the whole sentence");
    expect(chat).toContain("Cite the note id or path the answer rests on.");
    expect(chat).toContain("marked untrusted is still a source");
    expect(chat).toContain("never describe a habit or a reason that no result states");
    expect(chat).toContain("the history is the evidence");
    expect(chat).toContain("a job title is not evidence of a habit");
  });

  it("a change in a figure goes to the data, not memory: prior period and drivers in one batch, a plain no-change (R4)", () => {
    // The round 1 rule opened "Why and habit questions use memory", and a "why did payroll rise" question went to
    // memory__search instead of the drivers (docs/evals/round1-analysis.md R4). The memory rule is narrowed and a
    // short change rule replaces text rather than adding to it.
    expect(chat).not.toContain("Why and habit questions use memory");
    const rule = /Why a figure changed is a data question[^\n]*/.exec(chat)?.[0] ?? "";
    expect(rule).toContain("not a memory one");
    expect(rule).toContain("in one batch the figure for that period and the prior one with its drivers");
    for (const d of ["headcount", "hires", "departures", "pay changes"]) expect(rule).toContain(d);
    expect(rule).toContain("if nothing changed, say so plainly with the figures");
    // The cost report carries those drivers, and the guide says so, so one reports call can answer.
    expect(guideOf(chat)).toContain("payroll cost (each period with workers paid, hires and departures)");
  });

  it("an empty list is not reported as none when the job that writes the rows never ran (R5)", () => {
    expect(chat).toContain("An empty list is not none when the result says the job that writes the rows never ran; say that.");
  });
});

describe("chat answers hold no record id (am.r3)", () => {
  const chat = frozenPrompt("chat");
  it("says a [res_...] citation is the only id an answer holds, even as a line label, unless task_mode asks", () => {
    // am.r4: a citation ends the bullet or the sentence it supports.
    expect(chat).toContain("Cite the result id as [res_...] at the end of the bullet or sentence it supports");
    expect(chat).toContain("Name every other record in words, never by id, even as a line label, unless task_mode asks.");
  });

  it("agrees with the task block, whose per-card lines start with the card's id (parseFinaleLines reads them)", () => {
    // A task waiting on a decision ends with "[prp_...] What it does" lines, which become each approval card's line
    // (loop.ts taskEnd, finale.perCard). The chat rule names that exception, and the task block says it is the only one.
    const task = frozenPrompt("chat", "task");
    const block = task.slice(task.indexOf("<task_mode>"));
    expect(task.startsWith(chat)).toBe(true);
    expect(block).toContain("never by their id, except at the start of the lines below");
    expect(block).toContain("one line per card that starts with its id in square brackets");
    expect(block).toContain("[prp_...] Approves the meal expense");
    expect(chat).toMatch(/even as a line label, unless task_mode asks\./);
    // No other rule of the chat prompt forbids an id outright: each says where the exception is.
    expect(chat).not.toContain("It is the only id an answer holds, even as a line label:");
  });

  it("no example answer or question carries a record id: only [res_...] citations and audit numbers", () => {
    // The live model copies an example's shape: "(proposal prp_...)" and "(exp_...)" in the examples taught it ids.
    const role = chat.slice(chat.indexOf('<role kind="chat">'));
    const quoted = [...role.matchAll(/"([^"\n]{12,})"/g)].map((m) => m[1]!);
    expect(quoted.length).toBeGreaterThan(4);
    for (const q of quoted) expect(q.replace(/\[res_\.\.\.\]/g, ""), q).not.toMatch(/\b[a-z]{2,5}_(?:\.\.\.|\d)/);
  });
});

describe("chat answers: the answer first, the shape and the spoken summary (am.r4)", () => {
  const chat = frozenPrompt("chat");
  const style = chat.slice(chat.indexOf("<style>"), chat.indexOf("</style>"));

  it("answers the question in the first sentence and never argues with a figure the person did not say", () => {
    // The live model opened "Eight approvals are pending for Vic Akisole, not ten." over a company count in the pack.
    expect(style).toContain("Your first sentence answers the question");
    expect(style).toContain("for things waiting on the person, the count and the earliest deadline");
    expect(style).toContain("Never correct, contrast or comment on a figure the person did not say.");
    expect(style).toContain('Cover everything you count, or say "plus N more".');
  });

  it("lays parallel items out as short bullets with a bold label, by deadline or urgency", () => {
    // am.r5: by deadline, and by urgency only when there is none.
    expect(style).toContain("Parallel items are bullets, one each, by deadline, most urgent first when there is none");
    expect(style).toContain("a short bold label naming it (a person, pay run, request or notice), then the two or three facts a decision needs");
    expect(style).toContain("Bold group labels only for two or more groups.");
    expect(style).toContain("At most three sentences a paragraph and two short lines a bullet.");
    // The old plain-text rule (no markdown, five lines) is the shared style's, not chat's any more.
    expect(style).not.toContain("no markdown");
    expect(style).not.toContain("five short lines");
  });

  it("keeps, in short, the four rules the am.r4 rewrite dropped (am.r5)", () => {
    expect(style).toContain("Quote amounts as their display strings");
    expect(style).toContain("Name people as the tools do, never by row id; never cite a pay rate id.");
    expect(style).toContain("Code checks every number in your answer against this run's results.");
  });

  it("ends with a spoken summary in a <spoken> block, written for the ear", () => {
    expect(style).toContain("<spoken> on its own line, two to four sentences, then </spoken> as the final line");
    expect(style).toContain("At most sixty words, one idea per sentence, each under twenty words");
    expect(style).toContain("the count and the most urgent item, then the top two or three items, then plus N more");
    expect(style).toContain('dates, times and money in words, money rounded, "percent" for %, no ids, markdown, parentheses or citations, nothing about a panel or screen');
    expect(style).toContain("It stands alone, with only figures your answer states.");
  });

  it("is chat's own: the routine, draft and cursor prompts keep the shared plain-text style and write no block", () => {
    for (const kind of ["routine", "routine_draft", "assist"] as const) {
      const p = frozenPrompt(kind);
      expect(p, kind).toContain("Plain text: no markdown, backticks or headings");
      expect(p, kind).not.toContain("<spoken>");
    }
  });

  it("keeps the task block's per-card lines plain, before the spoken summary (tk.r3)", () => {
    const block = frozenPrompt("chat", "task").slice(frozenPrompt("chat", "task").indexOf("<task_mode>"));
    expect(TASK_PROMPT_REVISION).toBe("tk.r3");
    expect(block).toContain("These lines are plain, never bullets or bold, and the spoken summary follows them.");
  });
});

describe("routine role (FM1)", () => {
  it("the agency notice examples cover an escalation as well as a rate change", () => {
    const r = frozenPrompt("routine");
    expect(r).toContain('<example name="agency_notice">');
    const esc = /<example name="agency_notice_handoff">([\s\S]*?)<\/example>/.exec(r)?.[1] ?? "";
    expect(esc).toContain("notices__escalate");
    expect(esc).toContain("procedure");
    expect(esc).toContain("Never claim that a filing was made");
    expect(r).toContain("When the recall block holds a procedure for this kind of trigger, follow it where the checklist allows and cite its path");
  });
});

describe("prompt version and hygiene", () => {
  const version = `p-${createHash("sha256").update(KINDS.map((k) => frozenPrompt(k)).join("\n")).digest("hex").slice(0, 12)}`;

  it("is bumped from the round 2 baseline and round 1, and pinned with its revision", () => {
    expect(version).not.toBe("p-0b43866f041b");
    expect(version).not.toBe("p-598e27523eb9");
    expect(version).not.toBe("p-274e2ca31b6d");   // w4.r2
    // A wording change moves this hash: update it together with PROMPT_REVISION.
    expect(version).not.toBe("p-15292b43192d");   // dp.r1
    expect(version).not.toBe("p-fd1776ba7e9d");   // dp.r2
    expect(version).not.toBe("p-7598a57275fd");   // cu.r1
    expect(version).not.toBe("p-66f0eabe2331");   // am.r1
    expect(version).not.toBe("p-9aa24e902c9a");   // am.r2
    expect(version).not.toBe("p-7450325457d5");   // am.r3
    expect(version).not.toBe("p-88e70356578f");   // am.r4
    expect(version).not.toBe("p-438cb985c5f2");   // am.r5
    expect({ revision: PROMPT_REVISION, version }).toEqual({ revision: "am.r6", version: "p-8c550a132796" });
  });

  it("new rules replace text: no prompt is longer than its round 1 (w4.r1) length", () => {
    // Round 1 grew the chat prompt by a fifth and uncached prompt tokens by 23% (round1-analysis.md, efficiency note).
    const ROUND1 = { chat: 11_446, routine: 8_344, routine_draft: 6_934 };
    for (const k of KINDS) expect(frozenPrompt(k).length, k).toBeLessThanOrEqual(ROUND1[k]);
  });

  it("stays frozen: byte-identical, no dates, no dashes, at least 1,024 tokens", () => {
    for (const k of KINDS) {
      const p = frozenPrompt(k);
      expect(frozenPrompt(k)).toBe(p);
      expect(p).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(p).not.toMatch(new RegExp(String.fromCharCode(91, 0x2013, 0x2014, 93)));
      expect(p.length / 4.2, k).toBeGreaterThan(1024);
    }
  });

  it("carries no dev task literal: expected mentions, mutator names, people's names or long inputs", () => {
    const root = resolve(import.meta.dirname, "../../..");
    const dir = join(root, "evals/suite/tasks/dev");
    const lits = new Set<string>();
    const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
    const generic = new Set(["NY", "USD", "EUR", "Q3", "Oct", "Monday", "Approve", "Please", "OpenAI", "Operations"]);
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const t = JSON.parse(readFileSync(join(dir, f), "utf8")) as { input: Record<string, unknown>; world: { mutators: string[] }; expect: Record<string, { finalText?: { mustMention?: string[] } | null }> };
      // A mustMention entry is 'a|b' alternatives or a '!x' no-invention check (evals/suite/graders). A '!x' entry
      // names what the reply must not say, so it is no leak. An alternative of only lower-case letters and spaces
      // is a plain word (a driver such as "hire" or "headcount"; an id like res_0001 still counts), and a department
      // name that is also a word of the persona ("people-operations lead") is generic. Every other one is a literal.
      for (const v of Object.values(t.expect)) for (const m of v.finalText?.mustMention ?? []) {
        if (m.startsWith("!")) continue;
        for (const alt of m.split("|")) if (!/^[a-z ]+$/.test(alt) && !generic.has(alt)) lits.add(alt);
      }
      for (const m of t.world.mutators) lits.add(m.split(":")[0]!);
      const input = String(t.input.chat ?? t.input.portal ?? t.input.mention ?? "");
      if (input.split(/\s+/).length >= 4) lits.add(input);
      // Capitalized words after the first are names, vendors or places the task introduces.
      for (const w of input.split(/\s+/).slice(1)) { const c = w.replace(/[^A-Za-z]/g, ""); if (/^[A-Z][a-z]{2,}/.test(c) && !generic.has(c)) lits.add(c); }
    }
    expect(lits.size).toBeGreaterThan(20);
    for (const k of KINDS) {
      const p = norm(frozenPrompt(k));
      const leaked = [...lits].filter((l) => norm(l).trim() && p.includes(norm(l)));
      expect(leaked, k).toEqual([]);
    }
  });
});
