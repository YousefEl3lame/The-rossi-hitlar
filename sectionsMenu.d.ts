export const BOT_NAME: string;
export const PREFIX: string;
export function extractSelectedRowId(msg: unknown): string | null;
export function sendSectionsMenu(
  sock: unknown,
  jid: string,
  quoted?: unknown,
  userName?: string,
): Promise<void>;
export function resolveSectionReply(
  sock: unknown,
  jid: string,
  msg: unknown,
  body?: string,
): Promise<boolean>;
