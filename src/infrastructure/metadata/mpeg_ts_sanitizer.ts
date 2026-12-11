import { AvchdVideo } from "./avchd_video";
import {
	descriptors,
	mpegCrc32,
	scrubCopyrightDescriptor,
} from "./mpeg_systems";
import { type VideoReader, writeVideoBytes } from "./video_file_tools";

type Region = { fileOffset: number; size: number };

class SectionReader {
	private readonly buffer = Buffer.alloc(4096);
	private regions: Region[] = [];
	private used = 0;
	private end = 3;
	private previousCounter = -1;

	async push(
		bytes: Buffer,
		offset: number,
		starts: boolean,
		counter: number,
		visit: (section: Buffer, regions: Region[]) => Promise<void>,
		clearOrphan?: (bytes: Buffer, offset: number) => Promise<void>,
	) {
		if (this.used && counter !== ((this.previousCounter + 1) & 15)) {
			throw new Error("Discontinuous MPEG metadata section");
		}
		this.previousCounter = counter;
		const pointer = starts ? 1 + bytes[0]! : bytes.length;
		if (pointer > bytes.length) throw new Error("Invalid MPEG section pointer");
		let at = starts ? 1 : 0;
		for (; at < pointer && this.used;) {
			at += await this.copyPart(bytes, at, pointer, offset, visit);
		}
		// A clipped recording may start in the middle of a service/event section.
		if (at < pointer)
			await clearOrphan?.(bytes.subarray(at, pointer), offset + at);
		if (!starts) return;
		if (this.used) throw new Error("Incomplete MPEG metadata section");
		for (
			at = pointer;
			at < bytes.length && (this.used || bytes[at] !== 0xff);
		) {
			at += await this.copyPart(bytes, at, bytes.length, offset, visit);
		}
	}

	private async copyPart(
		bytes: Buffer,
		at: number,
		limit: number,
		fileOffset: number,
		visit: (section: Buffer, regions: Region[]) => Promise<void>,
	): Promise<number> {
		const take = Math.min(this.end - this.used, limit - at);
		bytes.copy(this.buffer, this.used, at, at + take);
		this.regions.push({ fileOffset: fileOffset + at, size: take });
		this.used += take;
		if (this.used === 3) {
			this.end = 3 + (this.buffer.readUInt16BE(1) & 0x0fff);
			if (this.end > this.buffer.length)
				throw new Error("Invalid MPEG metadata section length");
		}
		if (this.used === this.end) {
			await visit(this.buffer.subarray(0, this.end), this.regions);
			this.used = 0;
			this.end = 3;
			this.regions = [];
		}
		return take;
	}

	get isIncomplete(): boolean {
		return this.used !== 0;
	}
}

function descriptorText(bytes: Buffer, start: number, end: number) {
	const next = start + 1 + bytes[start]!;
	if (start >= end || next > end)
		throw new Error("Truncated MPEG service text");
	bytes.fill(0x20, start + 1, next);
	return next;
}

function scrubServiceText(section: Buffer, end: number): boolean {
	if (end < 11) throw new Error("Short MPEG service table");
	let changed = false;
	for (let at = 11; at < end;) {
		if (at + 5 > end) throw new Error("Truncated MPEG service record");
		const next = at + 5 + (section.readUInt16BE(at + 3) & 0x0fff);
		if (next > end) throw new Error("Invalid MPEG service record");
		descriptors(section, at + 5, next, (tag, start, stop) => {
			if (tag === 0x48) {
				const provider = descriptorText(section, start + 3, stop);
				if (descriptorText(section, provider, stop) !== stop)
					throw new Error("Invalid MPEG service text");
				changed = true;
			} else if (tag === 0x5d) {
				for (let field = start + 2; field < stop;) {
					const provider = descriptorText(section, field + 3, stop);
					field = descriptorText(section, provider, stop);
				}
				changed = true;
			}
		});
		at = next;
	}
	return changed;
}

function scrubEventText(section: Buffer, end: number): boolean {
	if (end < 14) throw new Error("Short MPEG event table");
	let changed = false;
	for (let at = 14; at < end;) {
		if (at + 12 > end) throw new Error("Truncated MPEG event record");
		const next = at + 12 + (section.readUInt16BE(at + 10) & 0x0fff);
		if (next > end) throw new Error("Invalid MPEG event record");
		descriptors(section, at + 12, next, (tag, start, stop) => {
			if (tag === 0x4d) {
				const text = descriptorText(section, start + 5, stop);
				if (descriptorText(section, text, stop) !== stop)
					throw new Error("Invalid MPEG event text");
				changed = true;
			} else if (tag === 0x4e) {
				const itemStart = start + 7;
				const itemEnd = itemStart + section[itemStart - 1]!;
				if (itemStart > stop || itemEnd >= stop)
					throw new Error("Invalid MPEG extended event text");
				for (let item = itemStart; item < itemEnd;) {
					const description = descriptorText(section, item, itemEnd);
					item = descriptorText(section, description, itemEnd);
				}
				if (descriptorText(section, itemEnd, stop) !== stop)
					throw new Error("Invalid MPEG extended event text");
				changed = true;
			}
		});
		at = next;
	}
	return changed;
}

async function packetLayout(reader: VideoReader) {
	const probe = await reader.read(0, Math.min(reader.size, 192 * 8));
	for (const size of [188, 192]) {
		const sync = size - 188;
		if (
			reader.size % size === 0 &&
			reader.size >= size * 3 &&
			[0, 1, 2].every((index) => probe[sync + index * size] === 0x47)
		) {
			return { size, sync };
		}
	}
	throw new Error("Unsupported or incomplete MPEG transport packets");
}

