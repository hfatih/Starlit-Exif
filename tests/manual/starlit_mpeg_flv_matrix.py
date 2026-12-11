"""Real FLV, MPEG-PS, DVB TS and AVCHD MTS acceptance and stream comparison."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".starlit-cache" / "v23"
EXIF = ROOT / (".resources/win/bin/exiftool.exe" if os.name == "nt" else ".resources/nix/bin/exiftool")
MARKER = b"StarlitPrivateStream6374"
MDPM = bytes.fromhex("17ee8c60f84d11d98cd60800200c9a664d44504d")
SAMPLES = {
    "small.flv": (
        "https://samples.ffmpeg.org/FLV/asian-commercials-are-weird.flv",
        "5cff40c74a1eda3732037ef7d0214506bb8fb95d01c32e05e1694be3e36dec52",
    ),
    "ps.mpg": (
        "https://samples.ffmpeg.org/archive/all/mpeg%2Bmpeg1video%2Bmp2%2B%2Btest-mpeg-ss-problem.mpg",
        "498263bf794ab994e6a7a27d693e56acb00c471eed965724353ba5d7eca328d3",
    ),
    "dvd.mpg": (
        "https://samples.ffmpeg.org/MPEG2/TITLE01-ANGLE1.VOB",
        "3f295626ebcb8f4175f15270d7bcf937f7ef2dd4f4b57d088a0cd5e6177a34f7",
    ),
    "topfield.ts": (
        "https://samples.ffmpeg.org/archive/all/mpegts%2Bmpeg2video%2Bmp2%2Bdvbsub%2Btopfield.rec",
        "931431aecc73784f4ec5a99fed62d79f3fd968d334aa5a19ffc9ca6f645d9c7a",
    ),
    "canon.mts": (
        "https://samples.ffmpeg.org/archive/all/mpegts%2Bh264%2Bac3%2B%2Bcanon-hg10-avchd-1080-50i-plays-half-speed.mts",
        "d5182be6abb4821eb2b709761992d1ab1241a89cbb44d30d63a2d083f14c9d70",
    ),
}


def run(*args):
    return subprocess.run(args, cwd=ROOT, env={**os.environ, "LC_ALL": "C"},
                          capture_output=True, check=True).stdout


def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def fetch():
    CACHE.mkdir(parents=True, exist_ok=True)
    for name, (url, expected) in SAMPLES.items():
        original = CACHE / name
        if not original.exists():
            pending = original.with_suffix(".download")
            run("curl", "-fsSL", "--retry", "3", "--max-time", "180", url, "-o", pending)
            assert sha(pending) == expected, name
            pending.replace(original)
        assert sha(original) == expected, name


def mpeg_crc(data):
    crc = 0xffffffff
    for byte in data:
        crc ^= byte << 24
        for _ in range(8):
            crc = ((crc << 1) ^ (0x04c11db7 if crc & 0x80000000 else 0)) & 0xffffffff
    return crc


def be(value, length=2):
    return value.to_bytes(length, "big")


def program_map():
    # MPEG-1 video and MPEG audio from the existing program, with a copyright descriptor.
    copyright_data = b"TEST" + MARKER
    description = b"\x0d" + be(len(copyright_data), 1) + copyright_data
    streams = b"\x01\xe0\x00\x00\x03\xc0\x00\x00"
    body = b"\xe0\xff" + be(len(description)) + description + be(len(streams)) + streams
    packet = b"\x00\x00\x01\xbc" + be(len(body) + 4) + body
    return packet + be(mpeg_crc(packet), 4)


def insert_eit(transport):
    # Force a descriptor to span packets, while keeping the original program and subtitle packets intact.
    description = (MARKER + b" ") * 8
    short_event = b"eng" + be(len(MARKER), 1) + MARKER + be(len(description), 1) + description
    descriptors = b"\x4d" + be(len(short_event), 1) + short_event
    event = b"\x00\x01\xe3\xa4\x14\x00\x00\x00\x30\x00" + be(0x8000 | len(descriptors)) + descriptors
    table = b"\x46\x40\xc1\x00\x00\x10\x04\x23\x3a\x00\x4e" + event
    section = b"\x4e" + be(0xb000 | (len(table) + 4)) + table
    payload = b"\x00" + section + be(mpeg_crc(section), 4)
    chunks = [payload[i:i + 184] for i in range(0, len(payload), 184)]
    assert len(chunks) >= 2
    packets = [bytes((0x47, 0x40 if index == 0 else 0, 0x12, 0x10 | index))
               + chunk.ljust(184, b"\xff") for index, chunk in enumerate(chunks)]
    return b"".join(packets) + transport


def prepare(folder):
    folder.mkdir(parents=True, exist_ok=True)
    run("ffmpeg", "-y", "-v", "error", "-i", CACHE / "small.flv", "-map", "0", "-c", "copy",
        "-flvflags", "add_keyframe_index", "-metadata", f"title={MARKER.decode()}",
        "-metadata", f"comment={MARKER.decode()}", folder / "private.flv")

    ps = (CACHE / "ps.mpg").read_bytes()
    assert ps[12:16] == b"\x00\x00\x01\xbb"
    offset = 18 + int.from_bytes(ps[16:18], "big")
    (folder / "private.mpeg").write_bytes(ps[:offset] + program_map() + ps[offset:])

    dvd = (CACHE / "dvd.mpg").read_bytes()
    dvd = bytearray(dvd[:len(dvd) // 2048 * 2048])
    for dummy in re.finditer(rb"\x00\x00\x01\xbe", dvd):
        at = dummy.end() + 2
        size = int.from_bytes(dvd[at - 2:at], "big")
        if size >= len(MARKER) and dvd[at:at + size] == b"\xff" * size:
            dvd[at:at + len(MARKER)] = MARKER
            break
    else:
        raise AssertionError("No complete DVD padding packet to seed")
    (folder / "disc-subtitles.mpg").write_bytes(dvd)

    # The archived Topfield recording has a 3,760-byte vendor wrapper and an incomplete last TS packet.
    ts = (CACHE / "topfield.ts").read_bytes()[3760:]
    ts = ts[:len(ts) // 188 * 188]
    assert ts[0] == ts[188] == 0x47
    (folder / "broadcast-subtitles.ts").write_bytes(insert_eit(ts))
    shutil.copyfile(CACHE / "canon.mts", folder / "canon.mts")
    return [CACHE / "small.flv", folder / "private.flv", folder / "private.mpeg",
            folder / "disc-subtitles.mpg", folder / "broadcast-subtitles.ts", folder / "canon.mts"]


def probe(path, *options):
    return json.loads(run("ffprobe", "-v", "error", *options, "-of", "json", path))


def streams(path):
    record = probe(path, "-show_streams", "-show_data_hash", "sha256")
    return [stream for stream in record["streams"] if stream.get("codec_type") in {"audio", "subtitle", "video"}]


def packets(path):
    return probe(path, "-show_packets", "-show_data_hash", "sha256", "-show_entries",
                 "packet=stream_index,pts,dts,duration,size,flags,pos,data_hash:packet_side_data")["packets"]


def decoded(path, expected, camera):
    # Some clips in the archive stop inside the final GOP. Decode the readable frames from both copies.
    flags = ["-xerror"] if camera else ["-err_detect", "ignore_err"]
    result = run("ffmpeg", "-v", "error", *flags, "-i", path, "-map", "0:v", "-map", "0:a",
                 "-fps_mode", "passthrough", "-f", "streamhash", "-hash", "sha256", "-")
    assert len([line for line in result.splitlines() if line and not line.startswith(b"#")]) == expected
    return result


def h264_content(path):
    raw = run("ffmpeg", "-v", "error", "-i", path, "-map", "0:v:0", "-c", "copy", "-f", "h264", "-")
    media = []
    mdpm = 0
    for nal in re.split(rb"\x00\x00\x00?\x01", raw):
        if not nal:
            continue
        if nal[0] != 6:
            media.append(hashlib.sha256(nal).digest())
            continue
        rbsp = re.sub(rb"(\x00\x00)\x03(?=[\x00-\x03])", rb"\1", nal[1:].rstrip(b"\x00"))
        assert rbsp[-1] == 0x80
        offset = 0
        while offset < len(rbsp) - 1:
            kind = length = 0
            while rbsp[offset] == 255:
                kind += 255
                offset += 1
            kind += rbsp[offset]
            offset += 1
            while rbsp[offset] == 255:
                length += 255
                offset += 1
            length += rbsp[offset]
            offset += 1
            payload = rbsp[offset:offset + length]
            offset += length
            if kind == 5 and payload.startswith(MDPM):
                mdpm += 1
            elif kind != 3:
                media.append((kind, hashlib.sha256(payload).digest()))
        assert offset == len(rbsp) - 1
    return media, mdpm


def verify(source, output):
    seeded = source.name not in {"small.flv", "canon.mts"}
    assert source.stat().st_size == output.stat().st_size
    assert not seeded or MARKER in source.read_bytes()
    assert MARKER not in output.read_bytes()
    source_info = streams(source)
    assert source_info == streams(output), f"Stream parameters changed in {source.name}"
    camera = source.suffix == ".mts"
    media_streams = {stream["index"] for stream in source_info}
    video_streams = {stream["index"] for stream in source_info if stream["codec_type"] == "video"}
    original_packets = [packet for packet in packets(source) if packet["stream_index"] in media_streams]
    cleaned_packets = [packet for packet in packets(output) if packet["stream_index"] in media_streams]
    if camera:
        # Only the private H.264 SEI is changed. Verify all other NALs and audio packet bytes.
        for packet in original_packets + cleaned_packets:
            if packet["stream_index"] in video_streams:
                packet.pop("data_hash", None)
        content_before, count_before = h264_content(source)
        content_after, count_after = h264_content(output)
        assert count_before > 0 and count_after == 0
        assert content_before == content_after
        tags = (EXIF, "-s3", "-n", "-H264:DateTimeOriginal", "-H264:Make")
        assert run(*tags, source).strip() and not run(*tags, output).strip()
        print(f"PASS camera metadata: {count_before} private AVCHD SEI blocks removed; other H.264 content identical", flush=True)
    assert original_packets == cleaned_packets, f"Media packet bytes, positions or timing changed in {source.name}"
    subtitle = {stream["index"] for stream in source_info if stream["codec_type"] == "subtitle"}
    assert subtitle <= {packet["stream_index"] for packet in original_packets}
    if source.name in {"disc-subtitles.mpg", "broadcast-subtitles.ts"}:
        assert subtitle
    expected_av = len(source_info) - len(subtitle)
    assert decoded(source, expected_av, camera) == decoded(output, expected_av, camera)

    if source.suffix == ".flv":
        original_tags = probe(source, "-show_format")["format"].get("tags", {})
        clean_tags = probe(output, "-show_format")["format"].get("tags", {})
        assert any(name.lower() in {"title", "comment", "creationdate"} for name in original_tags)
        assert all(name.lower() not in {"title", "comment", "creationdate"} for name in clean_tags)
        if seeded:
            assert original_tags.get("hasKeyframes") == clean_tags.get("hasKeyframes") == "true"
    if source.suffix == ".mpeg":
        packet = output.read_bytes()
        start = packet.index(b"\x00\x00\x01\xbc")
        end = start + 6 + int.from_bytes(packet[start + 4:start + 6], "big")
        assert mpeg_crc(packet[start:end]) == 0 and b"TEST" not in packet[start:end]
    if source.suffix == ".ts":
        original = probe(source, "-show_programs")["programs"]
        cleaned = probe(output, "-show_programs")["programs"]
        assert any(program.get("tags", {}).get("service_provider", "").strip() for program in original)
        assert all(not value.strip() for program in cleaned for key, value in program.get("tags", {}).items()
                   if key in {"service_name", "service_provider"})
        before, after = source.read_bytes(), output.read_bytes()
        edited_pids = {int.from_bytes(before[at + 1:at + 3], "big") & 0x1fff
                       for at in range(0, len(before), 188) if before[at:at + 188] != after[at:at + 188]}
        assert edited_pids == {0x11, 0x12}
        eit = after[5:188] + after[192:376]
        eit_size = 3 + (int.from_bytes(eit[1:3], "big") & 0x0fff)
        assert mpeg_crc(eit[:eit_size]) == 0
    print(f"PASS independent: {source.name}: {len(original_packets)} packet records, "
          f"{len(subtitle)} verified subtitle tracks", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare", type=Path, help="Also retain seeded files for packaged-app testing")
    options = parser.parse_args()
    fetch()
    with tempfile.TemporaryDirectory(prefix="starlit-mpeg-flv-") as temporary:
        folder = Path(temporary)
        sources = prepare(options.prepare.resolve() if options.prepare else folder)
        before = [sha(source) for source in sources]
        broken = folder / "truncated.ts"
        broken.write_bytes(sources[-2].read_bytes()[:7521])
        bad_flv = folder / "mislabeled.flv"
        bad_flv.write_bytes(sources[2].read_bytes())
        inputs = sources + [broken, bad_flv]
        cases = [{"name": source.name, "source": str(source), "destination": str(folder / ("clean-" + source.name)),
                  "reject": index >= len(sources)} for index, source in enumerate(inputs)]
        manifest = folder / "cases.json"
        manifest.write_text(json.dumps(cases), encoding="utf-8")
        subprocess.run(["node", ROOT / "node_modules/tsx/dist/cli.mjs", ROOT / "tests/manual/starlit_format_driver.ts",
                        manifest], cwd=ROOT, check=True, env={**os.environ, "LC_ALL": "C"})
        assert before == [sha(source) for source in sources]
        for case in cases:
            output = Path(case["destination"])
            if case["reject"]:
                assert not output.exists()
            else:
                verify(Path(case["source"]), output)


if __name__ == "__main__":
    main()
