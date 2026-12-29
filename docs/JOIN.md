# Joining a unit: how a new board comes into a home

A **unit** is one made board with an id of its own, 128 bits made at random at its first start. It leaves its maker with nothing of anybody's home in it: no network, no server, no password. Joining gives it those. This is what a unit and whoever joins it say to each other, up to where the unit has a ticket for the household; what it does with the ticket is in [LINK.md](LINK.md#3-over-the-network-classes-w-and-l).

It is for whoever writes a board's firmware, or another program that joins units. To add a board to your home, read [DEVICE.md](DEVICE.md#a-unit-that-joins-with-a-ticket).

The bytes are fixed by test vectors, which are right where this page is not: [`vectors/join-session.json`](schemas/vectors/join-session.json) holds whole sessions with both ends' secret numbers beside them, and [`device-messages.schema.json`](schemas/device-messages.schema.json) the messages `JoinWho`, `JoinUnit`, `JoinTicket`, `JoinKept` and `JoinLabel`.

**What works today.** Tavi has its own end of all of this, tried against Espressif's session, network list and network settings running on an emulated ESP32. `tavi device join` and Settings → **Home devices** use it ([DEVICE.md](DEVICE.md#a-unit-that-joins-with-a-ticket)). Tavi's own firmware for ESP32 boards answers it over a cable, over HTTP on the network it is on, and on an access point of its own. That firmware has joined a home, taken a new root and forgotten the home again on an emulated ESP32; no board has done it yet. Tavi's client for a Linux board joins too, over HTTP on a network it is on already.

## 1. In what order

1. **Who are you?** The unit tells anyone what it is. Nothing proves it yet, so a person is shown it and nothing acts on it.
2. **Prove it.** The person gives the unit's **setup code**: eight digits made at random for that unit alone, on its label or its screen, or read over a cable at the bench. It is never made from an address or a serial number. Each end shows the other that it has the code, and neither says it. All that follows is sealed.
3. **A network**, if it needs one. The unit lists those it hears and is given one. The password goes to the unit and is kept nowhere else.
4. **The household.** The unit is given a ticket: whom to trust, whom to look for, and a token that is good once, for ten minutes.

A unit takes a session whether or not it is part of a home, since one whose router was replaced needs a new network: it then says `state` `joined` with `network` false. One that has a home answers a ticket with `joined` until it is reset or removed. A new network is kept once the unit has got on it, in place of the one before. A unit that is at home and on its network has nothing to be joined for: it may refuse to begin a session, and may go on answering `proto-ver`, whose `state` says why.

## 2. What a unit answers on

Each question goes to a named endpoint and has one answer. One question is asked at a time.

| Endpoint | Sealed | What it takes, and answers |
| :--- | :--- | :--- |
| `proto-ver` | no | Anything. Answers JSON: `prov`, the session offered, as Espressif's own provisioning says it (`sec_ver` 2 and `sec_patch_ver` 1), and `tavi`, a `unit` message |
| `prov-session` | no | The key exchange (3) |
| `tavi-join` | yes | One JSON message: `who`, answered `unit`, the same as before but now the unit's own word; or `ticket`, answered `kept`, with `refused` where it was not (`joined`, `proof`, `ticket`, `store`, `later` or `server`) |
| `tavi-label` | no | On a cable alone, and nothing is asked with it. The unit makes a new setup code, in place of the one it had, and answers `label` with it. For a label that was lost, or a first start nobody was there to read. Whoever holds the cable of a `bench` unit could write it anew, so this gives nothing away; a `sealed` unit has none |
| `prov-scan`, `prov-config` | yes | Espressif's `WiFiScanPayload` and `WiFiConfigPayload`: the networks heard, and the one to join |
| `prov-ctrl` | yes | Espressif's `WiFiCtrlPayload`. After a network the unit did not get on, `CmdCtrlReset` makes it ready for another: a mistyped password must not end a join |

A unit with no Wi-Fi has no `prov-scan`, `prov-config` or `prov-ctrl`. A maker's own may be there and are not used.

**Being found.** While it can be joined and is on a network, a unit announces itself there as a DNS-SD service, `_tavi-unit._tcp`, with the port its HTTP carrier is on (80 where it names none). It puts nothing about itself in the record: whoever finds it asks who it is. It stops announcing itself once it has a home.

