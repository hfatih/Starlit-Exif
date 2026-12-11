import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export type VerifiedCopyRequest = {
	source: string;
	destination: string;
	preserveTimestamps: boolean;
	signal?: AbortSignal | undefined;
};

export type FileSanitizeRequest = VerifiedCopyRequest & { exiftool: string };

export async function exiftoolFile(
	binary: string,
	args: string[],
	signal?: AbortSignal,
): Promise<Buffer> {
	return (
		await execute(
			binary,
			["-config", "", "-charset", "filename=UTF8", ...args],
			{
				windowsHide: true,
				encoding: "buffer",
				timeout: 180_000,
				maxBuffer: 16 * 1024 * 1024,
				signal,
				env: { ...process.env, LC_ALL: "C" },
			},
		)
	).stdout;
}

export async function writeVerifiedCopy(
	request: VerifiedCopyRequest,
	convert: (stage: string, source: string) => Promise<void>,
): Promise<void> {
	const temp = await mkdtemp(path.join(os.tmpdir(), "starlit-exif-"));
	try {
		const original = path.resolve(request.source);
		const before = await stat(original);
		const stage = path.join(
			temp,
			"result" + path.extname(original).toLowerCase(),
		);
		await convert(stage, original);
		const after = await stat(original);
		if (
			before.size !== after.size ||
			before.ctimeMs !== after.ctimeMs ||
			before.mtimeMs !== after.mtimeMs ||
			before.ino !== after.ino
		) {
			throw new Error("Source changed during verification");
		}
		if (request.preserveTimestamps)
			await utimes(stage, before.atime, before.mtime);
		request.signal?.throwIfAborted();
		await copyFile(stage, request.destination, constants.COPYFILE_EXCL);
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}
