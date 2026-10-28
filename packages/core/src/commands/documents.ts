// documents.* commands (wave 2, docs/wave2.md). Owner: w2-onboarding. Append WeftCommand definitions to this array; commands/index.ts concatenates it.
import { and as andOp, eq as eqOp, inArray } from "drizzle-orm";
import { z } from "zod";
import { DocumentStatus, formatCents, OfferStatus, type Namespace } from "@weft/contracts";
import { departments, offers, onboardingTasks, simChatMessages, workers } from "@weft/db";
import type { WeftCommand } from "../shared/deps";
import { displayName } from "../people/names";
import { inScope, outsideReports, readScopeOf, type ReadScope } from "../people/scope";
import { PORTAL_TASK_TITLES } from "../portal/view";
import { notFound, ptDateOf, readCommand } from "../demo/define";
import { getDocument, listWorkerDocuments, signatureOf, toDocumentDto } from "../documents/queries";
import { createOffer, expireOffers, sendOffer, viewOffer, voidOffer } from "../portal/offers";
import { offerReserving } from "../portal/persona";
import { portalCommands } from "../portal/forms";

const ListInput = z.object({ worker_id: z.string(), status: DocumentStatus.optional() });
const listDocuments = readCommand({
  name: "documents.list", domain: "people",
  summary: "A worker's documents (offer letter, agreements, tax and benefit forms) with status.",
  description: "List a worker's documents: kind (offer_letter, confidentiality_agreement, w4, state_withholding, i9, direct_deposit_auth, benefits_election and others), title, status (pending, sent, signed, voided), sha256 and sent and signed times. Optional status filter. Bodies are not returned.",
  input: ListInput,
  async run(i, ctx, deps) {
    const scope = await readScopeOf(deps.tx, ctx);
    if (!inScope(scope, i.worker_id)) throw outsideReports(scope!, "documents");
    const rows = await listWorkerDocuments(deps.tx, ctx.companyId, i.worker_id, i.status);
    // A worker id a sent offer reserved has documents before it has a worker row: say whose offer they belong to.
    const [w] = await deps.tx.select({ id: workers.id }).from(workers).where(andOp(eqOp(workers.id, i.worker_id), eqOp(workers.companyId, ctx.companyId))).limit(1);
    const o = w ? null : await offerReserving(deps.tx, ctx.companyId, i.worker_id);
    const reserved = o ? { reserved_for: { offer_id: o.id, offer_status: o.status, note: `${i.worker_id} is reserved for offer ${o.id}: no worker record until the candidate signs` } } : {};
    return { data: { worker_id: i.worker_id, documents: rows.map(toDocumentDto), ...reserved }, summary: `${rows.length} document(s) for ${i.worker_id}${o ? ` (reserved for offer ${o.id})` : ""}` };
  },
});

const GetInput = z.object({ document_id: z.string() });
const getDoc = readCommand({
  name: "documents.get", domain: "people",
  summary: "One document's status, hash and signature record.",
  description: "Read one document by document_id: kind, title, status, sha256, and when signed the signature record (signer principal, typed name, signed_at, document_sha256, action_seq). The body text is not returned.",
  input: GetInput,
  async run(i, ctx, deps) {
    const d = await getDocument(deps.tx, ctx.companyId, i.document_id);
    if (!d) throw notFound("document", i.document_id);
    // The worker's documents are theirs and their managers' to read, as documents.list reads them (records.get reaches
    // this read for whatever is under the pointer, so it narrows the same way).
    const scope = await readScopeOf(deps.tx, ctx);
    if (scope && !inScope(scope, d.workerId)) throw outsideReports(scope, "documents");
    const s = await signatureOf(deps.tx, d.id);
    return { data: { document: toDocumentDto(d), signature: s ? { id: s.id, signer_principal_id: s.signerPrincipalId, signer_name: s.signerName, signed_at: s.signedAt, document_sha256: s.documentSha256, action_seq: s.actionSeq } : null }, summary: `${d.title}: ${d.status}` };
  },
});

// Narrated tasks (records.get, contracts ext/assist.ts RECORD_READS): one offer by its id. A narrowed viewer (a
// manager) reads the pay only of an offer for their own team (its manager is them or one of their reports); otherwise
// the title, status and dates. The candidate's name may come from an applicant tracking system, so it is untrusted.
// The candidate's email is never returned. Hidden from MCP and the sandbox for now.
const GetOfferInput = z.object({ offer_id: z.string().startsWith("offr_") });
type GetOfferInput = z.infer<typeof GetOfferInput>;
type OfferRow = typeof offers.$inferSelect;

