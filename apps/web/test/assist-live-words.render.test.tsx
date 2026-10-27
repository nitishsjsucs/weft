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
  it("keep listening after an answer is a pressed toggle beside Speak answers, off unless turned on", () => {
    expect(cursor).toMatch(/data-testid=\{ASSIST_TID\.keepListening\} aria-pressed=\{keepListening\} aria-label=\{C\.keepListening\}/);
    expect(cursor).toContain('setAssistPref("keepListening", !keepListening)');
    expect(C.keepListening).toBe("Keep listening after an answer");
    expect(C.keepListeningOn).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`));
  });
  it("every live captions listener lets the microphone go: tracks stopped, not muted", () => {
    const local = srcOf("assist/local-asr.ts");
    expect(local).toMatch(/media\?\.getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\)/);
    expect(local).not.toMatch(/\.enabled = false/);
    expect(local).toMatch(/echoCancellation: true, noiseSuppression: true, autoGainControl: true/);
  });
});
