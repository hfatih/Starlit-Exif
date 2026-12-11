import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
	copyFile,
	mkdtemp,
	rm,
	stat,
	utimes,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type ObjectMap = { [key: string]: Json };

function asObject(value: Json | undefined): ObjectMap {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("Invalid PDF structure");
	}
	return value;
}

function visit(
	value: Json,
	matches: (key: string, child: Json) => boolean,
	remove = false,
): boolean {
	if (value === null || typeof value !== "object") return false;
	if (Array.isArray(value)) {
		return remove
			? value.map((child) => visit(child, matches, true)).some(Boolean)
			: value.some((child) => visit(child, matches));
	}
	let found = false;
	for (const [key, child] of Object.entries(value)) {
		if (matches(key, child)) {
			if (!remove) return true;
			delete value[key];
			found = true;
		} else if (visit(child, matches, remove)) {
			if (!remove) return true;
			found = true;
		}
	}
	return found;
}

export async function sanitizePdf({
	binary,
	source,
	destination,
	preserveTimestamps,
	signal,
}: {
	binary: string;
	source: string;
	destination: string;
	preserveTimestamps: boolean;
	signal?: AbortSignal | undefined;
}): Promise<void> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "starlit-pdf-"));
	try {
		const run = async (...args: string[]) =>
			(
				await execute(binary, args, {
					cwd: dir,
					windowsHide: true,
					signal,
					timeout: 180_000,
					maxBuffer: 64 * 1024 * 1024,
				})
			).stdout;
		const inspect = async (file: string) => {
			const data = asObject(
				JSON.parse(
					await run(
						"--json",
						"--json-key=qpdf",
						"--json-key=encrypt",
						"--json-key=attachments",
						file,
					),
				) as Json,
			);
			const qpdf = data["qpdf"];
			if (!Array.isArray(qpdf) || qpdf.length !== 2)
				throw new Error("Invalid PDF inspection");
			return { data, header: asObject(qpdf[0]), objects: asObject(qpdf[1]) };
		};
		const absolute = path.resolve(source);
		const info = preserveTimestamps ? await stat(absolute) : undefined;
		const original = await inspect(absolute);
		if (
			asObject(original.data["encrypt"])["encrypted"] === true ||
			Object.keys(asObject(original.data["attachments"])).length > 0 ||
			visit(
				original.objects,
				(key, child) =>
					key === "/ByteRange" ||
					key === "/EmbeddedFiles" ||
					((key === "/Type" || key === "/FT") &&
						(child === "/Sig" || child === "/EmbeddedFile")),
			)
		) {
			throw new Error(
				"Encrypted, signed, or attachment-bearing PDFs are unsupported",
			);
		}
		const trailerObject = asObject(original.objects["trailer"]);
		const trailer = asObject(trailerObject["value"]);
		delete trailer["/Info"];
		delete trailer["/ID"];

		const changes: ObjectMap = { trailer: trailerObject };
		for (const [key, object] of Object.entries(original.objects)) {
			if (
				key !== "trailer" &&
				visit(object, (name) => name === "/Metadata", true)
			) {
				changes[key] = object;
			}
		}
		await writeFile(
			path.join(dir, "patch.json"),
			JSON.stringify({
				qpdf: [original.header, changes],
			}),
			{ signal },
		);
		const output = path.join(dir, "output.pdf");
		await run(absolute, "--update-from-json=patch.json", output);
		await run("--check", output);
		if (
			(await run("--show-npages", absolute)) !==
			(await run("--show-npages", output))
		) {
			throw new Error("PDF page count changed");
		}
		const cleaned = await inspect(output);
		const finalTrailer = asObject(
			asObject(cleaned.objects["trailer"])["value"],
		);
		if (
			"/Info" in finalTrailer ||
			visit(
				cleaned.objects,
				(key, child) =>
					key === "/Metadata" || (key === "/Type" && child === "/Metadata"),
			)
		) {
			throw new Error("PDF document metadata remains");
		}
		if (info) await utimes(output, info.atime, info.mtime);
		signal?.throwIfAborted();
		await copyFile(output, destination, constants.COPYFILE_EXCL);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
