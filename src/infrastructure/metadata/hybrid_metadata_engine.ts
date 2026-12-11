import path from "node:path";
import { sanitizePdf } from "./pdf_sanitizer";
import type {
	MetadataEnginePort,
	WrittenBy,
} from "../../application/metadata_engine_port";
import type { Result } from "../../common/result";
import type { MetadataEngineError } from "../../domain/exif/exif_errors";
import {
	mintFallbackGrant,
	redeemFallbackGrant,
} from "./native_fallback_authority";
import type {
	NativeMetadataCapabilities,
	NativeMetadataPort,
	NativeSanitizeRequest,
} from "./native_metadata_port";

export class HybridMetadataEngine implements MetadataEnginePort {
	private readonly exiftool: MetadataEnginePort;
	private readonly native: NativeMetadataPort;
	private readonly capabilities: NativeMetadataCapabilities;
	private readonly pdfBinary: string;

	constructor({
		exiftool,
		native,
		pdfDirectory = path.join(process.cwd(), ".starlit-cache", "qpdf"),
	}: {
		exiftool: MetadataEnginePort;
		native: NativeMetadataPort;
		pdfDirectory?: string;
	}) {
		this.exiftool = exiftool;
		this.native = native;
		this.capabilities = native.getCapabilities();
		this.pdfBinary = path.join(
			pdfDirectory,
			process.platform === "win32" ? "qpdf.exe" : "qpdf",
		);
	}

	inspect(
		request: Parameters<MetadataEnginePort["inspect"]>[0],
	): ReturnType<MetadataEnginePort["inspect"]> {
		return this.exiftool.inspect(request);
	}

	async sanitize(
		request: Parameters<MetadataEnginePort["sanitize"]>[0],
	): Promise<Result<{ readonly writtenBy: WrittenBy }, MetadataEngineError>> {
		const extension = path.extname(request.source).toLowerCase();
		if (extension === ".pdf") {
			if (
				!request.destination ||
				path.resolve(request.source) === path.resolve(request.destination)
			) {
				return {
					ok: false,
					error: {
						code: "engine-error",
						detail: "PDF cleanup requires a separate verified stage",
					},
				};
			}
			try {
				await sanitizePdf({
					binary: this.pdfBinary,
					source: request.source,
					destination: request.destination,
					preserveTimestamps: request.preserveTimestamps,
					signal: request.signal,
				});
				return { ok: true, value: { writtenBy: "qpdf" } };
			} catch {
				return {
					ok: false,
					error: {
						code: "engine-error",
						detail: "Could not safely rewrite this PDF",
					},
				};
			}
		}
		if ([".heic", ".heif", ".avif"].includes(extension)) {
			const inspected = await this.exiftool.inspect({
				source: request.source,
				purpose: "display",
			});
			if (!inspected.ok) return inspected;
			if (
				Object.keys(inspected.value.metadata).some((key) =>
					/:(?:HDRHeadroom|HDRGain|HDRGainMapVersion)$/.test(key),
				)
			) {
				return {
					ok: false,
					error: {
						code: "engine-error",
						detail:
							"HDR gain-map metadata is required to preserve this image's brightness. Starlit Exif kept the source.",
						preservesHdr: true,
					},
				};
			}
		}

		if (!this.isNativeCopyCandidate(request)) {
			const viaExiftool = await this.exiftool.sanitize(request);
			if (!viaExiftool.ok) return viaExiftool;
			return { ok: true, value: { writtenBy: "exiftool" } };
		}

		const nativeRequest: NativeSanitizeRequest = request;
		const native = await this.native.sanitize(nativeRequest);
		if (native.ok) return { ok: true, value: { writtenBy: "native" } };

		// Authority comes solely from the library's own proven pre-write safe
		// decline (native_fallback_authority.ts), never a restated table here.
		const grant = mintFallbackGrant(native.error.libraryError);
		if (grant === undefined || !redeemFallbackGrant(grant)) {
			return native;
		}
		const viaExiftool = await this.exiftool.sanitize(request);
		if (!viaExiftool.ok) return viaExiftool;
		return { ok: true, value: { writtenBy: "exiftool" } };
	}

	private isNativeCopyCandidate(
		request: Parameters<MetadataEnginePort["sanitize"]>[0],
	): request is NativeSanitizeRequest {
		if (request.outputMode !== "copy") {
			return false;
		}

		// Defence-in-depth, not the policy: a copy request whose computed
		// destination collides with the source must not be admitted, even though
		// outputMode above is what actually decides eligibility.
		if (
			request.destination === undefined ||
			path.resolve(request.source) === path.resolve(request.destination)
		) {
			return false;
		}

		// The extension identifies the capability (D-01): a copy request is native-eligible
		// only when its source extension matches exactly one registered format's declared
		// extensions. Content never decides eligibility here — no bytes are read before
		// routing — so a misnamed file (e.g. WebP bytes behind a .png extension) is not an
		// app-level decline; it is caught by exifcleaner-node's own pre-write admission
		// check, which the unchanged fallback grant in native_fallback_authority.ts already
		// turns into an ExifTool retry (D-03). An ambiguous table — two formats claiming the
		// same extension — fails closed to ExifTool rather than guessing.
		const extension = path.extname(request.source).toLowerCase();
		if (extension === "") {
			return false;
		}
		const matches = this.capabilities.formats.filter((format) =>
			format.extensions.some(
				(candidateExtension) => candidateExtension.toLowerCase() === extension,
			),
		);
		if (matches.length !== 1) {
			return false;
		}
		const [format] = matches;
		if (format === undefined) {
			return false;
		}
		return (
			format.sanitize &&
			format.detection === "magic" &&
			(!request.preserveOrientation || format.preserves.orientation) &&
			(!request.preserveColorProfile || format.preserves.colorProfile) &&
			(!request.preserveTimestamps || format.preserves.timestamps) &&
			(!request.preserveResolution || format.preserves.resolution)
		);
	}
}