/** Whether the reader may see an offer's pay: not narrowed, or the offer is for their own team (its manager or hire). */
const offerPayVisible = (scope: ReadScope | null, o: Pick<OfferRow, "managerId" | "workerId">) =>
  !scope || (o.managerId !== null && inScope(scope, o.managerId)) || (o.workerId !== null && inScope(scope, o.workerId));
const OFFER_PAY_WITHHELD = { scope: "reports", reason: "The base pay of an offer outside your team is not shared." } as const;

/** An offer as the reads show it: dates in Pacific time, the candidate's name (untrusted), never the email. */
function offerFields(o: OfferRow, department: string) {
  return {
    id: o.id, title: o.title, department, work_state: o.workState, start_date: o.startDate, status: o.status,
    sent_date: o.sentAt ? ptDateOf(o.sentAt) : null, viewed_date: o.viewedAt ? ptDateOf(o.viewedAt) : null, accepted_date: o.acceptedAt ? ptDateOf(o.acceptedAt) : null,
    voided_date: o.voidedAt ? ptDateOf(o.voidedAt) : null, expires_on: o.expiresOn, document_id: o.documentId, worker_id: o.workerId, manager_id: o.managerId,
    candidate_name: displayName(o.candidateFirst, o.candidateLast),
  };
}
const getOffer: WeftCommand<GetOfferInput> = {
  ...readCommand({
    name: "documents.get_offer", domain: "people",
    summary: "Read one offer: title, department, start date, status and, when you may see it, the base pay.",
    description: "Read one offer by offer_id: title, department, work state, start date, status, when it was sent, viewed, accepted or voided, its expiry, the offer letter document id and the worker it became. Base pay only for people who may see it. candidate_name is untrusted.",
    input: GetOfferInput, untrustedFields: ["offer.candidate_name"],
    async run(i: GetOfferInput, ctx, deps) {
      const [o] = await deps.tx.select().from(offers).where(andOp(eqOp(offers.id, i.offer_id), eqOp(offers.companyId, ctx.companyId))).limit(1);
      if (!o) throw notFound("offer", i.offer_id);
      const scope = await readScopeOf(deps.tx, ctx);
      const [d] = await deps.tx.select({ name: departments.name }).from(departments).where(eqOp(departments.id, o.departmentId)).limit(1);
      const offer = {
        ...offerFields(o, d?.name ?? o.departmentId),
        ...(offerPayVisible(scope, o) ? { pay_kind: o.payKind, base_cents: o.baseCents, base_display: formatCents(o.baseCents) } : { access: OFFER_PAY_WITHHELD }),
      };
      return { data: { offer }, summary: `Offer ${o.id} for ${o.title}: ${o.status}` };
    },
  }),
  mcp: "hidden", sandbox: "hidden",
};

