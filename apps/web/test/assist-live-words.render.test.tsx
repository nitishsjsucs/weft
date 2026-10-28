// Live words on screen (the conversation spec screen 2 and 4): the layer that draws the committed words in the text
// colour and the tentative tail in gray, the level meter, the mic's stopgap tooltip; then, checked in the source, how
// the cursor and the panel use them: click-to-edit stops the send, the follow-up window keeps its own 8 s clock, the
// "say stop" ear opens only for a spoken question with live captions and closes before anything is spoken, the
// keep-listening setting is a pressed toggle, and every listener stops its tracks.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clockOf, LevelMeter, LevelWave, LiveWords, liveFieldClass, waveBar } from "../src/components/assist/live-words";
import { CONVERSATION_COPY as C } from "../src/components/assist/copy";
import { FOLLOW_FRESH_MS, takesFollowRequest } from "../src/components/assist/conversation-core";

const srcOf = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/components/${rel}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the live words layer", () => {
  it("draws the committed words plainly and the tentative tail in gray, hidden from screen readers", () => {
    const html = renderToStaticMarkup(<LiveWords live text="Where is the audit log" tail="audit log" field={createRef()} className="text-2" />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('data-testid="assist-live-words"');
    expect(html).toContain("<span>Where is the </span>");
    expect(html).toMatch(/<span data-tentative="" class="text-gray-10">audit log<\/span>/);
    expect(html).toContain("pointer-events-none");
  });
  it("draws nothing once the words were clicked into (or when there are none), and the field shows its own text again", () => {
    expect(renderToStaticMarkup(<LiveWords live={false} text="Where is" tail="is" field={createRef()} />)).toBe("");
    expect(renderToStaticMarkup(<LiveWords live text="" tail="" field={createRef()} />)).toBe("");
    expect(liveFieldClass(true, "Where")).toContain("text-transparent");
    expect(liveFieldClass(false, "Where")).toBe("");
    expect(liveFieldClass(true, "")).toBe("");
  });
  it("meters the level in four bars", () => {
    const html = renderToStaticMarkup(<LevelMeter level={0.3} />);
    expect(html.match(/bg-red-9/g)).toHaveLength(2);
    expect(html.match(/bg-gray-6/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<LevelMeter level={null} />)).toBe("");
  });
});

describe("hands-free's pill (option B)", () => {
  it("draws twelve agent-coloured bars, low at silence and 16 px at full", () => {
    const html = renderToStaticMarkup(<LevelWave level={0.3} />);
    expect(html.match(/bg-agent/g)).toHaveLength(12);
    expect(html).toContain('data-testid="assist-level"');
    expect(waveBar(0)).toBe(3);
    expect(waveBar(0.3)).toBe(10);
    expect(waveBar(0.6)).toBe(16);
    expect(waveBar(2)).toBe(16);
    expect(waveBar(-1)).toBe(3);
  });
  it("rests and pulses with no level to read", () => {
    expect(renderToStaticMarkup(<LevelWave level={null} />).match(/motion-safe:animate-pulse/g)).toHaveLength(12);
  });
  it("shows the time listened as m:ss", () => {
    expect(clockOf(0)).toBe("0:00");
    expect(clockOf(7)).toBe("0:07");
    expect(clockOf(92)).toBe("1:32");
  });
  it("is the composer while hands-free listens at the cursor, with no sentence of instructions on screen", () => {
    const s = srcOf("assist/assistant.tsx");
    expect(s).toContain('const pill = hearing && !edited && !sheet;');
    expect(s).toMatch(/<ListenPill level=\{level\} mode=\{micMode\} onCancel=\{onCancelListening\} sendTitle=/);
    expect(s).toContain('<p id="assist-hands-free-keys" className="sr-only">{keys.hint}</p>');
  });
});

