import type { FileHandle } from "node:fs/promises";
import { writeVideoBytes } from "./video_file_tools";

const startCode = Buffer.from([0, 0, 1]);
// AVCHD Modified Digital Video Pack Metadata in H.264 unregistered SEI user data.
const cameraSignature = Buffer.from(
	"17ee8c60f84d11d98cd60800200c9a664d44504d",
	"hex",
);
const maxBufferedVideo = 16 * 1024 * 1024;

type Fragment = { bytes: Buffer; offset: number };

function sliceFragments(
	parts: Fragment[],
	start: number,
	end: number,
): Fragment[] {
	const output: Fragment[] = [];
	let at = 0;
	for (const { bytes, offset } of parts) {
		const left = Math.max(0, start - at);
		const right = Math.min(bytes.length, end - at);
		if (left < right)
			output.push({
				bytes: bytes.subarray(left, right),
				offset: offset + left,
			});
		at += bytes.length;
		if (at >= end) break;
	}
	return output;
}

function joinFragments(parts: Fragment[]): Buffer {
	return Buffer.concat(parts.map(({ bytes }) => bytes));
}

function readSeiNumber(bytes: Buffer, start: number) {
	let value = 0;
	let at = start;
	for (; at < bytes.length && bytes[at] === 0xff; at++) value += 255;
	if (at === bytes.length) throw new Error("Truncated H.264 SEI header");
	return { value: value + bytes[at]!, next: at + 1 };
}

function makeFiller(size: number, escapedStart: boolean): Buffer {
	const output = Buffer.alloc(size, 0xff);
	let at = 0;
	if (escapedStart) output[at++] = 3;
	// Each filler message has a type, a byte-count field, and only 0xff payload.
	// A second empty message bridges lengths between two byte-count widths.
	const encodedSize = (bytes: number) => bytes + 2 + Math.floor(bytes / 255);
	let payload = size - at - 2;
	while (payload >= 0 && encodedSize(payload) > size - at) payload--;
	if (encodedSize(payload) !== size - at) {
		output[at++] = 3;
		output[at++] = 0;
		payload--;
	}
	if (payload < 0 || encodedSize(payload) !== size - at) {
		throw new Error(
			"Cannot replace AVCHD metadata without moving packet bytes",
		);
	}
	output[at++] = 3;
	at += Math.floor(payload / 255);
	output[at] = payload % 255;
	return output;
}

function cameraMessages(nal: Buffer) {
	const decoded = Buffer.alloc(nal.length);
	const positions = new Uint32Array(nal.length + 1);
	let length = 0;
	for (let at = 0; at < nal.length; at++) {
		if (
			at >= 2 &&
			nal[at] === 3 &&
			nal[at - 1] === 0 &&
			nal[at - 2] === 0 &&
			at + 1 < nal.length &&
			nal[at + 1]! <= 3
		)
			continue;
		positions[length] = at;
		decoded[length++] = nal[at]!;
	}
	positions[length] = nal.length;
	const bytes = decoded.subarray(0, length);
	const edits: Array<{ start: number; end: number; filler: Buffer }> = [];
	for (let at = 0; at < bytes.length;) {
		if (bytes.length - at === 1 && bytes[at] === 0x80) return edits;
		const type = readSeiNumber(bytes, at);
		const count = readSeiNumber(bytes, type.next);
		const end = count.next + count.value;
		if (end > bytes.length) throw new Error("Truncated H.264 SEI message");
		if (
			type.value === 5 &&
			count.value >= cameraSignature.length &&
			bytes
				.subarray(count.next, count.next + cameraSignature.length)
				.equals(cameraSignature)
		) {
			const start = positions[at]!;
			const finish = positions[end]!;
			const escapedStart =
				edits.at(-1)?.end !== start &&
				start >= 2 &&
				nal[start - 1] === 0 &&
				nal[start - 2] === 0;
			edits.push({
				start,
				end: finish,
				filler: makeFiller(finish - start, escapedStart),
			});
		}
		at = end;
	}
	throw new Error("Missing H.264 SEI stop bit");
}

export class AvchdVideo {
	private pes: Fragment[] = [];
	private pesSize = 0;
	private counter = -1;
	private tail: Fragment[] = [];

	constructor(private readonly file: FileHandle) {}

	async push(
		payload: Buffer,
		offset: number,
		starts: boolean,
		counter: number,
	): Promise<void> {
		if (this.counter !== -1 && counter !== ((this.counter + 1) & 15)) {
			throw new Error("Discontinuous AVCHD video packets");
		}
		this.counter = counter;
		if (starts && this.pesSize) await this.endPes();
		if (starts || this.pesSize) {
			this.pes.push({ bytes: payload, offset });
			this.pesSize += payload.length;
			if (this.pesSize > maxBufferedVideo)
				throw new Error("Oversized AVCHD packet");
		}
	}

	private async endPes() {
		const bytes = joinFragments(this.pes);
		if (
			bytes.length < 9 ||
			bytes.readUIntBE(0, 3) !== 1 ||
			(bytes[3]! & 0xf0) !== 0xe0 ||
			(bytes[6]! & 0xc0) !== 0x80 ||
			bytes[6]! & 0x30 ||
			bytes[7]! & 2
		) {
			throw new Error("Unsupported AVCHD PES header");
		}
		const body = 9 + bytes[8]!;
		const length = bytes.readUInt16BE(4);
		const end = length ? 6 + length : bytes.length;
		if (body > end || end > bytes.length)
			throw new Error("Invalid AVCHD PES size");
		const elementary = sliceFragments(this.pes, body, end);
		this.pes = [];
		this.pesSize = 0;
		await this.consume(elementary, false);
	}

	private async consume(next: Fragment[], last: boolean) {
		const parts = [...this.tail, ...next];
		const bytes = joinFragments(parts);
		if (bytes.length > maxBufferedVideo)
			throw new Error("Oversized H.264 NAL unit");
		let start = bytes.indexOf(startCode);
		while (start !== -1) {
			const header = start + 3;
			const nextStart = bytes.indexOf(startCode, header);
			if (nextStart === -1 && !last) {
				this.tail = sliceFragments(parts, start, bytes.length);
				return;
			}
			let end = nextStart === -1 ? bytes.length : nextStart;
			while (end > header && bytes[end - 1] === 0) end--;
			if (
				header < end &&
				bytes[header] === 6 &&
				bytes.subarray(header + 1, end).includes(cameraSignature)
			) {
				const payload = header + 1;
				for (const edit of cameraMessages(bytes.subarray(payload, end))) {
					let at = 0;
					for (const part of sliceFragments(
						parts,
						payload + edit.start,
						payload + edit.end,
					)) {
						await writeVideoBytes(
							this.file,
							part.offset,
							edit.filler.subarray(at, at + part.bytes.length),
						);
						at += part.bytes.length;
					}
				}
			}
			start = nextStart;
		}
		this.tail = last
			? []
			: sliceFragments(parts, Math.max(0, bytes.length - 3), bytes.length);
	}

	async finish(): Promise<void> {
		if (this.pesSize) await this.endPes();
		await this.consume([], true);
	}
}
