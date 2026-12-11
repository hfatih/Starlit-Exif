import { constants } from "node:fs";
import {
	copyFile,
	mkdtemp,
	open,
	rm,
	stat,
	utimes,
	type FileHandle,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

type Scrub = { start: number; body: number; end: number; replacement: Buffer };
type ContainerKind = ".avi" | ".wmv";

const metadataChunks = new Set([
	"IDIT",
	"strn",
	"DISP",
	"_PMX",
	"XMP_",
	"exif",
	"JUNK",
	"PAD ",
]);
const junk = Buffer.from("JUNK");

// ASF GUIDs below use the on-disk byte order.
const asf = {
	header: "3026b2758e66cf11a6d900aa0062ce6c",
	data: "3626b2758e66cf11a6d900aa0062ce6c",
	headerExtension: "b503bf5f2ea9cf118ee300c00c205365",
	fileProperties: "a1dcab8c47a9cf118ee400c00c205365",
	padding: "74d40618dfca0945a4ba9aabcb96aae8",
};
const asfMetadata = new Set([
	"3326b2758e66cf11a6d900aa0062ce6c", // Content Description
	"40a4d0d207e3d21197f000a0c95ea850", // Extended Content Description
	"eacbf8c5af5b77488467aa8c44fa4cca", // Metadata
	"941c23449894d149a1411d134e457054", // Metadata Library
	"cbcf7abea997e8429c71999491e3afac", // XMP
	"fab3112223bdd211b4b700a0c955fc6e", // Content Branding
	asf.padding,
]);
const asfProtected = new Set([
	"fbb3112223bdd211b4b700a0c955fc6e", // Content Encryption
	"14e68a292226174cb935dae07ee9289c", // Extended Content Encryption
	"338505438169e6499b74ad12cb86d58c", // Advanced Content Encryption
	"fcb3112223bdd211b4b700a0c955fc6e", // Digital Signature
]);
const asfPadding = Buffer.from(asf.padding, "hex");
const zero = Buffer.alloc(64 * 1024);

async function readAt(
	file: FileHandle,
	position: number,
	size: number,
): Promise<Buffer> {
	const data = Buffer.alloc(size);
	if ((await file.read(data, 0, size, position)).bytesRead !== size) {
		throw new Error("Truncated video container");
	}
	return data;
}

async function writeAt(
	file: FileHandle,
	position: number,
	buffer: Buffer,
): Promise<void> {
	if (
		buffer.length &&
		(await file.write(buffer, 0, buffer.length, position)).bytesWritten !==
			buffer.length
	) {
		throw new Error("Could not write the video metadata region");
	}
}

async function inspectAvi(
	file: FileHandle,
	size: number,
	signal?: AbortSignal,
): Promise<Scrub[]> {
	const edits: Scrub[] = [];
	let hasStreams = false;
	let hasData = false;

	async function inspectChunks(start: number, end: number, depth: number) {
		if (depth > 16) throw new Error("Unexpected AVI nesting");
		for (let offset = start; offset < end;) {
			signal?.throwIfAborted();
			const chunk = await readAt(file, offset, 8);
			const type = chunk.toString("latin1", 0, 4);
			const length = chunk.readUInt32LE(4);
			const body = offset + 8;
			const next = body + length + (length & 1);
			if (next > end) throw new Error("AVI chunk runs beyond its parent");
			if (type === "LIST") {
				if (length < 4) throw new Error("Invalid AVI list");
				const list = (await readAt(file, body, 4)).toString("latin1");
				if (list === "INFO") {
					edits.push({ start: offset, body, end: next, replacement: junk });
				} else if (list === "movi") {
					hasData = true;
				} else {
					if (list === "hdrl") hasStreams = true;
					await inspectChunks(body + 4, body + length, depth + 1);
				}
			} else if (metadataChunks.has(type)) {
				edits.push({ start: offset, body, end: next, replacement: junk });
			}
			offset = next;
		}
	}

	for (let start = 0; start < size;) {
		const header = await readAt(file, start, 12);
		const name = header.toString("latin1", 8, 12);
		const length = header.readUInt32LE(4);
		const end = start + 8 + length;
		if (
			header.toString("latin1", 0, 4) !== "RIFF" ||
			name !== (start === 0 ? "AVI " : "AVIX") ||
			length < 4 ||
			end > size
		) {
			throw new Error("Unsupported AVI layout or trailing data");
		}
		await inspectChunks(start + 12, end, 0);
		start = end + (length & 1);
		if (start > size) throw new Error("Missing AVI segment padding");
	}
	if (!hasStreams || !hasData)
		throw new Error("AVI stream headers or media data are missing");
	return edits;
}

async function readAsfObject(file: FileHandle, start: number, limit: number) {
	const header = await readAt(file, start, 24);
	const length = header.readBigUInt64LE(16);
	if (length < 24n || length > BigInt(limit - start))
		throw new Error("Invalid ASF object length");
	return {
		kind: header.toString("hex", 0, 16),
		body: start + 24,
		end: start + Number(length),
	};
}

async function inspectAsf(
	file: FileHandle,
	size: number,
	signal?: AbortSignal,
): Promise<Scrub[]> {
	const header = await readAsfObject(file, 0, size);
	if (
		header.kind !== asf.header ||
		header.end < 30 ||
		(await readAsfObject(file, header.end, size)).kind !== asf.data
	) {
		throw new Error("Not a complete ASF file");
	}
	const count = (await readAt(file, 24, 4)).readUInt32LE();
	const edits: Scrub[] = [];
	let hasProperties = false;

	async function inspectObjects(
		start: number,
		limit: number,
		extension: boolean,
	) {
		let total = 0;
		for (let position = start; position < limit;) {
			signal?.throwIfAborted();
			const object = await readAsfObject(file, position, limit);
			const { kind, body, end } = object;
			if (asfProtected.has(kind))
				throw new Error("Protected ASF files cannot be cleaned");
			if (asfMetadata.has(kind)) {
				edits.push({ start: position, body, end, replacement: asfPadding });
			} else if (kind === asf.headerExtension && !extension) {
				if (end - body < 22) throw new Error("Truncated ASF header extension");
				const length = (await readAt(file, body + 18, 4)).readUInt32LE();
				if (body + 22 + length !== end)
					throw new Error("Invalid ASF extension length");
				await inspectObjects(body + 22, end, true);
			} else if (kind === asf.fileProperties && !extension) {
				if (end - body < 80 || hasProperties)
					throw new Error("Invalid ASF file properties");
				hasProperties = true;
				// FILETIME follows the 16-byte file ID and the 8-byte file size.
				edits.push({
					start: body + 24,
					body: body + 24,
					end: body + 32,
					replacement: Buffer.alloc(0),
				});
			}
			position = end;
			total++;
		}
		return total;
	}

	let packets = false;
	for (let position = header.end; position < size;) {
		signal?.throwIfAborted();
		const { kind, body, end } = await readAsfObject(file, position, size);
		if (kind === asf.data) {
			if (packets || end - body < 26)
				throw new Error("Invalid ASF data object");
			packets = true;
		} else if (asfMetadata.has(kind)) {
			edits.push({ start: position, body, end, replacement: asfPadding });
		} else if (asfProtected.has(kind)) {
			throw new Error("Protected ASF files cannot be cleaned");
		}
		position = end;
	}
	if (!packets) throw new Error("ASF media data is missing");

	if (
		(await inspectObjects(30, header.end, false)) !== count ||
		!hasProperties
	) {
		throw new Error("ASF header is incomplete");
	}
	return edits;
}

export async function sanitizeLegacyVideo({
	source,
	destination,
	kind,
	preserveTimestamps,
	signal,
}: {
	source: string;
	destination: string;
	kind: ContainerKind;
	preserveTimestamps: boolean;
	signal?: AbortSignal | undefined;
}): Promise<void> {
	const directory = await mkdtemp(path.join(os.tmpdir(), "starlit-video-"));
	const stage = path.join(directory, "result" + kind);
	try {
		const sourceStats = await stat(source);
		await copyFile(source, stage, constants.COPYFILE_EXCL);
		const file = await open(stage, "r+");
		try {
			const { size } = await file.stat();
			if (size !== sourceStats.size)
				throw new Error("Video changed while copying");
			const patches =
				kind === ".avi"
					? await inspectAvi(file, size, signal)
					: await inspectAsf(file, size, signal);
			// Change only recognized metadata headers and their data. Constant lengths keep every packet and index offset.
			for (const patch of patches) {
				await writeAt(file, patch.start, patch.replacement);
				for (
					let offset = patch.body;
					offset < patch.end;
					offset += zero.length
				) {
					signal?.throwIfAborted();
					await writeAt(
						file,
						offset,
						zero.subarray(0, Math.min(zero.length, patch.end - offset)),
					);
				}
			}
		} finally {
			await file.close();
		}
		if (preserveTimestamps)
			await utimes(stage, sourceStats.atime, sourceStats.mtime);
		signal?.throwIfAborted();
		await copyFile(stage, destination, constants.COPYFILE_EXCL);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
