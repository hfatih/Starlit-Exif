const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
	let crc = byte << 24;
	for (let bit = 0; bit < 8; bit++) {
		crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
	}
	return crc >>> 0;
});

export function mpegCrc32(bytes: Buffer): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ byte) & 0xff]!) >>> 0;
	}
	return crc;
}

export function descriptors(
	bytes: Buffer,
	start: number,
	end: number,
	visit: (tag: number, start: number, end: number) => void,
): void {
	if (start > end || end > bytes.length)
		throw new Error("Invalid MPEG descriptor loop");
	for (let at = start; at < end;) {
		if (end - at < 2 || at + 2 + bytes[at + 1]! > end) {
			throw new Error("Truncated MPEG descriptor");
		}
		const next = at + 2 + bytes[at + 1]!;
		visit(bytes[at]!, at, next);
		at = next;
	}
}

export function scrubCopyrightDescriptor(
	bytes: Buffer,
	tag: number,
	start: number,
	end: number,
): boolean {
	if (tag !== 0x0d) return false;
	if (end - start < 6) throw new Error("Truncated MPEG copyright descriptor");
	// Identifier and its private extension are descriptive fields.
	bytes.fill(0, start + 2, end);
	return true;
}