export async function cleanMpegTransport(
	reader: VideoReader,
	signal?: AbortSignal,
): Promise<void> {
	const layout = await packetLayout(reader);
	const sections = new Map<number, SectionReader>([
		[0, new SectionReader()],
		[0x11, new SectionReader()],
		[0x12, new SectionReader()],
	]);
	const programMaps = new Set<number>();
	const video = new Map<number, AvchdVideo>();
	let hasMedia = false;
	let hasProgram = false;
	const visitTable = async (
		pid: number,
		section: Buffer,
		regions: Region[],
	) => {
		const id = section[0]!;
		const service = pid === 0x11 && (id === 0x42 || id === 0x46);
		const event = pid === 0x12 && id >= 0x4e && id <= 0x6f;
		const pat = pid === 0 && id === 0;
		const pmt = programMaps.has(pid) && id === 2;
		if (!service && !event && !pat && !pmt) return;
		const end = section.length - 4;
		if (end < 8 || mpegCrc32(section) !== 0)
			throw new Error("Invalid MPEG metadata CRC");
		if (pat) {
			if ((end - 8) % 4) throw new Error("Invalid MPEG association table");
			for (let at = 8; at < end; at += 4) {
				if (!section.readUInt16BE(at)) continue;
				const mapPid = section.readUInt16BE(at + 2) & 0x1fff;
				if (!sections.has(mapPid)) sections.set(mapPid, new SectionReader());
				programMaps.add(mapPid);
			}
			return;
		}
		let changed = service
			? scrubServiceText(section, end)
			: event && scrubEventText(section, end);
		if (pmt) {
			if (end < 12) throw new Error("Short MPEG program map");
			hasProgram = true;
			const clear = (tag: number, start: number, stop: number) => {
				if (scrubCopyrightDescriptor(section, tag, start, stop)) changed = true;
			};
			let at = 12 + (section.readUInt16BE(10) & 0x0fff);
			if (at > end) throw new Error("Truncated MPEG program descriptors");
			descriptors(section, 12, at, clear);
			while (at < end) {
				if (at + 5 > end)
					throw new Error("Truncated MPEG elementary stream list");
				const streamPid = section.readUInt16BE(at + 1) & 0x1fff;
				const next = at + 5 + (section.readUInt16BE(at + 3) & 0x0fff);
				if (next > end) throw new Error("Truncated MPEG stream descriptors");
				descriptors(section, at + 5, next, clear);
				if (layout.sync && section[at] === 0x1b && !video.has(streamPid)) {
					video.set(streamPid, new AvchdVideo(reader.file));
				}
				at = next;
			}
		}
		if (!changed) return;
		section.writeUInt32BE(mpegCrc32(section.subarray(0, end)), end);
		let at = 0;
		for (const { fileOffset, size } of regions) {
			await writeVideoBytes(
				reader.file,
				fileOffset,
				section.subarray(at, at + size),
			);
			at += size;
		}
	};

	const chunkBytes = layout.size * 2048;
	const stuffing = Buffer.alloc(184, 0xff);
	const clearStuffing = async (bytes: Buffer, offset: number) => {
		if (bytes.some((byte) => byte !== 0xff)) {
			await writeVideoBytes(
				reader.file,
				offset,
				stuffing.subarray(0, bytes.length),
			);
		}
	};
	for (let offset = 0; offset < reader.size; offset += chunkBytes) {
		signal?.throwIfAborted();
		const chunk = await reader.read(
			offset,
			Math.min(chunkBytes, reader.size - offset),
		);
		for (let at = layout.sync; at < chunk.length; at += layout.size) {
			const packet = chunk.subarray(at, at + 188);
			if (packet[0] !== 0x47) throw new Error("MPEG transport sync lost");
			const pid = packet.readUInt16BE(1) & 0x1fff;
			const control = packet[3]! & 0x30;
			if (!control) throw new Error("Invalid MPEG adaptation field");
			if (!(control & 0x10)) continue;
			const start = control & 0x20 ? 5 + packet[4]! : 4;
			if (start >= 188) throw new Error("Invalid MPEG payload offset");
			const starts = !!(packet[1]! & 0x40);
			const payload = packet.subarray(start);
			const fileOffset = offset + at + start;
			const counter = packet[3]! & 15;
			const table = sections.get(pid);
			const camera = video.get(pid);
			if (table || camera) {
				if (packet[1]! & 0x80 || packet[3]! & 0xc0) {
					throw new Error("Damaged or scrambled MPEG metadata");
				}
				if (table) {
					await table.push(
						payload,
						fileOffset,
						starts,
						counter,
						(section, regions) => visitTable(pid, section, regions),
						pid === 0x11 || pid === 0x12 ? clearStuffing : undefined,
					);
				}
				if (camera) await camera.push(payload, fileOffset, starts, counter);
			}
			if (pid === 0x1fff) await clearStuffing(payload, fileOffset);
			if (
				pid >= 0x20 &&
				pid < 0x1fff &&
				starts &&
				payload.length >= 4 &&
				payload.readUIntBE(0, 3) === 1
			)
				hasMedia = true;
		}
	}
	if (!hasMedia || !hasProgram)
		throw new Error("MPEG transport stream contains no verified program");
	if (sections.get(0x11)?.isIncomplete || sections.get(0x12)?.isIncomplete) {
		throw new Error("Incomplete MPEG service or event table");
	}
	for (const camera of video.values()) await camera.finish();
}
