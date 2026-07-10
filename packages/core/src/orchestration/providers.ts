import { ModelProvider } from "@repo/database";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { toOpenAiToolSchemas } from "../tools/tool-registry";
import { executeBoardroomTool, ToolExecutionContext } from "../tools/tool-executor";
import { getOpenAiMaxToolRounds } from "../settings/app-settings";

/**
 * PROVIDER DISPATCH LAYER
 * The orchestrator is the only component that talks to LLM providers.
 * Agents stay isolated; this module knows how each provider speaks and
 * normalizes every response into one shape so the ledger, session history,
 * and routing logic never care which vendor produced the text.
 */

export type LlmProviderLogKind = "request" | "response" | "error";
export type LlmProviderLogFn = (kind: LlmProviderLogKind, payload: Record<string, any>) => Promise<void> | void;

export interface LlmTurnRequest {
  provider: ModelProvider;
  model: string;
  temperature: number;
  topP?: number | null;
  frequencyPenalty?: number | null;
  presencePenalty?: number | null;
  logitBias?: Record<string, number> | null;
  seed?: number | null;
  maxTokens?: number | null;
  maxCompletionTokens?: number | null;
  stopSequences?: string[];
  choiceCount?: number | null;
  responseFormat?: any;
  modalities?: string[];
  audio?: any;
  stream?: boolean | null;
  streamOptions?: any;
  logprobs?: boolean | null;
  topLogprobs?: number | null;
  toolChoice?: any;
  parallelToolCalls?: boolean | null;
  reasoningEffort?: string | null;
  store?: boolean | null;
  metadata?: Record<string, string> | null;
  user?: string | null;
  serviceTier?: string | null;
  systemInstruction: string;
  /** Conversation history WITHOUT the system message (each adapter injects it natively). */
  messages: { role: string; content: string }[];
  allowedTools?: string[];
  toolContext?: ToolExecutionContext;
  signal: AbortSignal;
  logProviderEvent?: LlmProviderLogFn;
  providerAccount?: {
    id: string | null;
    label: string;
    envKeyName: string | null;
    apiKey?: string;
    baseUrl?: string | null;
  };
}