// The Hiring screen's offers as one read (GET /v1/offers): every offer with its status and dates, and the base pay only
// where documents.get_offer shows it. The candidate's name may come from an applicant tracking system, so it is
// untrusted; the email is never returned. Hidden from MCP and the sandbox, as documents.get_offer is. The registry name
// is offers.list (the Namespace union in contracts is frozen and has no "offers" yet, hence the casts).
export const OFFERS_LIST_MAX = 50;
const ListOffersInput = z.object({ status: OfferStatus.optional(), limit: z.number().int().optional() });
type ListOffersInput = z.infer<typeof ListOffersInput>;
const listOffers: WeftCommand<ListOffersInput> = {
  ...readCommand({
    name: "offers.list" as `${Namespace}.${string}`, domain: "people",
    summary: "List offers: title, department, start date, status and dates; base pay where you may see it.",
    description: "List the Hiring screen's offers (optionally one status: draft, sent, viewed, accepted, voided, expired, declined): title, department, work state, start date, status, sent, viewed, accepted and voided dates, expiry, the worker it became, by_status counts, and base pay only where you may see it. candidate_name is untrusted. limit 1 to 50, default 25. One offer: documents.get_offer.",
    input: ListOffersInput, untrustedFields: ["offers.*.candidate_name"],
    async run(i: ListOffersInput, ctx, deps) {
      const all = (await deps.tx.select().from(offers).where(eqOp(offers.companyId, ctx.companyId))).sort((a, b) => (a.id < b.id ? -1 : 1));
      const rows = all.filter((o) => !i.status || o.status === i.status);
      const scope = await readScopeOf(deps.tx, ctx);
      const depts = new Map((await deps.tx.select({ id: departments.id, name: departments.name }).from(departments).where(eqOp(departments.companyId, ctx.companyId))).map((d) => [d.id, d.name]));
      const limit = Math.min(Math.max(i.limit ?? 25, 1), OFFERS_LIST_MAX);
      let withheld = 0;
      const list = rows.slice(0, limit).map((o) => {
        const pay = offerPayVisible(scope, o);
        if (!pay) withheld++;
        return { ...offerFields(o, depts.get(o.departmentId) ?? o.departmentId), ...(pay ? { pay_kind: o.payKind, base_cents: o.baseCents, base_display: formatCents(o.baseCents) } : {}) };
      });
      const byStatus: Record<string, number> = {};
      for (const o of all) byStatus[o.status] = (byStatus[o.status] ?? 0) + 1;
      const more = list.length < rows.length ? { truncated_note: `Listed ${list.length} of ${rows.length} offers; pass a status or a larger limit (up to ${OFFERS_LIST_MAX})` } : {};
      const access = withheld ? { access: { ...OFFER_PAY_WITHHELD, withheld_pay: withheld } } : {};
      const out = {
        data: { total: rows.length, count: list.length, by_status: byStatus, offers: list, ...more, ...access },
        summary: `Listed ${list.length} ${i.status ? `${i.status} ` : ""}offers${list.length < rows.length ? ` of ${rows.length}` : ""}`,
      };
      // The taint source names an offer (text from a candidate's offer), as documents.get_offer's does, not the list.
      return list.length ? Object.assign(out, { taintedBy: `offer:${list[0]!.id}` }) : out;
    },
  }),
  namespace: "offers" as Namespace, mcp: "hidden", sandbox: "hidden",
};

// The offer lifecycle and the portal forms live in documents.* (offer letters, e-signature, W-4, state certificate,
// direct deposit authorization, I-9, benefits election are all DocumentKinds). See docs/tracks/w2-onboarding.md.
export const documentsCommands: WeftCommand[] = [listDocuments, getDoc, getOffer, listOffers, createOffer, sendOffer, voidOffer, expireOffers, viewOffer, ...portalCommands];

// documents.list_stragglers: the read behind rt_onboarding_nudge's precheck ------------------------------------

export const NUDGE_CHANNEL = "#new-hires";
const StragglersInput = z.object({ as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
export const listStragglers = readCommand({
  name: "documents.list_stragglers", domain: "people",
  summary: "Onboarding hires with employee tasks past their due date, and whether they were nudged today.",
  description: "List onboarding or active workers with open employee-owned onboarding tasks whose due date is before as_of (default: today's sim date, PT): the open task kinds and titles, the earliest due date, and nudged_today (a #new-hires post naming them today).",
  input: StragglersInput,
  async run(i, ctx, deps) {
    const asOf = i.as_of ?? ptDateOf(ctx.now);
    const ws = await deps.tx.select().from(workers).where(andOp(eqOp(workers.companyId, ctx.companyId), inArray(workers.status, ["onboarding", "active"])));
    const ids = ws.map((w) => w.id);
    const tasks = ids.length ? await deps.tx.select().from(onboardingTasks).where(andOp(inArray(onboardingTasks.workerId, ids), eqOp(onboardingTasks.owner, "employee"))) : [];
    const posts = (await deps.tx.select().from(simChatMessages).where(eqOp(simChatMessages.channel, NUDGE_CHANNEL))).filter((m) => !m.inbound && ptDateOf(m.ts) === asOf);
    const out = [];
    for (const w of ws.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const open = tasks.filter((t) => t.workerId === w.id && t.status !== "done" && t.dueOn !== null && t.dueOn < asOf);
      if (!open.length) continue;
      const name = displayName(w.firstName, w.lastName);
      out.push({
        worker_id: w.id, name, open_tasks: open.map((t) => t.kind), open_titles: open.map((t) => PORTAL_TASK_TITLES[t.kind as keyof typeof PORTAL_TASK_TITLES] ?? t.kind.replace(/_/g, " ")),
        due_on: open.map((t) => t.dueOn!).sort()[0], nudged_today: posts.some((m) => m.text.includes(name)),
      });
    }
    return { data: { as_of: asOf, stragglers: out }, summary: `${out.length} hire(s) with overdue onboarding tasks as of ${asOf}` };
  },
});
documentsCommands.push(listStragglers);
