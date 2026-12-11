# Starlit format acceptance

Run the matrix on Windows x64 after installing the Yarn dependencies and qpdf. Make FFmpeg available on PATH and install Pillow, pillow-heif and rawpy into the Python test environment. The script generates TIFF, video, HEIF, AVIF and PDF test inputs or uses the upstream fixtures. For independent camera RAW checks, download the four CC0 originals into `.starlit-cache/raw/`. Download the iPhone sample into `.starlit-cache/iphone_13_pro_max.HEIC`. The script verifies the published SHA-256 digests before processing them.

- [CC0 camera samples](https://github.com/tellodaniel/revelraw-sample-raw-files/releases/tag/v1)
- [Upstream iPhone HDR report and pinned reproduction image](https://github.com/szTheory/exifcleaner/issues/396)

```powershell
pwsh -File ./scripts/starlit_qpdf.ps1
python ./tests/manual/starlit_format_matrix.py
```

The matrix invokes the application’s actual engine and output verification. It introduces identifiable test values and tests their absence independently of the application. Pillow and libheif read and compare image pixels, LibRaw compares sensor arrays, FFmpeg compares decoded audio and video stream hashes, and the PDF check verifies the obsolete metadata and revision are absent. The original files are checked for byte-for-byte identity.

Additional upstream tests use reduced fixtures to check HEIC and AVIF routes, RAW tag coverage and required decoding fields. One sample per camera format establishes the behavior for those samples. Proprietary metadata can vary by camera and firmware.

## AVI, WMV, RAF and Apple HDR

Fetch the six digest-pinned originals, then run the Windows matrix. FFmpeg independently verifies the AVI and WMV streams. LibRaw and Pillow verify the X-T4 sensor, rendered image and preview. libheif checks HDR base and auxiliary pixels. The Apple HDR workflow opens the original and cleaned HEIC files in Core Image and compares HDR headroom and oriented dimensions.

```powershell
pwsh -File ./tests/manual/fetch_v21_formats.ps1
$env:OMP_NUM_THREADS = '1'
python ./tests/manual/starlit_v21_matrix.py
```

The matrix seeds private metadata on test copies and checks its removal. The truncated AVI case must produce no output. The application package contains no test footage or camera files.

- [AVI sample](https://samples.ffmpeg.org/avi/filedoesitbetter.avi)
- [WMV sample](https://samples.ffmpeg.org/asf-wmv/welcome3.wmv)
- [Fujifilm X-T4 RAW sample](https://github.com/tellodaniel/revelraw-sample-raw-files/releases/tag/v1)
- [iOS 18 Adaptive HDR sample](https://github.com/strukturag/libheif/issues/1190)
- [Apple Core Image HDR](https://developer.apple.com/documentation/coreimage/ciimage/contentheadroom)

## MKV and WebM

The Matroska test suite's Elephant Dreams clip contains two audio streams and eight SubRip streams. The W3C WebM clip contains VP8 and Vorbis. A test copy adds timed WebVTT subtitles to that real footage without re-encoding it. The matrix also creates a streamed WebM and adds private titles, comments, and creation dates to test copies.

```powershell
python ./tests/manual/starlit_ebml_matrix.py --prepare .starlit-cache/v22-seeded
```

FFprobe compares every packet's SHA-256, offset, timestamp, and duration, and checks stream settings and chapter timing. FFmpeg independently compares decoded audio/video hashes and each extracted subtitle's text and cue times. Checks also cover source identity and refusal of truncated and mislabeled input. The packaged app smoke test covers both save-as-copy and overwrite.

The sanitizer replaces descriptive elements and associated seek entries with zeroed EBML Void regions. It updates affected CRC-32 fields while retaining offsets and playback structures. Muxing and writing application identifiers, segment links, track languages, file attachments and their names, and metadata embedded inside media payloads are retained. The samples are downloaded into the test cache and stay out of release packages.

- [Matroska specification](https://www.rfc-editor.org/rfc/rfc9559.html)
- [WebM container guidelines](https://www.webmproject.org/docs/container/)
- [Matroska sample with multiple audio and subtitle tracks](https://github.com/ietf-wg-cellar/matroska-test-files#5-multiple-audiosubtitles)
- [W3C WebM sample](https://media.w3.org/2010/05/video/movie_300.webm)
