import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

type Box = { name: string; body: number; end: number };
const metadataItems = new Set(["Exif", "mime", "uri "]);

function boxes(data: Buffer, start: number, end: number): Box[] {
	const result: Box[] = [];
	for (let offset = start; offset < end;) {
		if (offset + 8 > end) throw new Error("Truncated HEIF box");
		let size = data.readUInt32BE(offset);
		let body = offset + 8;
		if (size === 1) {
			if (body + 8 > end) throw new Error("Truncated HEIF large box");
			size = Number(data.readBigUInt64BE(body));
			body += 8;
		}
		if (size === 0) size = end - offset;
		const limit = offset + size;
		if (!Number.isSafeInteger(limit) || limit < body || limit > end) {
			throw new Error("Invalid HEIF box length");
		}
		result.push({
			name: data.toString("latin1", offset + 4, offset + 8),
			body,
			end: limit,
		});
		offset = limit;
	}
	return result;
}

function unique(list: Box[], name: string, required: true): Box;
function unique(list: Box[], name: string, required: false): Box | undefined;
function unique(list: Box[], name: string, required: boolean): Box | undefined {
	const found = list.filter((box) => box.name === name);
	if (found.length > 1 || (required && found.length !== 1))
		throw new Error("Ambiguous HEIF box " + name);
	return found[0];
}

function reader(data: Buffer, box: Box) {
	let offset = box.body;
	return {
		read(bytes: number) {
			if (bytes < 0 || bytes > 8 || offset + bytes > box.end)
				throw new Error("Truncated HEIF field");
			let value = 0;
			for (let i = 0; i < bytes; i++) value = value * 256 + data[offset++]!;
			if (!Number.isSafeInteger(value))
				throw new Error("HEIF offset exceeds platform limits");
			return value;
		},
		position: () => offset,
	};
}

export async function heifRenderSignature(
	file: string,
	signal?: AbortSignal,
): Promise<string> {
	const handle = await open(file, "r");
	let data: Buffer;
	try {
		const { size } = await handle.stat();
		if (size > 128 * 1024 * 1024)
			throw new Error("HEIF is too large for HDR verification");
		data = await handle.readFile({ signal });
	} finally {
		await handle.close();
	}
	const top = boxes(data, 0, data.length);
	const meta = unique(top, "meta", true);
	if (
		top.some((box) => box.name === "moov" || box.name === "moof") ||
		meta.end - meta.body < 4 ||
		data.readUInt32BE(meta.body) !== 0
	) {
		throw new Error("Unverified HEIF movie or metadata layout");
	}
	const children = boxes(data, meta.body + 4, meta.end);
	const info = unique(children, "iinf", true);
	const infoReader = reader(data, info);
	const infoVersion = infoReader.read(1);
	infoReader.read(3);
	if (infoVersion > 1) throw new Error("Unsupported HEIF item table");
	const declared = infoReader.read(infoVersion === 0 ? 2 : 4);
	const files = boxes(data, infoReader.position(), info.end);
	if (declared !== files.length)
		throw new Error("HEIF item count does not match");
	const imageItems = new Map<number, string>();
	const allIds = new Set<number>();
	for (const entry of files) {
		const field = reader(data, entry);
		const version = field.read(1);
		field.read(3);
		if (entry.name !== "infe" || (version !== 2 && version !== 3))
			throw new Error("Unsupported HEIF item");
		const id = field.read(version === 2 ? 2 : 4);
		if (field.read(2) !== 0 || allIds.has(id))
			throw new Error("Protected or duplicate HEIF item");
		allIds.add(id);
		const type = data.toString(
			"latin1",
			field.position(),
			field.position() + 4,
		);
		field.read(4);
		if (!metadataItems.has(type)) imageItems.set(id, type);
	}
	if (imageItems.size === 0) throw new Error("HEIF has no image items");

	const location = unique(children, "iloc", true);
	const loc = reader(data, location);
	const version = loc.read(1);
	loc.read(3);
	if (version > 2) throw new Error("Unsupported HEIF extent layout");
	const sizes = loc.read(2);
	const offsetBytes = sizes >> 12;
	const lengthBytes = (sizes >> 8) & 15;
	const baseBytes = (sizes >> 4) & 15;
	const indexBytes = version === 0 ? 0 : sizes & 15;
	const count = loc.read(version === 2 ? 4 : 2);
	const idat = unique(children, "idat", false);
	const mdats = top.filter(({ name }) => name === "mdat");
	const signatures = new Map<number, string>();
	for (let i = 0; i < count; i++) {
		signal?.throwIfAborted();
		const id = loc.read(version === 2 ? 4 : 2);
		const method = version === 0 ? 0 : loc.read(2);
		const reference = loc.read(2);
		const base = loc.read(baseBytes);
		const parts = loc.read(2);
		const kind = imageItems.get(id);
		const hash = createHash("sha256");
		for (let part = 0; part < parts; part++) {
			loc.read(indexBytes);
			const offset = loc.read(offsetBytes);
			const length = loc.read(lengthBytes);
			if (!kind) continue;
			const start = base + offset + (method === 1 ? (idat?.body ?? 0) : 0);
			const end = start + length;
			const validRange =
				method === 0
					? mdats.some((box) => start >= box.body && end <= box.end)
					: method === 1 &&
						idat !== undefined &&
						start >= idat.body &&
						end <= idat.end;
			if (
				!validRange ||
				reference !== 0 ||
				length === 0 ||
				!Number.isSafeInteger(end)
			) {
				throw new Error("HEIF image references unsupported data");
			}
			hash.update(data.subarray(start, end));
		}
		if (kind) {
			if (!parts || signatures.has(id))
				throw new Error("HEIF image extent is incomplete");
			signatures.set(id, kind + ":" + hash.digest("hex"));
		}
	}
	if (signatures.size !== imageItems.size)
		throw new Error("HEIF image extent is missing");

	const hash = createHash("sha256");
	const primary = unique(children, "pitm", true);
	const properties = unique(children, "iprp", true);
	hash.update(data.subarray(primary.body, primary.end));
	hash.update(data.subarray(properties.body, properties.end));
	const references = unique(children, "iref", true);
	for (const relation of boxes(data, references.body + 4, references.end)) {
		if (relation.name !== "cdsc") {
			hash.update(relation.name);
			hash.update(data.subarray(relation.body, relation.end));
		}
	}
	hash.update(JSON.stringify([...signatures].sort(([a], [b]) => a - b)));
	return hash.digest("hex");
}
