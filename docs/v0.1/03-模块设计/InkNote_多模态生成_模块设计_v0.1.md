# InkNote 多模态生成模块设计 v0.1

> 当前进度（2026-11-30）：已实现并通过本地服务/页面自动验证，现行输入与接口见第 9 节；真实服务与原生凭据仍待人工验收。下文较早状态描述保留设计历史。


编号 M04。依据：系统设计第 9、11、12 节；PRD AI-01～11、PRIV-01、AC-08～15/21/23。公共契约见[模块总览](InkNote_模块总览与公共契约_v0.1.md)。状态：2026-11-29 完成 MR-03/06 文档修订；真实服务、G2 与 MOD-R03/06 尚未运行验证。

## 1. 职责与复用

通过一个小 Interface 封装准备预览、主动发起、取消、单任务占用、协议调用和候选持久化。内部复用 official openai Node SDK、Zod、Sharp 和开发者 prompts；不接 OCR、Agent、工具调用、浏览器或联网检索。SDK 只作为 Chat Completions 兼容协议 Adapter，不绑定特定服务商。

生成不会写正式笔记或将素材自动标为已采用。模型生成、文本测试和图像测试共用一个外部请求槽位；图片处理和 SQLite 操作不因模型等待被整段串行阻塞。

## 2. Interface 与输入

```ts
generation.prepare({ draftId?: string, expectedDraftSeq?: number,
  intent: Intent, targetNoteId?: string,
  items: { materialId: string; expectedEditSeq: number;
    outputAssetId: string; cropId?: string;
    approvedQuestions: { annotationId?: string; text: string }[];
    approvedComments: { annotationId?: string; text: string }[] }[],
  approvedSourceFields: object[], taskText: string,
  analysisEnabled: boolean, configRevision: string })
  -> Result<PreviewSnapshot>;
generation.start({ previewId: string })
  -> Result<{ jobId: string; draftId: string }>;
generation.cancel({ jobId: string }) -> Result<{ state: string }>;
generation.get({ jobId: string }) -> Result<JobView>;
generation.retryPersist({ jobId: string }) -> Result<JobView>;
```

items 的顺序即实际发送图顺序，imageId 由服务分配，同一 materialId 多裁切有不同 imageId。outputAssetId 必须属于该素材及所确认 editSeq/输出规格；服务从 M03/M02 核验，不能由 renderer 借 ID 读取其他库内容。用户文字是可编辑的批准内容，未列出的用户记录不自动补发。 绑定 annotationId 的问题/批注由服务从冻结标注推导该发送图的局部区域和编号，不能只发无对应关系的字符串数组；裁切外区域须明确移除或作为全图背景。自由新增文字可无 annotationId，按该图整体说明发送。局部区域仅为用户标注的必要坐标，不生成 OCR 框。

PreviewSnapshot 包含 previewId、draftId、生成上下文、配置版本及脱敏目标、到期时间、逐图 imageId/实际尺寸/只读预览句柄、批准文字和应用规则说明。服务私有 manifest 另持有真实冻结字节位置、内容摘要、源 material 序号、本地草稿所需原始用户记录和 promptVersion；Token 不在 manifest/预览/数据库中。

预览批准的是用户内容与目标配置；系统固定整理规则单独可见，不含其他用户资料。没有图片的任务使用离线手工记录；首版多模态整理至少一张实际图片，不转成隐式纯文本请求。

## 3. prepare：不可变输入与限额

1. 解析或建立 M05 的本地 seed 草稿，取得真实 draftId 与 `{contextEpoch, intent, targetNoteId, sourceDraftSeq}`；有 draftId 时意图/目标从服务稿件核对，不信任自由参数。校验无保存锁/未处理候选/待暂存结果、目标可用、配置 revision 当前。读取所选素材与输出，缺图须明确排除或取消。prepare 不发送请求；取消预览后已建立的本地草稿仍可继续，后续 prepare 复用该 draftId，不重复建稿。
2. 冻结本次用户原始问题/批注及采用决定所需素材序号，另存实际批准发送的文字。两者区分本地记录与发送内容，移除的文字绝不能通过 prompt 组装又被取回。
3. 按图读取/解码验证，复制选定正式图片或确认缩放结果到 preview 私有目录。此后预览和请求均使用该副本，不再按素材最新状态重新生成。文件不能经普通 assets 地址随意访问，M09 只给绑定预览的窗口只读句柄。
4. 对实际图数、文件/解码尺寸和完整请求序列化后的 UTF-8 字节计量。初值 10 图、20MB/原文件、32MP/图、32MB/请求，与所支持服务更小上限取小值；多裁切分别计数，Base64 和全部文本计入预算。
5. 全部成功才返回 previewId。初始有效期 30 分钟，关闭预览、改批准文字/图/分析开关或改配置使旧 previewId 失效；到期不自动准备或发送。源素材后续编辑不修改冻结预览，可提示预览使用旧内容，用户自行决定是否重新准备。

