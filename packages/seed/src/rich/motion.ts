// Rich profile, part 2: hiring in every offer state, an accepted hire who is still onboarding, paid expense history,
// integration deliveries and sync items, reconciliation history, device orders and the contractors' accounts and
// documents. Same rules as rich/index.ts: add rows, never edit a planted one.
import { and, asc, eq } from "drizzle-orm";
import {
  benefitEnrollments, benefitPlans, benefitReconFindings, companies, contractorTaxForms, departments, devices, documents, enrollmentWindows, expenses, extLinks, extSnapshots,
  integrationConnections, integrationDeliveries, itAccounts, offers, onboardingTasks, payRates, principals, screeningOrders, simCarrierInvoices, simDeviceOrders, simEmailMessages,
  simIdpAccounts, simVendorRecords, syncItems, taxProfiles, workers, type DbTx,
} from "@weft/db";
import {
  confidentialityText, defaultGroups, directCtx, directDeps, expenses as policy, handleFor, newId, offerLetterFor, payroll, RECON_BILLED_TYPES, RECON_CARRIER, reconPeriods, runDirect,
  sha256Hex,
} from "@weft/core";
import type { Preview, SimClock } from "@weft/contracts";
import { createSimulators } from "@weft/sim";
import { createHash } from "node:crypto";
import { uploads } from "@weft/db";
import { seedUpload, type SeedBlobMode } from "../blobs";
import { receiptPng } from "../w3-expenses";
import { seedPortalHires } from "./portal-hires";

const CO = "cmp_larkspur";
const pt = (date: string, hour: number, minute = 0) => payroll.ptToUtc(date, hour, minute);
type W = typeof workers.$inferSelect;
type Bump = (table: string, n?: number) => void;
type Proposal = (p: Record<string, unknown>) => Promise<string>;
type ActionFn = (a: Record<string, unknown>) => void;
export interface MotionApi { dataDir?: string; blobMode?: SeedBlobMode; tx: DbTx; bump: Bump; proposal: Proposal; action: ActionFn; preview: (command: string, args: Record<string, unknown>) => Promise<Preview & { risk: string }>; chat: (channel: string, author: string, text: string, ts: string) => Promise<string> }

/** A DEMO receipt image in the uploads store, as the base seed and a portal upload write one; returns the upload id.
 * The bytes go where the world's uploads go: files by default, the blobs table with WEFT_BLOBS=sqlite (../blobs.ts). */
export async function receiptUpload(L: { tx: DbTx; dataDir?: string; blobMode?: SeedBlobMode; bump: Bump }, workerId: string, expenseId: string, n: number, at: string, extract: string): Promise<string | null> {
  if (!L.dataDir) return null;
  const png = receiptPng(1000 + n);
  const up = await seedUpload({ tx: L.tx, dataDir: L.dataDir, mode: L.blobMode ?? "file" }, png, extract);
  if (up.chunks) L.bump("blobs", up.chunks);
  const id = await newId(L.tx, "upl_");
  await L.tx.insert(uploads).values({ id, workerId, purpose: "receipt", fileName: `receipt-${expenseId}.png`, storagePath: up.storagePath, bytes: png.length, sha256: up.sha256, createdAt: at });
  L.bump("uploads");
  return id;
}

/** The offer letter and confidentiality agreement for a sent offer, as documents.send_offer writes them: the body from
 * core's own templates, its sha256, and the status the offer's state leaves them in. */
export async function offerDocuments(L: { tx: DbTx; bump: Bump }, offerId: string, workerId: string | null, status: string, sentAt: string, signedAt: string | null,
  nda: { status: string; signedAt: string | null } = { status, signedAt }): Promise<{ letter: string; nda: string }> {
  const { tx } = L;
  const [o] = await tx.select().from(offers).where(eq(offers.id, offerId));
  if (!o) throw new Error(`rich seed: no offer ${offerId}`);
  const [co] = await tx.select().from(companies).where(eq(companies.id, o.companyId));
  const letterText = await offerLetterFor(tx, o);
  const ndaText = confidentialityText({ companyName: co?.legalName ?? "Larkspur Robotics, Inc.", candidateFirst: o.candidateFirst, candidateLast: o.candidateLast, offerId: o.id });
  const base = { companyId: o.companyId, workerId, offerId: o.id, createdAt: sentAt, sentAt, signedAt, status };
  const letter = await newId(tx, "doc_");
  await tx.insert(documents).values({ ...base, id: letter, kind: "offer_letter", title: `Offer letter: ${o.title}`, bodyText: letterText, sha256: sha256Hex(letterText) });
  const ndaId = await newId(tx, "doc_");
  await tx.insert(documents).values({ ...base, ...nda, id: ndaId, kind: "confidentiality_agreement", title: "Confidentiality and invention assignment agreement", bodyText: ndaText, sha256: sha256Hex(ndaText) });
  L.bump("documents", 2);
  return { letter, nda: ndaId };
}

/** An IT account as the seed's it step and it.create_account write it: the simulated identity provider's account first,
 * then Weft's mirror of it with the same handle, groups and status, linked by sim_ref. */
export async function idpAccount(L: { tx: DbTx; bump: Bump }, workerId: string, system: "google_ws" | "chat" | "github", handle: string, groups: string[], status: "active" | "provisioning", at: string): Promise<void> {
  const ref = await newId(L.tx, "simi_");
  await L.tx.insert(simIdpAccounts).values({ id: ref, workerId, system, handle, groupsJson: JSON.stringify(groups), status, createdAt: at });
  await L.tx.insert(itAccounts).values({ id: await newId(L.tx, "ita_"), workerId, system, handle, groupsJson: JSON.stringify(groups), status, simRef: ref });
  L.bump("it_accounts");
}

async function email(L: MotionApi, to: string, subject: string, body: string, kind: string, ref: string, ts: string): Promise<string> {
  const id = await newId(L.tx, "eml_");
  await L.tx.insert(simEmailMessages).values({ id, toAddr: to, fromAddr: "people@larkspur.example", subject, body, kind, relatedRef: ref, ts });
  L.bump("sim_email_messages");
  return id;
}

