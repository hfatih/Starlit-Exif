import { groupAndTagOf } from "./exif";

const privateTags = new Set([
	"Artist",
	"CameraSerialNumber",
	"Copyright",
	"DateTimeOriginal",
	"DocumentName",
	"HostComputer",
	"ImageDescription",
	"Make",
	"Model",
	"ModifyDate",
	"PageName",
	"Rating",
	"RatingPercent",
	"Software",
	"XPAuthor",
	"XPComment",
	"XPKeywords",
	"XPSubject",
	"XPTitle",
]);

export const TIFF_PRIVATE_READ_ARGS = [
	"-G1:2:4",
	...Array.from(privateTags, (tag) => "-" + tag),
];

export function tiffPrivateTagNames(record: Record<string, unknown>): string[] {
	const matches = new Set<string>();
	for (const key of Object.keys(record)) {
		const group = groupAndTagOf({ key });
		if (
			group &&
			/^(?:IFD\d+|SubIFD\d*)$/.test(group.group1) &&
			privateTags.has(group.tag)
		) {
			matches.add(group.group1 + ":" + group.tag);
		}
	}
	return [...matches].sort();
}
