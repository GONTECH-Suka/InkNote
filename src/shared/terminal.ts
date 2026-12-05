import { z } from 'zod';
import type { Result } from './contracts';

export const terminalInputLimit = 65_536;
export const terminalSessionId = z.uuid();
const size = { cols: z.number().int().min(2).max(500), rows: z.number().int().min(1).max(200) };
export const terminalStart = z.object({ id: terminalSessionId, noteId: z.uuid().optional(), ...size });
export const terminalResize = z.object({ id: terminalSessionId, ...size });
export const terminalInput = z.object({ id: terminalSessionId, data: z.string().max(terminalInputLimit) });

export type TerminalEvent = { id: string; type: 'output'; data: string } | { id: string; type: 'exit' };
export interface TerminalBridge {
  start(input: z.infer<typeof terminalStart>): Promise<Result<void>>;
  resize(input: z.infer<typeof terminalResize>): Promise<Result<void>>;
  write(input: z.infer<typeof terminalInput>): Promise<Result<void>>;
  stop(id: string): Promise<Result<void>>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
}
