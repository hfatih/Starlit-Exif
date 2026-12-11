import { constants } from "node:fs";
import { copyFile, open, type FileHandle } from "node:fs/promises";
import { crc32 } from "node:zlib";
import {
	writeVerifiedCopy,
	type VerifiedCopyRequest,
} from "./exiftool_file_tools";

const ebml = {
	header: 0x1a45dfa3,
	docType: 0x4282,
	segment: 0x18538067,
	seekHead: 0x114d9b74,
	seek: 0x4dbb,
	seekId: 0x53ab,
	seekPosition: 0x53ac,
	info: 0x1549a966,
	tracks: 0x1654ae6b,
	cluster: 0x1f43b675,
	cues: 0x1c53bb6b,
	tags: 0x1254c367,
	attachments: 0x1941a469,
	chapters: 0x1043a770,
	signatureSlot: 0x1b538667,
	crc: 0xbf,
	void: 0xec,
};

const segmentChildren = new Set([
	ebml.seekHead,
	ebml.info,
	ebml.tracks,
	ebml.cluster,
	ebml.cues,
	ebml.tags,
	ebml.attachments,
	ebml.chapters,
]);

// Only walk metadata masters. Codec setup, blocks, cue records and attached
// payloads are opaque, including the fonts that ASS subtitles may need.
const metadataChildren = new Map([
	[ebml.info, new Set([0x7ba9, 0x4461])], // Title, DateUTC
	[0xae, new Set([0x536e, 0x258688])], // TrackEntry: Name, CodecName
	[0x61a7, new Set([0x467e])], // AttachedFile: FileDescription
	[0x45b9, new Set([0x4520])], // EditionEntry: EditionDisplay
	[0xb6, new Set([0x80])], // ChapterAtom: ChapterDisplay
]);
const metadataMasters = new Map([
	[ebml.tracks, new Set([0xae])],
	[ebml.attachments, new Set([0x61a7])],
	[ebml.chapters, new Set([0x45b9])],
	[0x45b9, new Set([0xb6])],
	[0xb6, new Set([0xb6])],
]);

type Element = {
	id: number;
	start: number;
	body: number;
	end: number;
	unknown: boolean;
};
type Checksum = { parent: Element; field: Element };
type Seek = { element: Element; targetId: number; targetOffset: number };

const blockSize = 64 * 1024;
const zeros = Buffer.alloc(blockSize);

function vintWidth(first: number): number {
	if (!first) throw new Error("Invalid EBML variable-length integer");
	return Math.clz32(first) - 23;
}

class EbmlReader {
	private readonly buffer = Buffer.alloc(blockSize);
	private bufferStart = -1;
	private bufferEnd = -1;

	constructor(
		readonly file: FileHandle,
		readonly size: number,
	) {}

	async bytes(start: number, length: number): Promise<Buffer> {
		if (start < this.bufferStart || start + length > this.bufferEnd) {
			const { bytesRead } = await this.file.read(
				this.buffer,
				0,
				Math.min(this.buffer.length, this.size - start),
				start,
			);
			this.bufferStart = start;
			this.bufferEnd = start + bytesRead;
		}
		if (start + length > this.bufferEnd) throw new Error("Truncated EBML");
		const pos = start - this.bufferStart;
		return this.buffer.subarray(pos, pos + length);
	}

	async element(start: number, limit: number): Promise<Element> {
		const header = await this.bytes(start, Math.min(12, limit - start));
		const idWidth = vintWidth(header[0]!);
		if (idWidth > 4 || idWidth >= header.length)
			throw new Error("Invalid EBML ID");
		const sizeWidth = vintWidth(header[idWidth]!);
		const headerSize = idWidth + sizeWidth;
		if (headerSize > header.length) throw new Error("Truncated EBML size");
		const marker = 1 << (8 - sizeWidth);
		let size = BigInt(header[idWidth]! ^ marker);
		for (let index = idWidth + 1; index < headerSize; index++) {
			size = (size << 8n) | BigInt(header[index]!);
		}
		const body = start + headerSize;
		const unknown = size === (1n << BigInt(7 * sizeWidth)) - 1n;
		if (!unknown && size > BigInt(limit - body)) {
			throw new Error("EBML element exceeds its parent");
		}
		return {
			id: header.readUIntBE(0, idWidth),
			start,
			body,
			end: unknown ? limit : body + Number(size),
			unknown,
		};
	}

	async *children(parent: Element): AsyncGenerator<Element> {
		for (let start = parent.body; start < parent.end;) {
			const child = await this.element(start, parent.end);
			if (child.unknown)
				throw new Error("Unsupported unknown-sized EBML element");
			yield child;
			start = child.end;
		}
	}

