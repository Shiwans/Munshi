// Local provider: Qwen3.6-35B-A3B in LM Studio (OpenAI-compatible API on the laptop). Same interface as gemma.js.
// Thinking is disabled by prefilling an empty <think></think> assistant turn (the /no_think flag and
// reasoning params do not work in LM Studio; the prefill does → ~1 s to first token).

import { makeChat } from './openai.js';

export const MODEL = () => process.env.LOCAL_MODEL || 'qwen/qwen3.6-35b-a3b';
export const chat = makeChat({
  url: () => process.env.LMSTUDIO_URL || 'http://localhost:1234/v1',
  model: MODEL,
  toolChoice: 'required',
  prefillNoThink: true,
  name: 'local',
});
