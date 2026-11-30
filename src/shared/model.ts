import { z } from 'zod';
export class ModelError extends Error {}
export const modelConfigurationSchema = z.object({
  expectedRevision: z.uuid().optional(), baseURL: z.string().max(2048), model: z.string().trim().min(1).max(256),
  tokenUpdate: z.discriminatedUnion('mode', [z.object({ mode: z.literal('keep') }).strict(), z.object({ mode: z.literal('clear') }).strict(),
    z.object({ mode: z.literal('replace'), value: z.string().min(1).max(16384) }).strict()]),
}).strict();
export type ModelConfigurationInput = z.infer<typeof modelConfigurationSchema>;
export type ModelTestKind = 'text' | 'vision';
export interface ModelTestResult { state: 'untested' | 'success' | 'failed' | 'needsReview'; at?: number; errorCode?: string }
export interface PublicModelConfiguration { revision: string; baseURL: string; model: string; tokenConfigured: boolean; tokenSuffix?: string; encryptionAvailable: boolean; textTest: ModelTestResult; visionTest: ModelTestResult }
export interface RequestModelConfiguration { revision: string; baseURL: string; model: string; token: string }
export interface ModelRuntime {
  getConfiguration(): Promise<PublicModelConfiguration>;
  getRequestConfig(revision: string): Promise<RequestModelConfiguration>;
  recordTestResult(revision: string, kind: ModelTestKind, result: ModelTestResult): Promise<void>;
}
export interface CredentialProtection { available(): Promise<boolean>; encrypt(text: string): Promise<Buffer>; decrypt(bytes: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> }