/** An offer as documents.create_offer drafted it, on the action log with that command's arguments and summary. */
export function logOfferDraft(L: { action: ActionFn }, o: { id: string; candidateFirst: string; candidateLast: string; candidateEmail: string; title: string; departmentId: string; workplaceId: string; workState: string;
  managerId: string | null; baseCents: number; payKind: string; startDate: string; expiresOn: string | null; createdAt: string | null }, by = "usr_sam"): void {
  const args = { candidate_first: o.candidateFirst, candidate_last: o.candidateLast, candidate_email: o.candidateEmail, title: o.title, department_id: o.departmentId, workplace_id: o.workplaceId,
    work_state: o.workState, ...(o.managerId ? { manager_id: o.managerId } : {}), base_cents: o.baseCents, pay_kind: o.payKind, start_date: o.startDate, ...(o.expiresOn ? { expires_on: o.expiresOn } : {}) };
  L.action({ ts: o.createdAt, actorKind: "human", actorId: by, command: "documents.create_offer", args, summary: `Drafted offer ${o.id} for ${o.candidateFirst} ${o.candidateLast} as ${o.title}`, reversible: "no" });
}

/** An offer's send on the action log, as documents.send_offer summarizes it: the invite email and the two documents. */
export function logOfferSend(L: { action: ActionFn }, o: { id: string; candidateFirst: string; candidateLast: string }, at: string, mailId: string, docs: { letter: string; nda: string }, by = "usr_sam"): void {
  L.action({ ts: at, actorKind: "human", actorId: by, command: "documents.send_offer", args: { offer_id: o.id },
    summary: `Sent offer ${o.id} to ${o.candidateFirst} ${o.candidateLast}: invite ${mailId}, documents ${docs.letter} and ${docs.nda}`, reversible: "no" });
}

/** Offers in every lifecycle state, with their mail and checks; one accepted hire who starts Nov 30. Tess and Marisol
 * came in from Greenhouse (seedIntegrations logs their import); the others were drafted in Weft. */
