export function verifyWebhookSecret(config: any, providedSecret?: string | null) {
  const expected = config?.secret || config?.webhookSecret || process.env.BOARDROOM_WEBHOOK_SECRET;
  if (!expected) return true;
  return String(providedSecret || "") === String(expected);
}

export function renderWebhookPrompt(template: string, body: any) {
  const text = typeof body?.message === "string" ? body.message : JSON.stringify(body ?? {}, null, 2);
  return (template || "{{payload}}")
    .replace(/\{\{\s*message\s*\}\}/g, text)
    .replace(/\{\{\s*payload\s*\}\}/g, JSON.stringify(body ?? {}, null, 2));
}
