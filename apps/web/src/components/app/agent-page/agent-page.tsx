"use client";
// The Agent page (/app/agent; UI revamp feature 4b). Two columns beside the app sidebar, which keeps the person's own
// choice: the conversation list (about 272 px, on the sidebar's background) and the reading pane.
// The list: New conversation (Ctrl or Cmd Shift O), a search over titles and questions, a Conversations | Background
// switch, a "Needs you" group pinned on top (conversations and background runs with changes waiting for a decision,
// with a count), then Today, Yesterday, Previous 7 days and Earlier. No status dots. Archived conversations are hidden
// and come back under the Archived filter at the bottom of the list.
// Titles: the short one the agent writes after a conversation's first answer (stored on the server; none on the
// scripted provider, so the first question stays the title), or the person's own (Rename).
// The reading pane: the selected conversation in the side panel's turn anatomy (turn.tsx and RunFeed) at reading width
// (15 px prose capped near 68 characters; charts, tables and cards use the 760 px column), under a header whose title
// opens a menu (Rename, Open in panel, Archive). A background run opens here too, never on the run page. A new
// conversation is a centred composer with suggestions. From the panel's expand the header offers Back (?from=); Open
// in panel goes back to where the person was with the same conversation active and the panel open. Show me buttons
// navigate in this tab, so Back returns here. On a phone the list is the screen, and a conversation opens over it with
// a back arrow.
// The selection lives in the query (?thread=thr_... or ?run=run_...), so the same page works from the static export's
// one prerendered file. Lists poll through useGet; runs stream through RunFeed's watchRun.
import { type MutableRefObject, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, ArrowLeft, ChevronDown, Info, MessageSquare, Mic, Minimize2, MoreHorizontal, Pencil, Repeat, Search, Square, SquarePen, Trash2 } from "lucide-react";
import {
  Button, ConfirmDialog, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, InputGroupButton, InputGroupTextarea, Kbd, Tabs,
  TabsList, TabsTrigger,
} from "@weft/ui/components";
import { cn } from "@weft/ui";
import type { AgentRunRow } from "@weft/contracts";
import { AGENT_PAGE_NEW_CHAT_EVENT, AGENT_PAGE_TID as T, type AskedVia } from "../../../../../../packages/contracts/src/ext/agent-page";
import { AGENT_PAGE_FROM, AGENT_THREADS_TID as L, ARCHIVED_QUERY, THREAD_RENAME_MAX, type AgentRunListExtras, type AgentThreadMeta } from "../../../../../../packages/contracts/src/ext/agent-threads";
import { assistPageName, PAGE_TABS } from "../../../../../../packages/contracts/src/ext/assist";
import { CHAT_TURN_TID } from "../../../../../../packages/contracts/src/ext/chat-turn";
import { client, errorText, invalidate, useGet, useSimClock } from "@/lib/api/hooks";
import { HOSTED } from "@/lib/hosted/flags";
import { noteRunStatus } from "@/lib/api/sse";
import { oneOf, URL_STATE_EVENT, useUrlState } from "@/lib/url-state";
import { appendDictation, DictateButton } from "../../hosted/dictate-button";
import { RunFeed } from "../agent/run-feed";
import { Hint, QuestionBubble } from "../agent/turn";
import { ComposerShell, SendStopButton } from "../agent/composer";
import { useAgent } from "../agent-context";
import { askedMeta, focusToPlay, FOLLOW_WINDOW_LISTEN, followWindowListens, KEEP_LISTENING_MS } from "../../assist/conversation-core";
import { browserVoiceInMode, listen, useVoiceInMode, type Listening } from "../../assist/voice-in";
import { useFollowWindow } from "../../assist/bridge";
import { UNTIL_SENT_LISTEN } from "../../assist/agent-mode-core";
import { useMicTitle } from "../../assist/live-words";
import { CONVERSATION_COPY } from "../../assist/copy";
import { routineIdOf } from "../agent/follow";
import { CrumbLabel } from "../shell/crumbs";
import { routineSummaryText } from "../copy";
import { fmtDateTime } from "../format";
import {
  backgroundRuns, findConversation, groupConversations, isWorking, listSections, newThreadId, safeFrom, selectionFromSearch, selectionHref, shortAgo,
  statusWord, type Conversation, type ListItem, type ListRunRow, type Selection,
} from "./threads";
import { requestOpenInPanel, returnPath } from "./return";

const PAGE_PATH = "/app/agent";
type Page<R> = { data?: R[] } | undefined;
type BgRow = AgentRunRow & AgentRunListExtras;
interface PendingTurn { threadId: string; runId: string; question: string; createdAt: string }

/** The page's words (Weft's own). */
export const AGENT_PAGE_COPY = {
  newConversation: "New conversation",
  search: "Search conversations",
  conversations: "Conversations",
  background: "Background",
  needsYou: "Needs you",
  archived: "Archived",
  archivedHeading: "Archived conversations",
  showArchived: "Show archived conversations",
  hideArchived: "Back to conversations",
  noConversations: "No conversations yet. Ask the agent something and it shows up here; a follow-up stays in the same conversation.",
  noArchived: "Nothing archived. Archive a conversation from its title menu to hide it here; its runs stay in the audit log.",
  noBackground: "No background work yet. Routines on a schedule and agency notices start runs on their own, and they show up here.",
  noMatch: "Nothing matches that search.",
  loading: "Loading...",
  startHeading: "Ask about pay, people or policies",
  startNote: "It asks before it changes anything.",
  rename: "Rename",
  openInPanel: "Open in panel",
  archive: "Archive",
  unarchive: "Restore from archive",
  archivedNote: "Archived. It is hidden from the list, and its runs stay in the audit log.",
  delete: "Delete",
  deleteTitle: "Delete this conversation?",
  deleteBody: (t: string) => `“${t}” leaves your list, Archived included, and can't be opened again. The audit log keeps its record of what the agent did.`,
  cancel: "Cancel",
  rowMenu: (t: string) => `More for ${t}`,
  titleMenu: (t: string) => `${t}: conversation menu`,
  back: (page: string | null) => (page ? `Back to ${page}` : "Back"),
  phoneBack: "Conversations",
  missing: "This conversation isn't available. It may be from before the workspace was reset.",
  questionNotSaved: (at: string) => `Question not saved · ${fmtDateTime(at)}`,
  changes: (n: number) => `${n} ${n === 1 ? "change" : "changes"}`,
  turns: (n: number) => (n > 1 ? `${n} turns` : "One turn"),
  followUp: "A follow-up sees the last five turns of this conversation.",
  noThread: "This answer is not part of a thread, so a message here starts a new conversation.",
  stillWorking: "The agent is still working on the last question.",
  backgroundRun: "Background run",
} as const;
const C = AGENT_PAGE_COPY;

/**
 * Start chips: each answers on the scripted provider too, and none asks the agent to approve anything (feature 4b
 * drops "Approve everything in my inbox"). A change request is left out on purpose: with Chat can propose off (the
 * default) it would open on a refused step.
 */
export const AGENT_PAGE_SUGGESTIONS = [
  "Show payroll cost by month",
  "Why is the NY raise flagged in the Oct 30 payroll?",
  "What do the travel claims add up to?",
  "Compare the last three pay runs",
] as const;