async function seedHiring(L: MotionApi, ws: W[]): Promise<string | null> {
  const { tx } = L;
  const imani = "wrk_0004";
  // An offer's manager is its department's lead unless one is named, as documents.create_offer sets it.
  const leadOf = new Map((await tx.select().from(departments)).map((d) => [d.id, d.leadWorkerId]));
  type O = { first: string; last: string; title: string; dept: string; wkp: string; state: string; base: number; start: string; status: string; created: string; sent?: string; viewed?: string; voided?: string; expires?: string; accepted?: string };
  const list: O[] = [
    { first: "Tess", last: "Harlow", title: "Firmware Test Engineer", dept: "dpt_hardware", wkp: "wkp_remote", state: "CO", base: 13_800_000, start: "2026-12-07", status: "draft", created: pt("2026-10-23", 15) },
    { first: "Marisol", last: "Quint", title: "Field Robotics Technician", dept: "dpt_operations", wkp: "wkp_austin", state: "TX", base: 7_600_000, start: "2026-11-16", status: "viewed", created: pt("2026-10-19", 10), sent: pt("2026-10-19", 11), viewed: pt("2026-10-20", 19), expires: "2026-10-30" },
    { first: "Elias", last: "Brandt", title: "Robotics Integration Engineer", dept: "dpt_hardware", wkp: "wkp_oakland", state: "CA", base: 15_200_000, start: "2026-11-30", status: "accepted", created: pt("2026-10-05", 10), sent: pt("2026-10-05", 11), viewed: pt("2026-10-05", 18), accepted: pt("2026-10-07", 9), expires: "2026-10-12" },
    { first: "Priscilla", last: "Vane", title: "Account Executive", dept: "dpt_gtm", wkp: "wkp_brooklyn", state: "NY", base: 11_000_000, start: "2026-10-19", status: "expired", created: pt("2026-09-21", 10), sent: pt("2026-09-21", 11), expires: "2026-09-28" },
    { first: "Gideon", last: "Achterberg", title: "Mechanical Engineer", dept: "dpt_hardware", wkp: "wkp_oakland", state: "CA", base: 14_600_000, start: "2026-11-02", status: "voided", created: pt("2026-09-28", 10), sent: pt("2026-09-28", 11), voided: pt("2026-10-02", 14), expires: "2026-10-05" },
  ];
  let hireId: string | null = null;
  for (const o of list) {
    const id = await newId(tx, "offr_");
    const mail = `${o.first.toLowerCase()}.${o.last.toLowerCase()}@candidate.example`;
    let workerId: string | null = null;
    if (o.status === "accepted") {
      workerId = await newId(tx, "wrk_");
      hireId = workerId;
      await tx.insert(workers).values({ id: workerId, companyId: CO, employeeNumber: null, type: "employee", workerType: "us_w2", status: "onboarding", firstName: o.first, lastName: o.last,
        personalEmail: mail, workEmail: `${o.first.toLowerCase()}.${o.last.toLowerCase()}@larkspur.example`, title: o.title, departmentId: o.dept, managerId: imani, workplaceId: o.wkp,
        workState: o.state, timezone: "America/Los_Angeles", startDate: o.start, payScheduleId: "ps_us_semimonthly", createdAt: o.accepted!, updatedAt: o.accepted! });
      await tx.insert(payRates).values({ id: await newId(tx, "prt_"), workerId, kind: "salary", amountCents: o.base, effectiveFrom: o.start });
      await tx.insert(taxProfiles).values({ workerId, w4Version: "2020", filingStatus: "single", source: "seed" });
      L.bump("workers");
    }
    // A sent offer reserves the hire's worker id and creates the portal persona (as the offer send does); the worker
    // row exists only once the letter is signed.
    const reserved = workerId ?? (o.status === "viewed" ? await newId(tx, "wrk_") : null);
    if (reserved) {
      await tx.insert(principals).values({ id: await newId(tx, "usr_"), companyId: CO, kind: "human", workerId: reserved, display: `${o.first} ${o.last}`, email: mail, role: "employee",
        grantsJson: JSON.stringify({ people: "view", payroll: "none", tax: "none", benefits: "view", it: "none", comms: "none", company: "none" }) });
      L.bump("principals");
    }
    await tx.insert(offers).values({ id, companyId: CO, candidateFirst: o.first, candidateLast: o.last, candidateEmail: mail, title: o.title, departmentId: o.dept, workplaceId: o.wkp,
      workState: o.state, managerId: leadOf.get(o.dept) ?? null, baseCents: o.base, payKind: "salary", startDate: o.start, status: o.status, acceptedAt: o.accepted ?? null,
      workerId, createdAt: o.created, sentAt: o.sent ?? null, viewedAt: o.viewed ?? null, voidedAt: o.voided ?? null, expiresOn: o.expires ?? null, documentId: null });
    L.bump("offers");
    const greenhouse = ["Tess", "Marisol"].includes(o.first);
    const [row] = await tx.select().from(offers).where(eq(offers.id, id));
    if (!greenhouse && row) logOfferDraft(L, row);
    let docs: { letter: string; nda: string } | null = null;
    if (o.status !== "draft") {
      // The letter and the agreement documents.send_offer writes (core offerLetterFor and confidentialityText), so the
      // portal shows and signs the same text, and its sha256, as for an offer sent from the app.
      // An expired or voided offer's unsigned documents are voided, as documents.expire_offers and void_offer leave them.
      const status = o.status === "accepted" ? "signed" : o.status === "voided" || o.status === "expired" ? "voided" : "sent";
      docs = await offerDocuments(L, id, reserved, status, o.sent ?? o.created, o.accepted ?? null);
      await tx.update(offers).set({ documentId: docs.letter }).where(eq(offers.id, id));
    }
    if (o.sent) {
      const mailId = await email(L, mail, `Your offer from Larkspur Robotics: ${o.title}`, `Hi ${o.first}, your offer is ready to review and sign in the Weft portal. It expires on ${o.expires}.`, "offer_sent", id, o.sent);
      if (docs) logOfferSend(L, { id, candidateFirst: o.first, candidateLast: o.last }, o.sent, mailId, docs);
    }
    if (o.accepted) await email(L, mail, "Welcome to Larkspur Robotics", `Hi ${o.first}, thanks for signing. Your first day is ${o.start}. Your checklist is in the portal.`, "offer_accepted", id, o.accepted);
    if (o.voided) await email(L, mail, "Your Larkspur Robotics offer was withdrawn", `Hi ${o.first}, the ${o.title} offer was withdrawn after the role was put on hold.`, "offer_voided", id, o.voided);
    // A background check is ordered once an offer is accepted (the screening follow-up routine's trigger); a sent or
    // viewed offer has none yet.
    if (o.status === "accepted") {
      await tx.insert(screeningOrders).values({ id: await newId(tx, "scr_"), companyId: CO, offerId: id, workerId, vendor: "checkr", mode: "simulated", packageSlug: "weft_standard_sim", priceCents: 3500,
        phase: "full", status: "complete", result: "clear", adjudication: "engaged", vendorCandidateId: `sim-cand-${id}`, vendorOrderId: `sim-order-${id}`,
        etaOn: null, createdAt: pt("2026-10-07", 10), completedAt: pt("2026-10-09", 12) });
      L.bump("screening_orders");
    }
  }
  // The accepted hire's checklist: four of seven done; bank, I-9 and benefits still open. Benefits wait for the
  // new-hire window that opens on the first day (below). Each finished form leaves its signed record, as the portal's
  // own steps write them.
  if (hireId) {
    const done = pt("2026-10-12", 11);
    const elias = list.find((o) => o.status === "accepted")!;
    for (const [kind, status, owner] of [["sign_offer", "done", "employee"], ["sign_confidentiality", "done", "employee"], ["federal_w4", "done", "employee"], ["state_withholding", "done", "employee"], ["direct_deposit", "pending", "employee"],
      ["i9_sim", "pending", "hr"], ["benefits_selection", "pending", "employee"], ["it_accounts", "done", "agent"]] as const) {
      await tx.insert(onboardingTasks).values({ id: await newId(tx, "obt_"), workerId: hireId, kind, status, owner, dueOn: elias.start, doneAt: status === "done" ? done : null });
      L.bump("onboarding_tasks");
    }
    for (const [kind, title] of [["w4", "Form W-4, employee's withholding certificate"], ["state_withholding", "DE 4: California employee withholding allowance certificate"]] as const) {
      const body = `${title}\nLarkspur Robotics\n${elias.first} ${elias.last}\nSigned ${payroll.shortDay(done.slice(0, 10), 0)}.`;
      await tx.insert(documents).values({ id: await newId(tx, "doc_"), companyId: CO, workerId: hireId, offerId: null, kind, title, status: "signed", bodyText: body, sha256: sha256Hex(body), createdAt: done, sentAt: done, signedAt: done });
      L.bump("documents");
    }
  }
  void ws;
  return hireId;
}

/**
 * Noor Castellanos's offer (planted by the base seed as sent, with no dates) gets what sending it wrote: drafted on
 * Oct 19 with the default expiry (two weeks out, capped the day before the Nov 2 start), sent the next morning with
 * its letter and agreement from core's templates, and the email that told her. It stays sent and unanswered, so the
 * tour can still mark it accepted. No portal persona is planted: none of her documents names a reserved worker id.
 */
async function seedNoorSend(L: MotionApi): Promise<void> {
  const { tx } = L;
  const [noor] = await tx.select().from(offers).where(eq(offers.id, "offr_0001"));
  if (!noor || noor.status !== "sent" || noor.sentAt) return;
  const created = pt("2026-10-19", 15);
  const sent = pt("2026-10-20", 10);
  await tx.update(offers).set({ createdAt: created, sentAt: sent, expiresOn: "2026-11-01" }).where(eq(offers.id, noor.id));
  const ids = await offerDocuments(L, noor.id, null, "sent", sent, null);
  await tx.update(offers).set({ documentId: ids.letter }).where(eq(offers.id, noor.id));
  const mailId = await email(L, noor.candidateEmail, `Your offer from Larkspur Robotics: ${noor.title}`, `Hi ${noor.candidateFirst}, your offer is ready to review and sign in the Weft portal. It expires on 2026-11-01.`, "offer_sent", noor.id, sent);
  logOfferDraft(L, { ...noor, createdAt: created, expiresOn: "2026-11-01" });
  logOfferSend(L, noor, sent, mailId, ids);
}

