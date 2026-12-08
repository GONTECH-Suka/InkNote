<h1 align="center">InkNote</h1>

<p align="center"><strong>Turn annotated screenshots into local Markdown notes.</strong></p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja-JP.md">日本語</a> ·
  <a href="README.ko-KR.md">한국어</a>
</p>

InkNote is a Windows app for turning the things you see on screen into notes you can use later. Capture a region, mark what matters, and keep the screenshot and your observations in a local Markdown file. Open the same file in your editor, add it to a collection, or send just the relevant excerpts and images to a model you configure.

Use it to document a bug while it is still on screen, work through a lecture slide one question at a time, or turn several annotated captures into one technical note. You can complete the whole capture and editing workflow offline.

## Quick start

1. Download the [Windows installer](https://github.com/GONTECH-Suka/InkNote/releases) and run it.
2. Open InkNote and choose a local folder as your workspace. If you already have a folder of Markdown notes, start with [importing existing notes](#import-notes).
3. Press <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>I</kbd> or click the capture icon in the sidebar. Drag over the region you want.
4. Draw over the capture or add a question, then choose **Write Note** to put it in the editor. Use **Save to Materials** instead if you want to collect more images before writing.
5. Save the note with <kbd>Ctrl</kbd> + <kbd>S</kbd>. You can enable automatic saving under **Settings → General**.

## See InkNote in action

### Capture and annotate in place

While reading about HTTP caching, capture the diagram, circle the cache lookup, and write a question in the annotation panel.

![InkNote’s screenshot overlay with the HTTP cache circled and a question in the annotation panel.](./media/capture-annotation.png)

After saving, split view shows the Markdown on the left and the annotated image and question on the right.

![Saved Markdown source alongside the rendered note with its annotated screenshot and question.](./media/markdown-note.png)

### Ask AI and put the answer where it belongs

Select the question and the annotated image, then review the exact Markdown and image count before sending. The unchecked **Next steps** section stays out of the request.

![The note has a question and annotated image selected on the left, with the outgoing request and Send and Generate button on the right.](./media/ai-selective-request.png)

When the answer comes back, select the **Cache miss** block and preview it just before **Next steps**.

![The selected Cache miss result on the right and its insertion preview above Next steps on the left.](./media/ai-block-insert.png)

### Keep writing with your own tools

Open the same Markdown file in another editor, or start a CLI agent in InkNote's terminal. InkNote picks up saved external changes. If they conflict with edits still open in InkNote, you can review and merge the two versions.

![InkNote keeps local edits on the left and external changes on the right, with two highlighted differences and a Save Merged Note action.](./media/external-change.png)

## Features at a glance

| Area | What you can do |
| --- | --- |
| **Capture** | Select a screen region, annotate it in place, name the capture, and choose whether to save it to a note or keep it for later. |
| **Markdown editor** | Open several notes, switch between edit, preview, and split views, and scroll both panes together in split view. |
| **Notes and collections** | Search titles and text, narrow results by collection and last modified date, and organize or delete notes in batches. |
| **Materials** | Paste clipboard images, rename them, group them into material collections, and reuse them in new or existing notes. |
| **AI assistance** | Analyze screenshots, answer a question, draft text, or polish a selection. Review the request before sending and the response before adopting it. |
| **External editing** | Reveal a note in File Explorer, track changes from other apps, or run a shell or CLI agent in a multi-session terminal. |
| **Migration and backup** | Import a folder of Markdown notes and linked images, move a workspace, or restore a portable `.inknote` backup. |

## Workspace guide

### Write, save, and find notes

The editor supports Markdown syntax highlighting. In split view, editing and preview are side by side and their scroll positions stay in sync. Multiple notes can stay open while you switch between them.

Use **Settings → General** to choose manual or automatic saving. You can still press <kbd>Ctrl</kbd> + <kbd>S</kbd> in either mode. In Search, combine keywords, a note collection, and a last-modified date range. Collections are groups within InkNote, so assigning a note to a collection leaves its file path intact.

<details>
<summary><strong>Organize several notes at once</strong></summary>

Enter batch selection from the note list, select the notes, then assign a collection or delete the selection. A note can belong to several collections. Deleting a collection removes the grouping and keeps its notes.

Right-click a note and choose **Show in File Explorer** when you need the Markdown file itself.

</details>

### Reuse images from Materials

Choose **Paste Image** in Materials to bring in an image from the clipboard. Captures saved for later appear here too. Rename materials, edit their questions or annotations, and filter by material collection or whether a note already uses them.

Open an image to work with it directly, or select several images in batch mode. You can write a new note, add the materials to an existing note, or start AI organization from the selection. Once an image is in the note, you can move it between paragraphs from the editor's image menu.

![Two screenshots selected in Materials, with the Cache miss screenshot and its question open alongside.](./media/materials-batch.png)

<details>
<summary><strong>Free up unused materials</strong></summary>

Use the usage filter to find unused images. A material referenced by a note is protected from deletion. Remove all its note references first if you want to delete it.

</details>

<a name="import-notes"></a>

### Import existing notes and images

**For a few files**, copy the Markdown into the workspace root or `notes/`. Put local images in `assets/` and preserve the relative paths used by your Markdown.

For example, `notes/network-check.md` can reference `assets/trace.png` like this.

```markdown
![Network trace](../assets/trace.png)
```

**For a directory of notes**, choose **Workspace → Import Notes Folder** and select the source folder. Review the preview, choose whether to put the imported notes in a collection, then confirm. InkNote preserves the folder structure of the Markdown files, brings in referenced local PNG or JPEG images, and updates the image links in the imported copies.

![Import preview for Network Lab Notes, showing three Markdown notes, two linked images, and the option to create a collection.](./media/folder-import.png)

### Work alongside another editor

InkNote watches saved Markdown files in the workspace. A saved external edit can update an open note whose local copy is clean. If you have unsaved changes, open the comparison to review your InkNote version on the left and the external version on the right. You can edit and save the merge, adopt the external version, or save your work as a separate note.

Use <kbd>Ctrl</kbd> + <kbd>&#96;</kbd> to show or hide the integrated terminal. You can start multiple sessions. New sessions open in the current saved note's folder when available, or in the workspace folder.

### Back up, restore, or move a workspace

| Goal | How to do it |
| --- | --- |
| Save a backup | Open **Settings → Workspace Data** and choose **Back Up Workspace**. Save open edits or resolve pending conflicts if prompted. |
| Restore on another machine or create a separate copy | Choose **Import Workspace**, select the `.inknote` backup, and pick an empty destination folder. |
| Move the same workspace on this machine | Close InkNote, move the complete folder with its `.inknote-workspace.json` file, then open the new folder from the Workspace menu. |

Backups carry the notes, images, collections, and annotations. Configure model credentials separately on the destination machine. Model API tokens are excluded from the backup.

<details>
<summary><strong>Keyboard shortcuts and system tray</strong></summary>

| Shortcut | Action |
| --- | --- |
| <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>I</kbd> | Start a region capture after opening a workspace. |
| <kbd>Esc</kbd> | Cancel the current capture. |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | Save the current note. |
| <kbd>Ctrl</kbd> + <kbd>&#96;</kbd> | Show or hide the integrated terminal. |

When the system tray is available, closing the window hides InkNote there. Click its tray icon to reopen it, or right-click the icon and choose **Quit** to exit.

</details>

## AI assistant

### Connect a model

1. Open **Settings → Models**.
2. Enter the provider's base URL and API token. Use the base address provided for its OpenAI Chat Completions-compatible API, such as `https://provider.example/v1`, with the `/chat/completions` path omitted.
3. Use **Fetch Models** to look up available models, or enter the exact model ID yourself.
4. Save the configuration. **Test Connection** and **Test Images** send built-in samples. Screenshot analysis requires an image-capable model.

### Choose a task and review what you send

| Task | When to use it |
| --- | --- |
| **Screenshot Review** | Interpret a screenshot, the areas you marked, and the questions you attached. Select an image to use this task. |
| **Answer a Question** | Explain a concept or work through a question about your notes. |
| **Write Content** | Draft a section following the instructions you give. |
| **Polish Text** | Improve the structure or wording of selected text while preserving its meaning. |

Start **AI Assistant** from the note. Select the source blocks you want it to consider, choose the images if needed, and enter your request. The request preview shows the selected source before you send it. If you need different source text, return to selection or edit the note and prepare a new preview.

When you choose **Send and Generate**, the selected material and task instructions go to the configured model service. For a long note, select the section that needs work and just enough context to explain it.

### Adopt the result

- **Insert at a chosen spot.** Select one or more response blocks and pick a position between existing paragraphs.
- **Append selected blocks.** Add them to the end of the note in their original order.
- **Replace the whole note.** Use this when the result offers a full replacement. Review it first, then confirm.
- **Adopt a title.** If the result includes a title suggestion, you can use it separately.

Results remain in preview until you decide what to adopt. Once adopted, changes follow the same manual or automatic saving rules as other edits.

## Q&A

<details>
<summary><strong>Do I need an account or a model to take notes?</strong></summary>

You can capture, annotate, edit, preview, and organize notes locally without configuring a model service. AI requests use the credentials you provide for your model.

</details>

<details>
<summary><strong>Where are my files kept?</strong></summary>

InkNote-created notes are ordinary Markdown files in the workspace's `notes/` folder. Images live in `assets/`. Workspace management data lives in the app data directory. Use a backup when you want to copy collections and annotations along with the files.

</details>

<details>
<summary><strong>Can I ask AI a question without attaching a screenshot?</strong></summary>

Yes. Choose the question, writing, or polishing task as appropriate. Those tasks can use text. The screenshot task requires a selected image.

</details>

<details>
<summary><strong>Does the model get my entire note?</strong></summary>

InkNote uses the selection you confirm for the request. Choose the blocks and images you want to share. The model also receives the task instructions. Direct image or text tests in model settings use built-in samples.

</details>

<details>
<summary><strong>Does AI change my Markdown automatically?</strong></summary>

Generation produces a candidate. Your note changes when you adopt a title or content, place a block, or confirm a replacement. The editor's undo controls can revert the adopted edit.

</details>

<details>
<summary><strong>Do collections create folders on disk?</strong></summary>

Collections group notes and materials inside InkNote. Existing Markdown paths and relative image links stay in place when you reorganize them.

</details>

<details>
<summary><strong>Which languages does the desktop app support?</strong></summary>

The app opens in English by default. Change it to Simplified Chinese in **Settings → General**. 

</details>
