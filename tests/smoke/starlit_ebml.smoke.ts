import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateCleanedPath } from "../../src/domain/files/cleaned_path";
import { createFixtureDir } from "../helpers/fixture_copier";
import { createProcessingDriver } from "../helpers/processing_driver";
import {
	closePackagedApp,
	launchPackagedApp,
} from "./helpers/packaged_launcher";

const samples = process.env["STARLIT_EBML_FIXTURES"];
const marker = Buffer.from("StarlitPrivateEBML5912");

test("Starlit cleans MKV and WebM through verified copy and overwrite", async () => {
	test.skip(!samples, "Prepare the real MKV and WebM acceptance files");
	const { dir, cleanup } = createFixtureDir();
	const context = await launchPackagedApp();
	try {
		const sources = ["private.mkv", "private.webm"].map((name) => {
			const source = path.join(dir, name);
			copyFileSync(path.join(samples!, name), source);
			return source;
		});
		const snapshot = (file: string) =>
			createHash("sha256").update(readFileSync(file)).digest("hex");
		const hashes = sources.map(snapshot);
		const driver = createProcessingDriver(context);
		await driver.setSaveAsCopy(true);
		await driver.submitFiles(sources);
		await driver.waitForTerminal({ expectedFiles: 2 });
		expect(await driver.terminalRowCounts()).toEqual({
			total: 2,
			complete: 2,
			error: 0,
		});
		for (const source of sources) {
			const output = generateCleanedPath({
				filePath: source,
				exists: () => false,
			});
			const original = readFileSync(source);
			const cleaned = readFileSync(output);
			expect(original.includes(marker)).toBe(true);
			expect(cleaned.includes(marker)).toBe(false);
			expect(cleaned.length).toBe(original.length);
		}
		expect(sources.map(snapshot)).toEqual(hashes);

		const overwrite = path.join(dir, "overwrite.webm");
		copyFileSync(path.join(samples!, "private.webm"), overwrite);
		const damaged = path.join(dir, "truncated.mkv");
		writeFileSync(damaged, readFileSync(sources[0]!).subarray(0, 512));
		const damagedHash = snapshot(damaged);
		await driver.setSaveAsCopy(false);
		await driver.submitFiles([overwrite, damaged]);
		await driver.waitForTerminal({ expectedFiles: 4 });
		expect(await driver.terminalRowCounts()).toEqual({
			total: 4,
			complete: 3,
			error: 1,
		});
		expect(snapshot(damaged)).toBe(damagedHash);
		expect(readFileSync(overwrite).includes(marker)).toBe(false);
	} finally {
		try {
			await closePackagedApp(context);
		} finally {
			cleanup();
		}
	}
});