/** Paid claims from January to August, reimbursed on the previous provider's payroll (the imported runs carry them).
 * The one claim past the 60-day window, paid as taxable wages, is Rafael Ostrander's: a leaver's year-to-date import
 * is computed in this layer (./turnover.ts), so his imported gross, taxes and paycheck all carry it. */
async function seedExpenseHistory(L: MotionApi, ws: W[]): Promise<void> {
  const emp = ws.filter((w) => w.type === "employee" && w.status === "active" && w.startDate < "2026-01-01");
  const [rafael] = await L.tx.select().from(workers).where(and(eq(workers.firstName, "Rafael"), eq(workers.lastName, "Ostrander")));
  const claims: [string, string, number, string, string, number | null][] = [
    ["travel", "Bayline Air", 38_420, "2026-01-21", "Customer visit in Austin", null], ["meals", "Harbor Noodle Bar", 6_480, "2026-02-04", "Team lunch with a prospect", null],
    ["mileage", "Personal car", 0, "2026-02-18", "Drive to the Austin Yard test site", 603], ["software", "Sketchwell", 4_800, "2026-03-02", "Design tool seat", null],
    ["travel", "Cedar Rail", 12_900, "2026-03-19", "Train to the Brooklyn studio", null], ["meals", "Lantern Diner", 5_210, "2026-04-08", "Recruiting dinner", null],
    ["lodging", "Pinecrest Inn", 10_840, "2026-04-22", "Night before the trade show", null], ["mileage", "Personal car", 0, "2026-05-06", "Supplier visit in Fremont", 392],
    ["software", "Fleetlog Cloud", 4_900, "2026-05-27", "Fleet log analysis seat", null], ["travel", "Bayline Air", 41_250, "2026-06-10", "Field trial in Austin", null],
    ["meals", "Harbor Noodle Bar", 7_120, "2026-06-24", "Onboarding lunch", null], ["lodging", "Pinecrest Inn", 10_600, "2026-07-15", "Night before the site install", null],
    ["mileage", "Personal car", 0, "2026-08-05", "Drives between Oakland and the warehouse", 820], ["software", "Sketchwell", 4_800, "2026-08-12", "Design tool seat", null],
    ["travel", "Cedar Rail", 9_800, "2026-08-18", "Train to the customer review", null], ["meals", "Lantern Diner", 6_900, "2026-07-28", "Dinner with the integration partner", null],
    ["travel", "Bayline Air", 29_300, "2026-04-02", "Conference travel, submitted after 60 days", null], ["meals", "Harbor Noodle Bar", 4_100, "2026-07-01", "Working lunch", null],
  ];
  // Who was at each meal, in claim order: colleagues employed on the day (at the claimant's own office), or guests.
  const attendees = ["Priya Raman, Marcus Hale", "Marcus Bell, field technician candidate", "Felix Ambrose, Lena Brooks, Rhea Kapoor", "Ruth Okoro, partner integration lead", "Lena Brooks"];
  // expenses.decide refuses a self-approval: the People admin's own claim is decided by the payroll admin.
  const [admin] = await L.tx.select().from(principals).where(eq(principals.id, "usr_dana"));
  const seen = new Map<string, policy.PolicyItem[]>();
  let meal = 0;
  for (const [i, [category, merchant, listed, date, purpose, miles]] of claims.entries()) {
    const late = purpose.includes("after 60 days");
    const w = late && rafael ? rafael : emp[(i * 7) % emp.length]!;
    const decider = admin?.workerId === w.id ? "usr_theo" : "usr_dana";
    const submitted = late ? "2026-06-15" : new Date(Date.parse(`${date}T12:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
    const decided = new Date(Date.parse(`${submitted}T12:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
    const id = await newId(L.tx, "exp_");
    // Mileage is paid at the IRS rate on the drive's date (72.5 cents to Jun 30, 76 cents from Jul 1), as the engine computes it.
    const cents = miles ? policy.mileageCents(miles, policy.mileageRateX10(date) ?? 0) : listed;
    const who = category === "meals" ? attendees[meal++ % attendees.length]! : null;
    const extract = miles ? null : { merchant, date, total_cents: cents, source: "simulated extractor (sidecar)" };
    // The checks are the policy engine's own result at submission, not hand-written JSON.
    const item: policy.PolicyItem = { id, workerId: w.id, category: category as policy.PolicyItem["category"], merchant, amountCents: cents, transactionDate: date, submittedDate: submitted,
      businessPurpose: purpose, attendees: who, milesX10: miles, tripRef: null, preApprovalRef: null, hasReceipt: !miles, extract: extract ? { totalCents: cents, date, merchant } : null, status: "submitted" };
    const checks = policy.evaluateExpense(item, { worker: { id: w.id, workState: w.workState, startDate: w.startDate, endDate: w.endDate }, others: seen.get(w.id) ?? [] }).checks;
    seen.set(w.id, [...(seen.get(w.id) ?? []), { ...item, status: "paid" }]);
    // Every claim but mileage carries its receipt (the policy blocks lodging and $75 and up without one), stored the
    // way an upload stores it, so the page's receipt column and the checks above agree.
    const receiptUploadId = extract ? await receiptUpload(L, w.id, id, i, pt(submitted, 9), JSON.stringify(extract)) : null;
    await L.tx.insert(expenses).values({ id, companyId: CO, workerId: w.id, category, merchant, amountCents: cents, transactionDate: date, submittedAt: pt(submitted, 9), businessPurpose: purpose,
      attendees: who, milesX10: miles, receiptUploadId, receiptExtractJson: extract ? JSON.stringify(extract) : null, status: "paid",
      checksJson: JSON.stringify(checks),
      approverPrincipalId: decider, decidedBy: decider, decidedAt: pt(decided, 11), decisionReasonCode: null,
      decisionNote: late ? "Paid as taxable wages (accountable plan window passed). Reimbursed on the previous provider's payroll." : "Reimbursed on the previous provider's payroll.", policyVersion: 1, source: i % 5 === 0 ? "email" : "portal" });
    L.action({ ts: pt(decided, 11), actorKind: "human", actorId: decider, command: "expenses.decide", args: { expense_id: id, decision: late ? "approve_taxable" : "approve" }, summary: `Approved expense ${id} for ${w.firstName} ${w.lastName}${late ? " as taxable wages" : ""}`, reversible: "no" });
    L.bump("expenses");
  }
}

/**
 * A Greenhouse delivery as the webhook route and the hire handler apply it: integrations.record_delivery stores it
 * (svc_events), and integrations.record_ats_hire re-reads the application and applies it, both on the action log with
 * the commands' own summaries.
 */
async function greenhouseDelivery(L: MotionApi, key: string, action: string, at: string, app: string, outcome: string, offerId: string): Promise<void> {
  const raw = createHash("sha256").update(key).digest("hex");
  const id = await newId(L.tx, "dlv_");
  await L.tx.insert(integrationDeliveries).values({ id, vendor: "greenhouse", dedupeKey: key, action, receivedAt: at, verified: true, rawSha256: raw, appliedAt: at, error: null });
  L.bump("integration_deliveries");
  L.action({ ts: at, actorKind: "system", actorId: "svc_events", command: "integrations.record_delivery", args: { vendor: "greenhouse", dedupe_key: key, action, raw_sha256: raw, application_ref: app },
    summary: `Stored greenhouse delivery ${id} (${action})`, reversible: "no" });
  L.action({ ts: at, actorKind: "system", actorId: "svc_events", command: "integrations.record_ats_hire", args: { vendor: "greenhouse", application_ref: app, delivery_id: id },
    summary: `Greenhouse application ${app}: ${outcome} (offer ${offerId})`, reversible: "no" });
}

/** Two earlier Greenhouse hire deliveries that became draft offers (Tess and Marisol), Marisol's later offer update,
 * and one resolved and one open sync item. */
async function seedIntegrations(L: MotionApi): Promise<void> {
  const { tx } = L;
  const offs = await tx.select().from(offers).orderBy(asc(offers.id));
  const linked = offs.filter((o) => ["Tess", "Marisol"].includes(o.candidateFirst));
  // The deliveries in the order Greenhouse sent them: Marisol's hire (Oct 19), her later offer version (Oct 22) and
  // Tess's hire (Oct 23).
  const app = (o: (typeof linked)[number]) => String(6600090 + linked.indexOf(o));
  const later = linked.find((o) => o.candidateFirst === "Marisol");
  const sent = [...linked.map((o) => ({ at: o.createdAt ?? pt("2026-10-19", 10), o, update: false })), ...(later ? [{ at: pt("2026-10-22", 16), o: later, update: true }] : [])]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  for (const d of sent) {
    // A later offer version on a linked application: a changed start date is a sync conflict (below), never an overwrite.
    if (d.update) { await greenhouseDelivery(L, `gh-offer-${app(d.o)}-v2`, "offer_updated", d.at, app(d.o), "conflict", d.o.id); continue; }
    await greenhouseDelivery(L, `gh-hire-${app(d.o)}`, "hire_candidate", d.at, app(d.o), "imported", d.o.id);
    await tx.insert(extLinks).values({ id: await newId(tx, "extl_"), companyId: CO, vendor: "greenhouse", extType: "application", extId: app(d.o), weftType: "offer", weftId: d.o.id,
      extVersion: 1, status: "linked", createdAt: d.at, updatedAt: d.at });
  }
  // Same detail shapes the Greenhouse engine writes (packages/core/src/integrations/ats.ts): a hire at an office Weft
  // has not mapped imports at Remote US with the state from the office location and opens an unmapped-value item on
  // the offer, and a start date changed in a later offer version is a conflict on the linked offer with both values,
  // so "Take Greenhouse value" applies a real date.
  const [tess, marisol] = linked;
  const tessApp = String(6600090);
  if (tess) {
    // Tess's role is the Firmware Test Engineer job at the Boulder field office, which stays unmapped (the simulated
    // hire control lands there too). Sam kept the offer at Remote US in Colorado rather than mapping the office.
    await tx.insert(syncItems).values({ id: await newId(tx, "syn_"), companyId: CO, vendor: "greenhouse", kind: "unmapped_value", subjectRef: tess.id, status: "resolved",
      detailJson: JSON.stringify({ field: "office", ext_id: "2200109", ext_name: "Boulder Field Office", fallback: "wkp_remote", work_state: tess.workState, application_ref: tessApp,
        reason: "This Greenhouse office has no Weft workplace yet. The offer uses Remote US with the state from the office location.", key: "office:2200109", resolution: "weft" }),
      createdAt: tess.createdAt ?? pt("2026-10-23", 15), resolvedAt: new Date(Date.parse(tess.createdAt ?? pt("2026-10-23", 15)) + 3_600_000).toISOString(), resolvedBy: "usr_sam" });
  }
  if (marisol) {
    const ref = app(marisol);
    await tx.update(extLinks).set({ extVersion: 2, updatedAt: pt("2026-10-22", 16) }).where(and(eq(extLinks.vendor, "greenhouse"), eq(extLinks.extId, ref)));
    await tx.insert(syncItems).values({ id: await newId(tx, "syn_"), companyId: CO, vendor: "greenhouse", kind: "sync_conflict", subjectRef: marisol.id, status: "open",
      detailJson: JSON.stringify({ field: "start_date", label: "Start date", weft_value: marisol.startDate, vendor_value: "2026-11-23", offer_version: "2", application_ref: ref, key: "start_date:2026-11-23" }), createdAt: pt("2026-10-22", 16), resolvedAt: null, resolvedBy: null });
  }
  L.bump("sync_items", 2);
  if (tess && marisol) await seedGreenhouseHires(L, tess, marisol);
}

/**
 * The two hires as the Greenhouse simulator holds them, so ats.get_hire reads the applications the links and sync
 * items name: Tess on the Boulder Firmware Test Engineer job (offer v1), and Marisol on a Field Robotics Technician job
 * at the Austin Yard whose v1 offer was replaced by v2 with the later start date. Each link's version is the current
 * offer's, so the poll finds nothing new, and the value snapshots are what the import and the v2 update saw. The
 * connection's last sync is the last delivery Weft applied.
 */
async function seedGreenhouseHires(L: MotionApi, tess: typeof offers.$inferSelect, marisol: typeof offers.$inferSelect): Promise<void> {
  const { tx } = L;
  const rec = async (kind: string, body: Record<string, unknown>, createdAt: string, updatedAt: string, version = 1) => {
    await tx.insert(simVendorRecords).values({ id: await newId(tx, "simx_"), vendor: "greenhouse", kind, extId: String(body.id), version, bodyJson: JSON.stringify(body), createdAt, updatedAt });
    L.bump("sim_vendor_records");
  };
  const candidate = (id: number, o: typeof tess, at: string) => ({ id, created_at: at, updated_at: at, first_name: o.candidateFirst, last_name: o.candidateLast, preferred_name: null, company: null, title: null,
    last_activity_at: at, private: false, can_email: true, time_zone: null, tags: [], linked_user_ids: [], phone_numbers: [], addresses: [], email_addresses: [{ value: o.candidateEmail, type: "personal" }],
    website_addresses: [], social_media_addresses: [], custom_fields: {} });
  const application = (id: number, candidateId: number, jobId: number, created: string, updated: string) => ({ id, created_at: created, updated_at: updated, candidate_id: candidateId, job_id: jobId,
    job_post_id: null, stage_id: null, job_interview_stage_id: null, stage_name: "Offer", status: "hired", prospect: false, needs_decision: false, rejected_at: null, rejection_reason_id: null,
    last_activity_at: updated, source_id: null, referrer_id: null, recruiter_id: null, coordinator_id: null, agency_note_id: null, location_address: null, answers: [], prospective_job_ids: [], custom_fields: {} });
  const offer = (id: number, version: number, applicationId: number, jobId: number, candidateId: number, status: string, startsOn: string, sentOn: string, resolvedAt: string, created: string, updated: string, base: number) => ({
    id, created_at: created, updated_at: updated, version, application_id: applicationId, job_id: jobId, candidate_id: candidateId, opening_id: null, status, starts_on: startsOn, sent_on: sentOn,
    resolved_at: resolvedAt, custom_fields: { salary: { amount: base / 100, unit: "USD" } } });
  // Marisol's job: Operations at the Austin Yard (both mapped), opened with the other Larkspur jobs.
  await rec("job", { id: 4_400_104, name: marisol.title, requisition_id: "LR-104", status: "open", confidential: false, opened_at: "2026-09-01T16:00:00.000Z", closed_at: null,
    created_at: "2026-09-01T16:00:00.000Z", updated_at: "2026-10-20T16:00:00.000Z", departments: [{ id: 3_300_103, name: "Operations", external_id: null }],
    offices: [{ id: 2_200_102, name: "Austin Yard", location: { name: "Austin, TX" }, external_id: null }], custom_fields: { employment_type: "Full-time" } }, "2026-09-01T16:00:00.000Z", "2026-10-20T16:00:00.000Z");
  const tessHired = tess.createdAt ?? pt("2026-10-23", 15);
  await rec("candidate", candidate(5_500_090, tess, "2026-09-14T16:00:00.000Z"), "2026-09-14T16:00:00.000Z", "2026-09-14T16:00:00.000Z");
  await rec("application", application(6_600_090, 5_500_090, 4_400_103, "2026-09-14T16:00:00.000Z", tessHired), "2026-09-14T16:00:00.000Z", tessHired);
  await rec("offer", offer(7_700_090, 1, 6_600_090, 4_400_103, 5_500_090, "Accepted", tess.startDate, "2026-10-21", tessHired, pt("2026-10-21", 10), tessHired, tess.baseCents), pt("2026-10-21", 10), tessHired);
  const marisolHired = marisol.createdAt ?? pt("2026-10-19", 10);
  const v2 = pt("2026-10-22", 16);
  await rec("candidate", candidate(5_500_091, marisol, "2026-09-08T16:00:00.000Z"), "2026-09-08T16:00:00.000Z", "2026-09-08T16:00:00.000Z");
  await rec("application", application(6_600_091, 5_500_091, 4_400_104, "2026-09-08T16:00:00.000Z", v2), "2026-09-08T16:00:00.000Z", v2, 2);
  await rec("offer", offer(7_700_091, 1, 6_600_091, 4_400_104, 5_500_091, "Deprecated", marisol.startDate, "2026-10-16", marisolHired, pt("2026-10-16", 10), v2, marisol.baseCents), pt("2026-10-16", 10), v2, 2);
  await rec("offer", offer(7_700_092, 2, 6_600_091, 4_400_104, 5_500_091, "Accepted", "2026-11-23", "2026-10-16", marisolHired, v2, v2, marisol.baseCents), v2, v2);
  // The vendor values each application was last read with (integrations store valueHash), as the import writes them.
  const valueHash = (v: unknown) => sha256Hex(JSON.stringify(v ?? null));
  for (const [app, start, base, seenAt] of [["6600090", tess.startDate, tess.baseCents, tessHired], ["6600091", "2026-11-23", marisol.baseCents, v2]] as const) {
    for (const [field, v] of [["start_date", start], ["salary_minor", base], ["salary_currency", "USD"]] as const) {
      await tx.insert(extSnapshots).values({ vendor: "greenhouse", extType: "application", extId: app, field, valueHash: valueHash(v), seenAt });
    }
  }
  await tx.update(integrationConnections).set({ lastSyncAt: tessHired > v2 ? tessHired : v2, updatedAt: tessHired > v2 ? tessHired : v2 }).where(eq(integrationConnections.id, "intc_greenhouse"));
}

/** One carrier invoice line, as the carrier simulator stores it (packages/sim/src/carrier.ts). */
interface CarrierLine { workerId: string; planId: string; amountCents: number; tier: string; periods: number }
/** A clock stopped at `at`, so a command run for a past day stamps its rows and its mail with that instant. */
export const stoppedAt = (at: string): SimClock => ({ now: () => at, rate: () => 0, advance: async () => {}, set: async () => {} });
/** The rate Juniper Mutual billed for the HDHP's employee-only tier in September: its 2027 rate, a quarter early. */
const HDHP_EE_2027_CENTS = 4_850;

/**
 * August and September reconciled as benefits.reconcile reconciles a month: the Juniper invoice is stored the way the
 * carrier simulator stores one, Sam runs the reconciliation on the second of the next month, and the findings are the
 * command's own (kinds, amounts, deductions and text). August billed Rafael Ostrander's coverage after it ended with the
 * July departure; September billed Elise Navarro's medical at the family tier and Sam Okafor's HDHP at the carrier's
 * 2027 rate. The carrier credited Rafael's premium and Elise's difference on the next invoice, and Sam disputed the HDHP
 * line on Oct 2 with benefits.dispute_finding (the email is in the outbox). October stays un-run for the tour. It runs
 * after the pay history import and the leavers' terminated enrollments, which the comparison reads.
 */
export async function seedReconciliation(L: Pick<MotionApi, "tx" | "bump" | "action">): Promise<void> {
  const { tx } = L;
  const people = await tx.select().from(workers).where(eq(workers.companyId, CO));
  const person = (first: string, last: string) => {
    const w = people.find((x) => x.firstName === first && x.lastName === last);
    if (!w) throw new Error(`rich seed: no worker ${first} ${last}`);
    return w;
  };
  const rafael = person("Rafael", "Ostrander"), elise = person("Elise", "Navarro"), sam = person("Sam", "Okafor");
  const plans = (await tx.select().from(benefitPlans).where(and(eq(benefitPlans.companyId, CO), eq(benefitPlans.carrier, RECON_CARRIER)))).filter((x) => RECON_BILLED_TYPES.includes(x.type));
  const planById = new Map(plans.map((x) => [x.id, x]));
  const price = (planId: string, tier: string) => (JSON.parse(planById.get(planId)!.pricesJson) as Record<string, number>)[tier] ?? 0;
  const medical = (planId: string) => planById.get(planId)?.type === "medical";
  const enr = (await tx.select().from(benefitEnrollments).orderBy(asc(benefitEnrollments.workerId), asc(benefitEnrollments.id))).filter((e) => planById.has(e.planId));
  const asSam = (at: string) => {
    const clock = stoppedAt(at);
    return { ctx: directCtx(clock, { principal: { id: "usr_sam", kind: "human", role: "hr_manager" }, onBehalfOf: null, surface: "human_ui", agentKind: null, now: at }), deps: directDeps(tx, clock, createSimulators({ db: tx, clock })) };
  };
  // Per month: the bill's errors, the findings they must give, and what became of each (credited on the next invoice,
  // or disputed by email).
  const months: { month: string; at: string; bill: (lines: CarrierLine[]) => void; expect: string[]; credit: Record<string, string>; dispute: Record<string, string> }[] = [
    { month: "2026-08", at: pt("2026-09-02", 10), expect: [`terminated_but_billed|${rafael.id}`], credit: { [`terminated_but_billed|${rafael.id}`]: "The carrier credited the premium on the September invoice." }, dispute: {},
      // The carrier was never told Rafael's coverage ended on Jul 31 and billed August in full.
      bill: (lines) => { for (const e of enr.filter((x) => x.workerId === rafael.id)) lines.push({ workerId: e.workerId, planId: e.planId, tier: e.tier ?? "ee", periods: 2, amountCents: price(e.planId, e.tier ?? "ee") * 2 }); } },
    { month: "2026-09", at: pt("2026-10-02", 10), expect: [`wrong_tier|${elise.id}`, `amount_mismatch|${sam.id}`], credit: { [`wrong_tier|${elise.id}`]: "The carrier credited the difference on the October invoice." },
      dispute: { [`amount_mismatch|${sam.id}`]: "The carrier billed its 2027 rate a quarter early; disputed on Oct 2 and waiting for its reply." },
      bill: (lines) => {
        for (const l of lines) {
          if (l.workerId === elise.id && medical(l.planId)) { l.tier = "family"; l.amountCents = price(l.planId, "family") * l.periods; }
          if (l.workerId === sam.id && medical(l.planId) && l.tier === "ee") l.amountCents = HDHP_EE_2027_CENTS * l.periods;
        }
      } },
  ];
  for (const m of months) {
    // The month's bill as the carrier builds it (each in-force enrollment at its tier, per covered period), with the
    // month's errors.
    const periods = reconPeriods(m.month);
    const lines: CarrierLine[] = [];
    for (const e of enr) {
      const onFile = e.status === "active" || (e.status === "terminated" && e.effectiveTo !== null);
      const n = periods.filter((x) => onFile && e.effectiveFrom <= x.end && (e.effectiveTo === null || e.effectiveTo >= x.start)).length;
      if (n > 0) lines.push({ workerId: e.workerId, planId: e.planId, tier: e.tier ?? "ee", periods: n, amountCents: price(e.planId, e.tier ?? "ee") * n });
    }
    m.bill(lines);
    await tx.insert(simCarrierInvoices).values({ id: await newId(tx, "simv_"), month: m.month, carrier: RECON_CARRIER, linesJson: JSON.stringify(lines), totalCents: lines.reduce((t, l) => t + l.amountCents, 0) });
    L.bump("sim_carrier_invoices");
    const { ctx, deps } = asSam(m.at);
    const out = await runDirect("benefits.reconcile", { month: m.month }, ctx, deps);
    L.action({ ts: m.at, actorKind: "human", actorId: "usr_sam", command: "benefits.reconcile", args: { month: m.month }, summary: out.summary, reversible: "no" });
    const found = (await tx.select().from(benefitReconFindings).where(and(eq(benefitReconFindings.companyId, CO), eq(benefitReconFindings.month, m.month)))).sort((a, b) => (a.id < b.id ? -1 : 1));
    const keys = found.map((f) => `${f.kind}|${f.workerId}`);
    if ([...keys].sort().join(",") !== [...m.expect].sort().join(",")) throw new Error(`rich seed: ${m.month} reconciled to ${keys.join(", ")}, not ${m.expect.join(", ")}`);
    L.bump("benefit_recon_findings", found.length);
    for (const f of found) {
      const k = `${f.kind}|${f.workerId}`;
      if (m.credit[k]) { await tx.update(benefitReconFindings).set({ status: "resolved", detail: `${f.detail} ${m.credit[k]}` }).where(eq(benefitReconFindings.id, f.id)); continue; }
      if (!m.dispute[k]) continue;
      // Disputed from the Reconciliation tab: a person's own click, so the command runs as Sam and sends the email.
      const at = new Date(Date.parse(m.at) + 10 * 60_000).toISOString();
      const d = asSam(at);
      const sent = await runDirect("benefits.dispute_finding", { finding_id: f.id }, d.ctx, d.deps);
      await tx.update(benefitReconFindings).set({ detail: `${f.detail} ${m.dispute[k]}` }).where(eq(benefitReconFindings.id, f.id));
      L.action({ ts: at, actorKind: "human", actorId: "usr_sam", command: "benefits.dispute_finding", args: { finding_id: f.id }, summary: sent.summary, reversible: "no" });
      L.bump("sim_email_messages");
    }
  }
}

/** Device orders for the 2026 hires, one in transit, and the contractors' guest accounts, forms and contracts. */
async function seedItAndContractors(L: MotionApi, ws: W[], hireId: string | null): Promise<void> {
  const { tx } = L;
  for (const w of ws.filter((x) => x.type === "employee" && x.startDate >= "2026-01-01")) {
    const shipped = w.id === "wrk_0022";
    const orderRef = await newId(tx, "simd_");
    await tx.insert(simDeviceOrders).values({ id: orderRef, workerId: w.id, sku: "larkspur-standard-laptop", shipTo: "Oakland office", priceCents: 189_900, status: shipped ? "shipped" : "delivered",
      eta: pt(shipped ? "2026-10-28" : w.startDate, 12), createdAt: pt(new Date(Date.parse(`${w.startDate}T12:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10), 10) });
    L.bump("sim_device_orders");
    // The hire's laptop is the one this order sends: delivered and assigned, or Mira's, still on its way.
    await tx.update(devices).set({ orderRef, ...(shipped ? { status: "shipped" } : {}) }).where(and(eq(devices.workerId, w.id), eq(devices.model, "Larkspur standard laptop")));
  }
  for (const w of ws.filter((x) => x.type === "contractor")) {
    await idpAccount(L, w.id, "chat", `${handleFor("chat", w.firstName, w.lastName)}.guest`, ["eng-contractors"], "active", pt(w.startDate, 9));
    await tx.insert(devices).values({ id: await newId(tx, "dev_"), workerId: w.id, model: "Contractor field tablet", status: "delivered", orderRef: null, priceCents: 64_900 });
    const body = `Independent contractor agreement\nLarkspur Robotics\n${w.firstName} ${w.lastName}\nMonthly fee in ${w.currency}, paid on the payment rail.`;
    await tx.insert(documents).values({ id: await newId(tx, "doc_"), companyId: CO, workerId: w.id, offerId: null, kind: "offer_letter", title: "Independent contractor agreement", status: "signed", bodyText: body,
      sha256: sha256Hex(body), createdAt: pt(w.startDate, 9), sentAt: pt(w.startDate, 9), signedAt: pt(w.startDate, 15) });
    L.bump("documents"); L.bump("devices");
  }
  // The accepted hire's accounts were provisioned ahead of the start date. None is left provisioning: the identity
  // provider finishes one on its next tick and Weft's copy would not follow it (no sync from the provider yet).
  if (hireId) {
    const hire = (await tx.select().from(workers).where(eq(workers.id, hireId)))[0];
    if (hire) {
      // The groups every employee's accounts start in (it step defaultGroups), at the checklist's IT accounts step.
      for (const [system, status] of [["google_ws", "active"], ["chat", "active"], ["github", "active"]] as const) {
        await idpAccount(L, hireId, system, handleFor(system, hire.firstName, hire.lastName), defaultGroups(system, "hardware"), status, pt("2026-10-12", 11));
      }
    }
  }
  // New-hire benefits election windows, 30 days from the first day: Mira's opened on hers; Elias's was scheduled at
  // signing and opens on his start date, Nov 30. No reminder has gone out: Mira's first falls 14 days before the close.
  const signed = hireId ? (await tx.select().from(workers).where(eq(workers.id, hireId)))[0]?.createdAt ?? null : null;
  for (const [wid, opens, closes, status, created] of [["wrk_0022", "2026-10-19", "2026-11-18", "open", pt("2026-10-19", 8)], [hireId, "2026-11-30", "2026-12-30", "scheduled", signed]] as const) {
    if (!wid || !created) continue;
    await tx.insert(enrollmentWindows).values({ id: await newId(tx, "ewn_"), companyId: CO, workerId: wid, kind: "new_hire", lifeEventId: null, opensOn: opens, closesOn: closes, status, remindersSent: 0, createdAt: created });
    L.bump("enrollment_windows");
  }
  void contractorTaxForms;
}

/** The October expense decisions already on the planted claims, as Nitish's decisions on the action log. */
async function seedExpenseDecisions(L: MotionApi, ws: W[]): Promise<void> {
  const decided = (await L.tx.select().from(expenses).orderBy(asc(expenses.id))).filter((e) => (e.status === "approved" || e.status === "declined") && e.decidedAt && e.id <= "exp_0014");
  for (const e of decided) {
    const w = ws.find((x) => x.id === e.workerId);
    const who = w ? `${w.firstName} ${w.lastName}` : e.workerId;
    const approve = e.status === "approved";
    L.action({ ts: e.decidedAt!, actorKind: "human", actorId: e.decidedBy ?? "usr_dana", command: "expenses.decide", args: { expense_id: e.id, decision: approve ? "approve" : "decline" },
      summary: `${approve ? "Approved" : "Declined"} expense ${e.id} for ${who}`, reversible: "no" });
  }
}

export async function seedRichMotion(L: MotionApi, ws: W[]): Promise<void> {
  await seedExpenseDecisions(L, ws);
  await seedNoorSend(L);
  const hireId = await seedHiring(L, ws);
  await seedPortalHires(L);
  await seedExpenseHistory(L, ws);
  await seedIntegrations(L);
  await seedItAndContractors(L, ws, hireId);
}
