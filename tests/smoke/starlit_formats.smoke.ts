import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createFixtureDir } from "../helpers/fixture_copier";
import { createProcessingDriver } from "../helpers/processing_driver";
import { findSentinels, readSingleStrip } from "../helpers/tiff_probe";
import {
	closePackagedApp,
	launchPackagedApp,
} from "./helpers/packaged_launcher";

test("Starlit packaged app opens and cleans both TIFF pages, a video and a PDF", async () => {
	const context = await launchPackagedApp();
	const { dir, copyFixture, cleanup } = createFixtureDir();
	const driver = createProcessingDriver(context);
	try {
		expect(await context.window.title()).toBe("Starlit Exif");
		const tiff = copyFixture("multipage.tif");
		const movie = copyFixture("sample.mp4");
		const pdf = copyFixture("starlit-doc.pdf");
		const sources = [tiff, movie, pdf];
		const before = sources.map((file) => readFileSync(file));
		await driver.setSaveAsCopy(true);
		await driver.submitFiles(sources);
		await driver.waitForTerminal({ expectedFiles: sources.length });
		expect(await driver.terminalRowCounts()).toEqual({
			total: 3,
			complete: 3,
			error: 0,
		});
		const cleanedTiff = path.join(dir, "multipage_cleaned.tif");
		expect(findSentinels(cleanedTiff, ["ZZP51-"])).toEqual([]);
		for (const group of ["IFD0", "IFD1"]) {
			expect(
				readSingleStrip(cleanedTiff, group, context.exiftoolPath).bytes,
			).toEqual(readSingleStrip(tiff, group, context.exiftoolPath).bytes);
		}
		const cleanedPdf = readFileSync(
			path.join(dir, "starlit-doc_cleaned.pdf"),
			"latin1",
		);
		expect(cleanedPdf.match(/startxref/g)).toHaveLength(1);
		expect(cleanedPdf).not.toContain("StarlitReleasePDFMetadataProbe");
		expect(sources.map((file) => readFileSync(file))).toEqual(before);
	} finally {
		cleanup();
		await closePackagedApp(context);
	}
});
