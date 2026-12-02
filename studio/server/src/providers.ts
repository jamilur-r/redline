export type ProviderKind = "anthropic" | "openai";

export interface ProviderDef {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
  kind: ProviderKind;
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-opus-5-5",
    kind: "anthropic",
  },
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5",
    kind: "openai",
  },
  {
    id: "gemini",
    name: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
    kind: "openai",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-opus-4.5",
    kind: "openai",
  },
  {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    kind: "openai",
  },
  {
    id: "custom",
    name: "Custom",
    baseUrl: "",
    defaultModel: "",
    kind: "openai",
  },
];

export function getProvider(id: string): ProviderDef | undefined {
  return PROVIDERS.find((provider) => provider.id === id);
}

export function resolveProvider(input: {
  provider: string;
  baseUrl?: string;
  model: string;
}): { def: ProviderDef; baseUrl: string; model: string } {
  const def = getProvider(input.provider);
  if (!def) throw new Error("Choose a supported provider.");
  const baseUrl =
    def.id === "custom" ? (input.baseUrl ?? "").trim() : def.baseUrl;
  if (!baseUrl) throw new Error("Enter the provider base URL.");
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("bad protocol");
    }
  } catch {
    throw new Error("The base URL is not valid.");
  }
  const model = input.model.trim();
  if (!model) throw new Error("Enter a model name.");
  return { def, baseUrl: baseUrl.replace(/\/+$/, ""), model };
}

export async function completeChat(input: {
  provider: string;
  baseUrl?: string;
  model: string;
  apiKey: string;
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<string> {
  const resolved = resolveProvider(input);
  const signal = AbortSignal.timeout(90_000);
  const maxTokens = input.maxTokens ?? 8000;

  if (resolved.def.kind === "anthropic") {
    const response = await fetch(`${resolved.baseUrl}/v1/messages`, {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": input.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: resolved.model,
        max_tokens: maxTokens,
        system: input.system,
        messages: [{ role: "user", content: input.user }],
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Upstream returned ${response.status}. Check the key and base URL.`,
      );
    }
    const data = (await response.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    return (data.content ?? [])
      .map((part) => (part.type === "text" ? part.text ?? "" : ""))
      .join("")
      .trim();
  }

  const response = await fetch(`${resolved.baseUrl}/chat/completions`, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${input.apiKey}`,
    },
    body: JSON.stringify({
      model: resolved.model,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(
      `Upstream returned ${response.status}. Check the key and base URL.`,
    );
  }
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("The provider returned an empty response.");
  }
  return content.trim();
}

export async function testProviderConnection(input: {
  provider: string;
  baseUrl?: string;
  apiKey: string;
  model: string;
}): Promise<{ ok: boolean; message: string }> {
  try {
    const resolved = resolveProvider(input);
    const signal = AbortSignal.timeout(20_000);

    const response =
      resolved.def.kind === "anthropic"
        ? await fetch(`${resolved.baseUrl}/v1/messages`, {
            method: "POST",
            signal,
            headers: {
              "content-type": "application/json",
              "x-api-key": input.apiKey,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify({
              model: resolved.model,
              max_tokens: 1,
              messages: [{ role: "user", content: "Reply with ok." }],
            }),
          })
        : await fetch(`${resolved.baseUrl}/chat/completions`, {
            method: "POST",
            signal,
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${input.apiKey}`,
            },
            body: JSON.stringify({
              model: resolved.model,
              max_tokens: 1,
              messages: [{ role: "user", content: "Reply with ok." }],
            }),
          });

    if (!response.ok) {
      return {
        ok: false,
        message: `Upstream returned ${response.status}. Check the key and base URL.`,
      };
    }
    return { ok: true, message: "Connection works." };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
