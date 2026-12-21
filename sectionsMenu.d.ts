export const BOT_NAME: string;
export const PREFIX: string;
export const sections: Array<{
  title: string;
  rows: Array<{ title: string; rowId: string; description?: string }>;
}>;
export const allSectionCommands: Record<string, string>;
export function extractSelectedRowId(msg: unknown): string | null;