	async uint(element: Element, maxWidth = 8): Promise<number> {
		const size = element.end - element.body;
		if (size < 1 || size > maxWidth)
			throw new Error("Invalid EBML integer width");
		const bytes = await this.bytes(element.body, size);
		let value = 0;
		for (const octet of bytes) value = value * 256 + octet;
		if (!Number.isSafeInteger(value)) throw new Error("EBML integer too large");
		return value;
	}
}

function recordChecksum(
	checksums: Checksum[],
	parent: Element,
	field: Element,
) {
	if (field.end - field.body !== 4) throw new Error("Invalid EBML CRC-32");
	checksums.push({ parent, field });
}

async function scanMetadata(
	reader: EbmlReader,
	parent: Element,
	removals: Element[],
	checksums: Checksum[],
	signal?: AbortSignal,
	depth = 0,
) {
	if (depth > 32) throw new Error("Unexpected chapter nesting");
	const before = removals.length;
	let checksum: Element | undefined;
	for await (const child of reader.children(parent)) {
		signal?.throwIfAborted();
		if (child.id === ebml.crc) {
			if (checksum) throw new Error("Duplicate EBML CRC-32");
			checksum = child;
		} else if (
			metadataChildren.get(parent.id)?.has(child.id) ||
			child.id === ebml.void
		) {
			removals.push(child);
		} else if (metadataMasters.get(parent.id)?.has(child.id)) {
			await scanMetadata(reader, child, removals, checksums, signal, depth + 1);
		}
	}
	if (checksum && removals.length > before)
		recordChecksum(checksums, parent, checksum);
}

async function readSeekHead(reader: EbmlReader, head: Element) {
	const entries: Seek[] = [];
	const padding: Element[] = [];
	let checksum: Element | undefined;
	for await (const element of reader.children(head)) {
		if (element.id === ebml.crc) {
			if (checksum) throw new Error("Duplicate seek-head CRC-32");
			checksum = element;
		} else if (element.id === ebml.void) {
			padding.push(element);
		} else if (element.id === ebml.seek) {
			let targetId: number | undefined;
			let targetOffset: number | undefined;
			for await (const field of reader.children(element)) {
				if (field.id === ebml.seekId) targetId = await reader.uint(field, 4);
				if (field.id === ebml.seekPosition)
					targetOffset = await reader.uint(field);
			}
			if (targetId === undefined || targetOffset === undefined) {
				throw new Error("Incomplete EBML seek entry");
			}
			entries.push({ element, targetId, targetOffset });
		}
	}
	return { head, entries, padding, checksum };
}

async function endOfUnknownCluster(
	reader: EbmlReader,
	cluster: Element,
	signal?: AbortSignal,
) {
	// A streamed Cluster ends at the next known sibling, never by searching payload bytes.
	let start = cluster.body;
	while (start < cluster.end) {
		signal?.throwIfAborted();
		const child = await reader.element(start, cluster.end);
		if (segmentChildren.has(child.id)) return start;
		if (
			child.unknown ||
			child.id === ebml.header ||
			child.id === ebml.segment ||
			child.id === ebml.signatureSlot
		) {
			throw new Error("Unrecognized streamed EBML layout");
		}
		start = child.end;
	}
	return start;
}

