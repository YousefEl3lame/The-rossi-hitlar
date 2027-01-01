export const BOT_NAME: string;
export const PREFIX: string;
export const sections: Array<{
  title: string;
  rows: Array<{ title: string; rowId: string; description?: string }>;
}>;
export const allSectionCommands: Record<string, string>;
export function extractSelectedRowId(msg: unknown): string | null;

export function sendSectionsMenu(sock: unknown, jid: string, quoted?: unknown): Promise<void>;
export function resolveSectionReply(msg: unknown, body?: string): string | null;

export type SectionMenuSelection =
  | { type: "home" }
  | { type: "section"; sectionNumber: number }
  | { type: "section_page"; sectionNumber: number; pageNumber: number }
  | { type: "command"; commandName: string }
  | null;

export function resolveSectionSelection(
  msg: unknown,
  body?: string
): SectionMenuSelection;

export function sendSectionCommandsCard(
  sock: unknown,
  jid: string,
  quoted: unknown,
  sectionNumber: number,
  requestedPage?: number
): Promise<boolean>;

export function sendSectionsMenu(
  sock: unknown,
  jid: string,
  quoted?: unknown,
  userName?: string
): Promise<void>;

export function resolveMenuPollUpdates(
  sock: unknown,
  updates: unknown[]
): Array<{ remoteJid: string; voterJid: string; selectedId: string; pollId: string }>;
