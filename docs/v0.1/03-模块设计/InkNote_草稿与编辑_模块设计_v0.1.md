# InkNote 草稿与编辑模块设计 v0.1

编号 M05。依据：系统设计第 8.2/8.3、10.1、12 节；PRD NOTE-01～03、AI-05/06、AC-23。参见[公共契约](InkNote_模块总览与公共契约_v0.1.md)和[笔记与提交恢复](InkNote_笔记与提交恢复_模块设计_v0.1.md)。状态：2026-11-29 完成 MR-02/03/04 文档修订，尚未实现或运行验证；保存期间当前编辑区只读仍为建议默认。

## 1. 职责与权威数据

管理当前草稿、三种保存意图、唯一编辑方、可恢复生命周期、序号暂存和至多一个生成候选。CodeMirror 6 负责文本编辑/撤销，React/Zustand 保存未确认的本地缓冲；SQLite drafts 保存可恢复当前稿。正式 Markdown 写入由 M06 承担，不由 EditorView 直接触盘。

草稿包含 id、intent、targetNoteId、title、bodyMarkdown、attachmentAssetIds、selectedAssetIds、inputMaterialSeqs、decisions、editSeq、savedSeq、contextEpoch、activeOperationId、saveResult、lifecycle、updatedAt。contextEpoch 是当前语义代次，不保留历史正文；候选只保留一份，含 candidateId、jobId、sourceDraftSeq 及生成上下文。

| lifecycle | 含义 | 占用目标/恢复入口 |
| --- | --- | --- |
| active | 页面已打开的当前稿，编辑仍须取得 lease | edit/append 占用目标；可读取/编辑 |
| retained | 页面关闭但有未正式保存内容、有效任务/候选或未决保存 | edit/append 继续占用目标；出现在可恢复草稿列表 |
| closed | 页面已关闭且是无候选、无有效任务、无未决操作的干净已保存 edit 稿 | 不占用目标；从正式笔记重新打开，不恢复旧快照 |
| discarded | 用户明确丢弃的无未决保存草稿 | 不占用目标、不展示恢复；任务/候选已失效 |

lease 和页面是否打开不是草稿逻辑占用。重启只回收编辑 lease，不把 active/retained 未完成稿变成 closed；恢复列表同时列出两者。create 的 savedSeq 为空，因此不能仅因没有输入就自动归为干净已保存。

## 2. Interface 与唯一目标

```ts
drafts.open({ intent: Intent; noteId?: string; seedId?: string })
  -> Result<DraftSnapshot>;
drafts.list({ filter: 'resumable'; cursor?; limit? }) -> Result<DraftPage>;
drafts.resume({ draftId }) -> Result<DraftSnapshot>;
drafts.get({ draftId }) -> Result<DraftSnapshot>;
drafts.acquireEditor({ draftId }) -> Result<{ leaseId; draft: DraftSnapshot }>;
drafts.save({ draftId, leaseId, editSeq, content: DraftContent })
  -> Result<{ editSeq; savedSeq; state }>;
drafts.setTarget({ draftId, leaseId, expectedEditSeq, noteId })
  -> Result<DraftSnapshot>;
drafts.changeIntent({ draftId, leaseId, expectedEditSeq,
  intent: 'create' | 'append', noteId? }) -> Result<DraftSnapshot>;
drafts.chooseCandidate({ draftId, leaseId, expectedEditSeq,
  candidateId, action: 'use' | 'discard' }) -> Result<DraftSnapshot>;
drafts.close({ draftId, leaseId, action: 'retain' | 'discard' }) -> Result<void>;
```

seedId 由 M03/M04 冻结本次图片和用户记录后生成。edit 从正式完整正文初始化，append 从本次补充初始化并绑定目标；旧笔记仅用于本地预览，不发送给模型。create 无目标。setTarget 只允许未提交 append；changeIntent 只允许尚未正式保存的 create/append，目标和意图均由该用例校验，不能通过 drafts.save 的自由字段改写。

同一 noteId 在 lifecycle=active 或 retained 的 edit/append 中合计至多一份草稿。open 先查这两类：同意图复用/恢复原稿，不同意图返回 EXISTING_DRAFT，提供继续、先保存或明确丢弃。保存后若要切换到新追加，先干净关闭已保存 edit 页面，释放占用，再 open append；不静默替换当前全文。

