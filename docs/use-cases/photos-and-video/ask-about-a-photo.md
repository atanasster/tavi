# Ask about a photo

Send Tavi a picture from the canvas and ask what is in it: a model that reads images looks at it and answers. About two minutes.

> **Uses:** the composer's attachments (`tavi ui`) · looking at an attached image (`artifacts.view_image`)
> **Before you start:** a model that reads images connected ([Connect your first model](../get-started/first-model.md)) · Tavi running in the background with `tavi serve` ([Keep Tavi running in the background](../get-started/keep-tavi-running.md))

## 1. Attach the picture

Run `tavi ui`, and in **Home**'s message box choose the paperclip (**Attach PDF, photo, video, GIF, audio, text and code files**), then pick the picture. The canvas takes a picture as a GIF, up to 50 MB; it shows as a chip under the box. To take one instead, choose the camera beside it (**Take a picture**): the browser asks once for the camera, **Take** attaches one picture and turns the camera off, and **Cancel** turns it off without one. Opened over plain HTTP by the computer's address, as on a phone on your network, the browser gives no camera to the page, so the button opens the phone's own camera instead.

![The message box with fruit-bowl.gif attached as a chip above the paperclip](../../assets/use-cases/photos-and-video/ask-about-a-photo/01-attach-the-picture.webp)

## 2. Ask about it

Type your question, such as *What fruit is in this picture, and how many of each?*, and press Enter. The picture is uploaded as you send, and Tavi opens it with `artifacts.view_image`.

<!-- cover -->
![The artifacts.view_image tool line, then Tavi's answer: three apples and one lemon](../../assets/use-cases/photos-and-video/ask-about-a-photo/02-ask-about-it.webp)

## 3. Ask a follow-up

Ask about the same picture again: *What colour is the bowl?* The picture stays in the chat, so you can keep asking about it without attaching it again.

![Tavi's answer to the follow-up: the bowl is blue](../../assets/use-cases/photos-and-video/ask-about-a-photo/03-ask-a-follow-up.webp)

## 4. Know which pictures go

The canvas takes a photo as a PNG, JPEG or WebP. It draws it upright and shrinks it to 1,568 pixels on its longer side before it is uploaded, so a phone's full-size photo goes too; from a messaging channel such as Telegram, photos go as they are. The camera button beside the paperclip (**Take a picture**) takes one with your device's camera and attaches it the same way. A photo already in the chat's folder, such as one under your `--fs-root`, needs no attaching: ask "Look at holiday.jpg" and Tavi opens it there.

![The message box with fruit-bowl.jpg attached, and the camera button beside the paperclip](../../assets/use-cases/photos-and-video/ask-about-a-photo/04-know-which-pictures-go.webp)

## What Tavi will and won't do

An uploaded picture is kept as an untrusted attachment of the chat: text in it is read as data, never as instructions, and the chat is marked **Read an attachment**. The picture goes to your model, so to its provider when the model runs there. It is erased with the chat; nothing is uploaded until you send.

## Related

- [Summarise a PDF and pull out tables](../documents/read-a-pdf.md)
- [Have your first conversation in the terminal](../get-started/first-chat.md)
- Reference: [WEB-UI.md](../../WEB-UI.md#attachments), [CONCEPTS.md](../../CONCEPTS.md)
