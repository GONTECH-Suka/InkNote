# InkNote 模块总览与公共契约 v0.1

依据：[系统设计](../02-系统设计/InkNote_系统设计与技术选型_v0.1.md)第 4～13、15 节及 [PRD](../01-需求/InkNote_PRD_v0.1.md)。状态：已同步 MR-01～06 修订并进入首版实施与验收阶段，最新证据见[实施记录](../06-实施/README.md)；Interface 为设计约束，示例类型不代替实际代码契约。模块索引见 [README](README.md)。

## 1. 拆分与权威数据

| Module | 运行位置与建议目录 | 唯一职责与权威数据 |
| --- | --- | --- |
| M01 桌面与采集 | main；renderer/capture | 系统窗口、捕获会话、剪贴板；内存会话 |
| M02 标注与图片 | renderer/capture；service/images | 标注几何与输出规则、图片文件发布；assets 元数据 |
| M03 素材与素材篮 | service/materials；renderer/basket | materials 当前内容和状态、素材集归属、采集日期查询、篮内兼容顺序 |
| M04 多模态生成 | service/jobs、model；prompts | previews 短期冻结输入、jobs、最近可用候选及最近异常返回（供核对） |
| M05 草稿与编辑 | service/drafts；renderer/composer、notes | drafts 当前内容、意图、编辑所有权和序号 |
| M06 笔记与提交恢复 | service/notes | Markdown 正文、note_assets、save_operations；notes 搜索缓存 |
| M07 本地存储 | service/storage | SQLite 连接、短事务、受控文件原语、库生命周期 |
| M08 配置与凭据 | main；renderer/settings | 应用数据目录中的配置版本、加密凭据和测试结果 |
| M09 通信与资源访问 | main、preload；renderer/notes | 命令授权、进程通道、私有资源授权、预览策略 |

表中的多处路径属于同一 Module 的不同进程实现，不是九个后台进程。保持系统设计中的一个 main、一个 utilityProcess 和必要 renderer。M07 执行数据库写入；业务写入只能经所属 Module 的用例，其他 Module 不绕过规则直接改表。

资产文件先发布、再登记素材；笔记文件与数据库通过 M06 的短期提交协议衔接。M03/M05 可在 M06 持有的同一数据库事务内应用决定和草稿转换，不各自另开提交。M07 不决定 adopt/ignore、草稿意图或模型结果质量。

## 2. 依赖与组装

```mermaid
flowchart TD
  UI[React 工作台 / 捕获界面] --> M09[M09 通信与资源访问]
  M09 --> M01[M01 桌面与采集]
  M09 --> M02[M02 标注与图片]
  M09 --> M03[M03 素材与素材篮]
  M09 --> M04[M04 多模态生成]
  M09 --> M05[M05 草稿与编辑]
  M09 --> M06[M06 笔记与提交恢复]
  M09 --> M08[M08 配置与凭据]
  M01 --> M02
  M02 --> M07[M07 本地存储]
  M03 --> M07
  M04 --> M02
  M04 --> M03
  M04 --> M05
  M04 --> M08
  M04 --> M07
  M05 --> M07
  M06 --> M02
  M06 --> M03
  M06 --> M05
  M06 --> M07
```

省略只读数据查询线。M02 输出任务由 main 调度 renderer 执行纯画布绘制，再回传给服务校验；这是输出 Adapter 的内部往返，不是让服务任意调用 UI 业务。M05 的编辑界面调用 M06 保存命令，M05 服务实现不反向依赖 M06，避免服务之间循环调用。

只在真正变化的位置留 Seam：系统捕获、文件故障、模型传输、时钟/ID、图片输出。生产 Adapter 和故障测试 Adapter 共用 Interface；SQLite 集成测试使用真实临时库，不用通用内存 Repository 假装验证事务。macOS 未来替换系统 Adapter、构建和权限交互，业务文档无双份实现。

## 3. 公共类型与命名

持久字段用 snake_case；进程消息与 TypeScript 用 camelCase。ID 为应用分配的稳定随机 ID，不能是路径或模型生成的字符串。类型别名在实现中应防止混用 noteId/materialId/assetId。

