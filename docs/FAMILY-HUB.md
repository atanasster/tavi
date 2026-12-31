# Tavi for the whole home

One computer runs Tavi, and everyone at home opens it from their own phone or
laptop: each with a name and a password, their own chats, memory and reminders,
and chats they share. This page sets that up, start to end. Each part links to
the page with the details.

Tavi starts as one person's: it opens on its own computer only, and nobody signs
in. What is described here is the **hub**, and it is off until you turn it on.
Turning it off again keeps every account and chat.

## What you need

- A computer that stays on: a mini PC, an old laptop, a small board
  ([LOW-MEMORY.md](LOW-MEMORY.md)). Tavi is [installed](../README.md) on it and has
  a model.
- A home network you trust. The pages are plain HTTP there, until you add
  [an encrypted address](#4-an-encrypted-address-away-from-home-too).

## 1. Turn it on

A new install asks **Who will use Tavi here?** as it is set up, in the terminal
and in the browser. Answer **My household**. On a Tavi you already use, run:

```bash
tavi hub on --home "Our home"
```

It asks for your name and a password, typed twice. That makes the first account,
the **main admin's**, which holds the chats, memory and reminders already here.
It then prints the addresses the other devices open, such as
`http://192.168.1.20:8790`.

They answer while Tavi runs. `tavi start --login` has it start whenever you log
in to that computer; to have it run with nobody logged in, see
[OPERATIONS.md](OPERATIONS.md#running-the-owner).

## 2. Sign in on your own phone

On the computer, open your account button and choose **Sign in on another
device**. Scan the QR code with the phone, press **Go on** there, and **Allow** on
the computer. Nobody types a password on the Wi-Fi this way. A device with no
camera types the eight letters instead, or your name and password.

Tavi's phone app finds this Tavi by itself on the same network and lists it by your home's
name, so nobody types an address there. Then you sign in as above.

**Settings → Account** lists where you are signed in, and signs any of them out
([WEB-UI.md](WEB-UI.md#signing-in)).

## 3. Invite the others

In **Settings → People**, **Invite…** beside **Someone who lives here** asks for a
name and a role, and shows a link and its QR code. It works once, for seven days. Whoever opens it chooses their own
password, which Tavi shows to nobody, and is in a Tavi of their own. Over the home
network's plain HTTP that password can be read on the Wi-Fi: set up
[an encrypted address](#4-an-encrypted-address-away-from-home-too) first if that
matters to you.

| | A member | An admin |
| :--- | :--- | :--- |
| Their own chats, files, memory, reminders, schedules and heartbeat | yes | yes |
| Their own name, password, language, time zone and devices | yes | yes |
| Deciding what their own chats ask | yes | yes |
| Switching the lights at home, but for those in [somebody else's room](HOME.md#one-persons-room) | yes | yes |
| Heaters, pumps, plugs that must stay on, and the whole home at once | | yes |
| Models, apps, channels, plugins, credentials and other settings of the home | | yes |
| Inviting and removing people, and [Access](WEB-UI.md#access) | | yes |
| The screen, camera and folders of Tavi's computer, in their chats | | yes |

Name a second admin: they can help when you are away or have lost your phone. The
main admin's role cannot be taken away, nor can they be removed.

Somebody you allowed on Telegram or another channel is on the list already. Invite
them there, and they keep the chats and memory they have
([CHANNELS.md](CHANNELS.md)).

## 4. An encrypted address, away from home too

The home network's addresses are not encrypted. Anyone who can watch your Wi-Fi
can read what is sent, **a password typed on the sign-in page, or chosen from an
invite or a password link, included**, and browsers switch the microphone and the camera off there. With
[Tailscale](https://tailscale.com), a private network of your own devices, Tavi
also has an HTTPS address that has neither limit and works away from home:

1. Install Tailscale on Tavi's computer and on each device that is to open it, and
   sign in. Somebody with a Tailscale account of their own is invited to your
   network, or Tavi's computer is shared with them, in Tailscale.
2. In Tailscale's admin console, turn on MagicDNS and HTTPS certificates.
3. Turn it on in **Settings → Access**, or run `tavi hub tailscale on`. What is
   still missing is said there.

Invites and QR codes carry that address from then on, and let you choose another
for somebody who has no Tailscale. A home with a reverse proxy and a certificate
can use that instead ([CLI.md](CLI.md#behind-a-reverse-proxy)).

**On the home screen.** At the HTTPS address a phone can keep Tavi as an app: in
Chrome's menu **Add to home screen** or **Install app**, in Safari **Share → Add to
Home Screen**. On an iPhone the app may ask you to sign in once more, since it keeps
its own sign-in.

Do not forward a port of your router to Tavi. It is made for people you know, on a
network of yours.

## 5. Share a chat

A chat is its person's alone until they share it: **Share** at its top adds some
people, or everyone at home. They read all of it, what was there before included,
and write in it. Each message carries its sender's name. Nobody's private memory,
Personal accounts or signed-in browser is used there; an account set to **Shared**
in Apps can be ([WEB-UI.md](WEB-UI.md#sharing-a-chat)). Home stays yours
alone: start another chat to share.

## Who sees what

- Your chats, memory, files and reminders are yours. The app shows them to nobody
  else, not even an admin, unless you share a chat. One exception: when Tavi offers
  a skill it learned in your chat, the admin who reviews it sees the skill and the
  start of each tool call it came from.
- What your chat asks for waits for you, in your Command Center and notifications.
- **An app set to Everyone at home is used by everyone with an account here**, in
  their own chats, with the sign-in of whoever connected it; what they change or
  send from it, they approve there. Mail and calendars start as **Only you**.
  Every other app starts shared, the MCP servers you add included: set one that is
  not for everybody to **Only you** on its page ([APPS.md](APPS.md#an-apps-page)).
- **Whoever runs Tavi's computer can read everything on it.** A terminal there,
  the data directory and its backups hold everyone's chats. Accounts keep people at
  home out of each other's way; they do not protect you from the person who has
  that computer.
- What a chat sends to a model provider is the same as on one person's Tavi
  ([PRIVACY.md](PRIVACY.md)).
- **A spoken device or a screen answers as the household.** Tavi does not know who
  is speaking in a room, so a device there uses what the household knows, its
  reminders and the calendars set to **Everyone at home**, and nothing of one
  person's memory, reminders or private accounts. Admins can read what is said to
  it. You can make a device one person's; then everybody in the room hears what is
  theirs ([DEVICE.md](DEVICE.md#in-a-household)).

## When something goes wrong

| | |
| :--- | :--- |
| Somebody forgot their password | An admin: **Settings → People**, their page, **Send a reset link…** |
| You are the main admin and forgot yours | On Tavi's computer: `tavi people password <name>` |
| A phone is lost | **Settings → Account** on another device, or an admin on their page under **People**: sign it out |
| The phone app does not find your home | The phone must be on the same network, not a guest one, and Tavi must run (`tavi start`). Some routers keep what devices announce from each other: type the address on the home network that `tavi hub status` shows |
| An address does not open | `tavi hub status` says which addresses answer. If none does, run `tavi start`. The phone must be on the same network, not a guest one |
| Somebody moves out | **People**, their page, **Remove…**. They are signed out at once; what is theirs is erased after 30 days, and `tavi people export` makes a copy for them before ([PRIVACY.md](PRIVACY.md#somebody-who-leaves-the-household)) |
| You want it as it was | `tavi hub off`: every address closes and everyone is signed out. Accounts and chats stay for when it is on again. Until then the others' schedules and check-ins do not run, and a one-time schedule that falls due is skipped. If you used Tailscale, turn it on again afterwards |
