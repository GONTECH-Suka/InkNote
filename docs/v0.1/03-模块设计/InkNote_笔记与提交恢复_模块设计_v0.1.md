# InkNote 笔记与提交恢复模块设计 v0.1

编号 M06。依据：系统设计第 7、8、10、11、15.4 节；PRD NOTE-01～06、DATA-02/03、AC-03/04/06/16～18/22。参见[公共契约](InkNote_模块总览与公共契约_v0.1.md)。状态：2026-11-29 完成 MR-01/03/04 文档修订，DR-01～07/G3 及 MOD-R01/03/04 均待运行验证。

## 1. 职责与 Interface

封装正式保存、目标串行、文件成品、联合数据库事务、长期去重与短期恢复。复用 write-file-atomic、SQLite 和 Markdown AST；调用方不安排 prepared/applied 写入顺序，也不把文件替换失败变成新模型请求。

```ts
notes.save({ draftId: string; expectedEditSeq: number })
  -> Result<SaveView>;
notes.getOperation({ operationId: string }) -> Result<SaveView>;
notes.recover({ operationId: string; expectedAttempt: number;
  action: 'retry' | 'saveAsNew' | 'defer' | 'abortUnwritten' })
  -> Result<RecoveryView>;
notes.read({ noteId }) -> Result<NoteView>;
notes.search({ query, cursor?, limit?, collectionId?, uncollected?, modifiedFrom?, modifiedBefore? }) -> Result<NotePage>;
```

SaveView 明确区分 `saved / saving / pendingRecovery / aborted`，携带 operationId、attemptNo、可执行操作和必要错误码；saved 才有正式成功的 noteId/savedSeq。RecoveryView 返回 `applied / retryable / unresolved / aborted`、attemptNo、noteId/另存 draftId、allowedActions 及可选 warningCode；期望代次过期时只查询当前视图并附 OPERATION_ATTEMPT_STALE，不执行该动作。Result.ok 仅表示命令得到确定响应，不表示笔记已保存；UI 只在 state=saved/applied 时显示正式成功。

意图、目标、正文、附件和确认项从已暂存草稿取，save 参数不能换目标。M09 附加可信窗口身份，M06 调 M05 验证当前编辑 lease；恢复中的写操作同样校验该稿的编辑所有权。未决稿可通过 M05 resume 以只读内容取得恢复操作权，不能被第二个窗口抢写。

## 2. 三种意图与文件身份

| 意图 | 文件成品 | 提交后草稿 |
| --- | --- | --- |
| create | 新 noteId、新路径、完整草稿与显式附件 | 绑定目标，转完整 edit |
| edit | 同一 noteId 的完整正文与显式附件 | 保持 edit，加载完整成品 |
| append | 保留旧文件原文，末尾加入本次补充与必要附件 | 转完整成品 edit，不再追加同一补充 |

安全标题加短 ID 防重名；改标题不自动迁移已有文件名。标题由 Markdown 一级标题派生，缺少时以文件名回退，数据库标题仅为缓存。append 补充章节可带标题/时间；只拼接一次，旧正文不重写、不自动融合。统一 UTF-8，普通 edit 不重新排版全文。目标不存在/不可读不能当空文件追加，保留草稿供重选/另存。

## 3. 操作身份、尝试序号与锁（MR-01）

`(draftId, submittedSeq)` 仍唯一对应 operationId；优先查询既有操作，再判断旧序号。已 applied 返回既有成功，preparing/prepared 返回当前处理中/待恢复，aborted 返回明确终止原因和 retry 入口。notes.save 自身绝不把 aborted 自动重新激活；普通重复和迟到请求也不会引发第二次写入。

operation 内增加单调 attemptNo，初值 0。它区分用户主动重试的执行代次，不保存正文版本；所有异步完成回调必须匹配 operationId+attemptNo。对同一 operation 的恢复动作携带 expectedAttempt；不匹配时只返回当前状态及 OPERATION_ATTEMPT_STALE，不执行动作。

首个短事务冻结 submittedSeq、intent/target/contextEpoch，记录 preparing、设置 activeOperationId 并取得目标占用。正式目标只能在 prepared 后写入；preparing 失败或重启可确认该次未写入，标 aborted 解锁、保留草稿。锁覆盖异步步骤但不持有长 SQLite 事务，其他笔记可用。

```text
preparing → prepared → applied
    └──→ aborted
prepared → aborted       仅限确认未写入
aborted → preparing      仅限用户显式 retry，attemptNo + 1
```

同一目标至多一个 preparing/prepared 操作。一次 attempt 内的重复恢复共享同一执行结果；内存执行闸门阻止两个恢复动作并行。放弃尚未写入、准备失败与重启终止准备均使用相同 aborted 规则，不要求用户改一个字再保存。

## 4. 提交步骤

