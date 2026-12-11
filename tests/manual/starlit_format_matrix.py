"""Windows format acceptance using the app engine plus independent decoders."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import zlib
import subprocess
import sys
import tempfile

import pillow_heif
import rawpy
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
EXIF = ROOT / ".resources/win/bin/exiftool.exe"
FIXTURES = ROOT / "tests/e2e/fixtures"
CACHE = ROOT / ".starlit-cache"
MARKER = "STLPrivacyCheck534152"
RAW_SAMPLES = {
    "Canon-5D-Mark-IV.CR2": "02b23f9cc6dc4c99fb39aa4d1f65ac227804d06461ac1bd0f842aa2f3beb8fe4",
    "Canon-EOS-R.CR3": "cfd118af4477ef37538eb953421572a7a5c80694e59764049223107cc0c9ae83",
    "Ricoh-GR-III.DNG": "05513ee72f7cac4165534c9f64995412084f414a033c80c473c79fd94154292e",
    "Panasonic-G9.RW2": "cfb015a89d7af92306328868e6d87ac7974c427612608016821dfb336e8e3faa",
}


def run(*args):
    return subprocess.check_output(args, cwd=ROOT, stderr=subprocess.PIPE, env={**os.environ, "LC_ALL": "C"})


def hash_file(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def pixels(path):
    with Image.open(path) as image:
        frames = []
        for index in range(getattr(image, "n_frames", 1)):
            image.seek(index)
            frames.append((image.size, image.mode, hashlib.sha256(image.tobytes()).hexdigest()))
        return frames


def raw_pixels(path):
    with rawpy.imread(str(path)) as image:
        return (image.raw_image.shape, hashlib.sha256(image.raw_image.tobytes()).hexdigest())


def movie_streams(path):
    result = run("ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", "0:v", "-map", "0:a?",
                 "-f", "streamhash", "-hash", "sha256", "-")
    rows = [line for line in result.splitlines() if line and not line.startswith(b"#")]
    assert len(rows) == 2, "expected a video and audio stream"
    return result


def check_mp4_tags(path):
    tags = json.loads(run(EXIF, "-G1:2:4", "-s", "-j", "-n", "-a", "-time:all", path))[0]
    for key, value in tags.items():
        if not key.startswith(("File:", "System:")) and re.search(r"(?:Create|Modify)Date$", key):
            assert str(value) in {"0", "0000:00:00 00:00:00", "1904:01:01 00:00:00"}, (key, value)


def make_pdf(path):
    data = bytearray(b"%PDF-1.4\n")
    offsets = []
    entries = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 100 100] /Contents 4 0 R >>",
        "<< /Length 0 >>\nstream\n\nendstream",
        f"<< /Author ({MARKER}) /ModDate (D:20241125000000Z) >>",
    ]
    for index, entry in enumerate(entries, 1):
        offsets.append(len(data))
        data.extend(f"{index} 0 obj\n{entry}\nendobj\n".encode())
    xref = len(data)
    data.extend(b"xref\n0 6\n0000000000 65535 f \n")
    for offset in offsets:
        data.extend(f"{offset:010} 00000 n \n".encode())
    data.extend(f"trailer\n<< /Size 6 /Root 1 0 R /Info 5 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    path.write_bytes(data)


def main():
    pillow_heif.register_heif_opener()
    with tempfile.TemporaryDirectory(prefix="starlit-format-") as temp:
        folder = Path(temp)
        cases = []
        check = {}

        def add(name, source, decoder=None, reject=False, leak_check=False):
            destination = folder / (source.stem + "-clean" + source.suffix)
            cases.append(dict(name=name, source=str(source), destination=str(destination),
                              reject=reject, leakCheck=leak_check))
            check[name] = (hash_file(source), decoder, reject)

        picture = Image.new("RGB", (88, 64))
        picture.putdata([((x * 11) % 256, (x * 7) % 256, (x * 3) % 256) for x in range(88 * 64)])
        png = folder / "rendering.png"
        picture.save(png, format="PNG")
        body = png.read_bytes()
        chunk = b"cICP" + bytes([9, 16, 0, 1])
        png.write_bytes(body[:33] + struct.pack(">I", 4) + chunk + struct.pack(">I", zlib.crc32(chunk)) + body[33:])
        run(EXIF, "-overwrite_original", f"-Comment={MARKER}", png)
        assert MARKER.encode() in png.read_bytes()
        add("HDR PNG", png, pixels, leak_check=True)

        for ext in ("heic", "heif", "avif"):
            image_file = folder / f"source.{ext}"
            picture.save(image_file, format="HEIF" if ext != "avif" else "AVIF", quality=82)
            run(EXIF, "-overwrite_original", f"-XMP-dc:Creator={MARKER}", image_file)
            assert MARKER.encode() in image_file.read_bytes()
            add(ext.upper(), image_file, pixels, leak_check=True)

        for ext, codec, container in (("mp4", "libx264", "mp4"), ("mov", "libx264", "mov"),
                                      ("m4v", "libx264", "mp4"), ("3gp", "mpeg4", "3gp")):
            video_file = folder / f"source.{ext}"
            run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=12",
                "-f", "lavfi", "-i", "sine=frequency=330", "-t", "1", "-c:v", codec, "-c:a", "aac",
                "-metadata", "creation_time=2024-12-28T11:20:00Z", "-f", container, video_file)
            run(EXIF, "-overwrite_original", f"-XMP-dc:Creator={MARKER}", video_file)
            assert MARKER.encode() in video_file.read_bytes()
            add(ext.upper(), video_file, movie_streams)

        tiff = folder / "multipage.tif"
        shutil.copyfile(FIXTURES / "multipage.tif", tiff)
        run(EXIF, "-overwrite_original", f"-IFD0:HostComputer={MARKER}", f"-IFD1:CameraSerialNumber={MARKER}",
            f"-IFD1:DocumentName={MARKER}", tiff)
        assert MARKER.encode() in tiff.read_bytes()
        add("TIFF", tiff, pixels)
        for filename, expected in RAW_SAMPLES.items():
            original = CACHE / "raw" / filename
            assert hash_file(original) == expected, filename
            raw = folder / filename
            shutil.copyfile(original, raw)
            run(EXIF, "-overwrite_original", f"-XMP-dc:Creator={MARKER}", f"-IFD0:Artist={MARKER}", raw)
            assert MARKER.encode() in raw.read_bytes()
            add(raw.suffix[1:], raw, raw_pixels)

        hdr = CACHE / "iphone_13_pro_max.HEIC"
        assert hash_file(hdr) == "e760c80eed310e4f27c092d5487693ca8e104e7cc01d25ba4828deb28f679676"
        add("iPhone HEIC HDR", hdr, pixels, leak_check=True)

        pdf = folder / "test.pdf"
        make_pdf(pdf)
        add("PDF", pdf)

        manifest = folder / "manifest.json"
        manifest.write_text(json.dumps(cases), encoding="utf8")
        result = subprocess.run(["node", ROOT / "node_modules/tsx/dist/cli.mjs",
                                 ROOT / "tests/manual/starlit_format_driver.ts", manifest],
                                cwd=ROOT, env={**os.environ, "LC_ALL": "C"})
        failed = []
        for case in cases:
            source, out = Path(case["source"]), Path(case["destination"])
            name = case["name"]
            digest, decoder, reject = check[name]
            try:
                assert hash_file(source) == digest, "original changed"
                if reject:
                    assert not out.exists(), "unsafe output exists"
                else:
                    scrubbed = out.read_bytes()
                    assert MARKER.encode() not in scrubbed, "metadata marker remained"
                    if name == "HDR PNG":
                        assert b"cICP" in scrubbed, "PNG color signaling was removed"
                    if name == "TIFF":
                        assert b"ZZP51-" not in scrubbed, "page metadata remained"
                    if decoder:
                        assert decoder(source) == decoder(out), "decoded image/audio/video differs"
                    if name in {"MP4", "MOV", "M4V", "3GP"}:
                        check_mp4_tags(out)
                    if name == "PDF":
                        assert scrubbed.count(b"startxref") == 1 and b"/ModDate" not in scrubbed, "PDF history remains"
                print("PASS independent:", name, flush=True)
            except (AssertionError, OSError, subprocess.CalledProcessError) as error:
                print("FAIL independent:", name, error, flush=True)
                failed.append(name)
        return result.returncode or int(bool(failed))


if __name__ == "__main__":
    sys.exit(main())
