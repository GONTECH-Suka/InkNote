<h1 align="center">InkNote</h1>

<p align="center"><strong>Take a screenshot, mark it up, and keep it in Markdown</strong></p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja-JP.md">日本語</a> ·
  <a href="README.ko-KR.md">한국어</a>
</p>

Found a diagram worth keeping or an error you want to look into later? Capture it with InkNote, circle the important part, and save the screenshot and your question in the same Markdown note. If you're taking several screenshots in a row, keep them in Materials and sort them out later.

InkNote runs on Windows, and capturing and writing notes work offline. If you want AI to explain a screenshot, select just that image and the question that goes with it. If you use Claude Code or another CLI agent, you can open a terminal right below your note.

## Quick start

1. Download and run the [Windows installer](https://github.com/GONTECH-Suka/InkNote/releases), then open InkNote
2. Choose a local folder for your workspace. Already have Markdown files? You can [bring your notes in](#import-notes)
3. Press <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>I</kbd> or click the capture icon in the sidebar, then drag over the area you want
4. Draw on the screenshot or add a question, then click **Write Note**. Use **Save to Materials** if you want to come back to it later
5. Press <kbd>Ctrl</kbd> + <kbd>S</kbd> to save, or turn on autosave under **Settings → General**

## See InkNote in action

### Take a screenshot and jot down a question

Say you're reading an HTTP caching diagram and aren't sure how the browser looks up a cached response. Circle that step and jot down your question next to the screenshot.

![An HTTP cache lookup circled in the screenshot, with a question beside it](./media/capture-annotation.png)

Save it as a note, then open split view to see how the image and your annotations look while you edit the Markdown.

![Markdown source on the left and the note with its screenshot and question on the right](./media/markdown-note.png)

### Ask AI about one part and put the answer back in the note

In the same note, select the question and the screenshot that goes with it. Check the Markdown and image count before sending. Leave **Next steps** unchecked and it stays out of the request.

![The selected question and screenshot on the left, with the outgoing request preview on the right](./media/ai-selective-request.png)

When the answer comes back, pick the **Cache miss** section and preview it above **Next steps**. If it fits there, insert it.

![Preview of the selected Cache miss answer just above Next steps](./media/ai-block-insert.png)

### Run a CLI agent beside your note

Press <kbd>Ctrl</kbd> + <kbd>&#96;</kbd> to open the terminal below the note and start Claude Code from the note's folder. The command in the screenshot asks it to read the cache note and suggest a few test cases.

![Two terminal tabs below a Markdown note, one with a Claude Code command ready to run](./media/agent-terminal.png)

### Review changes made outside InkNote

You can keep writing in InkNote while an agent works on the file. If it saves the same note while you have unsaved edits, compare both versions side by side and decide what to merge.

![InkNote edits on the left and changes saved to the file on the right](./media/external-change.png)

## Features at a glance

| Feature | What you can do |
| --- | --- |
| **Capture and annotate** | Pick a region, draw on it, add a question, and name the screenshot before saving it to a note |
| **Markdown editor** | Keep several notes open and switch between editing, preview, and split view |
| **Note organization** | Search titles and text, filter by collection and last modified date, and group or delete notes in batches |
| **Materials** | Collect, group, and filter images, then add them to a new or existing note |
| **AI Assistant** | Get help with a screenshot, ask a question, draft a section, or polish a passage and keep the parts you want |
| **Terminal and external editing** | Open several terminal tabs, find a note in File Explorer, or compare changes saved by another app |
| **Import and backup** | Bring in Markdown folders with their linked images or back up a workspace as an `.inknote` file |

## Workspace guide

### Write, save, and find notes

The editor highlights Markdown syntax, and in split view the editor and preview can scroll together. If you need to read across several notes, keep them open and switch tabs as you go.

<kbd>Ctrl</kbd> + <kbd>S</kbd> works with either manual or automatic saving. To find something you wrote, combine a keyword, a collection, and a last-modified date range. For instance, search for cache notes you edited last week.

<details>
<summary><strong>Organize several notes at once</strong></summary>

Turn on batch selection in the note list, then select the notes you want to group or delete. A note can belong to several collections, and deleting a collection leaves its note files in place.

To find the Markdown file, right-click the note and choose **Show in File Explorer**.

</details>

### Add images from Materials to a note

If you're still deciding where a screenshot belongs, keep it in Materials. Paste an image from the clipboard or select **Import Image** to add a local PNG, JPEG, or static SVG. You can rename and annotate images or find them by collection and whether they're already used in a note.

Open one image or select a batch, then write a new note, add the images to an existing note, or send the selection to the AI Assistant. If an image ends up in the wrong spot, move it between paragraphs from the editor's image menu.

![Two selected screenshots in Materials, with one image and its question open on the right](./media/materials-batch.png)

<details>
<summary><strong>Clear out unused images</strong></summary>

Filter for unused images to delete them directly. To delete an image that's in use, first remove its references from the notes that include it.

</details>

<a name="import-notes"></a>

### Import existing notes and images

**For a few Markdown files**, copy them into the workspace root or `notes/` and put the images in `assets/`. Start image links with `assets/` for a note in the workspace root, or `../assets/` for a note directly inside `notes/`.

**For a whole folder**, choose **Workspace → Import Notes Folder** from the top bar. Review what will come in and decide whether to create a collection for the notes. InkNote keeps the folder structure, copies the local PNG, JPEG, or static SVG files referenced by the notes, and updates image links in the imported copies.

![Folder import preview with three notes, two images, and a checkbox to create a collection](./media/folder-import.png)

### Use another editor alongside InkNote

When another editor or agent saves a Markdown file, the open note updates as long as you have no unsaved changes in InkNote. If both versions changed, the comparison shows your edits on the left and the saved file on the right. Merge individual changes, use the external version, or save your edits as a separate note.

You can keep several terminal tabs open. A new terminal starts in the saved note's folder when that folder is available, or in the workspace otherwise.

### Back up, restore, or move a workspace

| What you want to do | Where to start |
| --- | --- |
| **Back up this workspace** | Save your edits and resolve any conflicts, then choose **Back Up Workspace** under **Settings → Workspace Data** |
| **Move to another PC or make a separate copy** | Choose **Import Workspace**, then select the `.inknote` backup and an empty folder |
| **Move the workspace on this PC** | Quit InkNote, move the whole workspace including `.inknote-workspace.json`, then open the new location from the **Workspace** menu |

Backups include notes, images, collections, and annotations. The model API token stays on your PC, so enter it again after moving to another one.

<details>
<summary><strong>Keyboard shortcuts and system tray</strong></summary>

| Shortcut | Action |
| --- | --- |
| <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>I</kbd> | Start a screenshot with a workspace open |
| <kbd>Esc</kbd> | Cancel the screenshot |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | Save the note |
| <kbd>Ctrl</kbd> + <kbd>&#96;</kbd> | Open or hide the terminal |

When the system tray is available, closing the window sends InkNote to the tray. Click the tray icon to reopen the window, or right-click it and choose **Quit**.

</details>

## AI Assistant

### Connect your model

1. Open **Settings → Models**
2. Enter the base URL and API token for an OpenAI Chat Completions-compatible service. Use a URL like `https://provider.example/v1` without `/chat/completions` at the end
3. Click **Fetch Models** to pick from the list, or enter the full model ID yourself
4. Save and try **Test Connection**. For screenshot analysis, pick a model that accepts images and try **Test Images**

### Choose a task and check what you're sending

| Task | When to use it |
| --- | --- |
| **Screenshot analysis** | Select at least one image and ask about a marked area or a question on the screenshot |
| **Answer a question** | Ask about a concept or something in the note that hasn't clicked yet |
| **Draft content** | Add a short section, write an example, or turn a few points into a paragraph |
| **Polish text** | Make a passage easier to read while keeping its meaning |

Open **AI Assistant** in the note, choose a task, select the relevant parts and images, and say what you want it to do. For a long note, a few paragraphs and the context they need are enough.

Check the preview and go back if you selected too much. Clicking **Send and Generate** sends the selection and your instructions to the model service you set up.

### Put the result back in the note

Preview the result, then choose how you want to use it.

- **Insert between paragraphs** — select the blocks you want and pick a spot in the note
- **Append to the end** — add the selected blocks in the order they were generated
- **Replace the whole note** — if the result supports it, review the preview and confirm
- **Use just the title** — if the result suggests a title, you can use it on its own

Once applied, the changes follow your normal manual or automatic save setting.

## Q&A

<details>
<summary><strong>Do I need an account or a model to take notes?</strong></summary>

You can capture images, write notes, and organize materials right away. You only need to connect a model service if you want to use AI.

</details>

<details>
<summary><strong>Where are my notes and pictures saved?</strong></summary>

New Markdown files go in the workspace's `notes/` folder. New screenshots go in `assets/screenshots/`, original SVGs in `assets/svg/`, and other images in `assets/images/`. InkNote keeps workspace management data in the app data folder. Use a workspace backup to take your collections and annotations with you when you switch computers.

</details>

<details>
<summary><strong>Can I use AI without a screenshot?</strong></summary>

Yes. You can ask a question, draft something, or polish text with no images attached. Screenshot analysis requires an image.

</details>

<details>
<summary><strong>Does the model get the whole note?</strong></summary>

Only the paragraphs and images you select and confirm go with your request. The connection and image tests in Settings use built-in samples.

</details>

<details>
<summary><strong>Will AI change my note on its own?</strong></summary>

You see a preview first, and the note changes when you apply the result. You can undo it in the editor if you change your mind.

</details>

<details>
<summary><strong>Do note and material collections create folders?</strong></summary>

Collections are managed inside InkNote. Rearranging them leaves your files and image links where they are.

</details>

<details>
<summary><strong>Which languages does the app support?</strong></summary>

The app opens in English by default. You can switch to Simplified Chinese under **Settings → General**.

</details>
