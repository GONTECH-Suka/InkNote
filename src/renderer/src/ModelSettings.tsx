import { useEffect, useRef, useState } from 'react';
import type { ModelTestResult, PublicModelConfiguration } from '../../shared/model';
import type { GenerationJob } from '../../shared/generation';
import { modelMessage, modelValue } from './model-messages';
import { Icon } from './Icon';
const testLabel = (result: ModelTestResult) => ({ untested: '未测试', success: '通过', failed: '失败', needsReview: '需核对回答' })[result.state];
interface Feedback { error?: string; notice?: string }
export function ModelSettings({ onSaving }: { onSaving(saving: boolean): void }) {
  const api = window.inknote.model;
  const [config, setConfig] = useState<PublicModelConfiguration | null>(null), [url, setUrl] = useState(''), [model, setModel] = useState(''), [token, setToken] = useState('');
  const [operation, setOperation] = useState<'connection' | 'test' | null>(null);
  const busy = operation !== null;
  const [connectionFeedback, setConnectionFeedback] = useState<Feedback>({}), [testFeedback, setTestFeedback] = useState<Feedback>({});
  const [job, setJob] = useState<GenerationJob | null>(null);
  const testedRevision = useRef<string | null>(null);
  const dirty = Boolean(config && (url !== config.baseURL || model !== config.model || token));
  async function read() { if (!api) return; const next = modelValue(await api.getConfiguration()); setConfig(next); setUrl(next.baseURL); setModel(next.model); }
  useEffect(() => { if (api) void read().catch(cause => setConnectionFeedback({ error: cause.message })); }, []);
  function editConnection(update: () => void) { setConnectionFeedback({}); update(); }
  async function run(scope: 'connection' | 'test', action: () => Promise<void>) {
    if (busy) return; const feedback = scope === 'connection' ? setConnectionFeedback : setTestFeedback;
    setOperation(scope); if (scope === 'connection') onSaving(true); feedback({});
    try { await action(); } catch (cause) { feedback({ error: (cause as Error).message }); }
    finally { if (scope === 'connection') { setToken(''); onSaving(false); } setOperation(null); }
  }
  useEffect(() => {
    if (!job) return; let active = true; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { try { const next = modelValue(await api!.getTest({ jobId: job.jobId })); if (!active) return; setJob(next);
      if (['queued','running'].includes(next.state)) timer = setTimeout(() => void poll(), 300);
      else { setTestFeedback(next.errorCode ? { error: modelMessage(next.errorCode) } : { notice: next.testResult === 'success' ? '本次测试通过。' : next.testResult === 'needsReview' ? '服务接收了请求，但回答需核对，未标为通过。' : '测试已结束。' }); const latest = modelValue(await api!.getConfiguration()); if (active) { setConfig(latest); if (testedRevision.current !== latest.revision) setTestFeedback({ notice: '本次测试针对旧配置已结束，新配置尚未测试。' }); } }
    } catch (cause) { if (active) setTestFeedback({ error: (cause as Error).message }); } }; void poll(); return () => { active = false; clearTimeout(timer); };
  }, [job?.jobId]);
  if (!api) return <p className="settings-feedback is-error">模型设置暂不可用，请重启应用后再试。</p>;
  const running = Boolean(job && ['queued','running'].includes(job.state));
  return <section className="model-settings" aria-label="模型设置">
    <header className="settings-page-heading"><span className="settings-eyebrow">AI 工作流</span><div className="settings-title-row"><h2>连接你的模型</h2><span className={`settings-config-badge ${config?.tokenConfigured ? 'is-configured' : ''}`}><span />{config?.tokenConfigured ? '已配置' : '等待配置'}</span></div><p>把截图与思考交给你选择的多模态服务。</p></header>
    <section className="settings-card model-connection-card">
      <div className="settings-card-heading"><span className="settings-section-icon"><Icon name="link" /></span><div><h3>服务连接</h3><p>填写服务提供的地址、模型名称和访问凭据。</p></div><span className="settings-protocol">Chat Completions</span></div>
      <div className="model-connection-fields">
        <label className="settings-field">服务基础地址<input aria-label="模型服务基础地址" type="url" placeholder="https://host/v1" maxLength={2048} value={url} disabled={busy} onChange={event => editConnection(() => setUrl(event.target.value))} /><small>填写基础路径，不包含 /chat/completions。</small></label>
        <label className="settings-field">模型名称<input aria-label="模型名称" placeholder="多模态模型名称" maxLength={256} value={model} disabled={busy} onChange={event => editConnection(() => setModel(event.target.value))} /><small>使用服务提供的完整模型标识。</small></label>
      </div>
      <div className="model-credential-heading"><span><Icon name="key" />访问凭据</span>{config && <span className="settings-encryption"><Icon name="shield" />{config.encryptionAvailable ? '系统加密保护' : '系统加密不可用'}</span>}</div>
      <div className="model-credential-fields"><label className="settings-field">Token<input aria-label="模型 Token" autoComplete="off" spellCheck={false} type="password" maxLength={16384} value={token} disabled={busy} placeholder={config?.tokenConfigured ? `••••••••${config.tokenSuffix ?? ''}` : '粘贴服务提供的 Token'} onChange={event => editConnection(() => setToken(event.target.value))} /><small>{token ? `待保存：••••••••${token.trim().length > 4 ? token.trim().slice(-4) : ''}` : config?.tokenConfigured ? '留空保留已保存的 Token，填写新值后点击保存即可替换。' : 'Token 只用于你主动发起的模型请求。'}</small></label>
      </div>
      {url.startsWith('http:') && <p className="settings-inline-warning">此地址使用 HTTP，发送内容和 Token 不经 TLS 加密。</p>}
      {config?.tokenConfigured && url !== config.baseURL && !token && <p className="settings-inline-warning">服务地址已更改，保存后仍使用原 Token，请核对接收服务。</p>}
      <div className="model-config-actions"><div className="model-config-state">{connectionFeedback.error ? <p className="model-config-feedback is-error" role="alert">{connectionFeedback.error}</p> : connectionFeedback.notice ? <p className="model-config-feedback is-success" role="status"><Icon name="check" />{connectionFeedback.notice}</p> : <span className={dirty ? 'is-dirty' : ''}>{dirty ? '有未保存的配置更改' : config?.tokenConfigured ? '配置已保存；修改后需重新测试' : '保存配置后，可以检查连接与图像能力'}</span>}</div><button className="primary" disabled={busy || !config || !url.trim() || !model.trim() || Boolean(token && !token.trim())} onClick={() => void run('connection', async () => {
        const next = modelValue(await api.configure({ expectedRevision: config!.revision, baseURL: url, model, tokenUpdate: token.trim() ? { mode: 'replace', value: token.trim() } : { mode: 'keep' } })); setConfig(next); setUrl(next.baseURL); setModel(next.model); setConnectionFeedback({ notice: '模型配置已保存，尚未发送资料。' });
      })}>{operation === 'connection' ? '保存中…' : '保存模型配置'}</button></div>
    </section>
    {config && <section className="model-diagnostics"><div className="model-diagnostics-heading"><div><h3>检查服务</h3><p>两项测试独立进行。只发送内置样例，可能产生服务费用。</p></div></div>
      {testFeedback.error && <p className="settings-feedback is-error" role="alert">{testFeedback.error}</p>}{testFeedback.notice && <p className="settings-feedback is-success" role="status"><Icon name="check" />{testFeedback.notice}</p>}
      <div className="model-test-grid">{(['text','vision'] as const).map(kind => { const result = kind === 'text' ? config.textTest : config.visionTest, testing = running && job?.testKind === kind; return <div className="model-test-card" key={kind}>
        <div className="model-test-card-top"><span className="model-test-icon"><Icon name={kind === 'text' ? 'link' : 'capture'} /></span><span className={`model-test-state state-${testing ? 'running' : result.state}`}>{testing ? '测试中…' : `${kind === 'text' ? '连接' : '图像能力'}：${testLabel(result)}`}</span></div>
        <h4>{kind === 'text' ? '基础连接' : '图片连接'}</h4><p>{kind === 'text' ? '检查地址、凭据和模型响应。' : '确认服务能接收图片并返回回答。'}</p>
        <button disabled={busy || running || dirty || !config.tokenConfigured} onClick={() => void run('test', async () => { testedRevision.current = config.revision; const started = modelValue(await api.test({ kind, configRevision: config.revision })); setJob(modelValue(await api.getTest({ jobId: started.jobId }))); })}>{kind === 'text' ? '测试连接' : '测试图片'}<span aria-hidden="true">↗</span></button>
      </div>; })}</div>
      {dirty && <p className="settings-test-hint">先保存配置，再测试新的连接。</p>}
    </section>}
  </section>;
}