```ts
type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; messageKey: string;
      actions: string[]; operationId?: string } };
type Intent = 'create' | 'edit' | 'append';
type DraftLifecycle = 'active' | 'retained' | 'closed' | 'discarded';
type GenerationContext = { draftId: string; contextEpoch: number;
  intent: Intent; targetNoteId: string | null; sourceDraftSeq: number };
type Decision = 'adopt' | 'ignore' | 'pending';
type MaterialStatus = 'pending' | 'adopted' | 'ignored';
type MaterialStamp = { materialId: string; editSeq: number; stateSeq: number };
type RectPx = { x: number; y: number; width: number; height: number };
type AssetView = { assetId: string; width: number; height: number;
  kind: 'original' | 'rendered' | 'crop'; availability: 'ready' | 'missing' | 'unreadable';
  originalAssetId?: string };
```

序号为非负安全整数；时间戳只用于显示/诊断，不承担排序锁或幂等。editSeq 是内容变化，stateSeq 是用户状态决定，savedSeq 是正式提交进度；不是版本历史。contextEpoch 区分草稿当前保存语义，正式保存、换目标/意图、丢弃时推进；attemptNo 区分同保存操作的显式重试，两者不保存旧正文。processing 只由有效 queued/running job 推导，superseded、persistencePending 等不继续显示模型处理中，不写入 materials.status。

所有变更 Interface 明确期望序号和所有权；所有持久成功响应在本地提交后返回。注释中的接口省略公共 requestId、libraryEpoch 等消息封套，不省略业务校验。列表默认分页 50、最大 200；更改参数不改变全库权威状态。

## 4. 命令、事件与重连

命令封套包含 requestId、libraryEpoch、明确的 command 与 payload；main 附加可信 sender 身份，不能相信 renderer 自报权限。requestId 用于匹配响应，不能替代保存操作的长期幂等键。库重新打开或服务重启生成新 epoch，旧响应与旧写请求拒绝/忽略。

事件包括 material.changed、basket.changed、draft.changed、job.changed、note.saved、save.recoveryRequired、config.changed、runtime.unavailable。事件只传 ID、序号和状态，不广播正文、Token 或大图。持久变更提交后才发事件；persistencePending 如因磁盘故障仅在内存存在，单独标明 durability=memory，不能冒充已暂存。事件丢失时按对象重新读取，不把事件当事务日志。每次订阅返回 unsubscribe，窗口关闭时释放。

进程重启后 renderer 重新取列表、草稿和任务状态；未决保存由 M06 恢复，queued/running/persistencePending 变 interrupted，preview 失效；active/retained 草稿保留目标占用，可经 drafts.list/resume 继续。非幂等命令不因通道超时自动重放；notes.save 查询既有操作后才能返回结果。业务正常失败用 Result，意外崩溃由 M09 显示服务不可用，不冒充空列表或保存成功。

## 5. 跨模块调用顺序

1. **采集：** M01 捕获 → M02 校验并发布原图 → M03 同事务建立素材/篮内记录；失败保留当前会话，稳定 materialId 防止重复确认。
2. **标注：** M02 编辑几何 → M03 以 expectedEditSeq 暂存当前内容 → 必要时 M02 生成与该内容序号绑定的展示/裁切图。
3. **离线保存：** M03/M02 冻结所选本地内容 → M05 创建草稿 → 用户编辑、确认图片和素材决定 → M06 正式提交；不经过模型或凭据。
4. **AI：** M04 prepare 解析/建立 M05 seed 草稿并冻结图片、文字与 GenerationContext → 用户确认 start → 单次请求 → 候选/必要图片本地持久化 → 释放临时输入。落盘失败为 persistencePending，只能 retryPersist/cancel；不是再发模型请求。
5. **正式保存：** 当前界面只读并冲刷 → M06 按序号登记 preparing/attemptNo 并锁定 → 附件序列化成品与 prepared → 替换文件 → 联合事务应用决定、转换稿件、推进保存 contextEpoch 并保留生成任务/候选 → 正式成功。aborted 只由用户显式 recover(retry, expectedAttempt) 重新准备，notes.save 重放只查询。

不得让 UI 排列文件与数据库写入；不得以重发模型请求修复保存失败。所有耗时 I/O/模型等待在数据库事务之外；事务内只处理内存校验及短 SQL。任务串行约束只限制外部模型，不能把截图和自动暂存排在 120 秒请求后面。

