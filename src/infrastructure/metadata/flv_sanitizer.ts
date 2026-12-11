import { type VideoReader, writeVideoBytes } from "./video_file_tools";

const numericProperties = new Set([
	"duration",
	"filesize",
	"datasize",
	"videosize",
	"audiosize",
	"lasttimestamp",
	"lastkeyframetimestamp",
	"lastkeyframelocation",
	"audiocodecid",
	"videocodecid",
	"audiodatarate",
	"audiosamplerate",
	"audiosamplesize",
	"audiodelay",
	"videodatarate",
	"framerate",
	"width",
	"height",
	"displaywidth",
	"displayheight",
]);
const booleanProperties = new Set([
	"canseektoend",
	"hasaudio",
	"hasvideo",
	"haskeyframes",
	"hasmetadata",
	"stereo",
]);

function requireBytes(bytes: Buffer, at: number, size: number): number {
	if (at + size > bytes.length) throw new Error("Truncated FLV script data");
	return at + size;
}

function stringEnd(bytes: Buffer, at: number, long = false): number {
	const width = long ? 4 : 2;
	const body = requireBytes(bytes, at, width);
	return requireBytes(bytes, body, bytes.readUIntBE(at, width));
}

type Property = { name: string; start: number; value: number; end: number };

function objectProperties(bytes: Buffer, start: number, depth: number) {
	const fields: Property[] = [];
	for (let at = start; at < bytes.length;) {
		const value = stringEnd(bytes, at);
		requireBytes(bytes, value, 1);
		if (value === at + 2 && bytes[value] === 9) {
			return { fields, end: value + 1 };
		}
		const end = amfEnd(bytes, value, depth);
		if (fields.length >= 65536)
			throw new Error("Too many FLV metadata entries");
		fields.push({
			name: bytes.toString("utf8", at + 2, value),
			start: at,
			value,
			end,
		});
		at = end;
	}
	throw new Error("Missing FLV metadata object terminator");
}

function amfEnd(bytes: Buffer, at: number, depth = 0): number {
	if (depth > 20) throw new Error("FLV script nesting too deep");
	const body = requireBytes(bytes, at, 1);
	switch (bytes[at]) {
		case 0:
			return requireBytes(bytes, body, 8);
		case 1:
			return requireBytes(bytes, body, 1);
		case 2:
			return stringEnd(bytes, body);
		case 3:
			return objectProperties(bytes, body, depth + 1).end;
		case 5:
		case 6:
		case 13:
			return body;
		case 7:
			return requireBytes(bytes, body, 2);
		case 8:
			return objectProperties(bytes, requireBytes(bytes, body, 4), depth + 1)
				.end;
		case 10: {
			let end = requireBytes(bytes, body, 4);
			const count = bytes.readUInt32BE(body);
			if (count > bytes.length - end) throw new Error("Invalid FLV array size");
			for (let index = 0; index < count; index++)
				end = amfEnd(bytes, end, depth + 1);
			return end;
		}
		case 11:
			return requireBytes(bytes, body, 10);
		case 12:
		case 15:
			return stringEnd(bytes, body, true);
		case 16:
			return objectProperties(bytes, stringEnd(bytes, body), depth + 1).end;
		default:
			throw new Error("Unsupported AMF0 value in FLV metadata");
	}
}

function keepProperty(bytes: Buffer, field: Property): boolean {
	const name = field.name.toLowerCase();
	const type = bytes[field.value];
	if (numericProperties.has(name)) return type === 0;
	if (booleanProperties.has(name)) return type === 1;
	if (name !== "keyframes") return false;
	if (type !== 3 && type !== 8)
		throw new Error("Unsupported FLV keyframe layout");
	const { fields } = objectProperties(
		bytes,
		field.value + (type === 8 ? 5 : 1),
		0,
	);
	const sizes = new Map<string, number>();
	for (const item of fields) {
		if (
			!["times", "filepositions"].includes(item.name) ||
			sizes.has(item.name) ||
			bytes[item.value] !== 10
		)
			throw new Error("Invalid FLV keyframe index");
		let value = item.value + 5;
		while (value < item.end) {
			if (bytes[value] !== 0) throw new Error("Invalid FLV keyframe entry");
			value += 9;
		}
		sizes.set(item.name, bytes.readUInt32BE(item.value + 1));
	}
	if (sizes.size !== 2 || sizes.get("times") !== sizes.get("filepositions")) {
		throw new Error("Incomplete FLV keyframe index");
	}
	return true;
}