/** Ctrl or Cmd Shift O: a new conversation on this page. */
const isNewChatKey = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "o";
function useNewChatLabel(): string {
  const [label, setLabel] = useState("Ctrl Shift O");
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    setLabel(/mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || "") ? "⇧⌘O" : "Ctrl Shift O");
  }, []);
  return label;
}

/** A link that selects in place on a plain click and still opens a new tab on a modified one. */
function SelectLink({ href, onSelect, className, children, ...rest }: { href: string; onSelect: () => void; className?: string; children: ReactNode; title?: string; "data-testid"?: string; "data-key"?: string; "data-run-id"?: string; "aria-current"?: "page" | undefined }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onSelect();
  };
  return <a href={href} onClick={onClick} className={className} {...rest}>{children}</a>;
}

const rowClass = (current: boolean) => cn(
  "flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none hover:bg-gray-a3 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]",
  current && "bg-[var(--app-item-active)] hover:bg-[var(--app-item-active)]",
);

/** One background run in the list: the routine's name, its age, and its summary on a muted line. The summary is the
 *  model's own words: untrusted when the run read untrusted content, so the cursor assistant never reads a notice's
 *  words as the list's. */
export function BackgroundItem({ r, name, now, href, current = false, onSelect, needsYou = false }: {
  r: AgentRunRow; name: string; now: string; href?: string; current?: boolean; onSelect?: () => void; needsYou?: boolean;
}) {
  const pending = (r as BgRow).pending ?? 0;
  return (
    <SelectLink href={href ?? `${PAGE_PATH}?run=${r.id}`} onSelect={onSelect ?? (() => undefined)} data-testid={T.background} data-run-id={r.id} aria-current={current ? "page" : undefined}
      title={statusWord(r.status)} className={cn(rowClass(current), "flex-col items-stretch gap-0")}>
      <span className="flex min-w-0 items-center gap-2">
        {needsYou ? <Repeat aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0 text-gray-10" /> : null}
        <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium text-gray-12">{name}</span>
        <span className="shrink-0 text-[11px] text-gray-10 tabular">{needsYou && pending ? C.changes(pending) : shortAgo(r.createdAt, now)}</span>
      </span>
      {r.summary && !needsYou ? <span data-assist-untrusted={r.tainted ? "" : undefined} className="truncate text-1 text-gray-10">{routineSummaryText(r.summary)}</span> : null}
    </SelectLink>
  );
}

function ConversationItem({ c, now, href, current, onSelect, needsYou = false, menu = false }: { c: Conversation; now: string; href: string; current: boolean; onSelect: () => void; needsYou?: boolean; menu?: boolean }) {
  return (
    <SelectLink href={href} onSelect={onSelect} data-testid={T.thread} data-key={c.key} aria-current={current ? "page" : undefined} title={`${c.title} · ${C.turns(c.runs.length)}`} className={rowClass(current)}>
      {needsYou ? <MessageSquare aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0 text-gray-10" /> : null}
      <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium text-gray-12">{c.title}</span>
      {/* The row's menu button takes the time's place while the row is hovered, its menu is open or it has keyboard focus. */}
      <span className={cn("shrink-0 text-[11px] text-gray-10 tabular", menu && "group-hover/row:invisible group-has-[[data-state=open]]/row:invisible group-has-[button:focus-visible]/row:invisible")}>
        {needsYou && c.pending ? C.changes(c.pending) : shortAgo(c.lastAt, now)}
      </span>
    </SelectLink>
  );
}

/** A group's heading, which folds the group: the chevron shows on hover and stays while it is folded. */
function GroupLabel({ children, count, testId, folded, onToggle, controls }: { children: ReactNode; count?: number; testId?: string; folded: boolean; onToggle: () => void; controls: string }) {
  return (
    <button type="button" data-testid={L.groupToggle} aria-expanded={!folded} aria-controls={controls} onClick={onToggle}
      className="group/label mt-1.5 flex h-7 w-full items-center gap-1.5 rounded-md px-2.5 text-left text-[11px] font-medium text-gray-10 outline-none hover:text-gray-12 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]">
      <span>{children}</span>
      {count !== undefined ? <span data-testid={testId} className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-gray-a4 px-1 text-[10px] font-semibold text-gray-12 tabular">{count}</span> : null}
      <ChevronDown aria-hidden strokeWidth={1.5} className={cn("size-3 transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none",
        folded ? "-rotate-90" : "opacity-0 group-hover/label:opacity-100 group-focus-visible/label:opacity-100")} />
    </button>
  );
}

/** localStorage: the list groups the person folded (Needs you, Today, Previous 7 days...), remembered in this browser. */
const FOLDED_KEY = "weft.agentPage.folded";
const NEEDS_YOU = "needs-you";
function useFoldedGroups(): [ReadonlySet<string>, (key: string) => void] {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  // Read after mount: the static export prerenders the list with every group open.
  useEffect(() => {
    try {
      const v: unknown = JSON.parse(window.localStorage.getItem(FOLDED_KEY) ?? "[]");
      if (Array.isArray(v)) setFolded(new Set(v.filter((x): x is string => typeof x === "string")));
    } catch { /* storage blocked: every group starts open */ }
  }, []);
  const toggle = (key: string) => setFolded((cur) => {
    const next = new Set(cur);
    if (next.has(key)) next.delete(key); else next.add(key);
    try { window.localStorage.setItem(FOLDED_KEY, JSON.stringify([...next])); } catch { /* storage blocked: folded for this visit */ }
    return next;
  });
  return [folded, toggle];
}

/** A conversation row's menu: Rename (in the title, once it opens), Archive or Restore, and Delete (after a confirm). */
function RowMenu({ title, archived, onRename, onArchive, onDelete }: { title: string; archived: boolean; onRename: () => void; onArchive: (on: boolean) => void; onDelete: () => void }) {
  // Rename moves focus to the title's field and Delete to its dialog: the closing menu must not take focus back.
  const away = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-testid={L.rowMenu} aria-label={C.rowMenu(title)}
          className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-gray-10 opacity-0 outline-none hover:bg-gray-a4 hover:text-gray-12 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] group-hover/row:opacity-100 data-[state=open]:bg-gray-a4 data-[state=open]:opacity-100">
          <MoreHorizontal aria-hidden strokeWidth={1.5} className="size-4" />
        </button>
      </DropdownMenuTrigger>
      {/* In a portal on the body: marked as the reading pane's, so agent mode leaves its clicks alone. */}
      <DropdownMenuContent align="end" className="w-48" data-agent-surface="" onCloseAutoFocus={(e) => { if (away.current) { away.current = false; e.preventDefault(); } }}>
        <DropdownMenuItem data-testid={L.rename} onSelect={() => { away.current = true; onRename(); }}><Pencil aria-hidden strokeWidth={1.5} className="size-4 text-gray-11" /> {C.rename}</DropdownMenuItem>
        {archived
          ? <DropdownMenuItem data-testid={L.unarchive} onSelect={() => onArchive(false)}><ArchiveRestore aria-hidden strokeWidth={1.5} className="size-4 text-gray-11" /> {C.unarchive}</DropdownMenuItem>
          : <DropdownMenuItem data-testid={L.archive} onSelect={() => onArchive(true)}><Archive aria-hidden strokeWidth={1.5} className="size-4 text-gray-11" /> {C.archive}</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid={L.delete} onSelect={() => { away.current = true; onDelete(); }} className="text-red-11 data-[highlighted]:bg-red-3"><Trash2 aria-hidden strokeWidth={1.5} className="size-4" /> {C.delete}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ConversationList({ conversations, background, routineName, selectedKey, now, base, keep, loading, archived, onArchived, onSelect, onNewChat, newChatKey, onRename, onArchive, onDelete }: {
  conversations: Conversation[]; background: BgRow[]; routineName: (r: AgentRunRow) => string; selectedKey: string | null; now: string; base: string;
  keep: Record<string, string | null>; loading: { threads: boolean; background: boolean }; archived: boolean; onArchived: (on: boolean) => void;
  onSelect: (sel: Selection) => void; onNewChat: () => void; newChatKey: string;
  /** A row's menu: rename the thread (it opens first), archive or restore it, delete it (after a confirm). */
  onRename: (sel: Selection, threadId: string) => void; onArchive: (threadId: string, on: boolean) => void; onDelete: (threadId: string, title: string) => void;
}) {
  // The list's switch is in the link (?tab=background; Conversations when absent), beside the selected thread or run.
  const [tabParam, setTabParam] = useUrlState("tab", oneOf(PAGE_TABS.agent));
  const tab = (tabParam ?? "threads") as "threads" | "background";
  const [query, setQuery] = useState("");
  // A search shows every match, folded groups included.
  const [folded, toggleFold] = useFoldedGroups();
  const isFolded = (key: string) => !query.trim() && folded.has(key);
  const sections = useMemo(() => listSections({ conversations, background, routineName, filter: archived ? "threads" : tab, query, now, archived }), [conversations, background, routineName, tab, query, now, archived]);
  const selOf = (x: ListItem): Selection => x.kind === "background" ? { kind: "run", runId: x.run.id }
    : x.conversation.threadId ? { kind: "thread", threadId: x.conversation.threadId } : { kind: "run", runId: x.conversation.runs[0]!.id };
  const row = (x: ListItem, needsYou = false) => {
    const sel = selOf(x);
    const href = selectionHref(base, sel, keep);
    const current = x.key === selectedKey;
    const threadId = x.kind === "conversation" ? x.conversation.threadId : null;
    return (
      <li key={`${needsYou ? "n" : "g"}:${x.key}`} className="group/row relative">
        {x.kind === "conversation"
          ? <ConversationItem c={x.conversation} now={now} href={href} current={current} onSelect={() => onSelect(sel)} needsYou={needsYou} menu={!!threadId} />
          : <BackgroundItem r={x.run} name={x.title} now={now} href={href} current={current} onSelect={() => onSelect(sel)} needsYou={needsYou} />}
        {threadId ? <RowMenu title={x.title} archived={archived} onRename={() => onRename(sel, threadId)} onArchive={(on) => onArchive(threadId, on)} onDelete={() => onDelete(threadId, x.title)} /> : null}
      </li>
    );
  };
  const mine = archived || tab === "threads";
  const empty = sections.needsYou.length === 0 && sections.groups.length === 0;
  const busy = mine ? loading.threads : loading.background;
  return (
    <div data-testid={T.list} data-tour="agent-list" className="flex h-full min-h-0 w-full flex-col">
      <div className="flex flex-col gap-2 px-3 pt-3 pb-2">
        <Button data-testid={T.newChat} variant="secondary" className="w-full justify-start" onClick={onNewChat} aria-keyshortcuts="Meta+Shift+O Control+Shift+O">
          <SquarePen strokeWidth={1.5} /> <span className="flex-1 text-left">{C.newConversation}</span> <Kbd aria-hidden className="max-tablet:hidden">{newChatKey}</Kbd>
        </Button>
        <label className="flex h-8 items-center gap-2 rounded-lg bg-card px-2.5 shadow-[var(--shadow-border)] focus-within:ring-2 focus-within:ring-[var(--blue-9)]">
          <Search aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0 text-gray-10" />
          <input data-testid={L.search} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={C.search} aria-label={C.search}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-gray-9 [&::-webkit-search-cancel-button]:hidden" />
        </label>
        {archived ? (
          <div className="flex h-8 items-center justify-between px-1 text-[13px] font-medium text-gray-12">
            <span>{C.archivedHeading}</span>
          </div>
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTabParam(v === "threads" ? null : v)}>
            <TabsList aria-label="Show" className="w-full gap-0 rounded-lg border-0 bg-gray-a3 p-0.5 max-tablet:flex-nowrap">
              {(["threads", "background"] as const).map((v) => (
                <TabsTrigger key={v} value={v} data-testid={v === "threads" ? T.threadsTab : T.backgroundTab} data-tour={v === "background" ? "agent-background-tab" : undefined}
                  className="mb-0 h-7 flex-1 justify-center rounded-md border-0 px-2 text-[13px] data-[state=active]:bg-card data-[state=active]:shadow-[var(--shadow-border)]">
                  {v === "threads" ? C.conversations : C.background}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {sections.needsYou.length ? (
          <section data-testid={L.needsYou} data-tour="agent-needs-you" aria-label={C.needsYou} data-folded={isFolded(NEEDS_YOU) ? "" : undefined}>
            <GroupLabel count={sections.needsYou.length} testId={L.needsYouCount} folded={isFolded(NEEDS_YOU)} onToggle={() => toggleFold(NEEDS_YOU)} controls="agent-list-needs-you">{C.needsYou}</GroupLabel>
            <ul id="agent-list-needs-you" hidden={isFolded(NEEDS_YOU)} className="flex flex-col gap-0.5">{sections.needsYou.map((x) => row(x, true))}</ul>
          </section>
        ) : null}
        {sections.groups.map((g) => {
          const id = `agent-list-${g.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
          return (
            <section key={g.label} data-testid={L.group} data-group={g.label} aria-label={g.label} data-folded={isFolded(g.label) ? "" : undefined}>
              <GroupLabel folded={isFolded(g.label)} onToggle={() => toggleFold(g.label)} controls={id}>{g.label}</GroupLabel>
              <ul id={id} hidden={isFolded(g.label)} className="flex flex-col gap-0.5" aria-label={mine ? C.conversations : C.background}>{g.items.map((x) => row(x))}</ul>
            </section>
          );
        })}
        {empty ? (
          <p data-testid={mine ? T.threadsEmpty : T.backgroundEmpty} className="px-2.5 py-3 text-[13px] text-gray-10">
            {busy ? C.loading : query.trim() ? C.noMatch : archived ? C.noArchived : mine ? C.noConversations : C.noBackground}
          </p>
        ) : null}
      </div>
      {mine ? (
        <div className="shrink-0 border-t border-[var(--app-border)] px-2 py-1.5">
          <button type="button" data-testid={L.archivedToggle} aria-pressed={archived} onClick={() => onArchived(!archived)}
            className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[13px] text-gray-11 outline-none hover:bg-gray-a3 hover:text-foreground focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]">
            {archived ? <ArrowLeft aria-hidden strokeWidth={1.5} className="size-3.5" /> : <Archive aria-hidden strokeWidth={1.5} className="size-3.5" />}
            {archived ? C.hideArchived : C.archived}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * One turn, in the side panel's anatomy at reading width: the person's question, then the run. Retry sends the
 * question again in this conversation (`onRetry`, null while another turn works).
 */
function Turn({ run, question, last, onRetry }: { run: { id: string; createdAt: string; asked?: AskedVia | null }; question: string | null; last: boolean; onRetry: (() => void) | null }) {
  const asked = run.asked ?? null;
  return (
    <div data-testid={T.turn} data-run-id={run.id} className="flex flex-col gap-3">
      {question ? (
        <QuestionBubble text={question} reading testId={T.question} spoken={!!asked?.spoken} pointer={asked?.source === "cursor" ? askedMeta("cursor", asked.page) : null} />
      ) : (
        <p className="text-1 text-gray-10">{C.questionNotSaved(run.createdAt)}</p>
      )}
      <RunFeed runId={run.id} latest={last} reading question={question ?? undefined} onRetry={onRetry} quietFooter={!last} />
    </div>
  );
}

/** A background run in the reading pane: its routine's name (the header) and when it started, then the run in the
 *  same turn anatomy (its summary, charts, cards and the work line). The work line carries its state, as it does for
 *  a conversation's turns: success is silent and there is no "Done" here (feature 4). */
function BackgroundView({ run }: { run: BgRow }) {
  return (
    <div className="flex flex-col gap-3" data-testid={T.turn} data-run-id={run.id}>
      <p data-testid={L.runHeader} data-status={run.status} className="text-1 text-gray-10">{fmtDateTime(run.createdAt)}</p>
      <RunFeed runId={run.id} latest background reading />
    </div>
  );
}

/**
 * The composer's microphone on a local app (the hosted app has its own, DictateButton): the panel's voice in, with its
 * live words written into the field. The words stay there for Enter; speaking never sends on this page, a pause never
 * stops it (the mic again does, Nitish 2026-10-27), Escape drops them, and sending stops it (`stopRef`). After a spoken
 * answer at the pointer that lands in this page's feed, Keep listening opens it for the follow-up window
 * (useFollowWindow): silence for its 8 s closes it without a word.
 */
function PageMic({ text, setText, onListening, stopRef }: { text: string; setText: (fn: (cur: string) => string) => void; onListening?: (on: boolean) => void; stopRef?: MutableRefObject<(() => void) | null> }) {
  const mode = useVoiceInMode();
  const title = useMicTitle(CONVERSATION_COPY.panelMic, mode);
  const listening = useRef<Listening | null>(null);
  const [on, setOn] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** The field as it was when the mic was pressed: the live words go after it. */
  const base = useRef("");
  useEffect(() => () => { listening.current?.cancel(); listening.current = null; }, []);
  // A send takes the field as it reads now: the mic stops, and no late word is added to the next message.
  useEffect(() => {
    if (!stopRef) return;
    stopRef.current = () => { listening.current?.cancel(); listening.current = null; setOn(false); };
    return () => { stopRef.current = null; };
  }, [stopRef]);
  useEffect(() => { onListening?.(on); }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!on) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !listening.current) return;
      e.preventDefault(); listening.current.cancel(); listening.current = null; setOn(false); setText(() => base.current);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = (opts: { window?: boolean } = {}) => {
    setNote(null);
    let me: Listening | null = null;
    const mine = () => listening.current === me;
    base.current = text;
    let heard = !opts.window;
    const timer = opts.window ? setTimeout(() => {
      if (!mine() || heard) return;
      me?.cancel(); listening.current = null; setOn(false); setText(() => base.current);
    }, KEEP_LISTENING_MS) : null;
    me = listen({
      onPartial: (t) => { if (!mine()) return; if (t) heard = true; setText(() => appendDictation(base.current, t)); },
      onSpeech: () => { if (mine()) heard = true; },
      onFinal: (t) => { if (timer) clearTimeout(timer); if (!mine()) return; listening.current = null; setText(() => appendDictation(base.current, t)); },
      // A window that heard nothing closes without a word.
      onError: (m) => { if (timer) clearTimeout(timer); if (!mine()) return; listening.current = null; setOn(false); if (!opts.window) setNote(m); },
      onState: (st) => { if (mine()) setOn(st !== "idle"); },
    }, opts.window ? browserVoiceInMode() : undefined, opts.window ? { ...FOLLOW_WINDOW_LISTEN, pauseEnds: false, quietStopMs: UNTIL_SENT_LISTEN.quietStopMs } : UNTIL_SENT_LISTEN);
    listening.current = me;
  };
  useFollowWindow(() => { if (mode !== "none" && !listening.current && followWindowListens(browserVoiceInMode())) start({ window: true }); });
  if (mode === "none") return null;
  return (
    <>
      <InputGroupButton data-testid={T.mic} data-mode={mode} aria-label={CONVERSATION_COPY.panelMic} aria-pressed={on} title={note ?? title} size="icon-sm"
        onClick={() => (listening.current ? listening.current.stop() : start())}
        className={cn("rounded-full text-gray-11", on && "bg-red-3 text-red-11 hover:bg-red-3")}>
        {on ? <Square className="size-3" /> : <Mic className="size-3.5" />}
      </InputGroupButton>
      {note ? <span role="status" className="sr-only">{note}</span> : null}
    </>
  );
}

/**
 * The composer: one rounded box, the field grows from two lines, Send becomes Stop while the last turn works. While its
 * mic listens it carries data-listening (as the panel does), so agent mode's Escape leaves the first Escape to the mic.
 */
function PageComposer({ fieldRef, text, setText, onSend, onStop, working, busy, placeholder, note, error, className }: {
  fieldRef: RefObject<HTMLTextAreaElement | null>; text: string; setText: (fn: (cur: string) => string) => void; onSend: () => void; onStop: () => void;
  working: boolean; busy: boolean; placeholder: string; note: string | null; error: string | null; className?: string;
}) {
  const [listening, setListening] = useState(false);
  /** Sending stops the mic first, so the message is the field as it reads. */
  const micStop = useRef<(() => void) | null>(null);
  const sendNow = () => { micStop.current?.(); onSend(); };
  return (
    <div className={className} data-agent-page-composer="" data-listening={listening ? "" : undefined}>
      <ComposerShell
        field={(
          <InputGroupTextarea
            ref={fieldRef}
            data-testid={T.composer}
            value={text}
            onChange={(e) => { const v = e.target.value; setText(() => v); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!working) sendNow(); } }}
            rows={2}
            placeholder={placeholder}
            aria-label="Message the agent"
            className="block max-h-56 min-h-14 w-full overflow-y-auto px-3.5 pt-3 pb-1 text-[15px] leading-6 [field-sizing:content] placeholder:text-gray-9"
          />
        )}
        start={(
          <>
            {HOSTED ? <DictateButton onText={(t) => setText((cur) => appendDictation(cur, t))} /> : <PageMic text={text} setText={setText} onListening={setListening} stopRef={micStop} />}
            {note ? (
              <Hint label={note}>
                <span data-testid={T.composerNote} role="img" aria-label={note} tabIndex={0} className="inline-flex size-7 items-center justify-center rounded-md text-gray-10 outline-none hover:text-gray-12 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]">
                  <Info strokeWidth={1.5} className="size-3.5" />
                </span>
              </Hint>
            ) : null}
          </>
        )}
        end={<SendStopButton stop={working} onStop={onStop} stopTestId={CHAT_TURN_TID.pageStop} sendTestId={T.send} onSend={sendNow} disabled={busy || !text.trim()} />}
      />
      {error ? <p role="alert" className="mt-1.5 text-1 text-red-11">{error}</p> : null}
    </div>
  );
}

/**
 * The title with its menu (Rename, Open in panel, Archive, Delete), or the field that renames it. `startRenaming`: a
 * row's Rename opened this conversation, so the field opens at once.
 */
function TitleMenu({ title, canRename, canArchive, archived, onRename, onOpenInPanel, onArchive, onDelete, startRenaming = false, onRenameStarted }: {
  title: string; canRename: boolean; canArchive: boolean; archived: boolean;
  onRename: (title: string | null) => void; onOpenInPanel: () => void; onArchive: (on: boolean) => void; onDelete: () => void;
  startRenaming?: boolean; onRenameStarted?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!startRenaming || !canRename) return;
    setDraft(title);
    setEditing(true);
    onRenameStarted?.();
  }, [startRenaming, canRename]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const renaming = useRef(false);
  /** Enter or Escape ended the rename: focus goes back to the title's menu button, which reads the new title. */
  const refocus = useRef(false);
  useEffect(() => {
    if (editing) { requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); }); return; }
    if (!refocus.current) return;
    refocus.current = false;
    requestAnimationFrame(() => trigger.current?.focus());
  }, [editing]);
  const done = (save: boolean) => {
    setEditing(false);
    const next = draft.replace(/\s+/g, " ").trim();
    if (save && next !== title) onRename(next || null);
  };
  if (editing) {
    return (
      <input ref={input} data-testid={L.renameInput} value={draft} maxLength={THREAD_RENAME_MAX} aria-label={C.rename}
        onChange={(e) => setDraft(e.target.value)} onBlur={() => done(true)}
        onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { e.preventDefault(); refocus.current = true; done(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); refocus.current = true; setDraft(title); setEditing(false); } }}
        className="h-8 min-w-0 flex-1 rounded-lg bg-card px-2 text-2 font-semibold shadow-[var(--shadow-border)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]" />
    );
  }
  return (
    <DropdownMenu>
      <h1 data-testid={T.title} className="flex min-w-0 text-2 font-semibold">
        <DropdownMenuTrigger asChild>
          <button ref={trigger} type="button" data-testid={L.titleMenu} aria-label={C.titleMenu(title)}
            className="flex h-8 min-w-0 items-center gap-1 rounded-lg px-2 text-left outline-none hover:bg-gray-a3 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] data-[state=open]:bg-gray-a3">
            <span className="min-w-0 truncate">{title}</span>
            <ChevronDown aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0 text-gray-10" />
          </button>
        </DropdownMenuTrigger>
      </h1>
      {/* Rename moves focus to its field: the closing menu must not take it back to the title. */}
      {/* In a portal on the body: marked as the reading pane's, so agent mode leaves its clicks alone. */}
      <DropdownMenuContent align="start" className="w-56" data-agent-surface="" onCloseAutoFocus={(e) => { if (renaming.current) { renaming.current = false; e.preventDefault(); } }}>
        {/* Rename and Delete move focus (to the field, to the dialog): the closing menu must not take it back. */}
        {canRename ? <DropdownMenuItem data-testid={L.rename} onSelect={() => { renaming.current = true; setDraft(title); setEditing(true); }}><Pencil aria-hidden strokeWidth={1.5} className="size-4 text-gray-11" /> {C.rename}</DropdownMenuItem> : null}
        <DropdownMenuItem data-testid={L.openInPanel} onSelect={onOpenInPanel}><Minimize2 aria-hidden strokeWidth={1.5} className="size-4 text-gray-11" /> {C.openInPanel}</DropdownMenuItem>
        {canArchive ? (archived
          ? <DropdownMenuItem data-testid={L.unarchive} onSelect={() => onArchive(false)}><ArchiveRestore aria-hidden strokeWidth={1.5} className="size-4 text-gray-11" /> {C.unarchive}</DropdownMenuItem>
          : <DropdownMenuItem data-testid={L.archive} onSelect={() => onArchive(true)}><Archive aria-hidden strokeWidth={1.5} className="size-4 text-gray-11" /> {C.archive}</DropdownMenuItem>) : null}
        {canArchive ? <DropdownMenuSeparator /> : null}
        {canArchive ? <DropdownMenuItem data-testid={L.delete} onSelect={() => { renaming.current = true; onDelete(); }} className="text-red-11 data-[highlighted]:bg-red-3"><Trash2 aria-hidden strokeWidth={1.5} className="size-4" /> {C.delete}</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Skeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3 pt-2 motion-safe:animate-pulse">
      <div className="ml-auto h-10 w-2/5 rounded-2xl bg-gray-a3" />
      <div className="h-3 w-24 rounded bg-gray-a3" />
      <div className="h-3 w-full rounded bg-gray-a3" />
      <div className="h-3 w-11/12 rounded bg-gray-a3" />
      <div className="h-3 w-3/5 rounded bg-gray-a3" />
    </div>
  );
}

export function AgentPage() {
  const router = useRouter();
  const [sel, setSel] = useState<Selection>({ kind: "new" });
  const [base, setBase] = useState(PAGE_PATH);
  /** A phone shows the list until a conversation (or a new one) is opened over it. */
  const [phoneCompose, setPhoneCompose] = useState(false);
  const [text, setTextNow] = useState("");
  const setText = (fn: (cur: string) => string) => setTextNow(fn);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingTurn[]>([]);
  /** Renames and archive marks the person just made, shown before the lists catch up. */
  const [edits, setEdits] = useState<Record<string, AgentThreadMeta>>({});
  /** The conversation Delete asks about (the confirm dialog is open while set), and the thread a row's Rename opened. */
  const [deleting, setDeleting] = useState<{ threadId: string; title: string; from: "row" | "title" } | null>(null);
  const [renameFor, setRenameFor] = useState<string | null>(null);
  /**
   * Where focus goes when the delete dialog closes: after a delete, the start view's composer (the open conversation
   * went) or the list's New conversation; after Cancel, back to the menu button that asked.
   */
  const afterDelete = useRef<"composer" | "list" | "row" | "title">("list");
  const deletingFor = useRef<string | null>(null);
  /** Delete was pressed: the close that follows it in the same click keeps the focus target the delete chose. */
  const confirming = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const pinRef = useRef<() => void>(() => undefined);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  /** A send from the start view: the conversation's composer takes focus once it renders. */
  const focusComposerNext = useRef(false);
  const [tabParam] = useUrlState("tab", oneOf(PAGE_TABS.agent));
  const [archivedParam, setArchivedParam] = useUrlState(ARCHIVED_QUERY, oneOf(["1"]));
  const [fromParam] = useUrlState(AGENT_PAGE_FROM);
  const archivedView = archivedParam === "1";
  const from = safeFrom(fromParam);
  const newChatKey = useNewChatLabel();

  // The selection is the URL's: read after mount (the export prerenders the page without a query), on Back, and when
  // the query is written in place (setUrlState: the cursor assistant opening a thread or run on this page).
  useEffect(() => {
    const read = () => { setSel(selectionFromSearch(window.location.search)); setBase(window.location.pathname || PAGE_PATH); };
    read();
    window.addEventListener("popstate", read);
    window.addEventListener(URL_STATE_EVENT, read);
    return () => { window.removeEventListener("popstate", read); window.removeEventListener(URL_STATE_EVENT, read); };
  }, []);
  // The list's own keys ride along with every selection: its switch, the archive view and where the person came from.
  const keep = { tab: tabParam, [ARCHIVED_QUERY]: archivedParam, [AGENT_PAGE_FROM]: from };
  const go = (next: Selection, replace = false) => {
    setSel(next);
    setError(null);
    if (next.kind === "new") setPhoneCompose(false);
    const href = selectionHref(window.location.pathname || PAGE_PATH, next, keep);
    try { if (replace) window.history.replaceState(null, "", href); else window.history.pushState(null, "", href); } catch { /* history blocked */ }
  };

  const clock = useSimClock();
  const now = (clock.data as { now?: string } | undefined)?.now ?? new Date().toISOString();
  const chats = useGet("/v1/agent/runs", { query: { trigger: "chat", limit: 100 }, refreshMs: 10_000 });
  const archivedChats = useGet("/v1/agent/runs", { query: { trigger: "chat", limit: 100, [ARCHIVED_QUERY]: 1 }, enabled: archivedView, refreshMs: 15_000 });
  const bg = useGet("/v1/agent/runs", { query: { trigger: "background", limit: 50 }, refreshMs: 15_000 });
  const routines = useGet("/v1/routines");
  const threadQ = useGet("/v1/agent/runs", { query: { thread_id: sel.kind === "thread" ? sel.threadId : undefined, limit: 100 }, enabled: sel.kind === "thread", refreshMs: 15_000 });

  /** A row with the person's own just-made edit to its thread laid over the server's. */
  const edited = (r: ListRunRow): ListRunRow => (r.threadId && edits[r.threadId] ? { ...r, thread: edits[r.threadId] } : r);
  const chatRows = useMemo(() => ((chats.data as Page<ListRunRow>)?.data ?? []).map(edited), [chats.data, edits]); // eslint-disable-line react-hooks/exhaustive-deps
  const archivedRows = useMemo(() => ((archivedChats.data as Page<ListRunRow>)?.data ?? []).map(edited), [archivedChats.data, edits]); // eslint-disable-line react-hooks/exhaustive-deps
  // An archive or a restore just made moves the conversation between the two lists before the next poll.
  const conversations = useMemo(() => groupConversations(chatRows).filter((c) => !c.meta?.archivedAt && !c.meta?.deletedAt), [chatRows]);
  const archivedList = useMemo(() => groupConversations([...archivedRows, ...chatRows.filter((r) => r.thread?.archivedAt)]).filter((c) => !!c.meta?.archivedAt && !c.meta?.deletedAt), [archivedRows, chatRows]);
  const background = useMemo(() => backgroundRuns(((bg.data as Page<BgRow>)?.data ?? [])), [bg.data]);
  const routineNames = useMemo(() => new Map(((routines.data ?? []) as { id: string; name: string }[]).map((r) => [r.id, r.name])), [routines.data]);
  const routineName = useMemo(() => (r: AgentRunRow) => { const id = routineIdOf(r); return (id && routineNames.get(id)) ?? C.backgroundRun; }, [routineNames]);

  // A run selected by id selects its thread when it has one (a link to one turn of a conversation).
  const runPick = sel.kind === "run" ? chatRows.find((r) => r.id === sel.runId) : undefined;
  useEffect(() => { if (runPick?.threadId) go({ kind: "thread", threadId: runPick.threadId }, true); }, [runPick?.threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  const bgPick = sel.kind === "run" ? background.find((r) => r.id === sel.runId) : undefined;
  // A run neither list holds (older than their newest, or archived): read it alone, once the lists have answered.
  const single = useGet("/v1/agent/runs/:id", { params: { id: sel.kind === "run" ? sel.runId : "_" }, enabled: sel.kind === "run" && !runPick && !bgPick && !!chats.data && !!bg.data });
  const singleRow = single.data as AgentRunRow | undefined;
  const bgRun: BgRow | null = bgPick ?? (singleRow && singleRow.trigger !== "chat" ? singleRow : null);

  // The selected conversation: the thread's own rows (fresh), else the list's, plus turns sent from here that the
  // lists have not caught up with yet.
  const current: Conversation | null = useMemo(() => {
    if (sel.kind === "new") return null;
    let runs: ListRunRow[] = [];
    if (sel.kind === "thread") {
      runs = ((threadQ.data as Page<ListRunRow>)?.data ?? []).map(edited);
      for (const r of findConversation([...conversations, ...archivedList], sel)?.runs ?? []) if (!runs.some((x) => x.id === r.id)) runs.push(r);
      for (const p of pending) {
        if (p.threadId !== sel.threadId || runs.some((x) => x.id === p.runId)) continue;
        runs.push({ id: p.runId, threadId: p.threadId, question: p.question, createdAt: p.createdAt, status: "queued", trigger: "chat", askedFrom: "agent", summary: null, costUsdMicros: 0, provider: "scripted", model: "", thread: edits[p.threadId] ?? null } as ListRunRow);
      }
    } else {
      const found = findConversation([...conversations, ...archivedList], sel);
      if (found) return found;
      if (singleRow && singleRow.trigger === "chat") runs = [{ ...singleRow, question: null, askedFrom: "agent" }];
    }
    if (runs.length === 0) return null;
    return groupConversations(runs)[0] ?? null;
  }, [sel, threadQ.data, conversations, archivedList, pending, singleRow, edits]); // eslint-disable-line react-hooks/exhaustive-deps

  // The selected conversation is the active one (the conversation spec 1.2): the side panel on other pages, and the
  // pointer here, continue it.
  const agent = useAgent();
  const selThread = sel.kind === "thread" ? sel.threadId : current?.threadId ?? null;
  useEffect(() => { if (selThread) agent.adoptThread(selThread, current?.title); }, [selThread, current?.title]); // eslint-disable-line react-hooks/exhaustive-deps
  // The panel is closed here, so the card's "Open in panel" and a task started at the pointer bring the turn into view
  // in this page's feed (and, when asked, move focus to its question). The turn may still be on its way. Each request is
  // acted on once (by this page or the panel): a later visit never scrolls back to an old turn.
  useEffect(() => {
    const f = focusToPlay(agent.focusTurn, agent.usedFocus);
    if (!f) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      const turn = contentRef.current?.querySelector<HTMLElement>(`[data-testid="${T.turn}"][data-run-id="${CSS.escape(f.runId)}"]`);
      if (turn) {
        agent.markFocusUsed(f.n);
        turn.scrollIntoView({ block: "start" });
        if (f.focus) (turn.querySelector<HTMLElement>("[data-turn-heading]") ?? turn).focus({ preventScroll: true });
        return;
      }
      if (++tries < 30) timer = setTimeout(go, 150);
    };
    go();
    return () => clearTimeout(timer);
  }, [agent.focusTurn]); // eslint-disable-line react-hooks/exhaustive-deps

  const latest = current?.runs[current.runs.length - 1];
  const working = !!latest && isWorking(latest.status);
  const missing = sel.kind === "run" && !current && !bgRun && !!single.error;
  // Until a selected conversation's rows arrive, a skeleton instead of the empty state.
  const loadingSel = !current && !bgRun && !missing && ((sel.kind === "thread" && !threadQ.data && !threadQ.error) || (sel.kind === "run" && (!chats.data || !bg.data || single.loading)));
  const threadMissing = sel.kind === "thread" && !current && !!threadQ.data;
  const title = current ? current.title : bgRun ? routineName(bgRun) : missing || threadMissing ? "Conversation not found" : loadingSel ? "Conversation" : C.newConversation;
  const turns = current?.runs ?? [];
  const meta = current?.threadId ? (edits[current.threadId] ?? current.meta) : null;
  const isArchived = !!meta?.archivedAt;

  // The conversation stays pinned to its newest turn while that turn streams in (steps, a chart, the answer), unless
  // the person has scrolled up to read; opening a conversation or sending pins it again.
  const selKey = sel.kind === "thread" ? sel.threadId : sel.kind === "run" ? sel.runId : "new";
  useEffect(() => {
    const box = scrollRef.current, content = contentRef.current;
    if (!box || !content) return;
    // Only a scroll up from where the page last pinned it lets go: content that grows between a pin and its scroll
    // event must not read as the person scrolling away.
    let pinnedAt = 0;
    const pin = () => { if (!stick.current) return; box.scrollTop = box.scrollHeight; pinnedAt = box.scrollTop; };
    const onScroll = () => {
      if (box.scrollHeight - box.scrollTop - box.clientHeight < 80) stick.current = true;
      else if (box.scrollTop < pinnedAt - 4) stick.current = false;
    };
    pinRef.current = pin;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pin);
    ro?.observe(content);
    box.addEventListener("scroll", onScroll, { passive: true });
    pin();
    return () => { ro?.disconnect(); box.removeEventListener("scroll", onScroll); };
  }, []);
  useEffect(() => { stick.current = true; pinRef.current(); }, [selKey, turns.length]);

  /** The composer's Stop: the latest turn's run is cancelled (a cancel that does not go through says so). */
  async function stopLatest() {
    if (!latest) return;
    setError(null);
    try { await client.post("/v1/agent/runs/:id/cancel", { params: { id: latest.id } }); invalidate(); } catch (e) { setError(errorText(e)); }
  }

  async function send(prompt?: string) {
    const t = (prompt ?? text).trim();
    if (!t || busy) return;
    // A thread continues; a new conversation, a background run or an answer that has no thread (the side panel's
    // older runs, a portal question) starts a new conversation.
    const threadId = sel.kind === "thread" ? sel.threadId : newThreadId();
    setBusy(true);
    setError(null);
    try {
      const res = (await client.post("/v1/agent/runs", { body: { text: t, pageContext: null, threadId } })) as { runId: string };
      noteRunStatus(res.runId, "queued");
      setPending((p) => [...p, { threadId, runId: res.runId, question: t, createdAt: now }]);
      setTextNow("");
      // From the start view (its centred composer or a suggestion), the conversation's own composer takes the place of
      // the one that sent: focus moves to it once it is there, so the follow-up is one keystroke away.
      if (start) focusComposerNext.current = true;
      if (sel.kind !== "thread") go({ kind: "thread", threadId }, sel.kind === "new");
      invalidate();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  /** Rename, Archive and Delete: the person's own conversation, saved on the server; the list shows it at once. */
  async function editThread(threadId: string, update: { title?: string | null; archived?: boolean; deleted?: true }) {
    setError(null);
    const listed = conversations.find((c) => c.threadId === threadId)?.meta ?? archivedList.find((c) => c.threadId === threadId)?.meta;
    const before = edits[threadId] ?? (selThread === threadId ? meta : listed) ?? { id: threadId, title: null, titleSource: null, archivedAt: null };
    const optimistic: AgentThreadMeta = {
      ...before,
      ...(update.title !== undefined ? { title: update.title, titleSource: update.title ? "person" as const : null } : {}),
      ...(update.archived !== undefined ? { archivedAt: update.archived ? now : null } : {}),
      ...(update.deleted ? { deletedAt: now } : {}),
    };
    setEdits((e) => ({ ...e, [threadId]: optimistic }));
    // Delete leaves the conversation at once: the page goes to a new one if it was open, and the panel and the pointer
    // start a new conversation instead of adding turns to a deleted one.
    if (update.deleted) {
      afterDelete.current = selThread === threadId ? "composer" : "list";
      if (selThread === threadId) go({ kind: "new" });
      if (agent.activeThreadId === threadId) agent.newConversation();
    }
    try {
      const saved = (await client.put("/v1/agent/threads/:id", { params: { id: threadId }, body: update })) as AgentThreadMeta;
      setEdits((e) => ({ ...e, [threadId]: saved }));
      // Archive removes the conversation (feature 4b): it is no longer the live one, so the panel and the pointer
      // start a new conversation instead of adding turns to a hidden one. Restoring the one on screen makes it the
      // active conversation again, as any selected conversation is.
      if (update.archived === true && agent.activeThreadId === threadId) agent.newConversation();
      if (update.archived === false && selThread === threadId) agent.adoptThread(threadId, current?.title);
      invalidate();
    } catch (err) {
      setEdits((e) => ({ ...e, [threadId]: before }));
      setError(errorText(err));
    }
  }

  /**
   * The archived note's Restore: the note (and the button that was pressed) goes away at once, so focus moves to the
   * title's menu button, which stays.
   */
  function restoreHere() {
    if (!current?.threadId) return;
    void editThread(current.threadId, { archived: false });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="${L.titleMenu}"]`)?.focus({ preventScroll: true }));
  }

  /**
   * Open in panel: back where the person was, with this conversation active and the panel open. A selection with no
   * thread (a background run, an older answer) is not added to whatever conversation the panel had: the panel starts
   * a new one that shows only that run.
   */
  function openInPanel() {
    if (current?.threadId) agent.adoptThread(current.threadId, current.title);
    else if (current) { agent.newConversation(); agent.watch(current.runs[0]!.id, current.title); }
    else if (bgRun) { agent.newConversation(); agent.watch(bgRun.id, routineName(bgRun)); }
    requestOpenInPanel();
    router.push(returnPath(from));
  }

  const newChat = () => {
    go({ kind: "new" });
    setPhoneCompose(true);
    setTextNow("");
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  // The sidebar's New agent thread button pressed on this page, and Ctrl or Cmd Shift O.
  const newChatRef = useRef(newChat);
  newChatRef.current = newChat;
  useEffect(() => {
    const onNew = () => newChatRef.current();
    const onKey = (e: KeyboardEvent) => { if (isNewChatKey(e)) { e.preventDefault(); newChatRef.current(); } };
    window.addEventListener(AGENT_PAGE_NEW_CHAT_EVENT, onNew);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener(AGENT_PAGE_NEW_CHAT_EVENT, onNew); window.removeEventListener("keydown", onKey); };
  }, []);

  const selectedKey = current?.key ?? (bgRun ? `run:${bgRun.id}` : null);
  const showList = archivedView ? archivedList : conversations;
  const detail = sel.kind !== "new" || phoneCompose;
  const note = working ? C.stillWorking
    : sel.kind === "run" && current && !current.threadId ? C.noThread
    : current?.threadId ? C.followUp
    : null;
  const fromPage = from ? assistPageName(from.split(/[?#]/, 1)[0]!, { hosted: HOSTED }) : null;
  const composer = (className?: string) => (
    <PageComposer fieldRef={composerRef} text={text} setText={setText} onSend={() => void send()} onStop={() => void stopLatest()} working={working && !!latest} busy={busy}
      placeholder={current?.threadId ? "Ask a follow-up..." : "Ask the agent..."} note={note} error={error} className={className} />
  );
  const start = sel.kind === "new" || (!current && !bgRun && !loadingSel && !missing && !threadMissing);
  const bottomComposer = !start && !bgRun && !missing && !threadMissing;
  useEffect(() => {
    if (!bottomComposer || !focusComposerNext.current) return;
    focusComposerNext.current = false;
    const raf = requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(raf);
  }, [bottomComposer]);

  return (
    <div data-testid={T.page} className="absolute inset-0 flex min-h-0">
      <CrumbLabel label={title} />
      <aside aria-label="Conversations and background work"
        className={cn("w-[272px] shrink-0 bg-[var(--app-sidebar-bg)] tablet:flex tablet:border-r tablet:border-[var(--app-border)] max-tablet:w-full", detail ? "hidden" : "flex")}>
        <ConversationList conversations={showList} background={background} routineName={routineName} selectedKey={selectedKey} now={now} base={base} keep={keep}
          loading={{ threads: archivedView ? archivedChats.loading && !archivedChats.data : chats.loading && !chats.data, background: bg.loading && !bg.data }}
          archived={archivedView} onArchived={(on) => setArchivedParam(on ? "1" : null)} onSelect={(s) => { go(s); setPhoneCompose(false); }} onNewChat={newChat} newChatKey={newChatKey}
          onRename={(s, threadId) => { go(s); setPhoneCompose(false); setRenameFor(threadId); }} onArchive={(threadId, on) => void editThread(threadId, { archived: on })}
          onDelete={(threadId, t) => requestAnimationFrame(() => setDeleting({ threadId, title: t, from: "row" }))} />
      </aside>
      {/* The reading pane stands for the panel in agent mode (data-agent-surface): its Approve, Show me, Copy, Retry, the
          composer and the title menu work as the panel's do; a click there never asks about the button instead. */}
      <section aria-label="Conversation" data-agent-surface="" className={cn("min-w-0 flex-1 flex-col", detail ? "flex" : "hidden tablet:flex")}>
        {start ? (
          <div className="flex h-12 shrink-0 items-center px-3 tablet:hidden">
            <Button data-testid={L.phoneBack} variant="ghost" size="sm" onClick={() => go({ kind: "new" })} aria-label={C.phoneBack}><ArrowLeft strokeWidth={1.5} /> {C.phoneBack}</Button>
          </div>
        ) : (
          <div className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--app-border)] px-2 tablet:px-4">
            <Button data-testid={L.phoneBack} variant="ghost" size="icon" className="tablet:hidden" onClick={() => go({ kind: "new" })} aria-label={C.phoneBack}><ArrowLeft strokeWidth={1.5} /></Button>
            {from ? (
              <Button data-testid={L.back} variant="ghost" size="sm" className="shrink-0 text-gray-11 max-tablet:hidden" onClick={() => router.push(from)}>
                <ArrowLeft strokeWidth={1.5} /> {C.back(fromPage)}
              </Button>
            ) : null}
            {current || bgRun ? (
              <TitleMenu key={current?.key ?? bgRun?.id} title={title} canRename={!!current?.threadId} canArchive={!!current?.threadId} archived={isArchived}
                onRename={(t) => current?.threadId && void editThread(current.threadId, { title: t })} onOpenInPanel={openInPanel}
                onArchive={(on) => current?.threadId && void editThread(current.threadId, { archived: on })}
                onDelete={() => { const t = current?.threadId; if (t) requestAnimationFrame(() => setDeleting({ threadId: t, title, from: "title" })); }}
                startRenaming={!!renameFor && renameFor === current?.threadId} onRenameStarted={() => setRenameFor(null)} />
            ) : (
              <h1 data-testid={T.title} className="min-w-0 truncate px-2 text-2 font-semibold">{title}</h1>
            )}
          </div>
        )}
        <div ref={scrollRef} className={cn("min-h-0 flex-1 overflow-y-auto", start && "flex")}>
          <div ref={contentRef} className={cn("mx-auto flex w-full max-w-[760px] flex-col gap-8 px-4 py-6 tablet:px-6", start && "my-auto")}>
            {missing || threadMissing ? (
              <div data-testid={L.missing} className="flex flex-col items-center gap-3 pt-16 text-center">
                <p className="max-w-[420px] text-2 text-gray-11">{C.missing}</p>
                <Button variant="primary" onClick={newChat}><SquarePen strokeWidth={1.5} /> {C.newConversation}</Button>
              </div>
            ) : loadingSel ? (
              <Skeleton />
            ) : bgRun && !current ? (
              <BackgroundView run={bgRun} />
            ) : start ? (
              <div data-testid={T.start} className="flex flex-col items-center gap-5 pb-[8vh]">
                <h2 className="text-center text-6 font-semibold tracking-tight text-balance">{C.startHeading}</h2>
                {composer("w-full")}
                <div data-testid="agent-page-prompts" className="flex flex-wrap justify-center gap-2">
                  {AGENT_PAGE_SUGGESTIONS.map((p) => (
                    <button key={p} type="button" data-testid={L.suggestion} onClick={() => void send(p)} disabled={busy}
                      className="rounded-full px-3 py-1.5 text-[13px] text-gray-12 shadow-[var(--shadow-border)] outline-none hover:bg-gray-a3 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] disabled:opacity-60">{p}</button>
                  ))}
                </div>
                <p className="text-1 text-gray-10">{C.startNote}</p>
              </div>
            ) : (
              <>
                {isArchived ? <p className="text-1 text-gray-10">{C.archivedNote} <button type="button" data-testid={L.restoreInPane} className="underline underline-offset-2 hover:text-foreground" onClick={restoreHere}>{C.unarchive}</button></p> : null}
                {turns.map((r, i) => <Turn key={r.id} run={r} question={r.question} last={i === turns.length - 1} onRetry={r.question && !working && !busy ? () => void send(r.question!) : null} />)}
              </>
            )}
          </div>
        </div>
        {bottomComposer ? (
          <div className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] tablet:px-6 tablet:pb-5">
            {composer("mx-auto w-full max-w-[760px]")}
          </div>
        ) : null}
      </section>
      <ConfirmDialog open={!!deleting} danger title={C.deleteTitle} description={deleting ? C.deleteBody(deleting.title) : ""} confirm={C.delete} cancel={C.cancel}
        onOpenChange={(open) => {
          if (open || !deleting) return;
          if (confirming.current) { confirming.current = false; return; }
          afterDelete.current = deleting.from; deletingFor.current = deleting.threadId; setDeleting(null);
        }}
        onConfirm={() => { const d = deleting; if (!d) return; confirming.current = true; setDeleting(null); void editThread(d.threadId, { deleted: true }); }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const id = deletingFor.current;
          const to = afterDelete.current === "composer" ? composerRef.current
            : afterDelete.current === "title" ? document.querySelector<HTMLElement>(`[data-testid="${L.titleMenu}"]`)
            : afterDelete.current === "row" && id ? document.querySelector(`[data-key="thread:${id}"]`)?.parentElement?.querySelector<HTMLElement>(`[data-testid="${L.rowMenu}"]`) ?? null
            : document.querySelector<HTMLElement>(`[data-testid="${T.newChat}"]`);
          requestAnimationFrame(() => to?.focus({ preventScroll: true }));
        }}
        contentProps={{ "data-testid": L.deleteConfirm, "data-agent-surface": "" }} />
    </div>
  );
}