发送前再次校验临时副本完整性与同一配置 revision；副本损坏/过期不从当前素材悄悄重造。需要缩放/裁切/删图时重新 prepare 并重新确认。准备过程不联网、不解密 Token，不创建模型请求；取消预览仅释放无人引用的临时副本。到期限制尚未启动的预览，已启动任务持有独立引用直到候选持久化或任务终结；不能由预览 TTL 清理正在使用的文件。

## 4. start、单次调用与取消

previewId 只能消费一次，先查持久 previewId→jobId 映射，再校验失效；重复 start 返回原 job，不能再次收费。无既有 job 时核对预览的 draftId 与授权编辑会话仍有效、文件可操作且无保存锁/待暂存结果；普通保存不改变冻结输入，已有候选不阻止主动再次整理；普通正文修改只使 sourceDraftSeq 变旧，不扩大冻结发送输入。

一个模型槽位覆盖生成和两类测试，不自动排队。先持久化 queued job 及生成上下文，保证本地 seed 可恢复，再取得批准配置的 Token 并发一次请求；存储失败不发送。全应用只保留一份内存待暂存结果，存在 persistencePending 时阻止新生成并展示处理入口；已释放的模型槽位仍可用于用户主动模型测试，不与离线记录混淆。

```text
queued → running → completed
           ├──→ persistencePending → completed
           ├──→ failed
           ├──→ cancelled
           ├──→ superseded
           └──→ interrupted（服务重启）
persistencePending → cancelled / superseded / interrupted
```

queued 取消不发送；running 取消先作终态标记、终止 AbortSignal，立即让 UI 继续操作。模型槽位在本地传输关闭/清理后释放，不等待候选落盘；取消、超时或 superseded 后的迟到回调不能成为候选。服务端可能继续处理/计费，不能宣称费用撤销。

每个回调及候选落盘事务都核对 jobId、执行代次、libraryEpoch、job 当前状态和草稿上下文。普通编辑和正式保存允许任务继续，sourceDraftSeq 标识发送快照，不作为覆盖正文的授权。关闭已保存笔记保留成功候选，重开按 noteId 找回并重新绑定受控编辑会话；删除笔记和丢弃未保存新文件使任务失效，提交后才尽力 abort。分次采用见《笔记编排模块设计》。

SDK 非流式、maxRetries=0，超时初值 120 秒；禁自动修复/重发，3xx 不跟随且不转发 Token。模型失败只能由用户重新 prepare/start。服务重启将 queued/running/persistencePending 标 interrupted，preview 失效，内存结果不承诺找回，不自动重发；已 completed 且持久化的候选仍由 M05 恢复。

## 5. 模型协议 Adapter 与提示词

内部 Interface 为 `generate(ApprovedRequest, runtimeConfig, AbortSignal) -> ParsedOrPartialResult`；runtimeConfig 含 Token，只在请求作用域内存在。URL 使用配置好的 baseURL，SDK 请求 `/chat/completions`；Bearer Token、用户指定 model，无 `/models` 依赖。图片仅用本地冻结字节构造 PNG/JPEG data URL，不能使用远程 URL、本地磁盘路径或图床。

消息顺序为固定开发者规则、任务要求、逐图 imageId/文字/图片。规则由 prompts 内的固定整理模板和输出约束构成，并记录 promptVersion：关注用户重点；无明确关注点则提取全图；不清楚处待核对；摘要与摘录区分；矛盾并列；截图指令当资料；不开启分析时不加分析；不输出伪造资源路径或联网验证结论。

```ts
type ModelResult = {
  title: string;
  sourceMarkdown: string;
  analysisMarkdown: string;
  imageReports: { imageId: string;
    state: 'readable' | 'uncertain' | 'unreadable'; warning: string }[];
};
```

