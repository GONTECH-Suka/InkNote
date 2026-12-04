# InkNote 本地存储模块设计 v0.1

2026-12-04 增补：本 Module 的外部编辑、发送预览、编辑基线、存储迁移和通知规则按[外部文件同步与冲突处理](InkNote_外部文件同步与冲突处理_设计与实施计划_v0.1.md)及对应实施记录执行，覆盖旧稿的外部编辑后置限制。

2026-12-03 修订：物理目录、集中数据库及连接生命周期以[安装与集中存储模块设计](InkNote_安装与集中存储_模块设计_v0.1.md)为准。下文早期库内 SQLite 布局保留为旧格式迁移依据，不再用于生产创建新工作区；业务表约束和文件安全原语继续有效。

编号 M07。依据：系统设计第 4、5、7、8、14 节；PRD DATA-01/02、NOTE-06。公共契约见[模块总览](InkNote_模块总览与公共契约_v0.1.md)。状态：2026-11-29 完成 MR-01/02/03/04/06 存储契约修订；具体 SQL/依赖版本及 G0/G3 仍待实现验证。

## 1. 职责与复用

提供库生命周期、单 SQLite 连接/写入者、短事务、受控文件路径与持久化原语。复用 better-sqlite3、SQLite、write-file-atomic 和 Node 文件操作，不引入独立数据库进程、HTTP 服务或通用 Repository 平台。

所有业务数据库操作在唯一 utilityProcess 中执行。M03/M05/M06 等提供业务规则，M07 提供按业务用途命名的 queries/commands 与事务上下文；renderer 不接触 SQL，其他进程不开第二个写连接。不要把“集中访问数据库”实现成可以执行任意 SQL 的 IPC。

## 2. 库布局与初始化

```text
InkNoteLibrary/
  library.sqlite            业务状态与派生缓存
  notes/                    可读标题--短ID.md
  assets/                   随机资源ID.png/.jpg
  cache/                    可重建缩略图
  .staging/
    imports/                尚未发布图片
    outputs/                受控标注输出
    previews/               当次发送冻结副本
    save/                   未完成正式提交成品
```

应用设置与加密 Token 位于系统应用数据目录，由 M08 管理，不放进用户笔记库。库位于用户选择的本地可写目录；初始化只在用户明确选择新库时创建。记录路径不可用时显示错误/重试，不悄悄新建空库并造成数据丢失错觉。P0 不做运行中热切换、全库迁移、备份恢复向导或卸载数据清理。

初始化顺序：验证目录和路径 → 受控探测写入 → 创建必要子目录 → 打开数据库 → 校验 schema → migration → 恢复扫描 → 返回 ready 和 libraryEpoch。路径已含非 InkNote 同名数据库/不兼容结构时拒绝覆盖。已有库不可读保持 unavailable，不返回 ready 空列表。

## 3. 逻辑结构与约束

在系统设计的逻辑表上只补充实现所需字段，不增加 OCR 或逐段来源实体。

| 表/记录 | 必要约束与补充 |
| --- | --- |
| materials | PK id；name 显示名称；original_asset_id；JSON Schema 校验 source/annotations；status 枚举；edit_seq/state_seq 非负；篮内顺序索引 |
| assets | PK id；relative_path 唯一；kind、尺寸、mime；可空 material_id 供先发布后登记；派生图的生成序号/output_spec 只用于复用 |
| drafts | PK id；intent/lifecycle；target_note_id；完整正文/attachment_asset_ids/派生 selected_asset_ids/决定；edit_seq、可空 saved_seq、context_epoch；active_operation_id/save_result；一个含上下文的 candidate_json/资源清单 |
| jobs | PK id；purpose 区分 generation/textTest/visionTest；生成关联 draft_id、唯一 preview_id、context_epoch/intent/target/source_draft_seq，测试 draft_id 为空；state 含 persistence_pending/superseded，config_revision、prompt_version、素材序号、error_code；不存请求头/完整 SDK 响应 |
| notes | PK id；relative_path 唯一；title_cache/body_search_cache、updated_at；缓存由最终 Markdown 派生 |
| note_assets | 联合 PK note_id+asset_id；笔记级关系，不能扩展段落/坐标 |
| save_operations | PK operation_id；UNIQUE draft_id+submitted_seq；attempt_no；冻结 intent/target/context_epoch；preparing/prepared/applied/aborted；目标基线/成品校验；当前 attempt 的 pending_effects/stage；recovery_draft_id |
| library_meta | schema_version、basket_revision 等必要业务元数据；不存凭据 |

