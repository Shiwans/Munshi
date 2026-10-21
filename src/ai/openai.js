// Any OpenAI-compatible chat API with tool calling: LM Studio on the laptop, or a hosted Gemma 4
// (Vertex AI MaaS, DeepInfra, OpenRouter…) with a no-training data policy. Same interface as gemma.js.
//   MUNSHI_PROVIDER=openai  OPENAI_BASE_URL=…/v1  OPENAI_API_KEY=…  OPENAI_MODEL=google/gemma-4-26b-a4b-it

export function makeChat({ url, key = '', model, toolChoice = 'auto', prefillNoThink = false, name = 'openai' }) {
  return async function chat({ system, messages, tools = [], images = [] }) {
    const msgs = [{ role: 'system', content: system }];
    messages.forEach((m, i) => {
      const last = i === messages.length - 1 && m.role === 'user';
      if (last && images.length) {
        msgs.push({
          role: 'user',
          content: [
            ...images.map(({ mimeType, base64 }) => ({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } })),
            { type: 'text', text: m.text },
          ],
        });
      } else msgs.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text });
    });
    // Qwen in LM Studio: an empty <think></think> prefill switches thinking off (~1 s to first token)
    if (prefillNoThink) msgs.push({ role: 'assistant', content: '<think>\n\n</think>\n\n' });

    const res = await fetch(url() + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key() ? { authorization: `Bearer ${key()}` } : {}) },
      body: JSON.stringify({
        model: model(),
        messages: msgs,
        temperature: 0.1,
        ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: t })), tool_choice: toolChoice } : {}),
      }),
      signal: AbortSignal.timeout(images.length ? 240000 : 90000),
    });
    if (!res.ok) throw new Error(`${name} ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    const msg = j.choices?.[0]?.message || {};
    const toolCalls = (msg.tool_calls || []).map((c) => {
      let args = {};
      try {
        args = typeof c.function.arguments === 'string' ? JSON.parse(c.function.arguments || '{}') : c.function.arguments || {};
      } catch {
        args = {};
      }
      return { name: c.function.name, args };
    });
    const text = String(msg.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    return { text, toolCalls, provider: name, model: model() };
  };
}

export const MODEL = () => process.env.OPENAI_MODEL || 'google/gemma-4-26b-a4b-it';
export const chat = makeChat({
  url: () => (process.env.OPENAI_BASE_URL || '').replace(/\/+$/, ''),
  key: () => process.env.OPENAI_API_KEY || '',
  model: MODEL,
  toolChoice: process.env.OPENAI_TOOL_CHOICE || 'auto',
});
