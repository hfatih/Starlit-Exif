import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
	exiftoolFile,
	rewriteExiftoolCopy,
	type FileSanitizeRequest,
} from "./exiftool_file_tools";
import { heifRenderSignature } from "./heif_render_signature";

const makerNoteHeader = Buffer.from("4170706c6520694f530000014d4d", "hex");
const appleTags = new Map([
	[0x01, 9],
	[0x21, 10],
	[0x30, 10],
]);

function minimumAppleNote(original: Buffer): Buffer {
	if (
		!original.subarray(0, 14).equals(makerNoteHeader) ||
		original.length < 16
	) {
		throw new Error("Unknown Apple MakerNote layout");
	}
	const count = original.readUInt16BE(14);
	if (16 + count * 12 + 4 > original.length)
		throw new Error("Truncated Apple MakerNote");
	const found = new Map<number, Buffer>();
	for (let i = 0; i < count; i++) {
		const start = 16 + i * 12;
		const tag = original.readUInt16BE(start);
		const type = appleTags.get(tag);
		if (type === undefined) continue;
		if (
			found.has(tag) ||
			original.readUInt16BE(start + 2) !== type ||
			original.readUInt32BE(start + 4) !== 1
		) {
			throw new Error("Malformed Apple HDR rendering field");
		}
		if (type === 9) {
			found.set(tag, original.subarray(start + 8, start + 12));
		} else {
			const index = original.readUInt32BE(start + 8);
			if (
				index + 8 > original.length ||
				original.readInt32BE(index + 4) === 0
			) {
				throw new Error("Invalid Apple HDR rational");
			}
			found.set(tag, original.subarray(index, index + 8));
		}
	}
	if (!found.has(0x01) || !found.has(0x21))
		throw new Error("Apple HDR rendering metadata is incomplete");
	const result = Buffer.alloc(16 + found.size * 12 + 4 + (found.size - 1) * 8);
	makerNoteHeader.copy(result);
	result.writeUInt16BE(found.size, 14);
	let entry = 16;
	let data = 16 + found.size * 12 + 4;
	for (const [tag, value] of [...found].sort(
		([left], [right]) => left - right,
	)) {
		result.writeUInt16BE(tag, entry);
		result.writeUInt16BE(appleTags.get(tag)!, entry + 2);
		result.writeUInt32BE(1, entry + 4);
		if (value.length === 4) value.copy(result, entry + 8);
		else {
			result.writeUInt32BE(data, entry + 8);
			value.copy(result, data);
			data += value.length;
		}
		entry += 12;
	}
	return result;
}

function donorTiff(note: Buffer): Buffer {
	const header = Buffer.from(
		"4d4d002a00000008000187690004000000010000001a000000000001927c0007000000000000002c00000000",
		"hex",
	);
	header.writeUInt32BE(note.length, 32);
	return Buffer.concat([header, note]);
}

export async function sanitizeAppleHdr(
	request: FileSanitizeRequest,
): Promise<void> {
	const { exiftool, signal } = request;
	await rewriteExiftoolCopy(request, async (stage, source) => {
		const image = await heifRenderSignature(source, signal);
		const original = await exiftoolFile(
			exiftool,
			["-b", "-MakerNotes", source],
			signal,
		);
		const note = minimumAppleNote(original);
		const xmpHdrArgs = [
			"-n",
			"-s3",
			"-a",
			"-HDRGainMapVersion",
			"-HDRGainMapHeadroom",
		];
		const hdrXmp = await exiftoolFile(
			exiftool,
			[...xmpHdrArgs, source],
			signal,
		);
		const donor = path.join(path.dirname(stage), "hdr-only.tif");
		await writeFile(donor, donorTiff(note), { signal });
		await exiftoolFile(
			exiftool,
			[
				"-all=",
				"--ICC_Profile:all",
				"-TagsFromFile",
				"@",
				"-Orientation",
				"-TagsFromFile",
				donor,
				"-MakerNotes",
				"-o",
				stage,
				source,
			],
			signal,
		);
		const rewritten = await exiftoolFile(
			exiftool,
			["-b", "-MakerNotes", stage],
			signal,
		);
		if (
			!rewritten.equals(note) ||
			!(await exiftoolFile(exiftool, [...xmpHdrArgs, stage], signal)).equals(
				hdrXmp,
			) ||
			(await heifRenderSignature(stage, signal)) !== image
		) {
			throw new Error("Apple HDR rendering could not be verified");
		}
	});
}
