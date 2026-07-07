export interface TelegramSendOptions {
  token?: string;
  chatId: string | number;
  text: string;
  parseMode?: "Markdown" | "MarkdownV2" | "HTML";
}

function tokenFromEnv(token?: string) {
  const value = token || process.env.TELEGRAM_BOT_TOKEN;
  if (!value) throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
  return value.trim().replace(/^['"]|['"]$/g, "");
}

export async function sendTelegramMessage(options: TelegramSendOptions) {
  const token = tokenFromEnv(options.token);
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: options.chatId,
      text: options.text,
      parse_mode: options.parseMode,
    }),
  });
  const data: any = await response.json();
  if (!response.ok || data?.ok === false) {
    throw new Error(data?.description || response.statusText);
  }
  return data;
}
