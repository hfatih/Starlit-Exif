import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import {
	groupAndTagOf,
	RAW_IDENTIFYING_TAG_DELETES,
} from "../../domain/exif/exif";
import {
	exiftoolFile,
	rewriteExiftoolCopy,
	type FileSanitizeRequest,
} from "./exiftool_file_tools";

const forbidden = new Set([
	...RAW_IDENTIFYING_TAG_DELETES.map((arg) =>
		arg.slice(arg.indexOf(":") + 1, -1),
	),
	"Comment",
	"DocumentName",
	"HostComputer",
	"ImageUniqueID",
	"CameraOwnerName",
]);

async function sensorSignature(
	file: string,
	signal?: AbortSignal,
): Promise<string> {
	const handle = await open(file, "r");
	try {
		const header = Buffer.alloc(108);
		const { size } = await handle.stat();
		if (
			(await handle.read(header, 0, header.length, 0)).bytesRead !==
				header.length ||
			header.toString("ascii", 0, 16) !== "FUJIFILMCCD-RAW "
		) {
			throw new Error("Unrecognized Fujifilm RAW layout");
		}
		const jpegOffset = header.readUInt32BE(84);
		const jpegSize = header.readUInt32BE(88);
		const sensorMetadataOffset = header.readUInt32BE(92);
		const sensorMetadataSize = header.readUInt32BE(96);
		const sensorOffset = header.readUInt32BE(100);
		const sensorSize = header.readUInt32BE(104);
		if (
			jpegOffset < header.length ||
			jpegSize === 0 ||
			sensorMetadataOffset < jpegOffset + jpegSize ||
			sensorMetadataSize === 0 ||
			sensorOffset < sensorMetadataOffset + sensorMetadataSize ||
			sensorSize === 0 ||
			sensorOffset + sensorSize !== size
		) {
			throw new Error("RAF image sections could not be verified");
		}
		const hash = createHash("sha256").update(
			String(sensorMetadataSize) + ":" + String(sensorSize) + ":",
		);
		for (const [start, length] of [
			[sensorMetadataOffset, sensorMetadataSize],
			[sensorOffset, sensorSize],
		] as const) {
			for await (const chunk of createReadStream(file, {
				start,
				end: start + length - 1,
				signal,
			})) {
				hash.update(chunk as Buffer);
			}
		}
		return hash.digest("hex");
	} finally {
		await handle.close();
	}
}

async function inspect(
	binary: string,
	file: string,
	signal?: AbortSignal,
): Promise<Record<string, unknown>> {
	const output = JSON.parse(
		(
			await exiftoolFile(
				binary,
				["-j", "-s", "-n", "-G1:2:4", "-a", file],
				signal,
			)
		).toString("utf8"),
	) as Record<string, unknown>[];
	if (!output[0] || output.length !== 1)
		throw new Error("RAF metadata could not be read");
	return output[0];
}

export async function sanitizeRaf(request: FileSanitizeRequest): Promise<void> {
	const { exiftool, signal } = request;
	await rewriteExiftoolCopy(request, async (stage, source) => {
		const before = await sensorSignature(source, signal);
		const metadata = await inspect(exiftool, source, signal);
		const args = [
			"-XMP:all=",
			"-IPTC:all=",
			"-GPS:all=",
			"-Comment=",
			...RAW_IDENTIFYING_TAG_DELETES,
		];
		for (const directory of ["IFD0", "IFD1", "ExifIFD"]) {
			for (const name of [
				"Artist",
				"ImageDescription",
				"Copyright",
				"DocumentName",
				"HostComputer",
				"Software",
				"ModifyDate",
				"ImageUniqueID",
				"CameraOwnerName",
			]) {
				args.push("-" + directory + ":" + name + "=");
			}
		}
		// ExifTool will not delete the permanent Fuji field. Overwrite its identifying value only when it exists.
		if (
			Object.keys(metadata).some(
				(key) =>
					key.startsWith("FujiFilm:") && key.endsWith(":InternalSerialNumber"),
			)
		) {
			args.push("-FujiFilm:InternalSerialNumber#=0");
		}
		await exiftoolFile(exiftool, [...args, "-o", stage, source], signal);
		if ((await sensorSignature(stage, signal)) !== before)
			throw new Error("RAF sensor bytes changed");
		const cleaned = await inspect(exiftool, stage, signal);
		for (const [key, value] of Object.entries(cleaned)) {
			const field = groupAndTagOf({ key });
			if (!field) continue;
			if (
				field.group1 === "GPS" ||
				field.group1.startsWith("XMP-") ||
				field.group1 === "IPTC" ||
				(field.tag !== "InternalSerialNumber" && forbidden.has(field.tag)) ||
				(field.tag === "InternalSerialNumber" && value !== 0 && value !== "0")
			) {
				throw new Error("Identifying RAF metadata remains");
			}
		}
	});
}
