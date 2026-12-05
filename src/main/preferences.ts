import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import { languageSchema, saveModeSchema, type EditorPreferences } from '../shared/preferences';
import { defaultLanguage, type Language } from '../shared/i18n';
import type { Result } from '../shared/contracts';
import { ModelError, modelConfigurationSchema, modelListInputSchema, normalizeModelBaseURL, type CredentialProtection, type ModelConfigurationInput, type ModelListInput, type ModelRuntime, type ModelTestKind, type ModelTestResult, type PublicModelConfiguration } from '../shared/model';
import { fetchModelList } from './model-list';
import type { FileSystem } from '../service/storage/files';

interface StoredModel { revision: string; baseURL: string; model: string; tokenRef?: string; textTest: ModelTestResult; visionTest: ModelTestResult }
export function createEditorPreferences(directory: string, options: { protection?: CredentialProtection; fileSystem?: FileSystem } = {}) {
  const path = join(directory, 'preferences.json'), credentialsPath = join(directory, 'credentials.bin');
  const fs = options.fileSystem ?? { read: readFile, writeAtomic: async (path: string, bytes: Buffer) => { await writeFileAtomic(path, bytes, { fsync: true }); } };
  let queue: Promise<unknown> = Promise.resolve(), uncertain = false;
  const initial: StoredModel = { revision: randomUUID(), baseURL: '', model: '', textTest: { state: 'untested' }, visionTest: { state: 'untested' } };
  async function read(file = path): Promise<Record<string, unknown>> {
    try {
      const value: unknown = JSON.parse((await fs.read(file)).toString('utf8'));
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw Error('INVALID_PREFERENCES');
      return value as Record<string, unknown>;
    } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw cause; }
  }
  const stored = (data: Record<string, unknown>): StoredModel => {
    if (!data.modelConfiguration) return initial;
    const value = data.modelConfiguration as StoredModel;
    if (!value || typeof value.revision !== 'string' || typeof value.baseURL !== 'string' || typeof value.model !== 'string') throw Error('INVALID_PREFERENCES');
    return value;
  };
  async function write(file: string, data: unknown) { await mkdir(directory, { recursive: true }); await fs.writeAtomic(file, Buffer.from(JSON.stringify(data))); }
  function mutate<T>(action: () => Promise<T>): Promise<T> { const task = queue.catch(() => {}).then(() => { if (uncertain) throw Error('PREFERENCES_UNAVAILABLE'); return action(); }); queue = task; return task; }
  async function result<T>(run: () => Promise<T>): Promise<Result<T>> {
    try { return { ok: true, value: await run() }; }
    catch (cause) { const code = cause instanceof ModelError ? cause.message : 'PREFERENCES_UNAVAILABLE'; return { ok: false, error: { code, messageKey: code, actions: [] } }; }
  }
  async function available() { return options.protection ? options.protection.available() : false; }
  async function readToken(ref: string) {
    if (!options.protection || !await available()) throw new ModelError('CREDENTIAL_PROTECTION_UNAVAILABLE');
    const encrypted = (await read(credentialsPath))[ref];
    if (typeof encrypted !== 'string') throw new ModelError('CREDENTIAL_UNREADABLE');
    try { return (await options.protection.decrypt(Buffer.from(encrypted, 'base64'))).result; }
    catch { throw new ModelError('CREDENTIAL_UNREADABLE'); }
  }
  async function publicConfig(value: StoredModel): Promise<PublicModelConfiguration> {
    const encryptionAvailable = await available(); let tokenSuffix: string | undefined;
    if (value.tokenRef && encryptionAvailable && options.protection) try {
      const encrypted = (await read(credentialsPath))[value.tokenRef];
      if (typeof encrypted === 'string') {
        const token = (await options.protection.decrypt(Buffer.from(encrypted, 'base64'))).result;
        if (token.length > 4) tokenSuffix = token.slice(-4);
      }
    } catch { /* Configuration remains editable if the OS cannot unlock the credential. */ }
    // Older vision tests used needsReview only for valid replies with different wording.
    const visionTest = value.visionTest.state === 'needsReview' ? { ...value.visionTest, state: 'success' as const } : value.visionTest;
    return { revision: value.revision, baseURL: value.baseURL, model: value.model, tokenConfigured: Boolean(value.tokenRef), ...(tokenSuffix ? { tokenSuffix } : {}), encryptionAvailable, textTest: value.textTest, visionTest };
  }
  const modelRuntime: ModelRuntime = {
    async getConfiguration() { await queue.catch(() => {}); return publicConfig(stored(await read())); },
    getRequestConfig: revision => mutate(async () => {
      const config = stored(await read());
      if (config.revision !== revision) throw new ModelError('MODEL_CONFIG_CHANGED');
      if (!config.tokenRef || !config.baseURL || !config.model) throw new ModelError('MODEL_NOT_CONFIGURED');
      return { revision, baseURL: config.baseURL, model: config.model, token: await readToken(config.tokenRef) };
    }),
    recordTestResult: (revision: string, kind: ModelTestKind, test: ModelTestResult) => mutate(async () => {
      const data = await read(), config = stored(data); if (config.revision !== revision) return;
      await write(path, { ...data, modelConfiguration: { ...config, [kind === 'text' ? 'textTest' : 'visionTest']: test } });
    }),
  };
  return {
    get: () => result(async () => { await queue.catch(() => {}); const data = await read(); return { saveMode: saveModeSchema.parse(data.editorSaveMode ?? 'manual') }; }),
    getLanguage: () => result(async () => { await queue.catch(() => {}); return languageSchema.catch(defaultLanguage).parse((await read()).language); }),
    setLanguage: (input: Language) => result(() => mutate(async () => {
      const language = languageSchema.parse(input);
      await write(path, { ...await read(), language });
      return language;
    })),
    setSaveMode: (input: EditorPreferences) => result(() => mutate(async () => {
        const saveMode = saveModeSchema.parse(input.saveMode); const data = await read();
        await write(path, { ...data, editorSaveMode: saveMode });
        return { saveMode };
      })),
    modelRuntime,
    model: {
      getConfiguration: () => result(() => modelRuntime.getConfiguration()),
      listModels: (input: ModelListInput) => result(async () => {
        const parsed = modelListInputSchema.safeParse(input);
        if (!parsed.success) throw new ModelError('INVALID_MODEL_CONFIGURATION');
        const { credential } = parsed.data;
        const baseURL = normalizeModelBaseURL(parsed.data.baseURL);
        const token = credential.mode === 'provided' ? credential.token : await mutate(async () => {
          const current = stored(await read());
          if (current.revision !== credential.revision) throw new ModelError('MODEL_CONFIG_CHANGED');
          if (!current.tokenRef || baseURL !== current.baseURL) throw new ModelError('MODEL_LIST_TOKEN_REQUIRED');
          return readToken(current.tokenRef);
        });
        return fetchModelList(baseURL, token);
      }),
      configure: (input: ModelConfigurationInput) => result(() => mutate(async () => {
        const parsed = modelConfigurationSchema.safeParse(input); if (!parsed.success) throw new ModelError('INVALID_MODEL_CONFIGURATION');
        const data = await read(), current = stored(data);
        if (input.expectedRevision && input.expectedRevision !== current.revision) throw new ModelError('MODEL_CONFIG_CHANGED');
        const baseURL = normalizeModelBaseURL(parsed.data.baseURL), credentials = await read(credentialsPath);
        let tokenRef = input.tokenUpdate.mode === 'keep' ? current.tokenRef : undefined;
        if (input.tokenUpdate.mode === 'replace') {
          if (!options.protection || !await available()) throw new ModelError('CREDENTIAL_PROTECTION_UNAVAILABLE');
          tokenRef = randomUUID(); credentials[tokenRef] = (await options.protection.encrypt(input.tokenUpdate.value)).toString('base64'); await write(credentialsPath, credentials);
        }
        const config: StoredModel = { revision: randomUUID(), baseURL, model: parsed.data.model, ...(tokenRef ? { tokenRef } : {}), textTest: { state: 'untested' }, visionTest: { state: 'untested' } };
        try { await write(path, { ...data, modelConfiguration: config }); }
        catch (cause) { let committed: StoredModel; try { committed = stored(await read()); } catch { uncertain = true; throw cause; } if (committed.revision !== config.revision) throw cause; }
        try { await write(credentialsPath, tokenRef ? { [tokenRef]: credentials[tokenRef] } : {}); } catch { /* Retain encrypted orphans after a successful settings commit. */ }
        return publicConfig(config);
      })),
    },
  };
}
