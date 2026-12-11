"""Verify MKV and WebM through the app engine and independent FFmpeg tools."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zlib

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".starlit-cache" / "v22"
MARKER = "StarlitPrivateEBML5912"
SAMPLES = {
    "test5.mkv": (
        "https://raw.githubusercontent.com/ietf-wg-cellar/matroska-test-files/"
        "e6965e5ca666322ed93e2748a10a4f132309e005/test_files/test5.mkv",
        "92acdc33bb0b5d7a4d9b0d6ca792230a78c786a30179dc9999cee41c28642842",
    ),
    "movie_300.webm": (
        "https://media.w3.org/2010/05/video/movie_300.webm",
        "5f213644274ec8758dadd72466cd3925ba67aeccf00234b4e2dfd42f44d13112",
    ),
}


def run(*args):
    return subprocess.check_output(args, cwd=ROOT, env={**os.environ, "LC_ALL": "C"})


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def fetch_samples():
    CACHE.mkdir(parents=True, exist_ok=True)
    for name, (url, checksum) in SAMPLES.items():
        sample = CACHE / name
        if not sample.exists():
            download = sample.with_suffix(".download")
            run("curl", "-fsSL", "--retry", "3", "--max-time", "120", url, "-o", download)
            assert digest(download) == checksum, name
            download.replace(sample)
        assert digest(sample) == checksum, name


def prepare(folder):
    folder.mkdir(parents=True, exist_ok=True)
    vtt = folder / "captions.vtt"
    vtt.write_text(
        "WEBVTT\n\ncue1\n00:00:01.000 --> 00:00:02.500 align:start\n"
        "Wind in the field\n\ncue2\n00:00:04.000 --> 00:00:05.750\n"
        "<i>A rustle in the grass</i>\n",
        encoding="utf-8",
    )
    chapter = folder / "chapter.ffmetadata"
    chapter.write_text(
        f";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle={MARKER}\n",
        encoding="ascii",
    )
    tags = ("-metadata", f"title={MARKER}", "-metadata", f"comment={MARKER}",
            "-metadata", "creation_time=2024-10-27T12:03:04Z", "-metadata:s:s:0", f"title={MARKER}")
    run("ffmpeg", "-y", "-v", "error", "-i", CACHE / "test5.mkv", "-i", chapter,
        "-map", "0", "-map_chapters", "1", "-c", "copy", *tags, folder / "private.mkv")
    run("ffmpeg", "-y", "-v", "error", "-i", CACHE / "movie_300.webm", "-i", vtt,
        "-map", "0", "-map", "1:s", "-c", "copy", "-metadata:s:s:0", "language=eng",
        "-disposition:s:0", "forced", *tags, folder / "private.webm")
    run("ffmpeg", "-y", "-v", "error", "-i", folder / "private.webm", "-map", "0",
        "-c", "copy", "-live", "1", *tags, folder / "live.webm")


def probe(path, *options):
    return json.loads(run("ffprobe", "-v", "error", *options, "-of", "json", path))


def streams(path):
    record = probe(path, "-show_streams", "-show_chapters", "-show_format", "-show_data_hash", "sha256")
    descriptors = []
    for stream in record["streams"]:
        # Matroska DURATION tags can populate these two derived fields in FFmpeg.
        display_tags = stream.pop("tags", {})
        stream.pop("duration", None)
        stream.pop("duration_ts", None)
        descriptors.append((stream, display_tags.get("language")))
    chapters = [{key: value for key, value in chapter.items() if key != "tags"}
                for chapter in record.get("chapters", [])]
    return descriptors, chapters


def packet_hashes(path):
    return probe(path, "-show_packets", "-show_data_hash", "sha256",
                 "-show_entries", "packet=stream_index,pts,dts,duration,size,flags,pos,data_hash:packet_side_data")["packets"]


def decoded_av(path, video, audio):
    hashes = run("ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", "0:v", "-map", "0:a",
                 "-fps_mode", "passthrough", "-f", "streamhash", "-hash", "sha256", "-")
    assert len([line for line in hashes.splitlines() if line and not line.startswith(b"#")]) == video + audio
    return hashes


def captions(path, stream_count):
    format_name = "webvtt" if path.suffix == ".webm" else "srt"
    tracks = [run("ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", f"0:s:{index}",
                  "-f", format_name, "-") for index in range(stream_count)]
    assert all(b"-->" in track for track in tracks)
    return tracks


def verify_mkv_index(path):
    data = path.read_bytes()

    def elements(start, end):
        while start < end:
            id_width = 9 - data[start].bit_length()
            kind = int.from_bytes(data[start:start + id_width], "big")
            size_at = start + id_width
            size_width = 9 - data[size_at].bit_length()
            body = size_at + size_width
            length = int.from_bytes(data[size_at:body], "big") ^ (1 << (7 * size_width))
            assert length < (1 << (7 * size_width)) - 1 and body + length <= end
            yield kind, start, body, body + length
            start = body + length

    _, _, segment, end = next(item for item in elements(0, len(data)) if item[0] == 0x18538067)
    children = list(elements(segment, end))
    positions = {start - segment: kind for kind, start, _, _ in children}
    checksums, seeks = 0, 0
    for kind, _, start, end in children:
        if kind not in {0x114D9B74, 0x1549A966, 0x1654AE6B, 0x1043A770}:
            continue
        for field, offset, body, limit in elements(start, end):
            if field == 0xBF:
                stored = int.from_bytes(data[body:limit], "little")
                assert stored == zlib.crc32(data[limit:end], zlib.crc32(data[start:offset]))
                checksums += 1
            if kind == 0x114D9B74 and field == 0x4DBB:
                seek = {tag: int.from_bytes(data[first:last], "big")
                        for tag, _, first, last in elements(body, limit) if tag in (0x53AB, 0x53AC)}
                assert positions[seek[0x53AC]] == seek[0x53AB]
                seeks += 1
    assert checksums >= 2 and seeks >= 2


def verify(source, cleaned, seeded):
    assert source.stat().st_size == cleaned.stat().st_size
    if seeded:
        assert MARKER.encode() in source.read_bytes(), "missing private test metadata"
    assert MARKER.encode() not in cleaned.read_bytes()
    inspected = probe(cleaned, "-show_format", "-show_streams", "-show_chapters")
    assert not ({"title", "comment", "creation_time"} & set(inspected["format"].get("tags", {})))
    assert all("title" not in entry.get("tags", {}) for entry in inspected["streams"] + inspected.get("chapters", []))
    descriptors, chapters = streams(source)
    assert (descriptors, chapters) == streams(cleaned), source.name
    kinds = [stream["codec_type"] for stream, _ in descriptors]
    video, audio, subtitle = (kinds.count(kind) for kind in ("video", "audio", "subtitle"))
    assert video == 1 and audio >= 1
    assert subtitle > 0 or source.name == "movie_300.webm"
    before = packet_hashes(source)
    assert before == packet_hashes(cleaned), f"Packets or their timing changed in {source.name}"
    assert {packet["stream_index"] for packet in before} == set(range(len(kinds)))
    assert decoded_av(source, video, audio) == decoded_av(cleaned, video, audio)
    assert captions(source, subtitle) == captions(cleaned, subtitle)
    if source.name == "private.mkv":
        verify_mkv_index(source)
        verify_mkv_index(cleaned)
    print(f"PASS independent: {source.name}: {video} video, {audio} audio, {subtitle} subtitles, "
          f"{len(before)} identical packets", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare", type=Path, help="Also save the seeded files for packaged-app testing")
    options = parser.parse_args()
    fetch_samples()
    with tempfile.TemporaryDirectory(prefix="starlit-ebml-") as directory:
        folder = Path(directory)
        seeded = options.prepare.resolve() if options.prepare else folder
        prepare(seeded)
        names = ("private.mkv", "private.webm", "live.webm")
        sources = [CACHE / name for name in SAMPLES] + [seeded / name for name in names]
        cases = [{"name": source.name, "source": str(source),
                  "destination": str(folder / ("clean-" + source.name))} for source in sources]
        truncated = folder / "truncated.mkv"
        with sources[0].open("rb") as source:
            truncated.write_bytes(source.read(512))
        wrong_type = folder / "mislabeled.webm"
        wrong_type.write_bytes(sources[0].read_bytes())
        for source in (truncated, wrong_type):
            cases.append({"name": source.name, "source": str(source),
                          "destination": str(folder / ("clean-" + source.name)), "reject": True})
        manifest = folder / "cases.json"
        manifest.write_text(json.dumps(cases), encoding="utf-8")
        before = [digest(source) for source in sources]
        subprocess.run(["node", ROOT / "node_modules/tsx/dist/cli.mjs",
                        ROOT / "tests/manual/starlit_format_driver.ts", manifest],
                       cwd=ROOT, check=True, env={**os.environ, "LC_ALL": "C"})
        assert before == [digest(source) for source in sources], "original file changed"
        for case in cases:
            output = Path(case["destination"])
            if case.get("reject"):
                assert not output.exists()
            else:
                verify(Path(case["source"]), output, case["name"] in names)


if __name__ == "__main__":
    main()
