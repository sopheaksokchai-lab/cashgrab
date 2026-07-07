export interface RateLimitSignal {
  isRateLimited: boolean;
  statusCode?: number | null;
  retryAfterSeconds?: number | null;
  resetAt?: Date | null;
  remainingRequests?: number | null;
  remainingTokens?: number | null;
}

function numberFrom(value: any): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function headerValue(headers: any, name: string) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name) ?? headers.get(name.toLowerCase());
  return headers[name] ?? headers[name.toLowerCase()];
}

function parseRetryAfter(value: any) {
  const numeric = numberFrom(value);
  if (numeric !== null) return Math.max(1, Math.ceil(numeric));
  const date = value ? new Date(String(value)) : null;
  if (date && !Number.isNaN(date.getTime())) {
    return Math.max(1, Math.ceil((date.getTime() - Date.now()) / 1000));
  }
  return null;
}

function parseResetAt(value: any) {
  const numeric = numberFrom(value);
  if (numeric !== null) {
    const millis = numeric > 10_000_000_000 ? numeric : numeric * 1000;
    return new Date(millis);
  }
  const date = value ? new Date(String(value)) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

export function parseRateLimitSignal(error: any): RateLimitSignal {
  const statusCode = numberFrom(error?.status ?? error?.code ?? error?.response?.status ?? error?.error?.code);
  const message = String(error?.message ?? error?.error?.message ?? "");
  const headers = error?.headers ?? error?.response?.headers;
  const retryAfterSeconds = parseRetryAfter(headerValue(headers, "retry-after"));
  const resetAt =
    parseResetAt(headerValue(headers, "x-ratelimit-reset-requests")) ??
    parseResetAt(headerValue(headers, "x-ratelimit-reset-tokens")) ??
    null;

  return {
    isRateLimited:
      statusCode === 429 ||
      /rate.?limit|resource_exhausted|too many requests|quota/i.test(message),
    statusCode,
    retryAfterSeconds,
    resetAt,
    remainingRequests: numberFrom(headerValue(headers, "x-ratelimit-remaining-requests")),
    remainingTokens: numberFrom(headerValue(headers, "x-ratelimit-remaining-tokens")),
  };
}