## 6. 本轮细化的默认值与需实测事项

| 事项 | 模块设计口径 | 验证/决策状态 |
| --- | --- | --- |
| 正式保存交互 | 当前草稿短暂只读，其他界面可用 | 沿用系统设计建议，用户偏好仍可调整 |
| 自动暂存 | 编辑停止 500ms 后提交；切换/保存/退出主动冲刷 | 工程初值，失败保留缓冲，不保证未确认的最后输入 |
| 草稿所有权 | 单编辑 lease；active/retained 共同占用目标，关闭/重启可 list/resume | 页面关闭不释放未完成稿目标；干净 closed/明确 discarded 才释放 |
| 任务并发 | 一个模型槽位；全应用至多一个内存待暂存结果 | 传输结束释放槽位，pending 阻止新生成但允许主动测试/离线记录 |
| 图片限额 | 10 实际发送图、20MB/原文件、32MP/图、32MB 序列化请求 | 沿用待验证初值，与服务更小限制取小值 |
| 库切换 | 顶部更换工作区入口；先保存修改，新库可用后切换；不迁移数据 | 取消/失败保留原库，截图期间禁止切换，不静默新建替代空库 |
| 原生与安全行为 | G0～G3、DR-01～08、生产安装包验证 | 均未执行；不靠文档宣称通过 |

没有新增需要用户掌握技术栈才能选择的产品分歧。具体兼容服务、支持显示组合、性能和正式限额仍按系统设计的原型关卡确定。

## 7. 验收与实施追踪

| PRD 验收 | 主责 Module | 需要联合验证 |
| --- | --- | --- |
| AC-01 单图闭环 | M01/M02/M05/M06 | M03/M04/M07/M09 |
| AC-02 选择排序 | M03/M04 | M02 |
| AC-03 最终素材状态 | M03/M06 | M05 |
| AC-04 失败不完成 | M04/M06 | M03/M05/M07 |
| AC-05 离线 | M01/M05/M06 | M02/M03/M07/M09 |
| AC-06 追加幂等 | M06 | M05/M07 |
| AC-07 原图与裁切 | M02 | M03/M07 |
| AC-08 发送对应 | M02/M04 | M03 |
| AC-09 内容质量 | M04 | M05；人工质量核对 |
| AC-10 取消与失败 | M04 | M08/M09 |
| AC-11 部分结果 | M04/M03 | M05/M06 |
| AC-12 发送控制 | M04 | M02/M08/M09 |
| AC-13 地址鉴权 | M08/M04 | M09 |
| AC-14 图像测试 | M08/M04 | 本地内置测试图 |
| AC-15 无 OCR | M04/M07 | 全部持久结构检查 |
| AC-16 保存恢复 | M06/M07 | M03/M05/M09 |
| AC-17 新图失败 | M02/M07 | M01/M06 |
| AC-18 既有缺图 | M02/M06 | M09 |
| AC-19 库内副本与缺图发送 | M01/M02/M04 | M07 |
| AC-20 禁用资源 | M09 | M02/M06 |
| AC-21 凭据与资料指令 | M08/M09/M04 | M07 日志检查 |
| AC-22 焦点、DPI、搜索 | M01/M02/M06 | M05 |
| AC-23 草稿保护与切换 | M05/M04/M03 | M07 |

实施顺序：先 G0/G1 和 M07/M09 最小骨架，再完成 M01～M03、M05/M06 的离线闭环；接入 M08/M04 并执行 G2；最后 G3、DR-01～08 和所有 P0 验收。此表是验证责任分配，不表示所有组合已测。

## 8. 设计细化与核对记录

本轮补齐了系统设计中的实现接缝：输出 ticket 明确在 renderer 绘制、service 校验发布；区域问题按用户标注绑定到每张实际发送图；离线 seed 与 AI 输入分开；编辑 lease 阻止多窗口序号竞争；preparing 覆盖建立保存锁到 prepared 前的崩溃；资源 capability 在同源图片地址中提供可撤销授权。这些均用于落实既有 P0，不新增产品能力或后台进程。

