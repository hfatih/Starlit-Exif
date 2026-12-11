<div align="center">
  <img src="src/renderer/assets/starlit-exif.png" alt="Starlit Exif logo" width="88" height="88">
  <h1>Starlit Exif</h1>
  <p><strong>Clean metadata from photos, video, camera RAW and PDFs before you share them.</strong></p>
  <p>Built on ExifCleaner and reworked by Starlit. File processing runs locally on Windows.</p>
  <p>
    <a href="https://github.com/hfatih/Starlit-Exif/releases/latest"><strong>Download for Windows</strong></a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#supported-formats">Formats</a> ·
    <a href="docs/starlit-exif.tr.md">Türkçe</a>
  </p>
  <p>
    <a href="https://github.com/hfatih/Starlit-Exif/releases/latest"><img src="https://img.shields.io/github/v/release/hfatih/Starlit-Exif?sort=date&amp;style=flat-square&amp;color=cf87ad" alt="Latest GitHub release"></a>
    <a href="https://github.com/hfatih/Starlit-Exif/actions/workflows/ci.yml?query=branch%3Astarlit"><img src="https://github.com/hfatih/Starlit-Exif/actions/workflows/ci.yml/badge.svg?branch=starlit" alt="CI"></a>
    <a href="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-windows.yml?query=branch%3Astarlit"><img src="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-windows.yml/badge.svg?branch=starlit" alt="Windows package tests"></a>
    <a href="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-hdr.yml?query=branch%3Astarlit"><img src="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-hdr.yml/badge.svg?branch=starlit" alt="Apple HDR tests"></a>
    <img src="https://img.shields.io/badge/Windows-x64-8d6aac?style=flat-square" alt="Windows x64">
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-735684?style=flat-square" alt="MIT license"></a>
  </p>
</div>

## Screenshots

![Starlit Exif in dark mode showing five processed files, the before and after metadata counters, and copy results](docs/images/starlit-exif-batch.png)

*The Windows app after cleaning a batch of demo photos, video and documents. Each row shows the before and after metadata counts.*

### Animated preview

![Animated Starlit Exif preview showing a cleaned batch and the metadata details view](docs/images/starlit-exif-social.gif)

The vector version of this artwork is available as [starlit-exif-social.svg](docs/images/starlit-exif-social.svg).

<details>
<summary>See the start screen and a photo’s metadata details</summary>

![Starlit Exif’s start screen in dark mode with the file and folder buttons](docs/images/starlit-exif-home.png)

*Start by dropping files into the window or choosing a folder.*

![Starlit Exif in light mode with a photo expanded to show removed location and author metadata](docs/images/starlit-exif-details.png)

*Expand a completed row to review the removed fields and the metadata still present in the output.*

</details>

## Download

| Windows x64 download | How to use it |
| --- | --- |
| **Setup EXE** | Run the installer to add Starlit Exif to Windows. |
| **Portable EXE** | Open the executable directly. |
| `SHA256SUMS.txt` | Compare the downloaded EXE against its published SHA-256 hash. |

Both packages are unsigned. [Latest release and downloads](https://github.com/hfatih/Starlit-Exif/releases/latest) · [Release history](https://github.com/hfatih/Starlit-Exif/releases)

## Quick start

1. Drop files or folders into the window, or use **Choose files** and **Choose folder**.
2. Leave **Save as copy** enabled to keep the originals and write cleaned files beside them. For example, `camera-photo.jpg` becomes `camera-photo_cleaned.jpg`.
3. Expand a completed row to see the result. Use the folder icon to locate the output.

Settings include orientation, color profile, resolution and filesystem timestamp preservation. Which options apply depends on the format.

### Find and review the output

- **Written to a copy** means the cleaned file is beside the original. If `_cleaned` already exists, the app adds a number such as `_cleaned_2`.
- **A nonzero After count** can include the color profile, orientation or other fields required by the format. Expand the result to see what remains.
- **A failed check** appears in the file’s details along with the reason.

## Supported formats

| Files | What Starlit Exif does |
| --- | --- |
| **JPEG, PNG, WebP, GIF** | Cleans supported image metadata. The selected preservation options control what stays where the format allows it. |
| **TIFF, HEIC, HEIF, AVIF** | Cleans detected TIFF pages. Supported iPhone HDR HEIC files retain the gain map, HDR values, orientation and color profile. |
| **MP4, MOV, M4V, 3GP, M4A** | Cleans supported container metadata and resets QuickTime creation and modification timestamps. |
| **AVI, WMV, MKV, WebM** | Cleans supported container fields while preserving media packets. MKV and WebM tests also cover embedded subtitles and timing. |
| **FLV, MPG, MPEG, TS, MTS, M2TS** | Cleans supported descriptive fields, including recognized AVCHD camera metadata. Real MPEG and TS tests cover DVD and DVB subtitles. |
| **Camera RAW** | Real samples include CR2, CR3, DNG, RW2 and Fujifilm X‑T4 RAF. RAF cleaning writes a separate copy and checks the sensor data. |
| **PDF** | Rewrites document metadata and checks that the PDF structure and page count are valid. |

Some RAW maker notes, data embedded inside media streams, and text rendered into an image can remain. Signed, encrypted and attachment-bearing PDFs are outside the supported cleanup scope. See the examples and checks for each format. [Format testing and limits](docs/starlit-format-testing.md)

## What the tests check

Acceptance tests compare decoded video and audio, subtitle packets and timing, image pixels, and camera RAW data on representative files. The Apple Core Image test checks HDR headroom on real iPhone HEICs. The Windows workflow also exercises the packaged app. [Real-file test matrix](docs/starlit-format-testing.md) · [GitHub Actions](https://github.com/hfatih/Starlit-Exif/actions)

## Build from source

Use Windows x64, Node.js 22, Corepack with Yarn 1.22 and PowerShell 7.

```powershell
git clone --branch starlit https://github.com/hfatih/Starlit-Exif.git
cd Starlit-Exif
corepack yarn install --frozen-lockfile
pwsh -File ./scripts/starlit_qpdf.ps1
corepack yarn typecheck
corepack yarn packwin
```

The Windows executables are written to `dist/`. The `starlit` branch contains the Starlit release code and `master` tracks upstream ExifCleaner.

## License and credits

Starlit Exif continues the original [Starlit DeskExif](https://github.com/hfatih/Starlit-DeskExif) and builds on the work of szTheory and the ExifCleaner contributors. The project is distributed under the [MIT license](LICENSE). Bundled components include ExifTool, the ExifCleaner native engine, Electron and qpdf under their respective licenses. [Upstream ExifCleaner](https://github.com/sztheory/exifcleaner)
