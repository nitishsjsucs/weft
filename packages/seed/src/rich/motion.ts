// Rich profile, part 2: hiring in every offer state, an accepted hire who is still onboarding, paid expense history,
// integration deliveries and sync items, reconciliation history, device orders and the contractors' accounts and
// documents. Same rules as rich/index.ts: add rows, never edit a planted one.
import { and, asc, eq } from "drizzle-orm";
import {
  benefitReconFindings, companies, contractorTaxForms, departments, devices, documents, enrollmentWindows, expenses, extLinks, extSnapshots, integrationConnections, integrationDeliveries, itAccounts,
  offers, onboardingTasks, payRates, principals, screeningOrders, simDeviceOrders, simEmailMessages, simIdpAccounts, simVendorRecords, syncItems, taxProfiles, workers, type DbTx,
} from "@weft/db";
import { confidentialityText, defaultGroups, expenses as policy, handleFor, newId, offerLetterFor, payroll, sha256Hex } from "@weft/core";
import type { Preview } from "@weft/contracts";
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

async function email(L: MotionApi, to: string, subject: string, body: string, kind: string, ref: string, ts: string) {
  await L.tx.insert(simEmailMessages).values({ id: await newId(L.tx, "eml_"), toAddr: to, fromAddr: "people@larkspur.example", subject, body, kind, relatedRef: ref, ts });
  L.bump("sim_email_messages");
}

/** Offers in every lifecycle state, with their mail and checks; one accepted hire who starts Nov 9. */
async function seedHiring(L: MotionApi, ws: W[]): Promise<string | null> {
  const { tx } = L;
  const imani = "wrk_0004";
  // An offer's manager is its department's lead unless one is named, as documents.create_offer sets it.
  const leadOf = new Map((await tx.select().from(departments)).map((d) => [d.id, d.leadWorkerId]));
  type O = { first: string; last: string; title: string; dept: string; wkp: string; state: string; base: number; start: string; status: string; created: string; sent?: string; viewed?: string; voided?: string; expires?: string; accepted?: string };
  const list: O[] = [
    { first: "Tess", last: "Harlow", title: "Firmware Test Engineer", dept: "dpt_hardware", wkp: "wkp_remote", state: "CO", base: 13_800_000, start: "2026-12-07", status: "draft", created: pt("2026-10-23", 15) },
    { first: "Marisol", last: "Quint", title: "Field Robotics Technician", dept: "dpt_operations", wkp: "wkp_austin", state: "TX", base: 7_600_000, start: "2026-11-16", status: "viewed", created: pt("2026-10-19", 10), sent: pt("2026-10-19", 11), viewed: pt("2026-10-20", 19), expires: "2026-10-30" },
    { first: "Elias", last: "Brandt", title: "Robotics Integration Engineer", dept: "dpt_hardware", wkp: "wkp_oakland", state: "CA", base: 15_200_000, start: "2026-11-09", status: "accepted", created: pt("2026-10-05", 10), sent: pt("2026-10-05", 11), viewed: pt("2026-10-05", 18), accepted: pt("2026-10-07", 9), expires: "2026-10-12" },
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
    if (o.status !== "draft") {
      // The letter and the agreement documents.send_offer writes (core offerLetterFor and confidentialityText), so the
      // portal shows and signs the same text, and its sha256, as for an offer sent from the app.
      // An expired or voided offer's unsigned documents are voided, as documents.expire_offers and void_offer leave them.
      const status = o.status === "accepted" ? "signed" : o.status === "voided" || o.status === "expired" ? "voided" : "sent";
      const ids = await offerDocuments(L, id, reserved, status, o.sent ?? o.created, o.accepted ?? null);
      await tx.update(offers).set({ documentId: ids.letter }).where(eq(offers.id, id));
    }
    if (o.sent) await email(L, mail, `Your offer from Larkspur Robotics: ${o.title}`, `Hi ${o.first}, your offer is ready to review and sign in the Weft portal. It expires on ${o.expires}.`, "offer_sent", id, o.sent);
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
    L.action({ ts: o.created, actorKind: "human", actorId: "usr_sam", command: "offers.create", args: { offer_id: id }, summary: `Drafted offer ${id} for ${o.first} ${o.last}, ${o.title}`, reversible: "no" });
  }
  // The accepted hire's checklist: five of seven done, bank and I-9 still open.
  if (hireId) {
    for (const [kind, status, owner] of [["sign_offer", "done", "employee"], ["sign_confidentiality", "done", "employee"], ["federal_w4", "done", "employee"], ["state_withholding", "done", "employee"], ["direct_deposit", "pending", "employee"],
      ["i9_sim", "pending", "hr"], ["benefits_selection", "done", "employee"], ["it_accounts", "done", "agent"]] as const) {
      await tx.insert(onboardingTasks).values({ id: await newId(tx, "obt_"), workerId: hireId, kind, status, owner, dueOn: "2026-11-09", doneAt: status === "done" ? pt("2026-10-12", 11) : null });
      L.bump("onboarding_tasks");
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
  await email(L, noor.candidateEmail, `Your offer from Larkspur Robotics: ${noor.title}`, `Hi ${noor.candidateFirst}, your offer is ready to review and sign in the Weft portal. It expires on 2026-11-01.`, "offer_sent", noor.id, sent);
  L.action({ ts: created, actorKind: "human", actorId: "usr_sam", command: "offers.create", args: { offer_id: noor.id }, summary: `Drafted offer ${noor.id} for ${noor.candidateFirst} ${noor.candidateLast}, ${noor.title}`, reversible: "no" });
}

/** Paid claims from January to August, reimbursed on the previous provider's payroll (the imported runs carry them). */
async function seedExpenseHistory(L: MotionApi, ws: W[]): Promise<void> {
  const emp = ws.filter((w) => w.type === "employee" && w.status === "active" && w.startDate < "2026-01-01");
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
  const attendees = ["Priya Raman, Marcus Hale", "Ana Sousa", "Jonah Pell, Kofi Mensah, Mira Delgado", "Ben Ashdown", "Lena Brooks"];
  const seen = new Map<string, policy.PolicyItem[]>();
  let meal = 0;
  for (const [i, [category, merchant, listed, date, purpose, miles]] of claims.entries()) {
    const w = emp[(i * 7) % emp.length]!;
    const late = purpose.includes("after 60 days");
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
      approverPrincipalId: "usr_dana", decidedBy: "usr_dana", decidedAt: pt(decided, 11), decisionReasonCode: late ? "taxable_late" : null,
      decisionNote: late ? "Paid as taxable wages (accountable plan window passed). Reimbursed on the previous provider's payroll." : "Reimbursed on the previous provider's payroll.", policyVersion: 1, source: i % 5 === 0 ? "email" : "portal" });
    L.action({ ts: pt(decided, 11), actorKind: "human", actorId: "usr_dana", command: "expenses.decide", args: { expense_id: id, decision: late ? "approve_taxable" : "approve" }, summary: `Approved expense ${id} for ${w.firstName} ${w.lastName}${late ? " as taxable wages" : ""}`, reversible: "no" });
    L.bump("expenses");
  }
}