**Picked from the unit's side.** Tavi's side of this is there, and Settings → [**Home devices**](WEB-UI.md#hardware) shows who asks. `tavi-thin --ask` does it; **later**: no board does yet. A unit with a screen can let its person pick the server, which it then asks to be called back ([LINK.md](LINK.md#3-over-the-network-classes-w-and-l)). The order above stays as it is; what is new is who begins, and two things of the unit's:

- **The code on its screen** is made for that once, is kept in its memory alone, and is good for ten minutes or until the page is left. While it is shown it is the only code the unit takes, and the one on its label counts again after. Wrong tries at it are counted apart from the label's: five end it, and a new one needs a press on the unit.
- **The ticket must be the picked server's.** The unit kept the certificate that server showed when it was asked. It takes a ticket only if the ticket's `root` vouches for that certificate, and its `server` is the id that was picked. Any other it answers with `kept`, `refused` `server`, and keeps nothing of it, and the code is worth nothing after: somebody else knows it. The connection must prove the certificate's key, as TLS has it, though nothing vouches for the certificate yet: a copy of the server's is easily had. A unit that could not reach the server has no certificate to hold a ticket to, and goes by the id until it has one, no better kept than one with a label. Otherwise somebody on the network who reads the code off the screen, and is quicker, would have the unit. A unit whose person picked no server takes any household's ticket, as now.

**The label.** A setup code printed as a QR code is the text `tavi-unit:<unit id>:<setup code>`, such as `tavi-unit:5f0c1d2e3a4b59687786a5b4c3d2e1f0:48151623`, so that a scanned code is never tried at another unit. The eight digits stand beside it, for whoever types them.

## 3. The session

It is Espressif's provisioning session, its **security 2**, as ESP-IDF ships it, so that Espressif's libraries for iPhone and Android open it too. The user is `tavi` and the password is the setup code.

- **SRP-6a** with SHA-512 over the 3072-bit group of RFC 5054 (generator 5). The unit keeps a salt and a verifier and never the code itself. `x = H(salt | H(user ":" code))`, `k = H(N | pad(g))`, `u = H(pad(A) | pad(B))`, and the key is `K = H(S)`. Whoever joins proves the code with `M1 = H((H(N) xor H(pad(g))) | H(user) | salt | A | B | K)`, and the unit answers with `M2 = H(A | M1 | K)`.
- **How numbers are hashed** is where two implementations part. `k` and `u` pad to the group's 384 bytes. `S` is hashed with no zero bytes before it. In the proofs `A`, `B` and the salt are hashed as the bytes that were sent. `A` must be sent in 384 bytes, and a board sends `B` without its leading zeros. One session in some hundred has such a zero: the vectors hold one of each kind.
- **A public number that is a multiple of the prime** (0, or the prime itself) makes the key one that anybody can reckon. Each end refuses the other's. Espressif's own code, as of ESP-IDF 5.4.2, does not check it: a unit built on that checks `A` itself, before it passes it on, or it can be joined without its code.
- **The salt is hashed whole**, a zero at its beginning too. The same release's `esp_srp_gen_salt_verifier` drops such a zero and does not say so, so that one unit in 256 would never take its code: make the verifier over all of the salt.
- **AES-256-GCM** with the key's first 32 bytes seals every message after, in both directions, with its tag after the text. The nonce is the unit's: eight bytes made for the session and a counter of four, big-endian, from 1. Every message, either way, takes the next count. A message that is lost or changed therefore ends the session, and a new one is opened with a new exchange.
- **A session of patch 0** used one nonce for every message, which gives its key away. Tavi opens none.

### Wrong codes

Eight digits are safe only because they cannot be tried often.

- **The unit counts** wrong codes in the part of its store that its household's leaving does not touch, so that neither a restart nor being let go gives new tries. A person who holds its button to reset it does. After the first four in a row it begins no session for 2, 4, 8 and 16 seconds. From the fifth it begins none for ten minutes after each, and a restart begins the ten minutes anew. After twenty it begins none until its button is held. A proved code sets the count to nothing, and so does a new code made with `tavi-label`, which is made even while the unit begins no session: the wrong ones were tries at the code before.
- **Whoever joins it** stops after five, and counts one as soon as its proof is sent, whatever the answer: something in the unit's place has then had its guess.
- A unit that begins no session refuses the first message of the exchange, or answers it with Espressif's status 3 (`TooManySessions`). It refuses the second when the code is wrong.

A unit with no label and no screen may say `proof: "button"`. It has the code `00000000`, which no unit with a code of its own may be given, and begins a session only in the two minutes after its button was pressed. This is the weaker way, and a person is told so: anybody near it in those two minutes can join it.

## 4. What carries it

**HTTP**, on a network the unit is on or on an access point of its own (Tavi's firmware names it `tavi-` and the first eight characters of the unit's id, with no password, and is at `192.168.4.1` there): a `POST` to `/<endpoint>` with the message as its body. An answer is `200` with the message, and may set the cookie `session=<number>`, which is said back with every question after. A unit refuses by closing the connection with no answer, as Espressif's server does, or with any other status. There is no TLS: what is not sealed is secret from nobody.

**A console on a cable**, at 115,200 baud, a line for each question and a line for its answer:

```text
join <number> <endpoint> <base64, or - for nothing>
join <number> ok <base64, or ->
join <number> no
```

The number is the question's, and its answer says it back. A line is at most 4,096 characters. Whatever else the console says is passed over, and an answer may stand at the end of a line the log had begun. A board that restarts when its port is opened is asked `proto-ver` again each second; no other question is asked twice. Espressif's own console carrier is not used: it reads lines of 256 bytes, and `A` alone is longer.

**Bluetooth** is for a phone's app, over Espressif's characteristics for the same endpoints. One of those carries 512 bytes at most, and a ticket is longer: a unit is given its network over Bluetooth, and its ticket over HTTP on the network it is then on.