list 在工作台提供“继续草稿”入口，返回标题、意图、目标、更新时间、保存/任务状态等摘要，不一次返回全量正文。resume 将可恢复稿置 active，保留原内容/序号/目标；仍须 acquireEditor 才能写。closed 不以旧正文重新激活，discarded 返回 DRAFT_NOT_RESUMABLE；未决保存的稿可恢复只读并进入 M06 恢复操作。

setTarget/changeIntent/chooseCandidate 等带 expectedEditSeq 的变更动作也须先冲刷当前可见缓冲，再用已确认序号调用；服务推进序号后由该响应更新编辑基线，旧缓冲/迟到确认不得覆盖新语义。

编辑 lease 绑定真实窗口，同稿其他窗口只读或跳转已有窗口。打开/恢复请求的响应丢失不再建新稿；create 的 seedId 一次消费并映射到已建 draftId，重试返回同稿。

## 3. 暂存与乱序

create/edit 标题由正文首个一级标题派生，标题输入框通过同一次 CodeMirror 事务修改它；缺少标题时可插入，正式文件名作读取回退。append 标题只代表本次补充，不修改目标标题。暂存核对标题与正文一致，正式标题由完整成品派生。

编辑方从服务最新 editSeq 开始，每份完整 DraftContent 修改递增。防抖初值 500ms，保存、切换和关闭前冲刷；发送整份当前内容而非按键补丁。attachmentAssetIds 是明确保留的额外附件；selectedAssetIds 是正文图片与附件的派生并集，不能作为可独立修改的第三套选择。intent、target、contextEpoch、lifecycle、savedSeq 由服务用例管理，不接受自由暂存覆盖。

| 请求情况 | 处理 |
| --- | --- |
| editSeq 大于当前，lease 有效且无保存锁 | 替换完整当前内容，允许跳过未发送的中间序号 |
| 相同序号、相同内容 | 幂等返回确认 |
| 相同序号、不同内容 | SEQUENCE_CONFLICT |
| 较小序号 | STALE_DRAFT，不覆盖数据库或前端新缓冲 |
| lease 过期/非编辑方 | DRAFT_OWNER_CHANGED，核对当前稿后继续 |
| activeOperationId 存在 | DRAFT_LOCKED，拒绝暂存、丢弃、换目标/意图、候选采用 |

窗口退出/断连后回收 lease，新的编辑方读取最新序号再开始；旧窗口不能靠更大序号夺取编辑权。候选写入只改候选元数据，不抢人工编辑序号，也不改当前正文。

## 4. 正式保存与语义代次

正式“已保存”要求本地无待发缓冲、无 activeOperationId、savedSeq 非空且 editSeq=savedSeq。暂存不推进 savedSeq。点击正式保存，立即将当前编辑区置只读，冲刷缓冲并等该序号确认，再调用 M06 notes.save；其他笔记、截图、素材篮继续可用。

明确未写入失败保留稿件并解锁；若操作 aborted，相同内容再次保存显示原操作及“重试保存”，通过 M06 显式 retry 携带 expectedAttempt，不能靠编辑一个字避开去重。文件状态未确定保持当前稿只读并提供恢复入口。

M06 正式提交在一个事务内调用 finalize：create/append 转完整 edit；edit 保持意图；将正文设为最终成品，含已序列化附件，attachmentAssetIds 清空、selectedAssetIds 从成品派生；推进 editSeq、同步 savedSeq，清除已消费素材决定。保存结果仍按原 submittedSeq 去重。 若稿件在保存期间已 retain 且没有重新打开，成功后转 closed、释放逻辑目标；仍打开的 active 稿保持 active，供继续编辑。未决/失败时 retained 保持可恢复占用。

**任何一次正式成功都推进 contextEpoch**，即使 intent 原本是 edit。target/intent 变更、明确丢弃也在同一业务事务推进；普通正文/附件/决定编辑只推进 editSeq，retain/resume 不改变语义代次。目标/意图修改同时推进 editSeq，防止旧暂存覆盖新语义；推进代次时清除旧候选、将旧上下文有效任务标 superseded（解除结果绑定），提交后才尝试终止传输。M06 最终提交调用此纯事务钩子，M05 不反向调用 M06/M04；M04 通过共享契约及提交后事件执行清理。

