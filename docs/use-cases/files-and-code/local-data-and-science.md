# Analyze data and run scientific calculations locally

Let Tavi inspect a local CSV or scientific dataset, run Python calculations inside its confined sandbox, and write a clean summary report — without uploading your data to a cloud provider. About five minutes.

> **Uses:** **Home** · working folders (`fs.read`, `fs.write`) · sandboxed commands (`sandbox.run`) · approval cards
> **Before you start:** a local model connected ([Connect to a local model server on your network](../run-and-maintain/lan-model-server.md) or [Run on a local model](../run-and-maintain/local-models.md)) · Tavi running with `tavi serve --fs-root ~/code` ([Attach a folder to a chat](../files-and-code/attach-a-folder.md)) · Python 3 installed locally

## 1. Attach your data folder and ask a question

Open a new chat with your data folder attached and ask Tavi to analyze `measurements.csv` using Python in the sandbox — for example, computing the mean, standard deviation, and flagging any outlier rows.

![New chat asking Tavi to analyze measurements.csv with Python in the sandbox](../../assets/use-cases/files-and-code/local-data-and-science/01-attach-your-data-folder-and-ask-a-question.webp)

## 2. Approve the local Python run

Tavi pauses and shows an approval card for `sandbox.run` with the exact Python command it wants to run inside your working folder. Review the command and choose **Allow once**. **Allow for this chat**, where the card offers it, covers that same command only: each new piece of Python is asked about again, and a long one can only be allowed once.

![Approval card for sandbox.run: inline Python that first looks for measurements.csv, with Allow once, Allow for this chat, Always allow and Deny](../../assets/use-cases/files-and-code/local-data-and-science/02-approve-the-local-python-run.webp)

## 3. Review the computed results

Tavi runs Python inside the sandbox with no network access and reports the exact statistics and outliers computed from your file. Your raw dataset never leaves your computer or local network.

<!-- cover -->
![Transcript showing the sandbox.run tool call and Tavi's statistical summary of measurements.csv](../../assets/use-cases/files-and-code/local-data-and-science/03-review-the-computed-results.webp)

## 4. Save a summary report

Ask Tavi to save the findings and outlier table to `analysis-report.md` in the same working folder, approve the `fs.write` card, and confirm the file is written.

![Follow-up turn showing Tavi writing analysis-report.md in the working folder](../../assets/use-cases/files-and-code/local-data-and-science/04-save-a-summary-report.webp)

## What Tavi will and won't do

Sandboxed commands run without network access and can only see the working folder you attached, so a script cannot exfiltrate your dataset. Every write or shell command asks for your approval first unless you granted it for the chat ([SANDBOX.md](../../SANDBOX.md)).

## Related

- [Build and test a real project](build-a-real-project.md)
- [Attach a folder to a chat](attach-a-folder.md)
- [Run on a local model](../run-and-maintain/local-models.md)
- Reference: [SANDBOX.md](../../SANDBOX.md), [WORKING-FOLDERS.md](../../WORKING-FOLDERS.md)
