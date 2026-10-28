// it.* commands. Owner: t2-world. Append WeftCommand definitions to this array; commands/index.ts concatenates it.
import { z } from "zod";
import { formatCents } from "@weft/contracts";
import type { WeftCommand } from "../shared/deps";
import { readCommand, responseFormatField } from "../demo/define";
import { lookups } from "../people/queries";
import { listDevices, listItAccounts } from "../it/queries";
import { itWriteCommands } from "../it/writes";

/** Unfiltered lists return at most this many rows, the ones that need attention first. */
export const IT_LIST_MAX = 40;

/** Counts per value, in the order the values first appear. */
function countBy<T>(rows: readonly T[], key: (r: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[key(r)] = (out[key(r)] ?? 0) + 1;
  return out;
}
/** Rows that need attention first (anything but `done`), then by id; the order the list is cut in. */
const attentionFirst = <T extends { id: string; status: string }>(rows: readonly T[], done: string) =>
  [...rows].sort((a, b) => ((a.status === done ? 1 : 0) - (b.status === done ? 1 : 0)) || (a.id < b.id ? -1 : 1));
/** What a cut list left out, or nothing when every row is listed. */
const truncation = (shown: number, total: number, what: string) =>
  shown < total ? { truncated: true, truncated_note: `Listed ${shown} of ${total} ${what}; filter by worker_id or status for the rest` } : { truncated: false };

const AccountStatus = z.enum(["provisioning", "active", "suspended"]);
const ListAccountsInput = z.object({ worker_id: z.string().optional(), status: AccountStatus.optional(), ...responseFormatField });
type ListAccountsInput = z.infer<typeof ListAccountsInput>;
const listAccounts = readCommand({
  name: "it.list_accounts", domain: "it",
  summary: "List IT accounts (Google Workspace, chat, GitHub, SSO) by worker.",
  description: "List IT accounts in the simulated identity provider: worker name and id, system (google_ws, chat, github, sso), handle, groups and status (provisioning, active, suspended), with by_system and by_status counts. Filter by worker_id or status. Without worker_id at most 40 rows, accounts not active first; total and truncated say what was left out.",
  input: ListAccountsInput,
  async run(i: ListAccountsInput, ctx, deps) {
    const rows = (await listItAccounts(deps.tx, ctx.companyId, i.worker_id)).filter((a) => !i.status || a.status === i.status);
    const L = await lookups(deps.tx, ctx.companyId);
    const sorted = attentionFirst(rows, "active");
    const limit = i.worker_id ? rows.length : IT_LIST_MAX;
    const accounts = sorted.slice(0, limit).map((a) => ({ id: a.id, worker: L.person(a.workerId), system: a.system, handle: a.handle, groups: JSON.parse(a.groupsJson) as string[], status: a.status }));
    const cut = truncation(accounts.length, rows.length, "accounts, the ones not active first");
    return {
      data: { total: rows.length, count: accounts.length, by_system: countBy(rows, (a) => a.system), by_status: countBy(sorted, (a) => a.status), ...cut, accounts },
      summary: `Listed ${rows.length} IT accounts${cut.truncated ? ` (showing ${accounts.length}, not active first)` : ""}`,
    };
  },
});

const DeviceStatus = z.enum(["ordered", "shipped", "delivered", "assigned"]);
const ListDevicesInput = z.object({ worker_id: z.string().optional(), status: DeviceStatus.optional(), ...responseFormatField });
type ListDevicesInput = z.infer<typeof ListDevicesInput>;
const listDevicesCmd = readCommand({
  name: "it.list_devices", domain: "it",
  summary: "List devices and the simulated vendor catalog.",
  description: "List company devices: worker name and id, model, status (ordered, shipped, delivered, assigned), order reference, price in cents with display, by_status counts and the simulated vendor catalog. Filter by worker_id or status. Without worker_id at most 40 rows, devices not yet assigned first; total and truncated say what was left out.",
  input: ListDevicesInput,
  async run(i: ListDevicesInput, ctx, deps) {
    const rows = (await listDevices(deps.tx, ctx.companyId, i.worker_id)).filter((d) => !i.status || d.status === i.status);
    const L = await lookups(deps.tx, ctx.companyId);
    const sorted = attentionFirst(rows, "assigned");
    const limit = i.worker_id ? rows.length : IT_LIST_MAX;
    const list = sorted.slice(0, limit).map((d) => ({ id: d.id, worker: L.person(d.workerId), model: d.model, status: d.status, order_ref: d.orderRef, price_cents: d.priceCents, price_display: formatCents(d.priceCents) }));
    const catalog = deps.sims.devices.catalog().map((c) => ({ sku: c.sku, name: c.name, price_cents: c.priceCents, price_display: formatCents(c.priceCents), eta_business_days: c.etaBusinessDays }));
    const cut = truncation(list.length, rows.length, "devices, the ones not yet assigned first");
    return {
      data: { total: rows.length, count: list.length, by_status: countBy(sorted, (d) => d.status), ...cut, devices: list, catalog },
      summary: `Listed ${rows.length} devices${cut.truncated ? ` (showing ${list.length}, not yet assigned first)` : ""}`,
    };
  },
});

export const itCommands: WeftCommand[] = [listAccounts, listDevicesCmd, ...itWriteCommands];