保存过程中若模型完成，可仅保存与当前上下文相符的候选元数据；当前稿仍不可采用。若正式成功，finalize 在同一事务使它失效；若明确保存失败且上下文未变，候选仍可供后续采用。

## 5. 候选的上下文校验（MR-03）

job、preview、candidate 均绑定 `{draftId, contextEpoch, intent, targetNoteId, sourceDraftSeq}`。M04 在发起和结果持久化时核对上下文；M05 chooseCandidate 在实际写入的事务内再校验。

| 情况 | 采用规则 |
| --- | --- |
| 上下文相同、当前序号等于 sourceDraftSeq | 用户明确选择 use 后替换当前同意图内容 |
| 上下文相同、仅正文等普通编辑使 editSeq 变化 | 提示基于旧输入；用户确认后带最新 expectedEditSeq 采用，仍不静默覆盖 |
| contextEpoch、intent 或目标不同 | CANDIDATE_CONTEXT_CHANGED，禁止整份采用；清除失效候选，用户可明确重新准备生成 |
| lifecycle=discarded/closed 或 job 已 superseded/cancelled | 不建立可用候选、不恢复稿件，不发可采用通知 |
| 正式保存锁存在 | DRAFT_LOCKED，不能采用候选 |

append 生成中先保存后，当前稿转为完整 edit 且 contextEpoch 变化；原补充候选即使迟到也不能拿来替换整篇笔记。仅有“旧序号警告”不能代替这一语义校验。目标切换先取得新目标占用，再在同一事务释放旧目标并推进代次；失败则两者不变。

AI 和离线草稿都保留冻结的用户问题/批注原文；模型建议另列，默认关闭分析。预览移除的文字不再发送；本地若保留必须在草稿显式展示，正式保存不重新偷偷补入。当前稿与一个候选之外不保留生成历史。已有候选或 persistencePending 结果时先采用/放弃/处理，再为同稿发新任务。

## 6. 图片、关闭与重启（MR-02/04）

图片以正文 AST 引用与 attachmentAssetIds 的并集展示；删除摘要段落不推断图片/素材决定。用户删除某图时移除对应正文引用和/或明确附件选择，不删除文件。单独保留为附件则由 M06 在 stage 前写成普通 Markdown 图片章节，保证脱离应用可读；正式成功后草稿加载该完整成品，不保留暗中的额外附件选择，避免用户再删图又被自动补回。

close(retain) 先冲刷。未成功暂存时保留页面缓冲并报错；成功后回收 lease，有未正式保存修改、有效任务/候选或未决保存则置 retained，否则置 closed。retained 仍保留目标占用，工作台始终可恢复。进程崩溃后的 active 稿同样可恢复；正常重启不保证未暂存的最后输入。

close(discard) 需明确操作。无未决保存时，在事务内推进 contextEpoch、失效任务/候选、置 discarded 并释放目标/lease；提交后尝试取消网络并清理无引用临时结果，不能复活弃稿。activeOperationId 存在时拒绝 discard，先走 M06 恢复，不删除素材或正式笔记。retained 的有效任务允许完成并持久化候选，通过恢复列表提示，不自动打开页面。

## 7. 验证

- DRAFT-T01：暂存乱序、相同序号同/异内容；最新稿不丢，暂存不推进 savedSeq（DR-03）。
- DRAFT-T02：防抖未冲刷时保存、慢磁盘只读与其他功能继续可用（DR-04）。
- DRAFT-T03：跨窗口 lease、崩溃重开与旧 epoch 重放，只有有效编辑方可写。
- DRAFT-T04：普通正文改变可明确采用候选；意图/目标/代次不同不得采用；丢弃后不复活。
- DRAFT-T05：create/append 成功后变完整 edit，图片章节和决定正确，旧任务失效（DR-01、DR-02）。
- DRAFT-T06：关闭暂存失败、retained 占用、干净 closed 释放、明确 discard 后另开，均有清晰入口。
- MOD-R02：create/edit/append 关闭保留并重启，从 list/resume 找回同一 draftId、内容、目标；不能建立竞争目标稿。
- MOD-R03：append 生成中先保存、换目标或丢弃，再模拟迟到候选；旧正文不被替换、弃稿不复活；普通编辑仍可确认采用。

所有规则从相同 Interface 验证；当前均为待执行用例，文件提交与恢复联合 M06 测试。