async function inspectEbml(
	reader: EbmlReader,
	kind: ".mkv" | ".webm",
	signal?: AbortSignal,
) {
	const header = await reader.element(0, reader.size);
	if (header.id !== ebml.header || header.unknown)
		throw new Error("Missing EBML header");
	const expected = kind === ".webm" ? "webm" : "matroska";
	let docType: string | undefined;
	for await (const child of reader.children(header)) {
		if (child.id !== ebml.docType) continue;
		if (docType || child.end - child.body !== expected.length)
			throw new Error("Invalid EBML DocType");
		docType = (await reader.bytes(child.body, expected.length)).toString(
			"ascii",
		);
	}
	if (docType !== expected)
		throw new Error("EBML DocType does not match the file extension");

	const removals: Element[] = [];
	const checksums: Checksum[] = [];
	let start = header.end;
	let segment = await reader.element(start, reader.size);
	while (segment.id === ebml.void && !segment.unknown) {
		removals.push(segment);
		start = segment.end;
		segment = await reader.element(start, reader.size);
	}
	if (segment.id !== ebml.segment) throw new Error("Missing EBML Segment");
	const seekHeads: Awaited<ReturnType<typeof readSeekHead>>[] = [];
	const observed = new Set<number>();
	let segmentCrc: Element | undefined;

	for (start = segment.body; start < segment.end;) {
		signal?.throwIfAborted();
		const child = await reader.element(start, segment.end);
		if (
			child.id === ebml.header ||
			child.id === ebml.segment ||
			child.id === ebml.signatureSlot ||
			(child.unknown && child.id !== ebml.cluster)
		) {
			throw new Error("Unsupported EBML Segment layout");
		}
		observed.add(child.id);
		if (child.id === ebml.tags || child.id === ebml.void) removals.push(child);
		if (child.id === ebml.crc) {
			if (segmentCrc) throw new Error("Duplicate Segment CRC-32");
			segmentCrc = child;
		}
		if (child.id === ebml.seekHead)
			seekHeads.push(await readSeekHead(reader, child));
		if (child.id === ebml.info || metadataMasters.has(child.id)) {
			await scanMetadata(reader, child, removals, checksums, signal);
		}
		start = child.unknown
			? await endOfUnknownCluster(reader, child, signal)
			: child.end;
	}
	if (![ebml.info, ebml.tracks, ebml.cluster].every((id) => observed.has(id))) {
		throw new Error("EBML media headers or clusters are missing");
	}
	if (seekHeads.length > 2)
		throw new Error("Unexpected number of EBML seek heads");
	const gone = new Set<number>();
	const live = ({ targetId, targetOffset }: Seek) =>
		targetId !== ebml.tags &&
		!(targetId === ebml.seekHead && gone.has(targetOffset));
	// A second SeekHead may index the first. Remove emptied heads and their references.
	for (const _ of seekHeads) {
		for (const { head, entries } of seekHeads) {
			if (!entries.some(live)) gone.add(head.start - segment.body);
		}
	}
	for (const { head, entries, padding, checksum } of seekHeads) {
		if (gone.has(head.start - segment.body)) {
			removals.push(head);
		} else {
			const deleted = entries.filter((entry) => !live(entry));
			removals.push(...padding, ...deleted.map((entry) => entry.element));
			if (checksum && (deleted.length || padding.length)) {
				recordChecksum(checksums, head, checksum);
			}
		}
	}
	if (segmentCrc && removals.some((item) => item.start >= segment.body)) {
		recordChecksum(checksums, segment, segmentCrc);
	}
	for (start = segment.end; start < reader.size;) {
		const trailing = await reader.element(start, reader.size);
		if (trailing.id !== ebml.void || trailing.unknown)
			throw new Error("Unexpected EBML trailing data");
		removals.push(trailing);
		start = trailing.end;
	}
	return { removals, checksums };
}

async function write(file: FileHandle, buffer: Buffer, at: number) {
	if (
		(await file.write(buffer, 0, buffer.length, at)).bytesWritten !==
		buffer.length
	) {
		throw new Error("Incomplete EBML metadata write");
	}
}

async function erase(file: FileHandle, element: Element, signal?: AbortSignal) {
	let body = element.body;
	if (element.id !== ebml.void) {
		const total = element.end - element.start;
		let width = 1;
		while (BigInt(total - 1 - width) >= (1n << BigInt(width * 7)) - 1n) width++;
		const header = Buffer.alloc(1 + width);
		header[0] = ebml.void;
		let size = BigInt(total - header.length) | (1n << BigInt(width * 7));
		for (let index = width; index >= 1; index--) {
			header[index] = Number(size & 0xffn);
			size >>= 8n;
		}
		await write(file, header, element.start);
		body = element.start + header.length;
	}
	for (let at = body; at < element.end; at += zeros.length) {
		signal?.throwIfAborted();
		await write(
			file,
			zeros.subarray(0, Math.min(zeros.length, element.end - at)),
			at,
		);
	}
}

async function updateChecksum(
	file: FileHandle,
	{ parent, field }: Checksum,
	signal?: AbortSignal,
) {
	let checksum = 0;
	const buffer = Buffer.alloc(blockSize);
	for (const [start, end] of [
		[parent.body, field.start],
		[field.end, parent.end],
	] as const) {
		for (let at = start; at < end; at += blockSize) {
			signal?.throwIfAborted();
			const size = Math.min(blockSize, end - at);
			if ((await file.read(buffer, 0, size, at)).bytesRead !== size)
				throw new Error("Truncated CRC-32 region");
			checksum = crc32(buffer.subarray(0, size), checksum);
		}
	}
	const value = Buffer.alloc(4);
	value.writeUInt32LE(checksum);
	await write(file, value, field.body);
}

export async function sanitizeEbmlVideo(
	request: VerifiedCopyRequest & { kind: ".mkv" | ".webm" },
): Promise<void> {
	await writeVerifiedCopy(request, async (stage, source) => {
		request.signal?.throwIfAborted();
		await copyFile(source, stage, constants.COPYFILE_EXCL);
		const file = await open(stage, "r+");
		try {
			const { size } = await file.stat();
			const reader = new EbmlReader(file, size);
			const { removals, checksums } = await inspectEbml(
				reader,
				request.kind,
				request.signal,
			);
			// Constant-size Void elements leave every media packet and index offset in place.
			for (const element of removals)
				await erase(file, element, request.signal);
			for (const checksum of checksums)
				await updateChecksum(file, checksum, request.signal);
		} finally {
			await file.close();
		}
	});
}