function paddingProperty(length: number): Buffer {
	const field = Buffer.alloc(length);
	// A neutral field fills the reserved bytes so the keyframe offsets stay valid.
	field[1] = 1;
	field[2] = 0x5f;
	if (length === 4) field[3] = 5;
	else if (length === 5) field[3] = 1;
	else if (length <= 65541) {
		field[3] = 2;
		field.writeUInt16BE(length - 6, 4);
	} else {
		field[3] = 12;
		field.writeUInt32BE(length - 8, 4);
	}
	return field;
}

function scrubFlvScript(bytes: Buffer): Buffer | undefined {
	if (bytes[0] !== 2) return;
	let value = stringEnd(bytes, 1);
	let name = bytes.toString("utf8", 3, value);
	if (name === "@setDataFrame" && bytes[value] === 2) {
		const nameStart = value + 3;
		value = stringEnd(bytes, value + 1);
		name = bytes.toString("utf8", nameStart, value);
	}
	if (name === "onXMPData") {
		const type = bytes[value];
		if (type !== 2 && type !== 12 && type !== 15) {
			throw new Error("Unsupported FLV XMP value");
		}
		const end = amfEnd(bytes, value);
		const sanitized = Buffer.from(bytes);
		sanitized.fill(0x20, value + (type === 2 ? 3 : 5), end);
		sanitized.fill(0, end);
		return sanitized;
	}
	// Caption events and other playback scripts have their own time-stamped tags.
	if (name.toLowerCase() !== "onmetadata") return;
	const kind = bytes[value];
	if (kind !== 8 && kind !== 3)
		throw new Error("Unsupported FLV metadata object");
	const start = requireBytes(bytes, value, kind === 8 ? 5 : 1);
	const { fields, end } = objectProperties(bytes, start, 0);
	const kept = fields.filter((field) => keepProperty(bytes, field));
	const recovered =
		end -
		start -
		3 -
		kept.reduce((total, field) => total + field.end - field.start, 0);
	if (!recovered && end === bytes.length) return;
	const head = Buffer.from(bytes.subarray(0, start));
	const hasPaddingField = recovered >= 4;
	if (kind === 8)
		head.writeUInt32BE(kept.length + Number(hasPaddingField), value + 1);
	const output = [
		head,
		...kept.map((field) => bytes.subarray(field.start, field.end)),
	];
	if (hasPaddingField) output.push(paddingProperty(recovered));
	output.push(
		Buffer.from([0, 0, 9]),
		Buffer.alloc(bytes.length - end + (hasPaddingField ? 0 : recovered)),
	);
	return Buffer.concat(output);
}

export async function cleanFlv(
	reader: VideoReader,
	signal?: AbortSignal,
): Promise<void> {
	const { file, size } = reader;
	const header = await reader.read(0, 9);
	if (
		header.toString("ascii", 0, 3) !== "FLV" ||
		header[3] !== 1 ||
		header[4]! & 0xfa
	) {
		throw new Error("Unrecognized FLV header");
	}
	let offset = header.readUInt32BE(5);
	if (offset < 9 || (await reader.read(offset, 4)).readUInt32BE() !== 0) {
		throw new Error("Invalid FLV data offset");
	}
	offset += 4;
	let hasMedia = false;
	while (offset < size) {
		signal?.throwIfAborted();
		const tag = await reader.read(offset, 11);
		const type = tag[0]! & 0x1f;
		const length = tag.readUIntBE(1, 3);
		const body = offset + 11;
		if (
			tag[0]! & 0xe0 ||
			tag.readUIntBE(8, 3) !== 0 ||
			(await reader.read(body + length, 4)).readUInt32BE() !== length + 11
		) {
			throw new Error("Filtered or malformed FLV tag");
		}
		if (type === 8 || type === 9) hasMedia = true;
		if (type === 18) {
			const output = scrubFlvScript(await reader.read(body, length));
			if (output) await writeVideoBytes(file, body, output);
		}
		offset = body + length + 4;
	}
	if (!hasMedia) throw new Error("FLV contains no audio or video");
}
