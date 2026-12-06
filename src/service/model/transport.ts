import OpenAI from 'openai';
import sharp from 'sharp';
import type { ChatCompletionCreateParamsNonStreaming, ChatCompletionContentPart } from 'openai/resources/chat/completions';
import { ModelError, type RequestModelConfiguration } from '../../shared/model';

export interface ApprovedModelRequest { markdown: string; template: string; rules: string; taskText: string; images: { imageId: string; dataURL: string; width: number; height: number }[] }
export function modelPayload(model: string, request: ApprovedModelRequest): ChatCompletionCreateParamsNonStreaming {
  const content: ChatCompletionContentPart[] = [
    { type: 'text', text: `Task requirements: ${request.taskText || '(none provided)'}` },
    { type: 'text', text: `Output Markdown template:\n${request.template}` },
    { type: 'text', text: `Approved Markdown:\n${request.markdown}` },
  ];
  for (const image of request.images) content.push({ type: 'text', text: `Image ${image.imageId} (${image.width} × ${image.height} pixels).` }, { type: 'image_url', image_url: { url: image.dataURL } });
  return { model, stream: false, messages: [{ role: 'system', content: request.rules }, { role: 'user', content }] };
}
export function createModelTransport(options: { timeoutMs?: number; allowBrowser?: boolean } = {}) {
  async function execute(config: RequestModelConfiguration, payload: ChatCompletionCreateParamsNonStreaming, signal: AbortSignal): Promise<{ text: string; finishReason: string | null }> {
    const timeout = options.timeoutMs ?? 120000;
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = AbortSignal.any([signal, deadline]);
    const client = new OpenAI({ apiKey: config.token, baseURL: config.baseURL, maxRetries: 0, timeout, logLevel: 'off', dangerouslyAllowBrowser: options.allowBrowser ?? false,
      // Keep the deadline attached to the response body, including SDK error parsing.
      fetch: (url, init) => fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, requestSignal]) : requestSignal, redirect: 'manual' }),
    });
    try {
      const response = await client.chat.completions.create(payload, { signal: requestSignal });
      requestSignal.throwIfAborted();
      const choice = response?.choices?.[0], text = choice?.message?.content;
      if (typeof text !== 'string' || !text.trim() || text.length > 200000) throw new ModelError('MODEL_RESPONSE_INVALID');
      return { text, finishReason: choice.finish_reason ?? null };
    } catch (cause) {
      if (cause instanceof ModelError) throw cause;
      if (signal.aborted) throw new ModelError('MODEL_CANCELLED');
      if (deadline.aborted || cause instanceof OpenAI.APIConnectionTimeoutError) throw new ModelError('MODEL_TIMEOUT');
      if (cause instanceof OpenAI.APIError) {
        const status = cause.status ?? 0;
        throw new ModelError(status >= 300 && status < 400 ? 'MODEL_REDIRECT_BLOCKED' : status === 401 || status === 403 ? 'MODEL_AUTH_FAILED' : status === 429 ? 'MODEL_RATE_LIMITED' : status === 404 ? 'MODEL_ENDPOINT_INVALID' :
          ['vision_unsupported', 'image_not_supported'].includes(cause.code ?? '') ? 'MODEL_VISION_UNSUPPORTED' : 'MODEL_REQUEST_FAILED');
      }
      throw new ModelError('MODEL_NETWORK_FAILED');
    }
  }
  return {
    generate: (config: RequestModelConfiguration, request: ApprovedModelRequest, signal: AbortSignal) => execute(config, modelPayload(config.model, request), signal),
    async test(config: RequestModelConfiguration, kind: 'text' | 'vision', signal: AbortSignal) {
      const content: ChatCompletionContentPart[] = [{ type: 'text', text: kind === 'text' ? 'Reply exactly INKNOTE_OK.' : 'Briefly describe this test image.' }];
      if (kind === 'vision') { const bytes = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#ff0000' } }).png().toBuffer(); content.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${bytes.toString('base64')}` } }); }
      return execute(config, { model: config.model, stream: false, messages: [{ role: 'system', content: 'Follow the fixed connectivity test instruction. Do not use tools.' }, { role: 'user', content }] }, signal);
    },
  };
}
