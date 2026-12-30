# Add a person to your Tavi

Give somebody at home a Tavi of their own on the computer that already runs yours: their own chats, memory and reminders, behind a password only they know. About three minutes.

> **Uses:** the household (`tavi hub on`) · **Settings → People** · an invite that works once
> **Before you start:** Tavi started ([Install Tavi with one command](install.md)) with a model ([Open the web canvas and walk through Welcome](web-canvas-tour.md)) · a phone or computer of theirs on the same Wi-Fi

## 1. Turn it on for your household

If you chose **My household** when you set Tavi up, go to the next step. If you chose **Just me**, run `tavi hub on --home "Our home"`. It asks for your name and a password, which make you the main admin and keep every chat you have, and it prints the address other devices open. They open it while Tavi runs: started with `tavi start`, it answers there at once.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-a-person/01-turn-it-on-for-your-household-dark.svg">
  <img src="../../assets/use-cases/get-started/add-a-person/01-turn-it-on-for-your-household.svg" alt="tavi hub on: your name, a password typed twice, and the address other devices at home open">
</picture>

## 2. Make their invite

Open **Settings → People**. Beside **Someone who lives here**, choose **Invite…**. Type their name, leave **Member** chosen, and choose **Make the link**. A QR code appears for their phone to scan, and **Copy link** sends it another way. It is shown only now, and works once, for seven days. If it is lost, **New link** beside their name makes another.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-a-person/02-make-their-invite-dark.webp">
  <img src="../../assets/use-cases/get-started/add-a-person/02-make-their-invite.webp" alt="Sam's invite: the QR code, Copy link, and the day it ends">
</picture>

## 3. Let them join

They scan the code and choose a password of their own, then **Join**. In the Tavi Home app the same code works from **Scan the code**. You never see their password, and an admin cannot read their chats.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-a-person/03-let-them-join-dark.webp">
  <img src="../../assets/use-cases/get-started/add-a-person/03-let-them-join.webp" alt="The invite open on a phone: the name Sam, Choose a password, and Join">
</picture>

## 4. See who is at home

Back on your screen, **Settings → People** lists them as a **Member**. From their row you can make them an admin, send a link for a new password, or remove them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-a-person/04-see-who-is-at-home-dark.webp">
  <img src="../../assets/use-cases/get-started/add-a-person/04-see-who-is-at-home.webp" alt="Settings, People: Alex the main admin, and Sam, a member">
</picture>

## What Tavi will and won't do

Nobody gets in without an invite, and a used or cancelled one opens nothing. Each person's Home, chats and memory are theirs: Tavi shows them to nobody else, admins included. The files stay on your computer, in the care of whoever runs it. On your home network the page is plain HTTP; [an encrypted address](../../FAMILY-HUB.md#4-an-encrypted-address-away-from-home-too) protects passwords on the Wi-Fi too.

## Related

- [Open the web canvas and walk through Welcome](web-canvas-tour.md)
- [Put small devices around your home](../run-and-maintain/put-small-devices-around-your-home.md)
- Reference: [FAMILY-HUB.md](../../FAMILY-HUB.md), [WEB-UI.md](../../WEB-UI.md#access)
