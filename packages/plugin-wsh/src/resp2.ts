// RESP2 codec — just enough to drive wsh.
//
// Encode: we write an "array of bulk strings" form for every request
// (wsh supports both inline and array; arrays are safer because they
// escape spaces and newlines in arguments). Shape:
//
//   *<nargs>\r\n
//   $<len>\r\n<arg>\r\n
//   $<len>\r\n<arg>\r\n
//   ...
//
// Decode: we handle the five RESP2 reply kinds:
//
//   +OK\r\n                      — simple string
//   -ERR message\r\n              — error
//   :<integer>\r\n                — integer
//   $<len>\r\n<payload>\r\n       — bulk string (or $-1\r\n for nil)
//   *<count>\r\n...               — array of replies

export type RespReply =
	| { kind: "simple"; value: string }
	| { kind: "error"; value: string }
	| { kind: "integer"; value: number }
	| { kind: "bulk"; value: string | null }
	| { kind: "array"; value: RespReply[] };

export function encodeCommand(args: (string | Buffer)[]): Buffer {
	const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)];
	for (const arg of args) {
		const bytes = Buffer.isBuffer(arg) ? arg : Buffer.from(arg, "utf8");
		parts.push(Buffer.from(`$${bytes.length}\r\n`));
		parts.push(bytes);
		parts.push(Buffer.from("\r\n"));
	}
	return Buffer.concat(parts);
}

export class RespParseError extends Error {}

export class RespDecoder {
	private buffer: Buffer = Buffer.alloc(0);

	push(chunk: Buffer): void {
		this.buffer =
			this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
	}

	/**
	 * Pulls one complete reply out of the buffer. Returns null if the buffer
	 * doesn't yet contain a full reply (caller should push more data and try
	 * again). Throws on malformed input.
	 */
	pull(): RespReply | null {
		const result = this.tryParseAt(0);
		if (result === null) return null;
		this.buffer = this.buffer.subarray(result.consumed);
		return result.reply;
	}

	private indexOfCrlf(from: number): number {
		for (let i = from; i + 1 < this.buffer.length; i++) {
			if (this.buffer[i] === 0x0d && this.buffer[i + 1] === 0x0a) {
				return i;
			}
		}
		return -1;
	}

	private tryParseAt(
		offset: number,
	): { reply: RespReply; consumed: number } | null {
		if (offset >= this.buffer.length) return null;

		const prefix = this.buffer[offset];
		const lineEnd = this.indexOfCrlf(offset + 1);
		if (lineEnd === -1) return null;

		const line = this.buffer
			.subarray(offset + 1, lineEnd)
			.toString("utf8");
		const afterLine = lineEnd + 2;

		switch (prefix) {
			case 0x2b /* '+' */:
				return { reply: { kind: "simple", value: line }, consumed: afterLine };
			case 0x2d /* '-' */:
				return { reply: { kind: "error", value: line }, consumed: afterLine };
			case 0x3a /* ':' */: {
				const n = Number.parseInt(line, 10);
				if (Number.isNaN(n)) {
					throw new RespParseError(`invalid integer: ${line}`);
				}
				return {
					reply: { kind: "integer", value: n },
					consumed: afterLine,
				};
			}
			case 0x24 /* '$' */: {
				const len = Number.parseInt(line, 10);
				if (Number.isNaN(len)) {
					throw new RespParseError(`invalid bulk length: ${line}`);
				}
				if (len === -1) {
					return {
						reply: { kind: "bulk", value: null },
						consumed: afterLine,
					};
				}
				const payloadEnd = afterLine + len;
				if (this.buffer.length < payloadEnd + 2) return null;
				if (
					this.buffer[payloadEnd] !== 0x0d ||
					this.buffer[payloadEnd + 1] !== 0x0a
				) {
					throw new RespParseError("bulk string missing CRLF terminator");
				}
				const payload = this.buffer
					.subarray(afterLine, payloadEnd)
					.toString("utf8");
				return {
					reply: { kind: "bulk", value: payload },
					consumed: payloadEnd + 2,
				};
			}
			case 0x2a /* '*' */: {
				const count = Number.parseInt(line, 10);
				if (Number.isNaN(count)) {
					throw new RespParseError(`invalid array count: ${line}`);
				}
				if (count === -1) {
					// "nil array" — represent as empty array for our use.
					return {
						reply: { kind: "array", value: [] },
						consumed: afterLine,
					};
				}
				const items: RespReply[] = [];
				let cursor = afterLine;
				for (let i = 0; i < count; i++) {
					const savedBuf = this.buffer;
					// We need to parse at cursor without mutating buffer; simulate by
					// constructing a view and calling tryParseAt on it. Since tryParseAt
					// uses `this.buffer` and absolute offsets, we can just pass cursor.
					const inner = this.tryParseAtOffset(cursor);
					if (inner === null) {
						this.buffer = savedBuf;
						return null;
					}
					items.push(inner.reply);
					cursor = inner.consumed;
				}
				return {
					reply: { kind: "array", value: items },
					consumed: cursor,
				};
			}
			default:
				throw new RespParseError(
					`unknown RESP prefix: 0x${prefix.toString(16)}`,
				);
		}
	}

	// Helper that parses at an absolute offset into `this.buffer` without
	// consuming. Returns `{reply, consumed: absolute}`.
	private tryParseAtOffset(
		offset: number,
	): { reply: RespReply; consumed: number } | null {
		return this.tryParseAt(offset);
	}
}

/** Flatten a bulk/simple reply to a string. Returns null for nil bulk. */
export function replyToString(reply: RespReply): string | null {
	switch (reply.kind) {
		case "simple":
			return reply.value;
		case "bulk":
			return reply.value;
		case "integer":
			return String(reply.value);
		case "error":
			throw new Error(reply.value);
		case "array":
			throw new Error("expected scalar reply, got array");
	}
}

/** Flatten an array reply to an array of strings (bulk/simple). */
export function replyToStringArray(reply: RespReply): string[] {
	if (reply.kind === "error") throw new Error(reply.value);
	if (reply.kind !== "array") {
		throw new Error(`expected array reply, got ${reply.kind}`);
	}
	return reply.value.map((entry) => {
		const s = replyToString(entry);
		if (s === null) {
			throw new Error("unexpected nil element in array");
		}
		return s;
	});
}
