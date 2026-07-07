export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    text?: string;
    chat: { id: number | string };
    from?: { id: number | string; username?: string };
  };
}

function allowedChatIds() {
  return new Set(
    String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

export function isTelegramUpdateAllowed(update: TelegramUpdate) {
  const allowed = allowedChatIds();
  if (!allowed.size) return true;
  const chatId = update.message?.chat?.id;
  return chatId !== undefined && allowed.has(String(chatId));
}

export function telegramMessageText(update: TelegramUpdate) {
  return update.message?.text?.trim() || "";
}

export function telegramChatId(update: TelegramUpdate) {
  return update.message?.chat?.id;
}

export function renderTelegramPrompt(template: string, update: TelegramUpdate) {
  const text = telegramMessageText(update);
  return (template || "{{message}}")
    .replace(/\{\{\s*message\s*\}\}/g, text)
    .replace(/\{\{\s*chatId\s*\}\}/g, String(telegramChatId(update) ?? ""))
    .replace(/\{\{\s*username\s*\}\}/g, String(update.message?.from?.username ?? ""));
}