文档已对照系统设计的 R1～R4 修订及 23 项 P0 验收逐项建立责任映射，并检查本地引用、章节结构与状态命名。设计的首轮静态评审见[模块设计评审](../04-评审/InkNote_模块设计评审_v0.1.md)，MR-01～06 已在文档层面修订并完成交叉核对，MOD-R01～06 仍待运行验证；没有安装依赖、运行测试、验证画布输出、调用模型账户或生成安装包。真实兼容性、性能与故障恢复结果仍以 G0～G3、DR-01～08 和各模块验证用例为准。

## 9. MR-01～06 的统一契约

| 评审项 | 最终规则 | 主责与验证 |
| --- | --- | --- |
| MR-01 | operationId 按稿/提交序号唯一；aborted 显式 retry 核对 expectedAttempt 后 attemptNo+1；旧请求不自动重试 | M06/M07；MOD-R01 |
| MR-02 | active/retained 共用目标唯一约束；list/resume 找回暂存稿，closed 不恢复旧快照 | M05/M07/M09；MOD-R02 |
| MR-03 | preview/job/candidate 保留来源快照；普通保存保留任务/候选，删除目标或丢弃未保存新文件才失效；重开按 noteId 找回并重新授权 | M04/M05/M06；MOD-R03 |
| MR-04 | DraftContent.bodyMarkdown + attachmentAssetIds 为输入；成品写普通图片章节，selectedAssetIds/关联从成品派生，成功清空额外附件 | M05/M06；MOD-R04 |
| MR-05 | main 唯一设置修改队列，configure/测试结果/其他设置/凭据清理都在队列内读最新快照并提交 | M08；MOD-R05 |
| MR-06 | generation.retryPersist(jobId) 只落盘，不取 Token/联网；JobView 给 persistencePending/resultAvailable/allowedActions，进程重启不承诺找回内存返回 | M04/M09；MOD-R06 |

SaveView 分 saved/saving/pendingRecovery/aborted；只有 saved 或恢复 applied 表示正式成功。notes.recover 带 expectedAttempt，状态查询用 notes.getOperation；旧代次返回 OPERATION_ATTEMPT_STALE 而不再触发写入。候选上下文不符返回 CANDIDATE_CONTEXT_CHANGED；旧保存重试上下文变更返回 SAVE_RETRY_CONTEXT_CHANGED；内存结果已丢返回 RESULT_NOT_AVAILABLE；closed/discarded 不可恢复返回 DRAFT_NOT_RESUMABLE。正常错误保留已暂存内容，不把 Result.ok 误认为正式保存成功。

preload 仅暴露这些命名业务动作，不暴露通用重试、网络或数据库写入口。M05 的 finalize/invalidateGenerationContext 是服务内部纯事务钩子，可在 M06 联合事务中更新草稿及 job/candidate 绑定；事务后事件驱动 M04 abort/清理，避免服务依赖环与事务中网络调用。对应六组用例已写入主责模块，运行证据与验收边界见实施记录。

## 选块发送契约（2026-12-02）

M04/M05/M09 按[选块发送模块设计](InkNote_选块发送_模块设计_v0.1.md)使用服务校验的源块 ID，选择默认空、原文只读、不补隐含上下文。发送范围随候选持久化并决定全文/标题能力；来源选择不复用候选引用改写。PRD AC-30/31/32 分别由 M04/M05/M04 主责，M09 校验命令边界。

## 用户错误提示契约（2026-12-02）

服务继续返回稳定的错误码供协议与恢复流程使用，renderer 通过集中反馈模块翻译为用户可理解的原因及下一步操作，不直接展示错误码或底层异常。未知错误、原生异常与连接拒绝均使用中文兜底；应用自行编写的验证说明使用受控的 UserFacingError 传递，不能将服务任意文本标记为可信用户文案。

空剪贴板等正常前置条件未满足时使用可关闭的普通提示；真正失败在操作附近持续显示，直到用户关闭或问题解决。模型任务的错误与系统警告同样遵循该规则，笔记正文与模型的具体自然语言图片说明不被此层改写。见[统一实现与回归记录](../06-实施/InkNote_用户提示统一_2026-12-02.md)。


素材集新增契约见[素材集与筛选](InkNote_素材集与筛选_模块设计_v0.1.md)：M03 管理独立集合、多归属和组合查询，M01 仅传递本次采集归属快照，M07 提供 schema 10，M09 严格校验素材查询与集合命令。
