// How long an MP3 plays, from its own frames (spoken answers, speech.ts). OpenAI's speech endpoint reports no usage
// with a binary reply, so the ledger counts a spoken answer's audio by its length: the frame headers are read one
// after another from the first frame (past an ID3v2 tag) and their samples summed, which holds for constant and
// variable bit rates alike. Only MPEG audio Layer III frames are counted. Pure, and cheap enough for the extras' CPU
// budget (a minute of audio is about 2,500 frames).

/** kbps by bitrate index: MPEG-1 Layer III, then MPEG-2 and 2.5 Layer III. */
const KBPS_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
/** Hz by sample rate index, keyed by the header's version bits (3 MPEG-1, 2 MPEG-2, 0 MPEG-2.5). */
const HZ: Record<number, readonly number[]> = { 3: [44_100, 48_000, 32_000], 2: [22_050, 24_000, 16_000], 0: [11_025, 12_000, 8_000] };

/** Seconds of audio in the MP3's Layer III frames, or null when it starts with none. */
export function mp3Seconds(b: Uint8Array): number | null {
  let i = 0;
  if (b.length >= 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    const size = ((b[6]! & 0x7f) << 21) | ((b[7]! & 0x7f) << 14) | ((b[8]! & 0x7f) << 7) | (b[9]! & 0x7f);
    i = 10 + size + (b[5]! & 0x10 ? 10 : 0);
  }
  let seconds = 0, frames = 0;
  while (i + 4 <= b.length) {
    // A lost sync is the end of the frames (a trailing tag or padding).
    if (b[i] !== 0xff || (b[i + 1]! & 0xe0) !== 0xe0) break;
    const version = (b[i + 1]! >> 3) & 3, layer = (b[i + 1]! >> 1) & 3;
    const br = (b[i + 2]! >> 4) & 15, sr = (b[i + 2]! >> 2) & 3, pad = (b[i + 2]! >> 1) & 1;
    if (version === 1 || layer !== 1 || br === 0 || br === 15 || sr === 3) break;
    const v1 = version === 3;
    const hz = HZ[version]![sr]!;
    const len = Math.floor(((v1 ? 144 : 72) * (v1 ? KBPS_V1 : KBPS_V2)[br]! * 1000) / hz) + pad;
    if (i + len > b.length) break;
    seconds += (v1 ? 1152 : 576) / hz;
    frames++;
    i += len;
  }
  return frames ? seconds : null;
}

/**
 * A silent MP3 of about `seconds` (MPEG-2 Layer III, 24 kHz mono, 32 kbps: 96-byte frames of 24 ms), for tests and the
 * local stand-in for OpenAI's speech endpoint.
 */
export function silentMp3(seconds: number): Uint8Array {
  const frames = Math.max(1, Math.round(seconds / 0.024));
  const out = new Uint8Array(frames * 96);
  for (let f = 0; f < frames; f++) out.set([0xff, 0xf3, 0x44, 0xc0], f * 96);
  return out;
}
