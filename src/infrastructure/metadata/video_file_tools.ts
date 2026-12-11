import { constants } from "node:fs";
import { copyFile, open, type FileHandle } from "node:fs/promises";
import {
	writeVerifiedCopy,
	type VerifiedCopyRequest,
} from "./exiftool_file_tools";

export async function readVideoBytes(
	file: FileHandle,
	offset: number,
	length: number,
): Promise<Buffer> {
	const bytes = Buffer.alloc(length);
	if ((await file.read(bytes, 0, length, offset)).bytesRead !== length) {
		throw new Error("Truncated video container");
	}
	return bytes;
}

export async function writeVideoBytes(
	file: FileHandle,
	offset: number,
	bytes: Buffer,
): Promise<void> {
	if (
		(await file.write(bytes, 0, bytes.length, offset)).bytesWritten !==
		bytes.length
	) {
		throw new Error("Incomplete video metadata write");
	}
}

export class VideoReader {
	private window = Buffer.alloc(0);
	private start = 0;

	constructor(
		readonly file: FileHandle,
		readonly size: number,
	) {}

	async read(offset: number, length: number): Promise<Buffer> {
		if (offset + length > this.size)
			throw new Error("Truncated video container");
		if (
			offset < this.start ||
			offset + length > this.start + this.window.length
		) {
			this.start = offset;
			this.window = await readVideoBytes(
				this.file,
				offset,
				Math.min(this.size - offset, Math.max(length, 65536)),
			);
		}
		return this.window.subarray(
			offset - this.start,
			offset - this.start + length,
		);
	}
}

export async function editVerifiedVideoCopy(
	request: VerifiedCopyRequest,
	edit: (reader: VideoReader, signal?: AbortSignal) => Promise<void>,
): Promise<void> {
	await writeVerifiedCopy(request, async (stage, original) => {
		request.signal?.throwIfAborted();
		await copyFile(original, stage, constants.COPYFILE_EXCL);
		const file = await open(stage, "r+");
		try {
			await edit(
				new VideoReader(file, (await file.stat()).size),
				request.signal,
			);
		} finally {
			await file.close();
		}
	});
}
