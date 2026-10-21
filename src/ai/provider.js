// The only AI entry point the bot uses. chat({system, messages, tools, images}) → {text, toolCalls, provider, fellBack}
// MUNSHI_PROVIDER = gemma (default, Gemini API) | openai (any OpenAI-compatible host) | local (LM Studio).
// MUNSHI_FALLBACK = which provider to try once if the primary fails: local (default for gemma) | gemma | openai | off.

const NAMES = ['gemma', 'openai', 'local'];
const load = (name) => import(name === 'local' ? './local.js' : name === 'openai' ? './openai.js' : './gemma.js');

export function providerName() {
  return NAMES.includes(process.env.MUNSHI_PROVIDER) ? process.env.MUNSHI_PROVIDER : 'gemma';
}

export function fallbackName() {
  const f = process.env.MUNSHI_FALLBACK;
  if (f === 'off') return null;
  const name = NAMES.includes(f) ? f : providerName() === 'gemma' ? 'local' : null;
  return name === providerName() ? null : name;
}

export async function chat(req) {
  const primary = providerName();
  try {
    const p = await load(primary);
    return { ...(await p.chat(structuredClone(req))), fellBack: false }; // SDKs may mutate the request
  } catch (err) {
    const fb = fallbackName();
    if (!fb) throw err;
    console.error(`[provider] ${primary} failed (${err.message?.slice(0, 160)}), trying ${fb}`);
    try {
      const p = await load(fb);
      return { ...(await p.chat(structuredClone(req))), fellBack: fb === 'local' };
    } catch (err2) {
      console.error(`[provider] ${fb} failed too (${err2.message?.slice(0, 160)})`);
      throw err;
    }
  }
}
