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

const samples = process.env["STARLIT_MPEG_FLV_FIXTURES"];
const marker = Buffer.from("StarlitPrivateStream6374");
const mdpm = Buffer.from("17ee8c60f84d11d98cd60800200c9a664d44504d", "hex");

test("Starlit cleans real FLV, MPEG-PS, DVB and AVCHD sources", async () => {
	test.skip(!samples, "Prepare the real FLV and MPEG acceptance files");
	const { dir, cleanup } = createFixtureDir();
	const context = await launchPackagedApp();
	try {
		const sources = [
			"private.flv",
			"private.mpeg",
			"disc-subtitles.mpg",
			"broadcast-subtitles.ts",
			"canon.mts",
		].map((name) => {
			const target = path.join(dir, name);
			copyFileSync(path.join(samples!, name), target);
			return target;
		});
		const digest = (file: string) =>
			createHash("sha256").update(readFileSync(file)).digest("hex");
		const before = sources.map(digest);
		const driver = createProcessingDriver(context);
		await driver.setSaveAsCopy(true);
		await driver.submitFiles(sources);
		await driver.waitForTerminal({
			expectedFiles: sources.length,
			timeout: 90_000,
		});
		expect(await driver.terminalRowCounts()).toEqual({
			total: sources.length,
			complete: sources.length,
			error: 0,
		});
		for (const source of sources) {
			const original = readFileSync(source);
			const output = readFileSync(
				generateCleanedPath({ filePath: source, exists: () => false }),
			);
			const sentinel = source.endsWith(".mts") ? mdpm : marker;
			expect(original.includes(sentinel)).toBe(true);
			expect(output.includes(sentinel)).toBe(false);
			expect(output.length).toBe(original.length);
		}
		expect(sources.map(digest)).toEqual(before);

		const overwrite = path.join(dir, "overwrite.m2ts");
		const broken = path.join(dir, "truncated.ts");
		copyFileSync(path.join(samples!, "canon.mts"), overwrite);
		writeFileSync(
			broken,
			readFileSync(path.join(samples!, "broadcast-subtitles.ts")).subarray(
				0,
				7521,
			),
		);
		const brokenHash = digest(broken);
		await driver.setSaveAsCopy(false);
		await driver.submitFiles([overwrite, broken]);
		await driver.waitForTerminal({
			expectedFiles: sources.length + 2,
			timeout: 90_000,
		});
		expect(await driver.terminalRowCounts()).toEqual({
			total: sources.length + 2,
			complete: sources.length + 1,
			error: 1,
		});
		expect(readFileSync(overwrite).includes(mdpm)).toBe(false);
		expect(digest(broken)).toBe(brokenHash);
	} finally {
		try {
			await closePackagedApp(context);
		} finally {
			cleanup();
		}
	}
});
