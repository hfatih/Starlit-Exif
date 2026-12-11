import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ExifToolAdapter } from "../../src/infrastructure/exiftool/exiftool_adapter";
import { ExiftoolProcess } from "../../src/infrastructure/exiftool/ExiftoolProcess";
import { assertDirEffect, snapshotDir } from "../helpers/dir_effect";
import {
	retainedPrivateTags,
	gpsKeys,
	findSentinels,
	readTiffGroupedTags,
	readSingleStrip,
} from "../helpers/tiff_probe";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(__dirname, "../e2e/fixtures/multipage.tif");
const EXIFTOOL_PATH =
	process.platform === "win32"
		? path.resolve(__dirname, "../../.resources/win/bin/exiftool.exe")
		: path.resolve(__dirname, "../../.resources/nix/bin/exiftool");

const ALL_SENTINELS = [
	"ZZP51-PAGE1-DESC",
	"ZZP51-PAGE1-SOFT",
	"ZZP51-PAGE1-ARTIST",
	"ZZP51-PAGE1-COPY",
	"ZZP51-PAGE2-DESC",
	"ZZP51-PAGE2-SOFT",
	"ZZP51-PAGE2-ARTIST",
	"ZZP51-PAGE2-COPY",
];
describe("multi-page TIFF privacy", () => {
	const temporaryDirs: string[] = [];

	afterEach(() => {
		for (const dir of temporaryDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("cleans both pages without changing their image strips", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tiff-multipage-"));
		temporaryDirs.push(dir);
		const source = path.join(dir, "multipage.tif");
		fs.copyFileSync(FIXTURE, source);
		const destination = path.join(dir, "multipage-cleaned.tif");
		const before = snapshotDir(dir);

		const process = new ExiftoolProcess({ binPath: EXIFTOOL_PATH });
		const exiftool = new ExifToolAdapter({ process });
		await process.open();
		try {
			const result = await exiftool.sanitize({
				source,
				destination,
				outputMode: "copy",
				preserveOrientation: true,
				preserveColorProfile: true,
				preserveResolution: false,
				preserveTimestamps: false,
			});
			expect(result).toEqual({ ok: true, value: { writtenBy: "exiftool" } });
		} finally {
			await process.close();
		}

		const after = snapshotDir(dir);
		assertDirEffect(before, after, {
			added: [path.basename(destination)],
			modified: [],
			removed: [],
			unchanged: ["multipage.tif"],
		});

		const tags = readTiffGroupedTags(destination, EXIFTOOL_PATH);

		expect(retainedPrivateTags(tags, "IFD0")).toEqual([]);
		expect(gpsKeys(tags)).toEqual([]);
		expect(retainedPrivateTags(tags, "IFD1")).toEqual([]);
		expect(findSentinels(destination, ALL_SENTINELS)).toEqual([]);

		const pristineIfd0Strip = readSingleStrip(FIXTURE, "IFD0", EXIFTOOL_PATH);
		const pristineIfd1Strip = readSingleStrip(FIXTURE, "IFD1", EXIFTOOL_PATH);
		const outputIfd0Strip = readSingleStrip(destination, "IFD0", EXIFTOOL_PATH);
		const outputIfd1Strip = readSingleStrip(destination, "IFD1", EXIFTOOL_PATH);
		expect(outputIfd0Strip.bytes.equals(pristineIfd0Strip.bytes)).toBe(true);
		expect(outputIfd1Strip.bytes.equals(pristineIfd1Strip.bytes)).toBe(true);
	});
});
