// Pure domain logic — generates collision-free output paths for save-as-copy mode.
// No I/O dependencies: uses pure string manipulation for path operations.

interface GenerateCleanedPathParams {
	filePath: string;
	exists: (candidate: string) => boolean;
}

export function generateCleanedPath({
	filePath,
	exists,
}: GenerateCleanedPathParams): string {
	// Find the last separator (supports both / and \)
	const lastSep = Math.max(
		filePath.lastIndexOf("/"),
		filePath.lastIndexOf("\\"),
	);
	const dir = lastSep >= 0 ? filePath.slice(0, lastSep) : "";
	const filename = lastSep >= 0 ? filePath.slice(lastSep + 1) : filePath;

	// Find extension (last dot in filename)
	const dotIndex = filename.lastIndexOf(".");
	const base = dotIndex > 0 ? filename.slice(0, dotIndex) : filename;
	const ext = dotIndex > 0 ? filename.slice(dotIndex) : "";

	const sep = lastSep >= 0 ? filePath[lastSep] : "/";
	const prefix = lastSep >= 0 ? `${dir}${sep}` : "";

	function candidateFor(suffix: string): string {
		// Leave room for the suffix under a 255-byte filename component limit.
		const encoder = new TextEncoder();
		const budget = 240 - encoder.encode(suffix + ext).length;
		let used = 0;
		let shortened = "";
		for (const character of base) {
			used += encoder.encode(character).length;
			if (used > budget) break;
			shortened += character;
		}
		return prefix + shortened + suffix + ext;
	}
	let candidate = candidateFor("_cleaned");
	let counter = 2;
	while (exists(candidate)) {
		candidate = candidateFor(`_cleaned_${counter}`);
		counter++;
	}
	return candidate;
}