1. 冲刷草稿后检查序号、编辑方、目标占用、附件和素材确认项；创建 preparing 并冻结当前内容/上下文。相同提交已存在则只返回 SaveView。
2. 在事务外读取原目标原始字节并记录 baseExists/baseHash；构造 create/edit/append 完整内容。新增图片必须已发布且可读，既有缺失引用可绑定缺图清单和 submittedSeq 明确警告保留。
3. 按第 7 节把显式附件序列化到最终 Markdown，再用 AST 得到最终 note_assets、标题和搜索文本。append 的完整结果包含旧正文/旧图。未知/外部路径保留禁用文本，不登记或访问。
4. 将完整成品写 .staging/save/operationId/attemptNo/，完成 fsync/校验，短事务记录基线、expectedHash、stagePath、pendingEffects 并改 prepared。stage 只存新成品，不备份旧正文。
5. 再核对目标未离开保存基线；未知内容停止，交由外部差异处理。write-file-atomic 写入冻结成品，写后再次校验，保留 stage 到 applied，不先删旧文件。编辑期基线与恢复副本按外部文件同步增补执行；普通文件系统不提供任意外部程序之间的原子比较后交换保证。
6. 一个短事务更新 notes 缓存、完整 note_assets，应用仍有效素材决定，调用 M05 finalize：加载完整成品、清空额外附件和已消费决定、同步 editSeq/savedSeq、推进保存 contextEpoch；保留生成任务/候选，清 activeOperationId 后仅在本地继续等待保存锁的结果落盘，标 applied 并存去重结果。删除目标等失效操作仍在提交后尽力终止网络。
7. 第 6 步提交后才发正式成功，随后清理 stage 和大字段；清理失败不重写文件/决定，不把已保存改为失败。

prepared 前已知未写入可 aborted；prepared 后不确定必须 pendingRecovery。文件已替换而 DB 暂时失败不能返回 saved，也不能回滚 DB 后假定文件未变。回调和文件阶段更新核对当前 attemptNo，旧 attempt 的迟到结果不能提交到新 attempt。

## 5. 恢复判定

读取失败和不存在分开；hash 比较原始字节，不归一化换行。

| 状态 | 行为 |
| --- | --- |
| prepared，目标等于 expectedHash | 只补交数据库，不再拼接追加；stage 丢失也可确认 |
| prepared，目标等于原 baseHash，stage 完整 | 沿原 attempt 重试冻结成品替换，再补交 |
| prepared，create 目标仍不存在，stage 完整 | 继续新建；突然出现未知文件即停止 |
| prepared，旧目标消失或目标与二者均不同 | unresolved，不覆盖未知内容 |
| prepared，目标/目录不可读 | retryable，不把权限错误当删除 |
| prepared，stage 丢失/损坏且目标不是成品 | unresolved，不从新草稿猜造原成品 |
| preparing，启动时无存活执行者 | 按协议确认未写目标，aborted 并解锁保留稿件 |
| aborted | 不自动执行；展示显式 retry 或修改当前稿入口 |
| applied，残留 stage | 仅清理并返回原结果 |

目标已是成品的操作可启动时补交；其他需要继续写文件的情况列出用户重试。所有恢复均不调用模型，补交时再次核对素材序号。恢复扫描完成前不放开未决目标写入。

## 6. 用户恢复动作

**retry：**

- prepared/retryable 沿同一 attempt 检查并继续，不重复构造 append。preparing 已有执行者则返回处理中，不另起执行。
- aborted 仅在用户显式调用且 expectedAttempt 匹配时处理：要求稿件仍为原 submittedSeq、intent/target/contextEpoch 相同、无其他保存锁，且原 attempt 的执行者已结束。此前协议已确认未写入；重新检查目标和素材决定，短事务将 attemptNo+1、phase=preparing、清旧错误/临时引用并重新上锁，再按第 4 节准备。无法确认旧次未写入则不允许 aborted，必须走 prepared 恢复。
- 当前稿已改变则返回 SAVE_RETRY_CONTEXT_CHANGED，保留已终止操作；用户通过当前新序号 notes.save 提交，不从旧快照覆盖新内容。
- 同一次 retry 按 expectedAttempt 去重；若新次再次失败成为 aborted，旧 retry 消息不匹配新 attemptNo，不能再次自动启动。用户须点击新的重试动作。

**saveAsNew：** 说明原位置可能已写入。用冻结完整成品建立独立 create 草稿；成品不可用则用保留稿，明确可能只是补充。清空原操作 adopt/ignore，素材默认 pending，不自动保存、不消费旧决定。记录 recoveryDraftId，重复动作返回同一另存稿；原操作与旧目标仍未决受限。

**defer：** 保留记录/草稿/目标锁，允许其他功能；下次重新检查，不自动请求模型或解除保护。

**abortUnwritten：** 在目标确认仍为基线或新建仍不存在、没有其他执行者时才将当前 attempt 标 aborted、释放锁并保留稿件。目标已等于成品须先补交，不回滚/删除文件。已 aborted 的同一动作返回已有状态。任何有文件状态疑问的情况不能“放弃”成成功或撤销。

## 7. 图片附件成品与读取（MR-04）

使用与 M09 共用的 Markdown AST，识别普通/引用式图片及转义路径。attachmentAssetIds 仅接受已登记资源；selectedAssetIds 从正文和额外附件派生，不能与它们独立分叉。

