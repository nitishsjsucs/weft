// The spoken answer (Nitish, 2026-10-27). A chat answer ends with a short summary written for text to speech, in one
// marked block at the very end: <spoken>...</spoken>. The model writes it in the same call as the answer. The server
// splits it off before the answer is stored or shown (splitSpoken), so the answer every surface reads (the panel, the
// Agent page, exports, the title call, earlier turns, the eval graders) never holds the block, and keeps the spoken
// text on the run's terminal row (packages/agent spoken.ts). Code checks that every number, date, time and money
// amount in it is one the on-screen answer holds; only text that passes is ever spoken. When the check fails or the
// block is missing, the run still ends at once, and the client asks for the words only when voice needs them (POST
// /v1/agent/runs/:id/spoken): one small call on a live provider writes them from the finished answer, and the
// scripted provider (or any failure) answers code's own summary of the answer's opening sentences. Additive; types,
// constants and pure helpers only.

/** The block's tags: the opening tag on its own line after the answer, the closing tag at the very end. */
export const SPOKEN_TAG = { open: "<spoken>", close: "</spoken>" } as const;

/** The spoken summary's shape: 2 to 4 sentences, at most 60 words in all, each sentence under 20 words. */
export const SPOKEN_LIMITS = { minSentences: 2, maxSentences: 4, words: 60, sentenceWords: 19 } as const;

/**
 * GET /v1/agent/runs/:id/trace adds `spoken` (additive; absent from a server before it): the words to say aloud for the
 * run's answer, one to four plain sentences with no ids, markdown or citations, that passed code's check against the
 * figures on screen. Null while the run works, for a run that ended without an answer (cancelled, failed, handed off),
 * and for an answer whose words are not settled yet: the model wrote no block, or one that failed the check. The
 * client then asks POST SPOKEN_PATH, which settles them once and keeps them, so the trace has them from then on.
 */
export interface SpokenTraceExtras { spoken?: string | null }

/**
 * POST /v1/agent/runs/:id/spoken (additive; the person in the app whose run it is, ui_only): the run's spoken words,
 * settled on demand. The stored words when it has them; else one small call on the run's own provider (reserved
 * against the run's cap and the day's, kind "spoken" on the AI Gateway), checked like the model's block; else, on the
 * scripted provider or after any failure, code's summary. Answers { spoken }, null only for an answer with no prose.
 */
export const SPOKEN_PATH = "/v1/agent/runs/:id/spoken";
export interface SpokenReply { spoken: string | null }

/** Where a block (or a "Spoken:" label) stops short of its end: a task's per-card lines and its Next line (present.ts). */
const FINALE_LINE = String.raw`^[ \t]*(?:\[prp_|Next:)`;
// A closing tag the model wrote without its ">" ("</spoken" at the very end, seen live 2026-10-28) still closes the block.
const BLOCK_RE = new RegExp(String.raw`<\s*spoken\s*>([\s\S]*?)(?:<\s*\/\s*spoken\s*>?|(?=${FINALE_LINE})|(?![\s\S]))`, "gim");
const FINALE_RE = new RegExp(FINALE_LINE, "m");
const STRAY_TAG_RE = /<\s*\/?\s*spoken\s*>?/gi;
/** A line that opens "Spoken:" (bold or not), for a model that wrote the label instead of the tags. */
const LABEL_RE = /^[ \t]*(?:\*\*|__)?spoken(?: summary)?(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?/gim;

/**
 * An answer with its spoken block cut out: `answer` is the text with every block (and any stray tag) removed and
 * trimmed, `spoken` the last block's words, trimmed, or null when there is none or it is empty. A block left open runs
 * to the end, or to a task's first per-card or Next line, which stay the answer's (parseFinaleLines reads them). With
 * no tags, a last paragraph that opens "Spoken:" is the block, up to such a line too. Text with neither comes back
 * unchanged.
 */
export function splitSpoken(text: string | null | undefined): { answer: string; spoken: string | null } {
  const raw = String(text ?? "");
  // A closing tag with no opening one is cut on its own.
  const t = /<\s*spoken\s*>/i.test(raw) ? raw : raw.replace(STRAY_TAG_RE, "");
  const blocks = [...t.matchAll(BLOCK_RE)];
  if (blocks.length) {
    const spoken = blocks.at(-1)![1]!.replace(STRAY_TAG_RE, "").trim().replace(/^(?:\*\*|__)?spoken(?: summary)?(?:\*\*|__)?[ \t]*:[ \t]*/i, "").trim();
    const answer = t.replace(BLOCK_RE, "\n").replace(STRAY_TAG_RE, "").replace(/\n{3,}/g, "\n\n").trim();
    return { answer, spoken: spoken || null };
  }
  const label = [...t.matchAll(LABEL_RE)].at(-1);
  const after = label ? t.slice(label.index + label[0].length) : "";
  const finale = FINALE_RE.exec(after);
  const rest = (finale ? after.slice(0, finale.index) : after).replace(/(?:\*\*|__)\s*$/, "").trim();
  // Only the last paragraph: a label with a blank line after its words is prose, not the block.
  if (label && label.index > 0 && rest && !/\n\s*\n/.test(rest)) {
    const kept = finale ? after.slice(finale.index).trim() : "";
    return { answer: [t.slice(0, label.index).trim(), kept].filter(Boolean).join("\n"), spoken: rest };
  }
  return { answer: t === raw ? raw : t.trim(), spoken: null };
}
