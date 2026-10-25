// The local receipt reader's reply (the fakes worker's FakeAi stands in for mistral-small-3.1-24b-instruct). A plain
// module, not part of the worker's exports, so the Node unit tests can import it too.
import { imageSize } from "../../../../packages/cf-extras/src/bytes";

/** Below this many pixels on a side an image holds nothing legible, as the real model finds (a 1x1 PNG reads as nulls). */
export const FAKE_OCR_MIN_EDGE_PX = 64;

/**
 * The receipt reader's reply: the fixed fields for an image big enough to print a receipt on, and the all-null reply
 * the real model gives for one that is not (the deployed smoke once uploaded a 1x1 PNG, which only this fake read).
 */
export function fakeReceiptReply(inputs: Record<string, unknown>): Record<string, unknown> {
  const content = (inputs.messages as { content: { type: string; image_url?: { url: string } }[] }[] | undefined)?.[0]?.content ?? [];
  const url = content.find((c) => c.type === "image_url")?.image_url?.url ?? "";
  const b64 = /^data:image\/[a-z]+;base64,(.*)$/.exec(url)?.[1];
  const size = b64 ? imageSize(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))) : null;
  if (size && (size.width < FAKE_OCR_MIN_EDGE_PX || size.height < FAKE_OCR_MIN_EDGE_PX)) return { merchant: null, date: null, total: null, currency: null, confidence: 0 };
  // The reply shape the prompt asks for (RECEIPT_PROMPT): the total as a decimal string, as the real model writes it.
  return { merchant: "Fake Cafe", date: "2026-10-20", total: "10.62", currency: "USD", confidence: 0.9 };
}
