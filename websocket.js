"use strict";

const { createHash } = require("node:crypto");

const MAX_MESSAGE_BYTES = 1024;
const MAX_QUEUED_BYTES = 64 * 1024;
const EMPTY = Buffer.alloc(0);
const OPCODES = new Set([0x0, 0x1, 0x2, 0x8, 0x9, 0xa]);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function rejectUpgrade(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function acceptWebSocket(request, socket, onText) {
  const { connection, upgrade, "sec-websocket-key": key, "sec-websocket-version": version } =
    request.headers;

  if (
    request.method !== "GET" ||
    upgrade?.toLowerCase() !== "websocket" ||
    !connection?.toLowerCase().split(",").some((token) => token.trim() === "upgrade") ||
    version !== "13" ||
    !/^[A-Za-z0-9+/]{22}==$/.test(key ?? "") ||
    Buffer.from(key, "base64").toString("base64") !== key
  ) {
    rejectUpgrade(socket, "400 Bad Request");
    return null;
  }

  const accept = createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  return new WebSocketPeer(socket, onText);
}

function frame(opcode, payload) {
  const length = payload.length;
  const header = Buffer.allocUnsafe(length < 126 ? 2 : 4);
  header[0] = 0x80 | opcode;
  header[1] = length < 126 ? length : 126;
  if (length >= 126) header.writeUInt16BE(length, 2);
  return Buffer.concat([header, payload]);
}

class WebSocketPeer {
  constructor(socket, onText) {
    this.socket = socket;
    this.onText = onText;
    this.pending = EMPTY;
    this.fragment = null;
    this.fragmentLength = 0;
    this.awaitingPong = false;
    this.closing = false;
    socket.on("data", (chunk) => this.receive(chunk));
    socket.on("end", () => {
      this.closing = true;
      socket.end();
    });
  }

  write(opcode, payload) {
    if (this.closing) return;
    if (this.socket.writableLength > MAX_QUEUED_BYTES) {
      this.closing = true;
      this.socket.destroy();
      return;
    }
    this.socket.write(frame(opcode, payload));
  }

  send(text) {
    this.write(0x1, Buffer.from(text));
  }

  ping() {
    if (this.closing) return;
    if (this.awaitingPong) {
      this.closing = true;
      this.socket.destroy();
      return;
    }
    this.awaitingPong = true;
    this.write(0x9, EMPTY);
  }

  close(code) {
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code);
    this.finish(payload);
  }

  finish(payload) {
    if (this.closing) return;
    this.closing = true;
    const deadline = setTimeout(() => this.socket.destroy(), 1000).unref();
    this.socket.once("close", () => clearTimeout(deadline));
    this.socket.end(frame(0x8, payload));
  }

  receive(chunk) {
    if (this.closing || chunk.length === 0) return;
    const bytes = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    this.pending = EMPTY;
    let offset = 0;

    while (!this.closing && offset + 2 <= bytes.length) {
      const first = bytes[offset];
      const second = bytes[offset + 1];
      const final = (first & 0x80) !== 0;
      const opcode = first & 0xf;
      let length = second & 0x7f;
      let maskStart = offset + 2;

      if ((first & 0x70) !== 0 || (second & 0x80) === 0 || !OPCODES.has(opcode)) {
        return this.close(1002);
      }
      if (opcode >= 0x8 && (!final || length > 125)) return this.close(1002);

      if (length === 127) return this.close(1009);
      if (length === 126) {
        if (bytes.length < maskStart + 2) break;
        length = bytes.readUInt16BE(maskStart);
        maskStart += 2;
        if (length < 126) return this.close(1002);
      }
      if (length > MAX_MESSAGE_BYTES) return this.close(1009);

      const payloadStart = maskStart + 4;
      const end = payloadStart + length;
      if (bytes.length < end) break;
      const payload = Buffer.allocUnsafe(length);
      for (let index = 0; index < length; index++) {
        payload[index] = bytes[payloadStart + index] ^ bytes[maskStart + (index & 3)];
      }
      offset = end;
      this.handleFrame(opcode, final, payload);
    }

    if (!this.closing && offset < bytes.length) {
      this.pending = Buffer.from(bytes.subarray(offset));
    }
  }

  handleFrame(opcode, final, payload) {
    switch (opcode) {
      case 0x0: {
        if (!this.fragment) return this.close(1002);
        if (this.fragmentLength + payload.length > MAX_MESSAGE_BYTES) return this.close(1009);
        payload.copy(this.fragment, this.fragmentLength);
        this.fragmentLength += payload.length;
        if (final) {
          const message = this.fragment.subarray(0, this.fragmentLength);
          this.fragment = null;
          this.fragmentLength = 0;
          this.deliver(message);
        }
        break;
      }
      case 0x1:
        if (this.fragment) return this.close(1002);
        if (final) {
          this.deliver(payload);
        } else {
          this.fragment = Buffer.allocUnsafe(MAX_MESSAGE_BYTES);
          payload.copy(this.fragment);
          this.fragmentLength = payload.length;
        }
        break;
      case 0x2:
        this.close(1003);
        break;
      case 0x8:
        this.receiveClose(payload);
        break;
      case 0x9:
        this.write(0xa, payload);
        break;
      case 0xa:
        if (payload.length === 0) this.awaitingPong = false;
        break;
    }
  }

  receiveClose(payload) {
    if (payload.length === 1) return this.close(1002);
    if (payload.length >= 2) {
      const code = payload.readUInt16BE();
      const standard = code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code);
      const application = code >= 3000 && code <= 4999;
      if (!standard && !application) return this.close(1002);
      try {
        utf8.decode(payload.subarray(2));
      } catch {
        return this.close(1007);
      }
    }
    this.finish(payload);
  }

  deliver(payload) {
    let text;
    try {
      text = utf8.decode(payload);
    } catch {
      return this.close(1007);
    }
    this.onText(this, text);
  }
}

module.exports = { acceptWebSocket, rejectUpgrade };