1. 先形成最终完整正文（append 包含原文），解析所有库内登记图片 ID。
2. 将用户明确保留、尚未出现在完整正文的附件按选择顺序去重；缺失旧资源按警告规则处理，新未落盘资源阻止提交。
3. 若仍有附件，末尾追加一次普通 `## 相关图片` 章节，每图使用 `![可读说明](../assets/<assetId>.<ext>)`；不用 app URL/capability 或只有数据库可识别的标记，不从模型取资源路径。
4. 对包含该章节的最终成品再解析得到 note_assets，并生成 stage。保存成功后 M05 加载这一完整正文、清空 attachmentAssetIds；之后重复保存没有额外附件可重插。append 若旧正文已引用某图，不再次插入相同附件。

用户后续删除已序列化的图片引用，图片从本篇关系中移除但底层文件不删；若再次明确选择“保留为附件”才会重新加入。未知/远程路径保留为禁用文本，不读库外文件。旧缺图引用和关系继续保留，不因重算关联而清理。

notes.read 实际读取 Markdown 并解析本地图/缺失状态，附件已在普通正文中，因此应用与普通 Markdown 阅读器一致。文件不存在/不可读不拿缓存冒充正文。

## 8. 搜索

笔记集、多归属及最后修改日期组合条件以[笔记集与日期筛选模块设计](InkNote_笔记集与日期筛选_模块设计_v0.1.md)为准。日期采用包含起点、不含终点的时间区间，集合匹配不得使列表重复。

notes.search 仅查标题/正文派生缓存，参数绑定并转义 LIKE 的 `%`、`_` 和 escape；中文短词按子串匹配。query 初值上限 200 字，空查询分页列表，默认 50/最大 200，稳定 updatedAt+noteId 游标，不一次返回全库正文。

缓存在正式保存事务以及稳定外部文件快照同步，可按已登记 Markdown 重建；其余业务状态不能从文件全量重建。外部监听、焦点补查、基线保护和差异处理见[外部文件同步增补](InkNote_外部文件同步与冲突处理_设计与实施计划_v0.1.md)。重建低优先级分批，单文件读取失败单独报告，不自动删除素材或图片文件。

## 9. 验证

| 编号 | 场景与要求 |
| --- | --- |
| NOTE-T01 | create/append 后继续 edit，身份不变、旧正文与图片保留（DR-01、DR-02） |
| NOTE-T02 | 重复保存、响应丢失、转换后旧请求重放，返回原结果且不重放决定 |
| NOTE-T03 | preparing/stage/prepared/替换/DB/清理逐点故障重启，按状态恢复 |
| NOTE-T04 | 目标基线/成品/未知/消失/不可读及 stage 完整/丢失组合（DR-06） |
| NOTE-T05 | 所有恢复动作、同动作重复、另存稿去重，未知不覆盖（DR-07） |
| NOTE-T06 | 保存/恢复期间较新素材决定不被覆盖（DR-05） |
| NOTE-T07 | 新图失败阻止提交，旧缺图确认后仅文字可保存 |
| NOTE-T08 | 同名/非法长标题/路径越界安全，正文图和附件均可读 |
| NOTE-T09 | 基准库中文/特殊字符查询准确，搜索 P95 ≤1s，记录设备/文本量 |
| MOD-R01 | 三种 aborted 来源均可不改字主动 retry；同 expectedAttempt 重放不重复执行，旧回调不污染新 attempt |
| MOD-R03 | 生成中先正式保存仍保留候选上下文；模型结果不得自动替换正文，删除目标或丢弃文件后不得复活旧任务 |
| MOD-R04 | 只保留附件也写普通 Markdown 链接；应用/外部阅读器可看，重存不重复、删除后不自动补回 |

使用真实临时 SQLite/文件和故障 Adapter 从业务 Interface 验证；Windows 安装包另测锁文件、只读目录、磁盘满与重启。全部为待执行计划，不承诺磁盘损坏或外部并发编辑的完整恢复。

## 补充：阅读编辑分离与基础删除（2026-11-29）

最新交互为打开笔记直接编辑。M05 的内部编辑记录只服务提交与恢复；手动输入不写文件，Ctrl+S 或自动保存才调本模块。保存成功后继续编辑，不关闭当前文件，也不返回另一个阅读阶段。旧版独立草稿流程已取消。

新增 notes.remove({ noteId, expectedUpdatedAt }) -> Result<{ noteId }>，仅工作台可用，采集窗口无权调用。删除确认说明永久删除笔记及其关联草稿，不删除素材和图片。服务核对单调 updatedAt，拒绝过期确认、其他窗口的编辑 lease 和 preparing/prepared 保存；重复删除已不存在的 ID 返回原目标。

先持久化 note_deletions 意图，再从受控 notes 目录 unlink 正文，最后以同一 SQLite 事务移除笔记、note_assets、目标草稿和相关保存操作。写入删除意图后阻止新编辑/保存；重启扫描补齐未完成清理，不重新创建正文。明确文件未删除且仍可读取时撤销意图、保留笔记和草稿；结果无法核实则返回 NOTE_DELETE_PENDING，不宣称成功。回收站和图片回收仍后置。
