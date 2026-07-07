import { prisma, ModelProvider } from "@repo/database";

export interface ResolvedProviderAccount {
  id: string | null;
  label: string;
  provider: ModelProvider;
  envKeyName: string | null;
  apiKey?: string;
  baseUrl?: string | null;
  rpmLimit?: number | null;
  inputTpmLimit?: number | null;
  outputTpmLimit?: number | null;
  totalTpmLimit?: number | null;
  maxConcurrent?: number | null;
}

function stripEnv(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed.replace(/^['"]|['"]$/g, "") : undefined;
}

function defaultConcurrency() {
  const value = Number(process.env.BOARDROOM_PROVIDER_CONCURRENCY ?? process.env.BOARDROOM_WORKFLOW_CONCURRENCY ?? 3);
  if (!Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(20, Math.floor(value)));
}

export async function resolveProviderAccount(provider: ModelProvider, providerAccountId?: string | null): Promise<ResolvedProviderAccount> {
  const account = providerAccountId
    ? await (prisma as any).providerAccount.findFirst({
        where: { id: providerAccountId, provider, isEnabled: true },
      })
    : null;

  if (account) {
    return {
      id: account.id,
      label: account.label,
      provider: account.provider,
      envKeyName: account.envKeyName,
      apiKey: stripEnv(process.env[account.envKeyName]),
      baseUrl: account.baseUrl,
      rpmLimit: account.rpmLimit,
      inputTpmLimit: account.inputTpmLimit,
      outputTpmLimit: account.outputTpmLimit,
      totalTpmLimit: account.totalTpmLimit,
      maxConcurrent: account.maxConcurrent,
    };
  }

  return {
    id: null,
    label: "No provider account selected",
    provider,
    envKeyName: null,
    // A blank Provider Account selection must be neutral. Leave real provider
    // adapters to use their original env resolution path unless the user has
    // explicitly assigned a ProviderAccount row.
    apiKey: undefined,
    baseUrl: provider === ModelProvider.LOCAL ? stripEnv(process.env.OLLAMA_BASE_URL) ?? "http://localhost:11434" : undefined,
    maxConcurrent: defaultConcurrency(),
  };
}