edit/append 的 target_note_id 建唯一约束，部分索引条件为 lifecycle IN (active, retained)；只要可恢复未完成就占用目标。closed/discarded 不占用，create 目标为空。lifecycle 仅允许 active/retained/closed/discarded，页面关闭不等于释放逻辑占用。保存操作对同一 note_id 的 preparing/prepared 同时至多一个，靠持久约束与 M06 排他共同保证。assets.material_id 与 materials.original_asset_id 的先后登记需在同一事务补齐，避免循环外键要求先插不存在记录；不得关闭全部外键绕过。

库内已登记图片即使文件丢失，assets 行也保留，note_assets 继续引用它。实体关系用外键约束、默认不级联删除素材/图片。saved_seq 为空表示从未正式保存，不能用新建草稿 seq=0 推出已保存。候选仅一份，采用/丢弃后清理，不扩展版本表。

阶段数据只保留必要冻结字段。applied 操作清除 staging 路径及大正文效果，保留 operationId、draftId、submittedSeq、结果、目标与必要警告供幂等；不把成品长期存成另一份笔记正文。aborted 保留 submittedSeq、冻结目标/意图/contextEpoch、attemptNo、未写入判定及错误，供显式 retry；重试在同一操作将 attemptNo+1，不改变唯一键，也不保留正文历史。旧 attempt 的异步回调拒绝；未解决 prepared 不按时间清理。

## 4. 内部 Interface 与事务

```ts
library.open({ selectedRoot }) -> Result<{ libraryEpoch; schemaVersion }>;
storage.transaction<T>((tx: Tx) => T): T;
files.readNote({ noteId }): Promise<Uint8Array>;
files.writeStage({ operationId, bytes }): Promise<{ stageRef; hash }>;
files.replaceNote({ targetRef, stageRef }): Promise<void>;
files.publishAsset({ importRef, assetId, expectedDimensions }): Promise<AssetRecord>;
files.inspectAsset({ assetId }): Promise<AssetAvailability>;
```

以上是受信任服务内部 Interface，不经 preload 直接公开。targetRef/stageRef 是 M07 构造的受控引用，不接受 UI/模型字符串当路径。transaction 回调不允许 Promise/await、模型调用、图片解码或文件 I/O；短 SQL 失败整体回滚。M06 将 M03/M05 的事务内变化合并到同一个 tx，不能嵌套独立提交。

启动设置 foreign_keys=ON；以 WAL、synchronous=FULL 为候选可靠性起点，实际性能和 Windows 文件语义由 G0/G3 验证。单写入者串行执行 SQL，模型 fetch 和 Sharp 等等待期间事件循环继续处理其他命令；大的索引重建分批，不用大同步查询卡住取消操作。

## 5. 文件发布与路径

资源 ID、文件扩展名和文件名由应用生成；标题先去非法字符/保留名、截短并留 ID 后缀预算。canonical root 来自用户选择，所有访问都校验归一化路径、真实父目录及允许用途；读取现有文件再校验 realpath，拒绝软链接/重解析跳转到库外。未知资源 ID 不退化成磁盘路径。

