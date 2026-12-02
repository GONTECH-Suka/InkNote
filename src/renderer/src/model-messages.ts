import type { Result } from '../../shared/contracts';
const messages: Record<string, string> = {
  MODEL_NOT_CONFIGURED: '请先在设置中填写服务地址、模型名称和 Token。', CREDENTIAL_PROTECTION_UNAVAILABLE: '系统凭据加密不可用，未保存明文 Token。离线笔记仍可使用。', CREDENTIAL_UNREADABLE: '已保存的 Token 无法解密，请重新填写。',
  INVALID_BASE_URL: '请输入不含账号、查询参数和片段的 HTTP(S) 服务基础地址。', BASE_URL_EXPECTED: '请填写基础地址，例如 https://host/v1，不包含 /chat/completions。', MODEL_CONFIG_CHANGED: '模型配置已变化，请重新准备发送预览。', INVALID_MODEL_CONFIGURATION: '请检查服务地址、模型名称和 Token。',
  MODEL_AUTH_FAILED: '服务拒绝鉴权，请检查 Token 和访问权限。', MODEL_RATE_LIMITED: '服务正在限流，请稍后手动重试。', MODEL_ENDPOINT_INVALID: '接口不存在，请检查基础地址和模型名。', MODEL_TIMEOUT: '模型请求超时，未自动重发。', MODEL_NETWORK_FAILED: '无法连接模型服务，请检查网络和地址。', MODEL_REQUEST_FAILED: '模型服务未能完成请求，请核对配置后手动重试。', MODEL_REDIRECT_BLOCKED: '服务要求重定向，已阻止跳转。请填写最终服务的基础地址。', MODEL_RESPONSE_INVALID: '返回格式不符合要求，请核对结果。', MODEL_VISION_UNSUPPORTED: '服务明确表示不支持图片，请更换多模态模型。',
  MODEL_BUSY: '已有生成或连接测试正在运行，请等待或取消。', PREVIEW_EXPIRED: '发送预览已失效，请重新准备。', PREVIEW_CORRUPTED: '发送图片副本不可用，请重新准备。', INVALID_IMAGE_SELECTION: '最多选择 10 张当前笔记中的图片。', IMAGE_NOT_READY: '有图片缺失或不可读，请移除后重新准备。', IMAGE_TOO_LARGE: '图片超出上限，请明确裁剪后重试。', REQUEST_TOO_LARGE: '发送内容过大，请减少图片或文字。',
  INVALID_GENERATION_PURPOSE: '请选择本次用途。', GENERATION_IMAGES_REQUIRED: '截图解读需要选择图片，也可以切换其他用途。', GENERATION_TASK_REQUIRED: '请描述需要 AI 完成的任务。', GENERATION_TEXT_REQUIRED: '请先添加要整理润色的正文。',
  CANDIDATE_PENDING: '请先采用或放弃已有候选。', GENERATION_CONTEXT_CHANGED: '笔记已保存或关闭，请重新准备预览。', CANDIDATE_CONTEXT_CHANGED: '候选对应的笔记上下文已改变，不能采用。', RESULT_NOT_AVAILABLE: '结果不可用；重新生成需要再次确认发送。', RESULT_PERSISTENCE_FAILED: '模型已返回，但尚未保存在本地。可仅重试本地保存，不会再次调用模型。', GENERATION_INTERRUPTED: '上次生成被中断，未自动重新发送。', RESULT_PERSISTENCE_PENDING: '尚有结果等待本地保存，请先处理。', DRAFT_LOCKED: '笔记保存结果尚未确认，请先处理保存。',
};
export function modelMessage(code: string) { return messages[code] ?? `操作未完成（${code}）`; }
export function modelValue<T>(result: Result<T>): T { if (!result.ok) throw Error(modelMessage(result.error.code)); return result.value; }