describe("the cursor and the panel use live words (source)", () => {
  const cursor = srcOf("assist/assistant.tsx");
  const panel = srcOf("app/agent/agent-panel.tsx");
  it("both fields carry the layer and the meter, and the captions line", () => {
    for (const s of [cursor, panel]) {
      expect(s).toContain("<LiveWords");
      expect(s).toContain("<LevelMeter");
      expect(s).toContain("<CaptionsLine");
      expect(s).toMatch(/onPartial: \(t, tl\)/);
    }
  });
  it("a click or a key in the live words ends the turn without sending it, in both places", () => {
    expect(cursor).toMatch(/const editLive = \(\) => \{[^}]*setEdited\(true\)[^}]*listening\.current\.stop\(\)/);
    expect(panel).toMatch(/const editLive = \(\) => \{[^}]*typed\.current = true[^}]*listening\.current\.stop\(\)/);
    expect(panel).toContain("onPointerDown={editLive}");
  });
  it("the follow-up window keeps its own 8 s clock (no 6 s no-speech) and counts speech that has no words yet", () => {
    expect(cursor).toMatch(/onSpeech: \(\) => \{ if \(mine\(\)\) heard = true; \}/);
    expect(cursor).toContain("}, mode, { ...FOLLOW_WINDOW_LISTEN, pauseEnds: false, quietStopMs: UNTIL_SENT_LISTEN.quietStopMs });");
  });
  it("the 'say stop' ear opens only for a spoken question on live captions, and closes when the answer is in, before it is spoken", () => {
    expect(cursor).toMatch(/if \(spoken\) openEar\(exId\);/);
    expect(cursor).toMatch(/const openEar = \(exId: number\) => \{\s*if \(browserVoiceInMode\(\) !== "local"/);
    expect(cursor).toMatch(/readsStopWord\(t\)[^;]*stopTurn\(\)/);
    expect(cursor).toMatch(/handled\.current\.add\(runId\);\s*closeEar\(\);/);
    expect(cursor).toMatch(/\{ear \? <span data-testid=\{ASSIST_TID\.stopEar\}/);
  });
  it("keep listening after a spoken answer is a switch beside Speak answers in the Viewing as menu, shown only while they are on, off unless turned on", () => {
    // It moved from the answer card to the persona menu (option B card, Nitish 2026-10-27); what it does is unchanged.
    expect(cursor).not.toContain("ASSIST_TID.keepListening");
    expect(cursor).not.toContain("ASSIST_TID.voiceOut");
    expect(cursor).not.toContain("setAssistPref(");
    const menu = srcOf("app/shell/persona-menu.tsx");
    expect(menu).toContain('{voiceOn ? <SwitchItem testId={ASSIST_TID.keepListening} label={CONVERSATION_COPY.keepListening} on={keepListening} onToggle={() => setAssistPref("keepListening", !keepListening)} /> : null}');
    expect(menu).toContain('<SwitchItem testId={ASSIST_TID.voiceOut} label={ASSIST_COPY.voiceOn} on={voiceOn} onToggle={() => { const on = !voiceOn; setAssistPref("voice", on); if (on) primeVoice(); }} />');
    // Each switch says its state: a menuitemcheckbox with aria-checked, and "On" or "Off" beside its name.
    expect(menu).toMatch(/<DropdownMenuItem role="menuitemcheckbox" aria-checked=\{on\}/);
    expect(menu).toContain("{on ? ASSIST_COPY.switchOn : ASSIST_COPY.switchOff}");
    expect(C.keepListening).toBe("Keep listening after a spoken answer");
    // Off unless turned on, and the window still opens only after a spoken answer to a spoken question.
    expect(srcOf("assist/prefs.ts")).toContain('useSyncExternalStore(subscribe, () => read("keepListening") === "on", () => false)');
    expect(cursor).toContain("if (!keepRef.current || seq.current !== exId || phaseRef.current !== \"card\") return;");
    // Speak answers turned off in the menu stops what Weft is saying, as the card's toggle did.
    expect(cursor).toContain("useEffect(() => { if (voiceWas.current && !voiceOn) quiet(); voiceWas.current = voiceOn; }, [voiceOn]);");
    for (const t of [C.keepListening]) expect(t).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`));
  });
  it("keep listening holds for a spoken answer the panel holds too: the window opens on the mic of the composer that holds the conversation", () => {
    // The pill has no follow-up field, and that conversation's follow-ups are the panel's (decision 7), so the cursor
    // asks once the answer was said and the pill has flown into the panel on it, with nothing asked since (Nitish
    // 2026-10-27); the switch means what it meant (decisions 4 and 8).
    const fin = cursor.slice(cursor.indexOf("const finish = "), cursor.indexOf("const announceFiled = "));
    expect(fin).toContain("if (keepRef.current) void queue.current.then(() => { if (landed.current?.runId === t.run.id && landed.current.seq === seq.current) requestFollow(); });");
    // Each request is taken once, by one composer, and only while fresh (a panel opened later never opens the mic).
    expect(takesFollowRequest({ n: 1, at: 1_000 }, 0, 1_500)).toBe(true);
    expect(takesFollowRequest({ n: 1, at: 1_000 }, 1, 1_500)).toBe(false);
    expect(takesFollowRequest({ n: 2, at: 1_000 }, 1, 1_000 + FOLLOW_FRESH_MS)).toBe(true);
    expect(takesFollowRequest({ n: 2, at: 1_000 }, 1, 1_001 + FOLLOW_FRESH_MS)).toBe(false);
    expect(takesFollowRequest(null, 0, 0)).toBe(false);
    // The panel's mic and the Agent page's (no panel there) open for it with live words only, never a recorded clip,
    // and silence for the 8 s closes it without a word, as the card's window does.
    const page = srcOf("app/agent-page/agent-page.tsx");
    for (const s of [panel, page]) {
      expect(s).toMatch(/useFollowWindow\(\(\) => \{ if \([^)]*!listening\.current && followWindowListens\(browserVoiceInMode\(\)\)\) start(Listening)?\(\{ window: true \}\); \}\);/);
      expect(s).toContain("opts.window ? { ...FOLLOW_WINDOW_LISTEN, pauseEnds: false, quietStopMs: UNTIL_SENT_LISTEN.quietStopMs } : UNTIL_SENT_LISTEN");
      expect(s).toMatch(/const timer = opts\.window \? setTimeout\(\(\) => \{\s*if \(!mine\(\) \|\| heard\) return;\s*me\?\.cancel\(\); listening\.current = null;/);
      expect(s).toMatch(/if \(!opts\.window\) set(Voice)?Note\(m\)/);
    }
    // The panel says what the open mic is for until it hears something.
    expect(panel).toContain("{following ? C.followWindow : edited ? C.editHint : listenCopy(micMode).hint}");
  });
  it("every live captions listener lets the microphone go: tracks stopped, not muted", () => {
    const local = srcOf("assist/local-asr.ts");
    expect(local).toMatch(/media\?\.getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\)/);
    expect(local).not.toMatch(/\.enabled = false/);
    expect(local).toMatch(/echoCancellation: true, noiseSuppression: true, autoGainControl: true/);
  });
});