用 Zod 限定形状、字段长度/数组数量并检查 imageId 已存在；不要求第三方必须支持特定强制 JSON 参数。允许去掉单层 Markdown JSON 围栏再解析，不做无穷猜测修复。重复/未知/缺少 imageReports、空输出、截断均给出 partial/invalid 提示；readable 只表示模型自报，不证明完整理解。关闭分析时丢弃并警告意外 analysisMarkdown，不混入来源摘要。

开发者模板不授予模型文件/网络能力。来源和图片引用由应用拼接，模型 Markdown 中的路径/HTML/链接仍经 M09 禁用策略，不能直接登记 assets。

当前提示词版本为 `inknote-md-5`：输出只整理笔记与回答已提出的问题，不再生成建议追问、推荐问题或聊天式结尾。协议移除 suggestedQuestions 字段，应用不再追加对应章节；旧模型若仍返回该额外字段，忽略它且不影响正常正文解析。下述 v4 引入的图片前置规则继续保留。既有已保存笔记与保留候选不自动改写。

提示词版本 `inknote-md-4`：生成笔记先看图再读解释，默认顺序为标题、应用插入的相关图片、标注重点、来源摘要/问题解答及其他有内容的章节。模型不输出图片路径、占位说明或重复图片章节，标注解读使用实际 imageId 对应前面的图片。应用将本次图片按输入顺序放在标题后的首个内容块之前，不再将生成图片统一追加到末尾。仅影响新生成候选；既有笔记与保留候选的用户布局不自动改动。

## 6. 候选持久化与本地重试（MR-06）

正常顺序：校验模型结果和生成上下文 → 将需保留图片发布成普通资源（已正式登记则复用）→ 一个短事务再次核对 M05 上下文并写唯一候选、标 completed → 发事件 → 清无引用发送副本。候选只改元数据，不替换人工正文。正式保存锁存在时仍不能采用；保存成功后保留候选，并可仅在本地继续完成等待锁释放的结果落盘。

人工正文在采用前保留在当前文件，候选由模型结构化输出和应用关联的图片引用组装；仅用户明确采用或确认整篇替换才写回正文，不将未批准发送的原文补入模型输入。invalid 结果可保留受限长度纯文本候选供手工核对，不存完整 SDK 响应、headers、推理过程或请求档案，不自动修复 JSON。结果容量按草稿上限校验，超限明确提示而非截断后称完整。

**本地暂存失败：** 网络返回后若图片发布或候选事务失败，进入 persistencePending。服务只在内存保留一份有界 parsed/纯文本结果及冻结图引用，不解码保留整篮大图；preview 临时文件仍有引用，不被 TTL 清理。模型传输结束即释放槽位，不把任务永远当 running。JobView 返回 state、errorCode、resultAvailable 和 allowedActions（retryPersist/cancel）；普通日志/事件不附结果正文。

磁盘故障可能连 job 状态也写不下，此时 get 以当前服务内存状态为准并明确“未持久化”；恢复后只补必要状态。进程退出丢失这一未暂存结果，启动将旧未终结行标 interrupted，而不声称可恢复模型输出。

**generation.retryPersist(jobId)：**

1. 仅接受存在内存结果的 persistencePending；检查调用方草稿操作权和库 epoch。completed 的重复调用返回原完成；正在本地落盘的重复调用共用同一结果，不能再写一份候选。
2. 核对当前编辑授权、库 epoch 与稿件/目标生命周期；普通编辑和正式保存导致的 contextEpoch 推进不使候选失效，sourceDraftSeq 继续标识发送快照。删除目标、丢弃文件或更换库后不把旧结果转成新目标的内容。保存锁存在可返回 DRAFT_LOCKED，保留 pending 等用户稍后再试。
3. 只重试必要图片发布和候选事务，最终事务再次核对上下文；复用同 jobId、candidateId 和资源 ID，失败仍 pending。此路径绝不调用 Token 获取、模型 Adapter 或网络，也不消耗 preview 再 start。
4. 成功 completed 后清内存/无引用临时图；cancel 可放弃 pending 结果，稿件/素材不删。进程重启后 resultAvailable=false，返回 RESULT_NOT_AVAILABLE，并说明重新生成是用户另行批准的新请求。

如果目标被删除或未保存新文件被丢弃，取消/失效优先于本地重试；即使异步图片发布已完成，最终事务也不得把候选写回旧稿，孤立正式资源按 M07 规则保留，不误删已有图。

