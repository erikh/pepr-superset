import { describe, expect, test } from "bun:test";
import {
	RespDecoder,
	RespParseError,
	encodeCommand,
	replyToString,
	replyToStringArray,
} from "./resp2";

describe("encodeCommand", () => {
	test("encodes a simple PING", () => {
		const out = encodeCommand(["PING"]);
		expect(out.toString("utf8")).toBe("*1\r\n$4\r\nPING\r\n");
	});

	test("encodes multi-arg command with spaces", () => {
		const out = encodeCommand(["WORKTREE", "CREATE", "my repo", "feature/x"]);
		expect(out.toString("utf8")).toBe(
			"*4\r\n$8\r\nWORKTREE\r\n$6\r\nCREATE\r\n$7\r\nmy repo\r\n$9\r\nfeature/x\r\n",
		);
	});

	test("encodes binary buffer args with correct byte length", () => {
		const payload = Buffer.from([0x00, 0x01, 0x02, 0xff]);
		const out = encodeCommand(["SET", "k", payload]);
		// Header + len + payload + CRLF.
		expect(out.subarray(0, "*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$4\r\n".length).toString("utf8")).toBe(
			"*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$4\r\n",
		);
		const payloadStart = "*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$4\r\n".length;
		expect(out.subarray(payloadStart, payloadStart + 4)).toEqual(payload);
	});
});

describe("RespDecoder", () => {
	test("decodes simple string", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("+OK\r\n"));
		const reply = d.pull();
		expect(reply).toEqual({ kind: "simple", value: "OK" });
	});

	test("decodes error", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("-ERR unknown command\r\n"));
		const reply = d.pull();
		expect(reply).toEqual({ kind: "error", value: "ERR unknown command" });
	});

	test("decodes integer", () => {
		const d = new RespDecoder();
		d.push(Buffer.from(":42\r\n"));
		const reply = d.pull();
		expect(reply).toEqual({ kind: "integer", value: 42 });
	});

	test("decodes bulk string", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("$5\r\nhello\r\n"));
		const reply = d.pull();
		expect(reply).toEqual({ kind: "bulk", value: "hello" });
	});

	test("decodes nil bulk", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("$-1\r\n"));
		const reply = d.pull();
		expect(reply).toEqual({ kind: "bulk", value: null });
	});

	test("decodes empty array", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("*0\r\n"));
		const reply = d.pull();
		expect(reply).toEqual({ kind: "array", value: [] });
	});

	test("decodes array of mixed items", () => {
		const d = new RespDecoder();
		d.push(
			Buffer.from(
				"*3\r\n+OK\r\n$3\r\nfoo\r\n:7\r\n",
			),
		);
		const reply = d.pull();
		expect(reply).toEqual({
			kind: "array",
			value: [
				{ kind: "simple", value: "OK" },
				{ kind: "bulk", value: "foo" },
				{ kind: "integer", value: 7 },
			],
		});
	});

	test("pull returns null when buffer is incomplete, then completes on more data", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("$12\r\nhello"));
		expect(d.pull()).toBeNull();
		d.push(Buffer.from(", world\r\n"));
		expect(d.pull()).toEqual({ kind: "bulk", value: "hello, world" });
	});

	test("pull consumes only one reply at a time", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("+OK\r\n:1\r\n$3\r\nfoo\r\n"));
		expect(d.pull()).toEqual({ kind: "simple", value: "OK" });
		expect(d.pull()).toEqual({ kind: "integer", value: 1 });
		expect(d.pull()).toEqual({ kind: "bulk", value: "foo" });
		expect(d.pull()).toBeNull();
	});

	test("throws on unknown prefix", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("?weird\r\n"));
		expect(() => d.pull()).toThrow(RespParseError);
	});

	test("returns null (not throw) when bulk payload is not yet all received", () => {
		const d = new RespDecoder();
		d.push(Buffer.from("$10\r\nabcde"));
		expect(d.pull()).toBeNull();
	});
});

describe("replyToString / replyToStringArray helpers", () => {
	test("replyToString returns simple/bulk values", () => {
		expect(replyToString({ kind: "simple", value: "OK" })).toBe("OK");
		expect(replyToString({ kind: "bulk", value: "x" })).toBe("x");
		expect(replyToString({ kind: "bulk", value: null })).toBeNull();
	});

	test("replyToString throws on error reply", () => {
		expect(() =>
			replyToString({ kind: "error", value: "ERR no good" }),
		).toThrow("ERR no good");
	});

	test("replyToStringArray flattens an array of bulks", () => {
		const result = replyToStringArray({
			kind: "array",
			value: [
				{ kind: "bulk", value: "a" },
				{ kind: "bulk", value: "b" },
				{ kind: "simple", value: "c" },
			],
		});
		expect(result).toEqual(["a", "b", "c"]);
	});
});
