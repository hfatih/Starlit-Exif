import {
	descriptors,
	mpegCrc32,
	scrubCopyrightDescriptor,
} from "./mpeg_systems";
import { type VideoReader, writeVideoBytes } from "./video_file_tools";

function cleanProgramMap(packet: Buffer): boolean {
	const crc = packet.length - 4;
	if (crc < 12 || mpegCrc32(packet) !== 0)
		throw new Error("Invalid MPEG program map CRC");
	const programEnd = 10 + packet.readUInt16BE(8);
	if (
		programEnd + 2 > crc ||
		programEnd + 2 + packet.readUInt16BE(programEnd) !== crc
	) {
		throw new Error("Invalid MPEG program map length");
	}
	let changed = false;
	const clear = (tag: number, start: number, end: number) => {
		if (scrubCopyrightDescriptor(packet, tag, start, end)) changed = true;
	};
	descriptors(packet, 10, programEnd, clear);
	for (let offset = programEnd + 2; offset < crc;) {
		if (crc - offset < 4)
			throw new Error("Truncated MPEG elementary descriptor list");
		const start = offset + 4;
		const end = start + packet.readUInt16BE(offset + 2);
		if (end > crc) throw new Error("Invalid MPEG elementary descriptor list");
		descriptors(packet, start, end, clear);
		offset = end;
	}
	if (changed) packet.writeUInt32BE(mpegCrc32(packet.subarray(0, crc)), crc);
	return changed;
}

export async function cleanMpegProgram(
	reader: VideoReader,
	signal?: AbortSignal,
): Promise<void> {
	const { file, size } = reader;
	let hasPack = false;
	let hasMedia = false;
	for (let at = 0; at < size;) {
		signal?.throwIfAborted();
		const code = await reader.read(at, 4);
		const type = code[3]!;
		if (
			code.readUIntBE(0, 3) !== 1 ||
			type < 0xb9 ||
			(!hasPack && type !== 0xba)
		) {
			throw new Error("Unrecognized MPEG program stream packet");
		}
		if (type === 0xb9) {
			at += 4;
			continue;
		}
		if (type === 0xba) {
			const flags = (await reader.read(at + 4, 1))[0]!;
			if ((flags & 0xc0) === 0x40) {
				const tail = (await reader.read(at + 13, 1))[0]! & 7;
				await reader.read(at, 14 + tail);
				at += 14 + tail;
			} else if ((flags & 0xf0) === 0x20) {
				await reader.read(at, 12);
				at += 12;
			} else {
				throw new Error("Unsupported MPEG pack version");
			}
			hasPack = true;
			continue;
		}
		const length = (await reader.read(at + 4, 2)).readUInt16BE();
		const body = at + 6;
		if (body + length > size || (!length && type !== 0xbe)) {
			throw new Error("Truncated or unbounded MPEG packet");
		}
		if (type === 0xbd || (type >= 0xc0 && type <= 0xef)) hasMedia = true;
		if (type === 0xbe && length) {
			const padding = await reader.read(body, length);
			if (padding.some((byte) => byte !== 0xff)) {
				await writeVideoBytes(file, body, Buffer.alloc(length, 0xff));
			}
		}
		if (type === 0xbc) {
			const map = Buffer.from(await reader.read(at, 6 + length));
			if (cleanProgramMap(map)) await writeVideoBytes(file, at, map);
		}
		at = body + length;
	}
	if (!hasPack || !hasMedia)
		throw new Error("MPEG program stream contains no media");
}
