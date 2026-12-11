# Starlit Exif

Offline metadata cleanup for Windows x64. Starlit Exif 2.0 is a continuation of [Starlit DeskExif 1.0](https://github.com/hfatih/Starlit-DeskExif/releases/tag/v1.0.0), built on the [ExifCleaner](https://github.com/szTheory/exifcleaner) fork with its MIT license and attribution intact.

[Download the portable app or installer](https://github.com/hfatih/Starlit-Exif/releases/latest) · [Türkçe kullanım](docs/starlit-exif.tr.md)

## Use

Open the portable executable or run the installer. Add files and folders by dropping them or using the buttons. **Save as copy** is enabled by default. To confirm a result, select its row and expand the metadata or error details.

| Format | Behavior |
| --- | --- |
| JPEG, PNG, WebP, GIF | Removes metadata while retaining the encoded image. PNG cICP color signaling is treated as presentation data. |
| TIFF | Removes named identifying fields, including the document name and host computer, from each detected image directory. Checks that those fields are absent before accepting the output. Image directories are retained. |
| HEIC, HEIF, AVIF | Uses the upstream native and ExifTool engines with output checks. Files with recognized HDR gain-map fields are refused to preserve their appearance. Files that require the ExifTool fallback can retain an ICC profile. |
| MP4, MOV, M4V, 3GP | Removes container metadata and resets QuickTime creation and modification timestamps. Encoded video and audio are retained. |
| RAW | Tested with CR2, CR3, DNG and RW2. Makes a copy, keeps the camera identifiers needed to decode it and removes supported private tags. Some proprietary manufacturer fields can remain. RAF writes are blocked. |
| PDF | Rewrites the PDF with qpdf and checks page count, structural integrity, and removal of the document information and metadata streams referenced through standard metadata entries. Signed, encrypted, and attachment-bearing PDFs are excluded. Visible content and embedded image metadata are outside document-level cleanup. |

The upstream intake also includes some other ExifTool formats. The Starlit acceptance matrix describes the tested scope. [Format tests](docs/starlit-format-testing.md) · [Upstream format limitations](https://github.com/szTheory/exifcleaner/releases/tag/v4.8.0)

## Build

Use Windows x64, Node 22, Yarn 1.22 and PowerShell 7.

```powershell
corepack yarn install --frozen-lockfile
pwsh -File ./scripts/starlit_qpdf.ps1
corepack yarn typecheck
corepack yarn packwin
```

Maintainer builds follow the `starlit` branch. The `master` branch tracks upstream development so release changes can be reviewed before merging them into Starlit. New upstream releases can also be downloaded directly from the [upstream releases page](https://github.com/szTheory/exifcleaner/releases). See [GitHub’s fork synchronization guide](https://docs.github.com/en/pull-requests/how-tos/work-with-forks/syncing-a-fork).

## Credits

ExifCleaner code and existing test fixtures come from szTheory and its contributors under the repository’s [MIT license](LICENSE). Starlit adds its own branding and changes. Windows builds distribute [ExifTool](https://exiftool.org/), [ExifCleaner’s native engine](https://www.npmjs.com/package/exifcleaner-node), [Electron](https://www.electronjs.org/), and [qpdf](https://github.com/qpdf/qpdf/tree/v12.4.3) with their respective notices.
