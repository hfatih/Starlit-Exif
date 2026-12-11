import path from "node:path";
import { sanitizeAppleHdr } from "../../src/infrastructure/metadata/apple_hdr_sanitizer";

const source = process.argv[2];
const destination = process.argv[3];
if (!source || !destination)
	throw new Error("Expected original and cleaned HEIC files");
await sanitizeAppleHdr({
	exiftool: path.resolve(
		".resources",
		process.platform === "win32" ? "win/bin/exiftool.exe" : "nix/bin/exiftool",
	),
	source,
	destination,
	preserveTimestamps: false,
});