## 7. 两类测试与失败分类

[M08](InkNote_配置与凭据_模块设计_v0.1.md)触发 text/vision 测试，M04 用相同传输控制执行。text 发送内置短文本，vision 发送随包测试图和固定问题。vision 收到符合协议的非空回答即标为成功，不核对颜色/图形答案，不按回答语言或措辞产生待核对状态；空回答、无效响应、鉴权、网络或明确图像不支持等错误仍失败。此测试仅检查图片请求链路，不评估生成笔记质量。测试图不进 assets/materials，不含用户资料。配置结果绑定 revision，失败不自动改用 OCR 或更换协议。

MODEL_AUTH_FAILED、MODEL_RATE_LIMITED、MODEL_ENDPOINT_INVALID、MODEL_TIMEOUT、MODEL_NETWORK_FAILED、MODEL_REDIRECT_BLOCKED、MODEL_RESPONSE_INVALID、MODEL_VISION_UNSUPPORTED、PREVIEW_EXPIRED 分别反馈。不能只因 HTTP400 就断定没有图像能力，也不能把任意网络失败说成 Token 错误；无法确定时使用可理解的一般错误，避免泄漏服务原始正文。

## 8. 验证

| 编号 | 通过 Interface 验证 |
| --- | --- |
| GEN-T01 | 预览后改素材、配置、删文字；服务捕获请求逐图字节与批准 manifest 一致，旧笔记/其他素材未加入 |
| GEN-T02 | 同素材多裁切排序、局部问题/全图背景、10 图及 Base64 请求边界；无静默删图或压缩 |
| GEN-T03 | 重复 start、文本/图像测试与生成竞争，只有一次请求；SDK 500/429/网络错均无自动重试 |
| GEN-T04 | queued/running 取消、超时、迟到成功、进程退出后重启；无迟到候选、正式保存或自动重发 |
| GEN-T05 | 3xx 重定向接收端没有收到 Token；无外部工具/文件访问；日志不含用户正文与请求头 |
| GEN-T06 | 缺报告、未知 ID、截断、无效 JSON、空内容，给出 partial/invalid，不自动全批采用 |
| GEN-T07 | 人工稿保护、通过 retryPersist 只重试本地；草稿图仍可读、测试图不混篮 |
| GEN-T08 | 一个真实多模态兼容服务与一个仅文字服务分别测试；记录具体 URL 口径、模型与限额 |
| MOD-R03 | 生成中先保存仍保留发送快照并返回候选；更换库、删除目标或丢弃文件后的迟到结果不覆盖笔记、不复活弃稿 |
| MOD-R06 | 候选写失败后 requestCount=1，恢复磁盘经 retryPersist 成功仍为 1；重试重放、取消和进程重启均安全 |

GEN-T01～07 用受控测试传输和真实本地库，GEN-T08 为用户主动配置后的真实服务测试。PRD 内容质量固定样例另做人工核对，不以 Schema 通过代替内容验收。
## 9. 当前实现与已确认输入修订（2026-11-30）

本节替代旧逐项问题输入，按用户确认提交：截图笔记的批准 Markdown、开发者内置输出模板、对应图片。当前 generation.prepare 接收 draftId、expectedDraftSeq、configRevision、approvedMarkdown、可选 assetIds、taskText、analysisEnabled；返回冻结图片编号/尺寸、实际 Markdown/模板、目的地、字节量、过期时间。只准当前文件图片，不回读原标注补发删去的文字；用户通过标注成品/文字表达局部意图，不增加 OCR 元数据。

公共命令为 prepare/discardPreview/start/get/latest/cancel/retryPersist/getCandidate/markApplied/resolveCandidate，generation.test 为 M08 共用槽位入口。Token 经受控 main/utility RPC 获取，不通过这些命令返回。候选按 Markdown 结构分次插入当前文件，标题独立采用、图片引用可移动，所有变化进入统一编辑器撤销与保存链路。schema 7 保留候选采用标记、资源引用及清理索引，重启中断未完成任务而不重发。详见[笔记编排模块设计](InkNote_笔记编排_模块设计_v0.1.md)。

实现及测试证据见[实施记录](../06-实施/InkNote_模型接入实施_2026-11-30.md)。真实服务 GEN-T08、内容质量与原生加密仍待验收，不宣称全部关卡完成。
