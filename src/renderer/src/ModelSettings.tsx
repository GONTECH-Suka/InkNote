import { t } from '../../shared/i18n';
import { errorMessage } from './user-feedback';
import { useEffect, useId, useRef, useState } from 'react';
import type { ListedModel, ModelTestResult, PublicModelConfiguration } from '../../shared/model';
import type { GenerationJob } from '../../shared/generation';
import { modelMessage, modelValue } from './model-messages';
import { Icon } from './Icon';
import { ErrorPopup } from './ErrorPopup';
import { InlineNotice } from './InlineNotice';
const testLabel = (result: ModelTestResult) => ({ untested: t('未测试'), success: t('通过'), failed: t('失败'), needsReview: t('需核对回答') })[result.state];
interface Feedback { error?: string; notice?: string; needsAttention?: boolean }
export function ModelSettings({ onSaving, showFeedback = true }: { onSaving(saving: boolean): void; showFeedback?: boolean }) {
  const api = window.inknote.model;
  const fieldId = useId();
  const [config, setConfig] = useState<PublicModelConfiguration | null>(null), [url, setUrl] = useState(''), [model, setModel] = useState(''), [token, setToken] = useState('');
  const [models, setModels] = useState<ListedModel[]>([]);
  const [discovering, setDiscovering] = useState(false), [discoveryMessage, setDiscoveryMessage] = useState('');
  const [listOpen, setListOpen] = useState(false), [filter, setFilter] = useState(''), [activeOption, setActiveOption] = useState(-1);
  const discoveryRequest = useRef(0), modelInput = useRef<HTMLInputElement>(null);
  const modelListId = `${fieldId}-models`;
  const [operation, setOperation] = useState<'connection' | 'test' | null>(null);
  const busy = operation !== null;
  const [connectionFeedback, setConnectionFeedback] = useState<Feedback>({}), [testFeedback, setTestFeedback] = useState<Feedback>({});
  const [job, setJob] = useState<GenerationJob | null>(null);
  const testedRevision = useRef<string | null>(null);
  const dirty = Boolean(config && (url !== config.baseURL || model !== config.model || token));
  async function read() { if (!api) return; const next = modelValue(await api.getConfiguration()); setConfig(next); setUrl(next.baseURL); setModel(next.model); }
  useEffect(() => { if (api) void read().catch(cause => setConnectionFeedback({ error: errorMessage(cause, t('模型设置暂时无法读取或保存，请稍后重试')) })); }, []);
  useEffect(() => () => { discoveryRequest.current += 1; }, []);
  function editConnection(update: () => void) { setConnectionFeedback({}); update(); }
  function resetDiscovery() {
    discoveryRequest.current += 1;
    setModels([]);
    setListOpen(false);
    setDiscovering(false);
    setDiscoveryMessage('');
  }
  async function discoverModels(trigger: HTMLButtonElement) {
    if (!api?.listModels || discovering || !config) return;
    const request = ++discoveryRequest.current;
    const credential = token.trim() ? { mode: 'provided' as const, token: token.trim() } : { mode: 'saved' as const, revision: config.revision };
    setDiscovering(true);
    setDiscoveryMessage('');
    setModels([]);
    setListOpen(false);
    try {
      const entries = modelValue(await api.listModels({ baseURL: url, credential }));
      if (request !== discoveryRequest.current) return;
      setModels(entries);
      setFilter('');
      setActiveOption(-1);
      if (!entries.length) setDiscoveryMessage(t('服务没有返回模型，可手动填写'));
      else if (document.activeElement === trigger || document.activeElement === modelInput.current) {
        modelInput.current?.focus();
        setListOpen(true);
      }
    } catch (cause) {
      if (request !== discoveryRequest.current) return;
      setModels([]);
      setDiscoveryMessage(errorMessage(cause, t('暂时无法获取模型列表，可手动填写')));
    } finally {
      if (request === discoveryRequest.current) setDiscovering(false);
    }
  }
  function selectModel(id: string) {
    editConnection(() => setModel(id));
    setListOpen(false);
    setActiveOption(-1);
  }
  async function run(scope: 'connection' | 'test', action: () => Promise<void>) {
    if (busy) return; const feedback = scope === 'connection' ? setConnectionFeedback : setTestFeedback;
    setOperation(scope); if (scope === 'connection') onSaving(true); feedback({});
    try { await action(); } catch (cause) { feedback({ error: errorMessage(cause, t('模型设置暂时无法读取或保存，请稍后重试')) }); }
    finally { if (scope === 'connection') { setToken(''); onSaving(false); } setOperation(null); }
  }
  useEffect(() => {
    if (!job) return; let active = true; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { try { const next = modelValue(await api!.getTest({ jobId: job.jobId })); if (!active) return; setJob(next);
      if (['queued','running'].includes(next.state)) timer = setTimeout(() => void poll(), 300);
      else {
        setTestFeedback(next.errorCode ? { error: modelMessage(next.errorCode) } : {
          notice: next.testResult === 'success' ? t('本次测试通过') : next.testResult === 'needsReview' ? t('服务已响应，请核对测试结果') : t('测试已结束'),
          needsAttention: next.testResult === 'needsReview',
        });
        const latest = modelValue(await api!.getConfiguration());
        if (active) {
          setConfig(latest);
          if (testedRevision.current !== latest.revision) setTestFeedback({ notice: t('本次测试使用旧配置，请重新测试'), needsAttention: true });
        }
      }
    } catch (cause) { if (active) setTestFeedback({ error: errorMessage(cause, t('模型设置暂时无法读取或保存，请稍后重试')) }); } }; void poll(); return () => { active = false; clearTimeout(timer); };
  }, [job?.jobId]);
  if (!api) return <ErrorPopup enabled={showFeedback} message={t('模型设置暂不可用，请重启应用后再试')} />;
  const running = Boolean(job && ['queued','running'].includes(job.state));
  const search = filter.trim().toLowerCase();
  const matches = models.filter(entry => entry.id.toLowerCase().includes(search) || entry.name?.toLowerCase().includes(search));
  const visibleModels = matches.slice(0, 50);
  return <section className="model-settings" aria-label={t('模型设置')}>
    <header className="settings-page-heading"><h2>{t('模型服务')}</h2></header>
    <section className="settings-card model-connection-card" aria-label={t('连接配置')}>
      <div className="model-connection-fields">
        <div className="settings-field model-address-field">
          <label htmlFor={`${fieldId}-url`}>{t('服务基础地址')}</label>
          <input id={`${fieldId}-url`} aria-label={t('模型服务基础地址')} aria-describedby={`${fieldId}-url-help`} type="url" placeholder="https://host/v1" maxLength={2048} value={url} disabled={busy} onChange={event => { resetDiscovery(); editConnection(() => setUrl(event.target.value)); }} />
          <small id={`${fieldId}-url-help`}>{t('填写服务基础地址，去掉 /chat/completions')}</small>
        </div>
        <div className="settings-field model-name-field">
          <label htmlFor={`${fieldId}-model`}>{t('模型名称')}</label>
          <div className="model-picker-row">
            <input ref={modelInput} id={`${fieldId}-model`} aria-describedby={`${fieldId}-model-help`} role="combobox" aria-expanded={listOpen}
              aria-autocomplete="list" aria-controls={listOpen ? modelListId : undefined}
              aria-activedescendant={listOpen && activeOption >= 0 ? `${modelListId}-${activeOption}` : undefined}
              placeholder={t('填写完整模型 ID')} maxLength={256} value={model} disabled={busy}
              onClick={() => { if (models.length && !listOpen) { setFilter(''); setActiveOption(-1); setListOpen(true); } }}
              onBlur={() => setListOpen(false)}
              onChange={event => {
                editConnection(() => setModel(event.target.value));
                if (models.length) { setFilter(event.target.value); setActiveOption(-1); setListOpen(true); }
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape' && listOpen) {
                  event.preventDefault();
                  event.stopPropagation();
                  setListOpen(false);
                } else if (event.key === 'Enter' && listOpen && visibleModels[activeOption]) {
                  event.preventDefault();
                  selectModel(visibleModels[activeOption].id);
                } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && models.length) {
                  event.preventDefault();
                  if (!listOpen) { setFilter(''); setListOpen(true); }
                  const last = (listOpen ? visibleModels.length : Math.min(models.length, 50)) - 1;
                  const next = event.key === 'ArrowDown'
                    ? Math.min(last, (listOpen ? activeOption : -1) + 1)
                    : listOpen && activeOption > 0 ? activeOption - 1 : last;
                  setActiveOption(next);
                  requestAnimationFrame(() => document.getElementById(`${modelListId}-${next}`)?.scrollIntoView({ block: 'nearest' }));
                }
              }} />
            {api.listModels && <button type="button" disabled={busy || !config || !url.trim()} aria-disabled={discovering || undefined} onClick={event => void discoverModels(event.currentTarget)}>{discovering ? t('获取中…') : t('获取模型')}</button>}
          </div>
          <small id={`${fieldId}-model-help`} role="status">{discoveryMessage || (models.length ? t('输入文字可搜索，也可手动填写') : t('可从服务获取列表，或直接填写模型 ID'))}</small>
          {listOpen && <div className="model-picker-popover">
            <ul id={modelListId} role="listbox" aria-label={t('服务返回的模型')}>
              {visibleModels.map((entry, index) => <li key={entry.id} id={`${modelListId}-${index}`} role="option" aria-selected={activeOption === index}
                onMouseDown={event => event.preventDefault()} onClick={() => selectModel(entry.id)}>
                {entry.name && entry.name !== entry.id && <strong>{entry.name}</strong>}
                <span>{entry.id}</span>
              </li>)}
            </ul>
            {!matches.length && <p role="status">{t('没有匹配的模型，可保留手动输入')}</p>}
            {matches.length > visibleModels.length && <p>{t('显示前 50 项，可输入关键词缩小范围')}</p>}
          </div>}
        </div>
        <div className="settings-field">
          <div className="model-token-label">
            <label htmlFor={`${fieldId}-token`}>Token</label>
            {config && <span id={`${fieldId}-encryption`} className={`settings-encryption${config.encryptionAvailable ? '' : ' is-unavailable'}`}><Icon name="shield" />{config.encryptionAvailable ? t('系统加密保护') : t('系统加密不可用')}</span>}
          </div>
          <input id={`${fieldId}-token`} aria-label={t('模型 Token')} aria-describedby={`${fieldId}-token-help${config ? ` ${fieldId}-encryption` : ''}`} autoComplete="off" spellCheck={false} type="password" maxLength={16384} value={token} disabled={busy} placeholder={config?.tokenConfigured ? `••••••••${config.tokenSuffix ?? ''}` : t('粘贴服务提供的 Token')} onChange={event => { resetDiscovery(); editConnection(() => setToken(event.target.value)); }} />
          <small id={`${fieldId}-token-help`}>{token ? t('待保存：••••••••{{1}}', { 1: token.trim().length > 4 ? token.trim().slice(-4) : '' }) : config?.tokenConfigured ? t('留空保留现有 Token，填入新值可替换') : t('Token 只用于你主动发起的模型请求')}</small>
        </div>
      </div>
      {url.startsWith('http:') && <p className="settings-inline-warning">{t('HTTP 地址会以明文发送内容和 Token')}</p>}
      {config?.tokenConfigured && url !== config.baseURL && !token && <p className="settings-inline-warning">{t('新地址将沿用原 Token，请核对服务地址')}</p>}
      <div className="model-config-actions"><div className="model-config-state">{connectionFeedback.notice
        ? <InlineNotice key={connectionFeedback.notice} message={connectionFeedback.notice} onDismiss={() => setConnectionFeedback({})} />
        : <span className={dirty ? 'is-dirty' : ''}>{dirty ? t('有未保存的配置更改') : config?.tokenConfigured ? t('配置已保存，修改后需重测') : t('保存配置后，可以检查连接与图像能力')}</span>}</div><button className="primary" disabled={busy || !config || !url.trim() || !model.trim() || Boolean(token && !token.trim())} onClick={() => void run('connection', async () => {
        resetDiscovery();
        const next = modelValue(await api.configure({ expectedRevision: config!.revision, baseURL: url, model, tokenUpdate: token.trim() ? { mode: 'replace', value: token.trim() } : { mode: 'keep' } })); setConfig(next); setUrl(next.baseURL); setModel(next.model); setConnectionFeedback({ notice: t('模型配置已保存') });
      })}>{operation === 'connection' ? t('保存中…') : t('保存模型配置')}</button></div>
    </section>
    {config && <section className="settings-card model-diagnostics">
      <div className="settings-card-heading"><span className="settings-section-icon"><Icon name="check" /></span><div><h3>{t('检查服务')}</h3><p>{t('测试发送内置样例，可能计费')}</p></div></div>
      <div className="model-test-list">{(['text', 'vision'] as const).map(kind => {
        const isText = kind === 'text';
        const result = isText ? config.textTest : config.visionTest;
        const testing = running && job?.testKind === kind;
        return <div className="model-test-card" key={kind}>
          <div className="model-test-copy">
            <div className="model-test-title">
              <h4>{isText ? t('基础连接') : t('图片连接')}</h4>
              <span className={`model-test-state state-${testing ? 'running' : result.state}`}>{testing ? t('测试中…') : `${isText ? t('连接') : t('图像能力')}：${testLabel(result)}`}</span>
            </div>
            <p>{isText ? t('检查地址、凭据和模型响应') : t('确认模型能接收图片并返回回答')}</p>
          </div>
          <button disabled={busy || running || dirty || !config.tokenConfigured} onClick={() => void run('test', async () => {
            testedRevision.current = config.revision;
            const started = modelValue(await api.test({ kind, configRevision: config.revision }));
            setJob(modelValue(await api.getTest({ jobId: started.jobId })));
          })}>{isText ? t('测试连接') : t('测试图片')}</button>
        </div>;
      })}</div>
      {testFeedback.notice && <InlineNotice key={testFeedback.notice} message={testFeedback.notice} tone={testFeedback.needsAttention ? 'warning' : 'success'}
        persistent={testFeedback.needsAttention} onDismiss={() => setTestFeedback({})} />}
      {dirty && <p className="settings-test-hint">{t('先保存配置，再测试新的连接')}</p>}
    </section>}
    <ErrorPopup enabled={showFeedback} message={connectionFeedback.error || testFeedback.error || ''} onDismiss={() => {
      if (connectionFeedback.error) setConnectionFeedback({}); else setTestFeedback({});
    }} />
  </section>;
}