export interface NormalizedLlmResult {
  role: "assistant";
  content: string;
  modelName: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

// Lazy singletons: an API key is only required for providers you actually use.
let openaiClient: OpenAI | null = null;
let anthropicClient: Anthropic | null = null;
let googleClient: GoogleGenAI | null = null;
let googleClientFingerprint: string | null = null;

function getOpenAI(req?: LlmTurnRequest): OpenAI {
  if (req?.providerAccount?.apiKey || req?.providerAccount?.baseUrl) {
    return new OpenAI({
      apiKey: req.providerAccount.apiKey,
      baseURL: req.providerAccount.baseUrl ?? undefined,
    });
  }
  return (openaiClient ??= new OpenAI()); // reads OPENAI_API_KEY
}
function getAnthropic(req?: LlmTurnRequest): Anthropic {
  if (req?.providerAccount?.apiKey || req?.providerAccount?.baseUrl) {
    return new Anthropic({
      apiKey: req.providerAccount.apiKey,
      baseURL: req.providerAccount.baseUrl ?? undefined,
    });
  }
  return (anthropicClient ??= new Anthropic()); // reads ANTHROPIC_API_KEY
}

function stripEnvValue(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed.replace(/^['"]|['"]$/g, "") : undefined;
}

function parseEnvFile(filePath: string) {
  const values: Record<string, string> = {};
  if (!existsSync(filePath)) return values;
  const text = readFileSync(filePath, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    values[key] = stripEnvValue(line.slice(eq + 1)) ?? "";
  }
  return values;
}

function keyFingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function resolveGoogleApiKey() {
  const rootEnv = parseEnvFile(join(process.cwd(), ".env"));
  const candidates = [
    { source: ".env:GOOGLE_API_KEY", value: rootEnv.GOOGLE_API_KEY },
    { source: ".env:GEMINI_API_KEY", value: rootEnv.GEMINI_API_KEY },
    { source: "process.env:GOOGLE_API_KEY", value: stripEnvValue(process.env.GOOGLE_API_KEY) },
    { source: "process.env:GEMINI_API_KEY", value: stripEnvValue(process.env.GEMINI_API_KEY) },
  ];
  const selected = candidates.find((candidate) => !!candidate.value);
  if (!selected?.value) return null;
  return {
    apiKey: selected.value,
    source: selected.source,
    length: selected.value.length,
    fingerprint: keyFingerprint(selected.value),
  };
}

function googleAuthMeta() {
  const resolved = resolveGoogleApiKey();
  return resolved
    ? { source: resolved.source, length: resolved.length, fingerprint: resolved.fingerprint }
    : { source: "missing", length: 0, fingerprint: null };
}

function getGoogle(req?: LlmTurnRequest): GoogleGenAI {
  if (req?.providerAccount?.apiKey) {
    return new GoogleGenAI({ apiKey: req.providerAccount.apiKey });
  }
  const resolved = resolveGoogleApiKey();
  if (!resolved) {
    throw new Error("Google Gemini API key is missing. Set GOOGLE_API_KEY or GEMINI_API_KEY in the root .env file.");
  }
  if (!googleClient || googleClientFingerprint !== resolved.fingerprint) {
    googleClient = new GoogleGenAI({ apiKey: resolved.apiKey });
    googleClientFingerprint = resolved.fingerprint;
  }
  return googleClient;
}

function hasValue<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null && (typeof value !== "string" || value !== "");
}

function isOpenAIReasoningModel(model: string): boolean {
  return /^(o1|o3|o4)(-|$)/i.test(model.trim()) || /^gpt-5(\.|-|$)/i.test(model.trim());
}

function isPlainObject(value: any): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function exchangeId(provider: ModelProvider, model: string) {
  return [new Date().toISOString().replace(/[:.]/g, "-"), provider, model].join("_");
}

function serializeProviderError(error: any) {
  return {
    name: error?.name ?? null,
    message: error?.message ?? String(error),
    status: error?.status ?? error?.code ?? null,
    details: error?.details ?? error?.error ?? null,
  };
}

export async function generateLlmResponse(req: LlmTurnRequest): Promise<NormalizedLlmResult> {
  switch (req.provider) {
    case ModelProvider.OPENAI:
      return runOpenAI(req);
    case ModelProvider.ANTHROPIC:
      return runAnthropic(req);
    case ModelProvider.GOOGLE:
      return runGoogle(req);
    case ModelProvider.LOCAL:
      return runLocalOllama(req);
    default:
      throw new Error(
        `Provider Dispatch Error: no runtime adapter implemented for provider '${req.provider}'. ` +
          `Add one in packages/core/src/orchestration/providers.ts.`
      );
  }
}

async function runOpenAI(req: LlmTurnRequest): Promise<NormalizedLlmResult> {
  const reasoningModel = isOpenAIReasoningModel(req.model);
  const toolSchemas = toOpenAiToolSchemas(req.allowedTools || []) as any[];
  const body: any = {
    model: req.model,
    messages: [
      { role: reasoningModel ? "developer" : "system", content: req.systemInstruction },
      ...req.messages,
    ] as any,
  };

  if (reasoningModel) {
    if (hasValue(req.maxCompletionTokens)) body.max_completion_tokens = req.maxCompletionTokens;
    else if (hasValue(req.maxTokens)) body.max_completion_tokens = req.maxTokens;
    if (hasValue(req.reasoningEffort)) body.reasoning_effort = req.reasoningEffort;
  } else {
    if (hasValue(req.maxTokens)) body.max_tokens = req.maxTokens;
    if (hasValue(req.maxCompletionTokens)) body.max_completion_tokens = req.maxCompletionTokens;
    if (hasValue(req.topP)) body.top_p = req.topP;
    else body.temperature = req.temperature;
    if (hasValue(req.frequencyPenalty)) body.frequency_penalty = req.frequencyPenalty;
    if (hasValue(req.presencePenalty)) body.presence_penalty = req.presencePenalty;
    if (hasValue(req.stopSequences) && req.stopSequences.length) body.stop = req.stopSequences;
  }

  if (hasValue(req.logitBias) && isPlainObject(req.logitBias)) body.logit_bias = req.logitBias;
  if (hasValue(req.seed)) body.seed = req.seed;
  if (hasValue(req.choiceCount)) body.n = req.choiceCount;
  if (hasValue(req.responseFormat) && isPlainObject(req.responseFormat)) body.response_format = req.responseFormat;
  if (hasValue(req.modalities) && req.modalities.length) body.modalities = req.modalities;
  if (body.modalities?.includes("audio") && hasValue(req.audio) && isPlainObject(req.audio)) body.audio = req.audio;
  if (req.logprobs === true) body.logprobs = true;
  if (req.logprobs === true && hasValue(req.topLogprobs)) body.top_logprobs = req.topLogprobs;
  if (toolSchemas.length) {
    body.tools = toolSchemas;
    const mode = typeof req.toolChoice === "string" ? req.toolChoice : req.toolChoice?.mode;
    body.tool_choice = ["auto", "required", "none"].includes(mode) ? mode : "auto";
  }
  if (toolSchemas.length && hasValue(req.parallelToolCalls)) body.parallel_tool_calls = req.parallelToolCalls;
  if (req.store === true) body.store = true;
  if (hasValue(req.metadata) && isPlainObject(req.metadata)) body.metadata = req.metadata;
  if (hasValue(req.user)) body.user = req.user;
  if (hasValue(req.serviceTier)) body.service_tier = req.serviceTier;

  if (!toolSchemas.length && (req.toolChoice === "none" || req.toolChoice?.mode === "none")) body.tool_choice = "none";

  // Stream settings are stored in the agent config, but this adapter returns one
  // normalized object. Do not send stream:true until a streaming consumer exists.
  const id = exchangeId(req.provider, req.model);
  try {
    let messages = body.messages;
    let finalContent = "";
    let modelName = req.model;
    let promptTokens = 0;
    let completionTokens = 0;
    const maxToolRounds = toolSchemas.length ? await getOpenAiMaxToolRounds() : 1;

    for (let round = 0; round < maxToolRounds; round++) {
      const requestBody = { ...body, messages };
      await req.logProviderEvent?.("request", {
        exchangeId: id + "_round_" + (round + 1),
        provider: req.provider,
        model: req.model,
        providerAccount: req.providerAccount ? { id: req.providerAccount.id, label: req.providerAccount.label, envKeyName: req.providerAccount.envKeyName } : null,
        api: "openai.chat.completions.create",
        selectedTools: toolSchemas.map((tool) => tool.function?.name).filter(Boolean),
        request: requestBody,
      });

      const response = await getOpenAI(req).chat.completions.create(requestBody, { signal: req.signal });
      await req.logProviderEvent?.("response", {
        exchangeId: id + "_round_" + (round + 1),
        provider: req.provider,
        model: req.model,
        api: "openai.chat.completions.create",
        response,
      });

      const message: any = response.choices[0]?.message;
      modelName = response.model;
      promptTokens += response.usage?.prompt_tokens ?? 0;
      completionTokens += response.usage?.completion_tokens ?? 0;
      finalContent = message?.content ?? "";

      if (!message?.tool_calls?.length || !req.toolContext) {
        break;
      }

      messages = [
        ...messages,
        {
          role: "assistant",
          content: message.content ?? "",
          tool_calls: message.tool_calls,
        },
      ];

      for (const call of message.tool_calls) {
        const name = call.function?.name;
        let args: any = {};
        try {
          args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
        } catch (error: any) {
          args = { parseError: error?.message ?? String(error), rawArguments: call.function?.arguments ?? "" };
        }
        const toolResult = name
          ? await executeBoardroomTool(name, args, req.toolContext)
          : { ok: false, tool: "unknown", message: "OpenAI returned a tool call without a function name.", artifacts: [] };
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(toolResult),
        });
      }
    }

    return {
      role: "assistant",
      content: finalContent,
      modelName,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  } catch (error: any) {
    await req.logProviderEvent?.("error", {
      exchangeId: id,
      provider: req.provider,
      model: req.model,
      api: "openai.chat.completions.create",
      error: serializeProviderError(error),
    });
    throw error;
  }
}

async function runAnthropic(req: LlmTurnRequest): Promise<NormalizedLlmResult> {
  // Anthropic takes the system prompt as a dedicated field and only
  // accepts alternating user/assistant messages.
  const messages = req.messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

  const body: any = {
    model: req.model,
    system: req.systemInstruction,
    temperature: req.temperature,
    messages,
  };
  if (hasValue(req.maxTokens)) body.max_tokens = req.maxTokens;
  if (hasValue(req.maxCompletionTokens)) body.max_completion_tokens = req.maxCompletionTokens;
  const id = exchangeId(req.provider, req.model);
  await req.logProviderEvent?.("request", {
    exchangeId: id,
    provider: req.provider,
    model: req.model,
    providerAccount: req.providerAccount ? { id: req.providerAccount.id, label: req.providerAccount.label, envKeyName: req.providerAccount.envKeyName } : null,
    api: "anthropic.messages.create",
    request: body,
  });

  try {
    const response = await getAnthropic(req).messages.create(body, { signal: req.signal });
    await req.logProviderEvent?.("response", {
      exchangeId: id,
      provider: req.provider,
      model: req.model,
      api: "anthropic.messages.create",
      response,
    });

    const text = response.content
      .filter((block): block is { type: "text"; text: string } & typeof block => block.type === "text")
      .map((block) => block.text)
      .join("");

    const promptTokens = response.usage?.input_tokens ?? 0;
    const completionTokens = response.usage?.output_tokens ?? 0;

    return {
      role: "assistant",
      content: text,
      modelName: response.model,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  } catch (error: any) {
    await req.logProviderEvent?.("error", {
      exchangeId: id,
      provider: req.provider,
      model: req.model,
      api: "anthropic.messages.create",
      error: serializeProviderError(error),
    });
    throw error;
  }
}

async function runGoogle(req: LlmTurnRequest): Promise<NormalizedLlmResult> {
  // Gemini uses role names user/model and takes the system prompt in config.
  const contents = req.messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

  const body: any = {
    model: req.model,
    contents,
    config: {
      systemInstruction: req.systemInstruction,
      temperature: req.temperature,
    },
  };
  if (hasValue(req.topP)) body.config.topP = req.topP;
  if (hasValue(req.maxTokens)) body.config.maxOutputTokens = req.maxTokens;
  if (hasValue(req.maxCompletionTokens)) body.config.maxCompletionTokens = req.maxCompletionTokens;
  const id = exchangeId(req.provider, req.model);
  await req.logProviderEvent?.("request", {
    exchangeId: id,
    provider: req.provider,
    model: req.model,
    providerAccount: req.providerAccount ? { id: req.providerAccount.id, label: req.providerAccount.label, envKeyName: req.providerAccount.envKeyName } : null,
    api: "google.models.generateContent",
    auth: googleAuthMeta(),
    request: body,
  });

  try {
    const response = await getGoogle(req).models.generateContent({
      ...body,
      config: { ...body.config, abortSignal: req.signal },
    });
    await req.logProviderEvent?.("response", {
      exchangeId: id,
      provider: req.provider,
      model: req.model,
      api: "google.models.generateContent",
      auth: googleAuthMeta(),
      response,
    });

    return {
      role: "assistant",
      content: response.text ?? "",
      modelName: req.model,
      promptTokens: response.usageMetadata?.promptTokenCount ?? 0,
      completionTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
      totalTokens: response.usageMetadata?.totalTokenCount ?? 0,
    };
  } catch (error: any) {
    await req.logProviderEvent?.("error", {
      exchangeId: id,
      provider: req.provider,
      model: req.model,
      api: "google.models.generateContent",
      auth: googleAuthMeta(),
      error: serializeProviderError(error),
    });
    throw error;
  }
}

async function runLocalOllama(req: LlmTurnRequest): Promise<NormalizedLlmResult> {
  const baseUrl = (req.providerAccount?.baseUrl || req.providerAccount?.apiKey || process.env.OLLAMA_BASE_URL || "http://localhost:11434").replace(/\/$/, "");
  const body: any = {
    model: req.model,
    messages: [
      { role: "system", content: req.systemInstruction },
      ...req.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => ({ role: m.role, content: m.content })),
    ],
    stream: false,
    options: {},
  };
  if (hasValue(req.temperature)) body.options.temperature = req.temperature;
  if (hasValue(req.topP)) body.options.top_p = req.topP;
  if (hasValue(req.maxTokens)) body.options.num_predict = req.maxTokens;

  const id = exchangeId(req.provider, req.model);
  await req.logProviderEvent?.("request", {
    exchangeId: id,
    provider: req.provider,
    model: req.model,
    providerAccount: req.providerAccount ? { id: req.providerAccount.id, label: req.providerAccount.label, envKeyName: req.providerAccount.envKeyName } : null,
    api: "ollama.chat",
    request: body,
  });

  try {
    const response = await fetch(baseUrl + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: req.signal,
    });
    const data: any = await response.json();
    if (!response.ok) {
      const error: any = new Error(data?.error || response.statusText);
      error.status = response.status;
      error.details = data;
      throw error;
    }
    await req.logProviderEvent?.("response", {
      exchangeId: id,
      provider: req.provider,
      model: req.model,
      api: "ollama.chat",
      response: data,
    });

    const promptTokens = data.prompt_eval_count ?? 0;
    const completionTokens = data.eval_count ?? 0;
    return {
      role: "assistant",
      content: data.message?.content ?? "",
      modelName: data.model ?? req.model,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  } catch (error: any) {
    await req.logProviderEvent?.("error", {
      exchangeId: id,
      provider: req.provider,
      model: req.model,
      api: "ollama.chat",
      error: serializeProviderError(error),
    });
    throw error;
  }
}
