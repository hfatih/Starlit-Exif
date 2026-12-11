import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { createFixtureDir } from "../helpers/fixture_copier";
import { createProcessingDriver } from "../helpers/processing_driver";
import {
	closePackagedApp,
	launchPackagedApp,
} from "./helpers/packaged_launcher";
import { generateCleanedPath } from "../../src/domain/files/cleaned_path";

const samples = process.env["STARLIT_FORMAT_FIXTURES"];

test("Starlit packaged app accepts real AVI, WMV, RAF and Apple HDR HEIC images", async () => {
	test.skip(
		!samples,
		"Run fetch_v21_formats.ps1 and set STARLIT_FORMAT_FIXTURES",
	);
	const { dir, cleanup } = createFixtureDir();
	const context = await launchPackagedApp();
	try {
		const files = [
			"filedoesitbetter.avi",
			"real.wmv",
			"Fujifilm-X-T4.RAF",
			"iphone_13_pro_max.HEIC",
			"iphone_15_pro.heic",
			"iphone15-ios18.heic",
		].map((name) => {
			const file = path.join(dir, name);
			copyFileSync(path.join(samples!, name), file);
			return file;
		});
		const digest = (file: string) =>
			createHash("sha256").update(readFileSync(file)).digest("hex");
		const before = files.map(digest);
		const driver = createProcessingDriver(context);
		await driver.setSaveAsCopy(true);
		await driver.submitFiles(files);
		await driver.waitForTerminal({
			expectedFiles: files.length,
			timeout: 90_000,
		});
		expect(await driver.terminalRowCounts()).toEqual({
			total: files.length,
			complete: files.length,
			error: 0,
		});
		for (const filePath of files) {
			const output = generateCleanedPath({ filePath, exists: () => false });
			expect(readFileSync(output).byteLength).toBeGreaterThan(0);
		}
		expect(files.map(digest)).toEqual(before);
	} finally {
		try {
			await closePackagedApp(context);
		} finally {
			cleanup();
		}
	}
});
