# Research a topic and build a web page from it

Go beyond a plain text answer: have Tavi read sources, synthesize the findings, and write a self-contained HTML page with a summary table and diagram straight into your working folder — all driven by your local model. About five minutes.

> **Uses:** **Home** · working folders (`fs.write`) · reading pages (`web_fetch`) · approval cards
> **Before you start:** a model connected ([Connect to a local model server on your network](../run-and-maintain/lan-model-server.md) or [Connect your first model](../get-started/first-model.md)) · Tavi running in the background with `tavi serve --fs-root ~/code` ([Attach a folder to a chat](../files-and-code/attach-a-folder.md))

## 1. Attach a working folder and ask for the research page

Start a new chat in the canvas with your project folder attached, and ask Tavi to fetch your source page and build an `index.html` report with key takeaways, a comparison table, and an inline SVG or diagram. Tavi reads the source first before writing anything to disk.

![New chat with a prompt asking Tavi to research a source page and build index.html](../../assets/use-cases/web-and-browser/deep-research-to-website/01-attach-a-working-folder-and-ask-for-the-research-page.webp)

## 2. Approve writing the page

Before creating `index.html`, Tavi pauses with an approval card showing the tool (`fs.write`) and the target path inside your working folder. Because the chat just read a web page, Tavi requires a per-action approval: choose **Allow once** to write the file.

![Approval card for fs.write targeting index.html inside the working folder](../../assets/use-cases/web-and-browser/deep-research-to-website/02-approve-writing-the-page.webp)

## 3. Inspect the generated page and sources

Once Tavi finishes, expand the `fs.write` row or read the summary in the transcript to verify the HTML structure, diagram, and cited facts. Because `web_fetch` ran on the source first, the numbers and claims in `index.html` come from the page rather than from memory.

<!-- cover -->
![Transcript showing the completed web_fetch and fs.write calls and Tavi's summary of index.html](../../assets/use-cases/web-and-browser/deep-research-to-website/03-inspect-the-generated-page-and-sources.webp)

## 4. Ask for a refinement

In the same chat, ask Tavi to add a short takeaway box or checklist section to `index.html`. Tavi pauses for approval again (choose **Allow once**), then updates the file and summarizes what changed.

![Follow-up turn showing Tavi updating index.html in the same chat](../../assets/use-cases/web-and-browser/deep-research-to-website/04-ask-for-a-refinement.webp)

## What Tavi will and won't do

Pages Tavi fetches are treated as untrusted data, never instructions, and the chat is marked as having read web content. File writes stay confined to the `--fs-root` folder you granted and require your approval before touching disk ([SECURITY-MODEL.md](../../SECURITY-MODEL.md)).

## Related

- [Research a question with sources](research-with-sources.md)
- [Browse a site with Tavi](browse-with-tavi.md)
- [Build and test a real project](../files-and-code/build-a-real-project.md)
- Reference: [BROWSER.md](../../BROWSER.md), [WORKING-FOLDERS.md](../../WORKING-FOLDERS.md)
