// Every model call the extras make goes through AI Gateway `weft` (design 5.1): logs, cache and rate limits,
// with `cf-aig-metadata` style metadata of at most 5 keys. The gateway name is a secret (WEFT_AIG_GATEWAY) while
// the gateway is unauthenticated; without it (local runs, tests) calls go to the binding, or to OpenAI, directly.
// Workers AI calls pass the gateway to the binding (gatewayOption); OpenAI calls (spoken answers) use the gateway's
// OpenAI path with the same headers the agent's calls send (openAiTransport). Track cf6-extras.
import { AIG_ENV, AIG_HEADERS, aiGatewayOpenAiBaseUrl, type AigMetadata } from "../../contracts/src/ext/cf-agent";
import type { AiGatewayOption } from "./bindings";
import type { OpenAiTransport } from "./speech";

export function gatewayOption(env: Readonly<Record<string, unknown>>, meta: AigMetadata): AiGatewayOption | null {
  const id = env[AIG_ENV.gateway];
  if (typeof id !== "string" || !id.trim()) return null;
  const metadata: AiGatewayOption["metadata"] = { slot: meta.slot.slice(0, 32), gen: meta.gen, run: meta.run, kind: meta.kind, visitor: meta.visitor };
  return { id: id.trim(), metadata };
}

/** OpenAI's own API, for a call made without a gateway. */
export const OPENAI_API_BASE = "https://api.openai.com/v1";
/** "1": the gateway holds the OpenAI key (design 5.1 phase 2; the agent's factory reads the same variable). */
export const AIG_BYOK_VAR = "WEFT_AIG_BYOK";

/**
 * KV `aig.collect_log` as the agent's transport reads it (packages/agent providers/hosted.ts): false when it is
 * "false", so the gateway keeps no log of the call; anything else is null, no override.
 */
export const collectLogFrom = (v: string | null | undefined): false | null => ((v ?? "").trim().toLowerCase() === "false" ? false : null);

const str = (env: Readonly<Record<string, unknown>>, k: string) => (typeof env[k] === "string" ? (env[k] as string).trim() : "");

/**
 * Where an extra's OpenAI call goes, as the agent's provider sends its own: the gateway's OpenAI path when the account
 * id and the gateway name are set (cf-aig-metadata, cf-aig-authorization once the gateway is authenticated, no
 * Authorization header with BYOK, and cf-aig-collect-log: false while KV `aig.collect_log` turns the gateway's log off,
 * so no spoken text is logged then), else OpenAI directly. Null when there is nothing to sign the call with: no
 * OPENAI_API_KEY, or BYOK without the gateway token.
 */
export function openAiTransport(env: Readonly<Record<string, unknown>>, meta: AigMetadata, opts: { collectLog?: false | null } = {}): OpenAiTransport | null {
  const accountId = str(env, AIG_ENV.accountId), gateway = str(env, AIG_ENV.gateway), token = str(env, AIG_ENV.token);
  const byok = str(env, AIG_BYOK_VAR) === "1" && !!accountId && !!gateway && !!token;
  const apiKey = str(env, "OPENAI_API_KEY");
  if (!byok && !apiKey) return null;
  if (!accountId || !gateway) return { baseURL: OPENAI_API_BASE, apiKey };
  // The agent's key order (packages/agent gateway.ts aigMetadataHeader); a null value is left out.
  const m = { slot: meta.slot.slice(0, 32), gen: meta.gen, ...(meta.run ? { run: meta.run } : {}), kind: meta.kind, ...(meta.visitor ? { visitor: meta.visitor } : {}) };
  return {
    baseURL: aiGatewayOpenAiBaseUrl({ accountId, gateway }),
    apiKey: byok ? null : apiKey,
    headers: {
      [AIG_HEADERS.metadata]: JSON.stringify(m), ...(token ? { [AIG_HEADERS.authorization]: `Bearer ${token}` } : {}),
      ...(opts.collectLog === false ? { [AIG_HEADERS.collectLog]: "false" } : {}),
    },
  };
}
