/**
 * The part of MQTT 3.1.1 a subscriber needs, and no more: CONNECT, SUBSCRIBE, PINGREQ and DISCONNECT out; CONNACK,
 * SUBACK, PUBLISH and PINGRESP in, with a PUBACK for a QoS 1 PUBLISH. No publishing of its own, no QoS 2, no
 * persistence: a subscriber that loses its connection subscribes again and reads the retained messages.
 * (The `mqtt` package was measured at about 10.6 MB of heap and 43 MB of RSS once connecting, against a 5 MB budget.)
 */

export const PACKET = {
  connect: 1,
  connack: 2,
  publish: 3,
  puback: 4,
  subscribe: 8,
  suback: 9,
  pingreq: 12,
  pingresp: 13,
  disconnect: 14,
} as const;

/** The largest packet read: a bigger one ends the connection. */
export const MAX_PACKET_BYTES = 256 * 1024;

/** MQTT's variable-length "remaining length". */
export function encodeLength(length: number): Buffer {
  const bytes: number[] = [];
  let rest = length;
  do {
    let byte = rest % 128;
    rest = Math.floor(rest / 128);
    if (rest > 0) byte |= 0x80;
    bytes.push(byte);
  } while (rest > 0);
  return Buffer.from(bytes);
}

const utf8 = (text: string): Buffer => {
  const body = Buffer.from(text, "utf8");
  const head = Buffer.alloc(2);
  head.writeUInt16BE(body.length);
  return Buffer.concat([head, body]);
};

const packet = (type: number, flags: number, body: Buffer): Buffer =>
  Buffer.concat([Buffer.from([(type << 4) | flags]), encodeLength(body.length), body]);

/** CONNECT with a clean session. */
export function connectPacket(options: {
  readonly clientId: string;
  readonly keepAliveSeconds: number;
  readonly username?: string;
  readonly password?: string;
}): Buffer {
  let flags = 0x02;
  if (options.username !== undefined) flags |= 0x80;
  if (options.password !== undefined) flags |= 0x40;
  const keepAlive = Buffer.alloc(2);
  keepAlive.writeUInt16BE(options.keepAliveSeconds);
  return packet(
    PACKET.connect,
    0,
    Buffer.concat([
      utf8("MQTT"),
      Buffer.from([4, flags]),
      keepAlive,
      utf8(options.clientId),
      ...(options.username === undefined ? [] : [utf8(options.username)]),
      ...(options.password === undefined ? [] : [utf8(options.password)]),
    ]),
  );
}

/** SUBSCRIBE to `topics`, each at QoS 0. */
export function subscribePacket(packetId: number, topics: readonly string[]): Buffer {
  const id = Buffer.alloc(2);
  id.writeUInt16BE(packetId);
  return packet(PACKET.subscribe, 0x02, Buffer.concat([id, ...topics.flatMap((topic) => [utf8(topic), Buffer.from([0])])]));
}

export const pingPacket = (): Buffer => Buffer.from([PACKET.pingreq << 4, 0]);
export const disconnectPacket = (): Buffer => Buffer.from([PACKET.disconnect << 4, 0]);

export function pubackPacket(packetId: number): Buffer {
  const body = Buffer.alloc(2);
  body.writeUInt16BE(packetId);
  return packet(PACKET.puback, 0, body);
}

/** One packet read off the wire. */
export type InPacket =
  | { readonly type: "connack"; readonly returnCode: number }
  | { readonly type: "suback"; readonly packetId: number; readonly granted: readonly number[] }
  | {
      readonly type: "publish";
      readonly topic: string;
      readonly payload: Buffer;
      readonly qos: number;
      readonly retain: boolean;
      readonly packetId?: number;
    }
  | { readonly type: "pingresp" }
  | { readonly type: "other"; readonly code: number };

function decode(type: number, flags: number, body: Buffer): InPacket {
  switch (type) {
    case PACKET.connack:
      return { type: "connack", returnCode: body[1] ?? 255 };
    case PACKET.suback:
      return { type: "suback", packetId: body.readUInt16BE(0), granted: [...body.subarray(2)] };
    case PACKET.publish: {
      const qos = (flags >> 1) & 0x03;
      const topicLength = body.readUInt16BE(0);
      const topic = body.subarray(2, 2 + topicLength).toString("utf8");
      let offset = 2 + topicLength;
      let packetId: number | undefined;
      if (qos > 0) {
        packetId = body.readUInt16BE(offset);
        offset += 2;
      }
      const retain = (flags & 0x01) === 1;
      return { type: "publish", topic, payload: body.subarray(offset), qos, retain, ...(packetId === undefined ? {} : { packetId }) };
    }
    case PACKET.pingresp:
      return { type: "pingresp" };
    default:
      return { type: "other", code: type };
  }
}

/**
 * Splits a byte stream into packets. `push` takes the next chunk and answers the packets it completed; it throws on
 * a packet larger than `MAX_PACKET_BYTES` or a malformed length, which ends the connection.
 */
export function packetReader(): { push(chunk: Buffer): InPacket[] } {
  let buffered: Buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
      const packets: InPacket[] = [];
      for (;;) {
        if (buffered.length < 2) return packets;
        let length = 0;
        let multiplier = 1;
        let index = 1;
        let complete = false;
        for (; index < 5 && index < buffered.length; index += 1) {
          const byte = buffered[index] ?? 0;
          length += (byte & 0x7f) * multiplier;
          multiplier *= 128;
          if ((byte & 0x80) === 0) {
            complete = true;
            break;
          }
        }
        if (!complete) {
          if (index >= 5) throw new Error("a malformed packet length");
          return packets;
        }
        if (length > MAX_PACKET_BYTES) throw new Error("a packet larger than 256 KiB");
        const start = index + 1;
        if (buffered.length < start + length) return packets;
        const first = buffered[0] ?? 0;
        packets.push(decode(first >> 4, first & 0x0f, buffered.subarray(start, start + length)));
        buffered = buffered.subarray(start + length);
      }
    },
  };
}