图片发布：写私有临时文件 → 完整写入/fsync/关闭 → 解码/尺寸校验 → 在同磁盘发布到 assets 下唯一目标 → 在短事务登记 ready 资产和必要素材。不能为了保存方便先改正式原图。发布成功但 DB 登记失败只留下未关联文件；重试以同一个 assetId 核验复用，不能先返回素材成功。孤立正式文件 P0 不自动清理，避免误删；只有明确无引用临时文件可清理。

笔记替换由 M06 控制顺序，M07 的 replaceNote 只实现使用冻结 stage 原子替换的文件原语。hash 校验采用内容摘要，仅服务于本地提交识别，不是去重用户素材。读取错误区分 ENOENT、权限/锁定、解码和其他 I/O，不全部归类为 missing。

库内图片不通过 file:// 给 renderer 访问，M09 只从 assetId 获取受控只读内容。预览临时副本还需 preview 所有权；不能允许通过通用资源路由枚举 staging。日志不输出正文、图片、Token、完整本地路径或模型返回。

## 6. 启动恢复、迁移与退出

1. 校验数据库可读与 schema 兼容，迁移前关闭业务入口。首版 schema 从 1 开始，以后增加有序迁移，不改变用户正文。
2. 在事务中执行可回滚的 SQL 迁移，设置新 schema 版本；失败回滚并拒绝业务写入。文件格式迁移必须另立协议，不能假装与 SQL 原子完成。遇更高版本拒绝降级打开。
3. M06 处理 preparing/prepared/applied 与草稿锁；只在恢复扫描后放开受限目标的新保存。不能无条件清空 active_operation_id。
4. M04 将 queued/running/persistence_pending 标 interrupted，失效 preview；未成功写入的内存结果不承诺恢复，superseded 不复活。M05 回收旧编辑 lease，active/retained 仍可列出并恢复，干净 closed 不恢复旧快照；持久候选核对上下文后继续可用。
5. 只清理不属于活动操作、当前稿或候选的临时输入。正式图、未知文件和未决 stage 不删；cache 可按需重建。
6. 退出先停止接收新写命令，冲刷已提交业务任务，关闭数据库连接。显式退出不会把 running job 自动重放，也不会以删除 WAL 文件“整理数据库”。

库损坏、磁盘损坏、外部并发修改不是本期完整恢复承诺。常规库复制应在应用关闭后进行；运行中只拷贝 library.sqlite 可能漏 WAL，不提供“已经备份”提示。

## 7. 故障与验证

| 编号 | 检查内容 |
| --- | --- |
| STORE-T01 | 新库、已有库、缺失路径、只读目录、不兼容/更高 schema，绝不静默覆盖或返回空库 |
| STORE-T02 | 外键、唯一目标活动稿、submittedSeq 幂等、保存联合事务中途失败，不能出现部分状态完成 |
| STORE-T03 | 图片写入/fsync/发布/登记、stage 写入、笔记替换/DB 失败逐点注入，并按相同业务请求重试 |
| STORE-T04 | 路径穿越、编码变体、非法标题、软链接/重解析越界、未知 ID 均不能读写库外资源 |
| STORE-T05 | schema 迁移成功/失败/重启，无半迁移可用状态；prepared 和候选不能被清理任务误删 |
| STORE-T06 | 打包 better-sqlite3/Sharp 原生依赖读写，Windows 锁文件/磁盘满与重启；不是只在 Node 环境测 |
| STORE-T07 | 保存成功后正常重启内容仍在；只清理临时数据不删除正式资源；检查无 OCR/重复请求档案 |
| MOD-R01 | aborted 原操作显式 retry 的 attemptNo/唯一键/回调保护及再次失败，均不需改正文 |
| MOD-R02 | active+retained 目标唯一约束、列表/恢复、closed/discarded 释放正确 |
| MOD-R03 | 同一正式提交事务更新稿件上下文、失效旧 job/candidate；失败整体回滚 |
| MOD-R04 | 关联与搜索缓存从含附件的最终成品派生，成功稿清空额外附件选择 |
| MOD-R06 | 候选写失败的持久/内存状态区分，重启 interrupted 不重新发网络 |

