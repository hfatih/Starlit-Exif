import { readFile } from "node:fs/promises";
import path from "node:path";
import { ExiftoolProcess } from "../../src/infrastructure/exiftool/ExiftoolProcess";
import { ExifToolAdapter } from "../../src/infrastructure/exiftool/exiftool_adapter";
import { HybridMetadataEngine } from "../../src/infrastructure/metadata/hybrid_metadata_engine";
import { NativeMetadataAdapter } from "../../src/infrastructure/metadata/native_metadata_adapter";
import { VerifyGeneratedOutputQuery } from "../../src/application/queries/verify_generated_output_query";

const base = process.argv[2];
if (!base) throw new Error("Expected the format fixture manifest");
const files = JSON.parse(await readFile(base, "utf8")) as Array<{
	name: string;
	source: string;
	destination: string;
	reject?: boolean;
	leakCheck?: boolean;
}>;

const processHandle = new ExiftoolProcess({
	binPath: path.resolve(
		".resources",
		process.platform === "win32" ? "win/bin/exiftool.exe" : "nix/bin/exiftool",
	),
});
const exiftool = new ExifToolAdapter({ process: processHandle });
const engine = new HybridMetadataEngine({
	exiftool,
	native: new NativeMetadataAdapter(),
});
const verify = new VerifyGeneratedOutputQuery({ metadataEngine: engine });
const options = {
	preserveOrientation: true,
	preserveColorProfile: true,
	preserveResolution: false,
	preserveTimestamps: false,
};
let failures = 0;
await processHandle.open();
try {
	for (const item of files) {
		try {
			const result = await engine.sanitize({
				source: item.source,
				destination: item.destination,
				outputMode: "copy",
				...options,
			});
			if (item.reject) {
				if (
					result.ok ||
					result.error.code !== "engine-error" ||
					!result.error.detail.includes("HDR")
				) {
					throw new Error("Expected HDR preservation refusal");
				}
			} else {
				if (!result.ok) throw new Error(JSON.stringify(result.error));
				const verified = await verify.execute({
					generatedPath: item.destination,
					...(item.leakCheck
						? {
								copyModeLeakCheck: {
									...options,
									demand: "required",
									writtenBy: result.value.writtenBy,
								},
							}
						: {}),
				});
				if (!verified.ok) throw new Error(JSON.stringify(verified.error));
			}
			console.log("PASS application:", item.name);
		} catch (error) {
			failures++;
			console.error(
				"FAIL application:",
				item.name,
				error instanceof Error ? error.message : error,
			);
		}
	}
} finally {
	await processHandle.close();
}
if (failures) process.exitCode = 1;