/** Two earlier Greenhouse deliveries that became draft offers, and one resolved and one open sync item. */
async function seedIntegrations(L: MotionApi): Promise<void> {
  const { tx } = L;
  const offs = await tx.select().from(offers).orderBy(asc(offers.id));
  const linked = offs.filter((o) => ["Tess", "Marisol"].includes(o.candidateFirst));
  for (const [i, o] of linked.entries()) {
    const key = `gh-hire-${6600090 + i}`;
    await tx.insert(integrationDeliveries).values({ id: await newId(tx, "dlv_"), vendor: "greenhouse", dedupeKey: key, action: "candidate_hired", receivedAt: o.createdAt ?? pt("2026-10-19", 10),
      verified: true, rawSha256: createHash("sha256").update(key).digest("hex"), appliedAt: o.createdAt ?? pt("2026-10-19", 10), error: null });
    await tx.insert(extLinks).values({ id: await newId(tx, "extl_"), companyId: CO, vendor: "greenhouse", extType: "application", extId: String(6600090 + i), weftType: "offer", weftId: o.id,
      extVersion: 1, status: "linked", createdAt: o.createdAt ?? pt("2026-10-19", 10), updatedAt: o.createdAt ?? pt("2026-10-19", 10) });
    L.bump("integration_deliveries");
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
    const app = String(6600091);
    await tx.update(extLinks).set({ extVersion: 2, updatedAt: pt("2026-10-22", 16) }).where(and(eq(extLinks.vendor, "greenhouse"), eq(extLinks.extId, app)));
    const key = `gh-offer-${app}-v2`;
    await tx.insert(integrationDeliveries).values({ id: await newId(tx, "dlv_"), vendor: "greenhouse", dedupeKey: key, action: "candidate_hired", receivedAt: pt("2026-10-22", 16),
      verified: true, rawSha256: createHash("sha256").update(key).digest("hex"), appliedAt: pt("2026-10-22", 16), error: null });
    L.bump("integration_deliveries");
    await tx.insert(syncItems).values({ id: await newId(tx, "syn_"), companyId: CO, vendor: "greenhouse", kind: "sync_conflict", subjectRef: marisol.id, status: "open",
      detailJson: JSON.stringify({ field: "start_date", label: "Start date", weft_value: marisol.startDate, vendor_value: "2026-11-23", offer_version: "2", application_ref: app, key: "start_date:2026-11-23" }), createdAt: pt("2026-10-22", 16), resolvedAt: null, resolvedBy: null });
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

/** August clean (no findings), September with three findings (two resolved, one disputed); October stays un-run. */
async function seedReconciliation(L: MotionApi, ws: W[]): Promise<void> {
  const w = ws.find((x) => x.id === "wrk_0017");
  await L.tx.insert(benefitReconFindings).values({ id: await newId(L.tx, "rcf_"), companyId: CO, month: "2026-09", carrier: "Juniper Mutual", kind: "wrong_tier", workerId: w?.id ?? null, planId: null,
    billedCents: 98_400, expectedCents: 61_200, deductedCents: 61_200, status: "resolved", detail: "Billed at family tier after a tier change to employee and spouse; the carrier credited the difference on the October invoice.", createdAt: "2026-10-02T17:00:00.000Z" });
  const leaver = ws.find((x) => x.type === "employee" && x.endDate !== null && x.endDate >= "2026-07-01" && x.endDate <= "2026-08-31");
  await L.tx.insert(benefitReconFindings).values({ id: await newId(L.tx, "rcf_"), companyId: CO, month: "2026-09", carrier: "Juniper Mutual", kind: "terminated_but_billed", workerId: leaver?.id ?? null, planId: null,
    billedCents: 61_200, expectedCents: 0, deductedCents: 0, status: "resolved", detail: "Still billed after coverage ended with the August departure; the carrier credited the premium on the October invoice.", createdAt: "2026-10-02T17:05:00.000Z" });
  const sam = ws.find((x) => x.id === "wrk_0025");
  await L.tx.insert(benefitReconFindings).values({ id: await newId(L.tx, "rcf_"), companyId: CO, month: "2026-09", carrier: "Juniper Mutual", kind: "amount_mismatch", workerId: sam?.id ?? null, planId: null,
    billedCents: 39_800, expectedCents: 38_000, deductedCents: 38_000, status: "disputed", detail: "Billed at the 2027 rate a quarter early; a dispute went to the carrier on Oct 2 and is waiting for its reply.", createdAt: "2026-10-02T17:10:00.000Z" });
  L.bump("benefit_recon_findings", 3);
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
  // The accepted hire's accounts are being provisioned ahead of the start date.
  if (hireId) {
    const hire = (await tx.select().from(workers).where(eq(workers.id, hireId)))[0];
    if (hire) {
      // The groups every employee's accounts start in (it step defaultGroups), at the checklist's IT accounts step.
      for (const [system, status] of [["google_ws", "active"], ["chat", "active"], ["github", "provisioning"]] as const) {
        await idpAccount(L, hireId, system, handleFor(system, hire.firstName, hire.lastName), defaultGroups(system, "hardware"), status, pt("2026-10-12", 11));
      }
    }
  }
  // New-hire benefits election windows: Mira's is open now, Elias's opens on his first day.
  for (const [wid, opens, closes, status] of [["wrk_0022", "2026-10-19", "2026-11-18", "open"], [hireId, "2026-11-09", "2026-12-09", "scheduled"]] as const) {
    if (!wid) continue;
    await tx.insert(enrollmentWindows).values({ id: await newId(tx, "ewn_"), companyId: CO, workerId: wid, kind: "new_hire", lifeEventId: null, opensOn: opens, closesOn: closes, status, remindersSent: status === "open" ? 1 : 0, createdAt: pt(opens, 8) });
    L.bump("enrollment_windows");
  }
  void contractorTaxForms;
}

/** The October expense decisions already on the planted claims, as Vic's decisions on the action log. */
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
  await seedReconciliation(L, ws);
  await seedItAndContractors(L, ws, hireId);
}