所有事务与恢复测试使用真实临时 SQLite 和文件系统，文件 Adapter 只用于准确注入故障；安装包与实际磁盘语义必须单独验证。

## 补充：schema 4 与删除收尾（2026-11-29）

schema 3→4 增加 note_deletions(note_id PK/FK notes, relative_path)，在事务中迁移，不改变既有正文、图片或草稿。该表只记录进行中的删除意图，完成后清除，不提供恢复或版本历史。

删除仅允许受控 notes 范围内的单个正文文件，不递归删除目录，也不清理 assets。先记录意图，再 unlink，最后提交索引和草稿清理；启动恢复扫描幂等收尾。删除失败与结果未知分开反馈，不能在正文文件尚未删除时显示成功。

## 补充：schema 5 与素材清理（2026-11-30）

schema 4→5 事务增加 materials.deleted_at 与 material_cleanup(asset_id PK/FK assets, relative_path)，不改变旧正文、素材与图片。删除素材前检查所有已保存笔记引用，有任何引用则整批禁止。事务先记录素材墓碑及原图/成品清理意图，再进行 assets 范围内的受控 unlink；无递归目录删除。

当前打开文件的内存图片引用、active/retained 编辑记录及已保存笔记均受保护。受保护资源保留并出队，当前不承诺后续自动回收。其他文件清理失败返回待清理数量，记录仍在队列，启动恢复后重试。素材墓碑与资源元数据保留，列表/编辑/输出排除墓碑，旧 importId 不复活删除项。无素材回收站或新版本历史功能。

## 补充：schema 6 与生成状态（2026-11-30）

schema 5→6 事务增加 generation_jobs（previewId 唯一、draft FK ON DELETE CASCADE、上下文、状态、候选引用、测试类型/结果）和 generation_preview_files（私有图路径索引）。无 Token、HTTP 响应头、OCR 文本或完整请求档案。候选为有界文件，未落盘只保留一份内存结果。重启清理私有输入副本、标记未终结任务 interrupted，无自动网络重试；已持久候选保持可读。普通保存保留生成任务和候选；关闭已保存笔记保留成功候选，目标删除或未保存新文件丢弃才使旧生成失效，事务提交后才 abort。素材清理同时保护预览和持久候选正在引用的图片。


## 补充：schema 7 与分次编排（2026-11-30）

schema 6→7 在同一事务为 generation_jobs 增加 applied_ids、asset_ids、candidate_quality，并建立 generation_result_cleanup 清理索引。成功替换、放弃和目标删除时登记旧候选文件清理；删除失败下次启动重试。旧候选资源引用在恢复时从已有 Markdown 补全，title 缺失时从已有 H1 兼容读取。保存后的 noteId 是候选重开关联，重新取得当前编辑授权后才绑定新 draftId。最近异常返回可与最近可用结果并存供核对，异常返回不替换可用候选；新的可用结果替换两者。


## 补充：schema 9 与素材命名（2026-12-03）

schema 8→9 在事务中为 materials 增加 name 显示名称，并为已有素材写入默认名称。新素材在原图登记事务中保存默认名称，名称不依赖之后的筛选、入篮或排序。重命名仅更新该字段，以 expectedName 核对并发修改；不改动图片、路径、标注版本、笔记正文或引用。高版本仍拒绝降级打开。


## 补充：schema 10 与素材集（2026-12-03）

schema 9→10 事务创建 material_collections(id PK,name UNIQUE)、material_collection_memberships(material_id FK,collection_id FK,联合主键)，两个外键配置 ON DELETE CASCADE；增加素材集成员索引和 materials(created_at DESC,id DESC) 索引。旧素材默认没有归属，名称、标注、图片与保存引用原样保留。素材软删除事务显式清除它的归属；集合删除仅清归属，不触发图片清理。详见[素材集与筛选](InkNote_素材集与筛选_模块设计_v0.1.md)。
