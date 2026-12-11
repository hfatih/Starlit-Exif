"""Real AVI/WMV/RAF/Apple HEIC acceptance cases, run on Windows."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import pillow_heif
import rawpy
from PIL import Image

from starlit_format_matrix import EXIF, CACHE, ROOT, hash_file, run

MARKER = "StarlitPrivate2703"
MEDIA = {
    "filedoesitbetter.avi": "992d6129731408e2c5555065a24981f8793feae084caadda9b00ea07a2284de1",
    "real.wmv": "4b8c8981d10877b4ba3f28b52b44f142c1ae0c502780fdc59113ace26bdfe99f",
    "Fujifilm-X-T4.RAF": "871836938ffa695f4c41765ddb107c2703ce755f7f3ced7e10f9e04746f1734e",
    "iphone_13_pro_max.HEIC": "e760c80eed310e4f27c092d5487693ca8e104e7cc01d25ba4828deb28f679676",
    "iphone15-ios18.heic": "4b887e6bc345191cbb9836602373b3ec454558ccc62d3518041e085117238fe0",
    "iphone_15_pro.heic": "c68e438f92341da271a731a059113db9395366f4c2f78ead5ded64deba7de463",
}


def streams(path):
    output = run("ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", "0:v", "-map", "0:a",
                 "-f", "streamhash", "-hash", "sha256", "-")
    rows = [line for line in output.splitlines() if line and not line.startswith(b"#")]
    assert len(rows) == 2
    return output


def raf_render(path):
    def fingerprint(buf):
        return hashlib.sha256(buf).hexdigest()
    with rawpy.imread(str(path)) as raw:
        sensor = fingerprint(raw.raw_image.tobytes())
        baked = raw.postprocess(use_camera_wb=True, no_auto_bright=True, half_size=True, output_bps=16,
                                demosaic_algorithm=rawpy.DemosaicAlgorithm.LINEAR)
    with rawpy.imread(str(path)) as raw:
        thumb = Image.open(io.BytesIO(raw.extract_thumb().data))
        return sensor, fingerprint(baked.tobytes()), thumb.size, fingerprint(thumb.tobytes())


def hdr_render(path):
    decoded = pillow_heif.open_heif(path, convert_hdr_to_8bit=False)[0]
    images = [(decoded.size, hashlib.sha256(decoded.data).hexdigest())]
    gains = decoded.info.get("aux", {})
    assert any("hdrgainmap" in kind.lower() for kind in gains), "missing Apple gain map"
    for kind, ids in sorted(gains.items()):
        for item in ids:
            image = decoded.get_aux_image(item)
            images.append((kind, image.size, hashlib.sha256(image.data).hexdigest()))
    tags = json.loads(run(EXIF, "-j", "-s", "-n", "-HDRHeadroom", "-HDRGain", "-HDRGainMapVersion", "-HDRGainMapHeadroom", path))[0]
    return images, decoded.info.get("icc_profile"), tuple(tags.get(key) for key in ("HDRHeadroom", "HDRGain", "HDRGainMapVersion", "HDRGainMapHeadroom"))


def main():
    with tempfile.TemporaryDirectory(prefix="starlit-real-v21-") as tmp:
        folder = Path(tmp)
        cases = []
        before = {}
        for filename, expected in MEDIA.items():
            original = CACHE / "v21" / filename
            assert hash_file(original) == expected, filename
            source = folder / filename
            kind = source.suffix.lower()
            if kind in {".avi", ".wmv"}:
                run("ffmpeg", "-v", "error", "-i", original, "-map", "0", "-c", "copy",
                    "-metadata", f"title={MARKER}", "-metadata", f"comment={MARKER}", source)
                assert streams(source) == streams(original), "fixture tagging changed the decoded streams"
            else:
                shutil.copyfile(original, source)
                run(EXIF, "-overwrite_original", f"-XMP-dc:Creator={MARKER}", f"-IFD0:Artist={MARKER}",
                    "-GPSLatitude=45.5", "-GPSLatitudeRef=N", "-GPSLongitude=12.5", "-GPSLongitudeRef=E", source)
            raw = source.read_bytes()
            assert MARKER.encode() in raw or MARKER.encode("utf-16le") in raw, "test metadata was not inserted"
            output = folder / (source.stem + "-clean" + source.suffix)
            cases.append({"name": filename, "source": str(source), "destination": str(output),
                          "leakCheck": kind == ".heic"})
            before[filename] = hash_file(source)

        # A valid header without its full payload must never be exported.
        broken = folder / "truncated.avi"
        broken.write_bytes(Path(cases[0]["source"]).read_bytes()[:128])
        failed_output = folder / "must-not-exist.avi"
        cases.append({"name": "Truncated AVI", "source": str(broken), "destination": str(failed_output),
                      "reject": True})

        manifest = folder / "cases.json"
        manifest.write_text(json.dumps(cases), encoding="utf-8")
        subprocess.run(["node", ROOT / "node_modules/tsx/dist/cli.mjs",
                        ROOT / "tests/manual/starlit_format_driver.ts", manifest], cwd=ROOT,
                       env={**os.environ, "LC_ALL": "C"}, check=True)
        assert not failed_output.exists()
        for case in cases[:-1]:
            source = Path(case["source"])
            output = Path(case["destination"])
            kind = source.suffix.lower()
            assert hash_file(source) == before[case["name"]]
            data = output.read_bytes()
            assert MARKER.encode() not in data and MARKER.encode("utf-16le") not in data
            if kind in {".avi", ".wmv"}:
                assert streams(source) == streams(output)
            elif kind == ".raf":
                assert raf_render(source) == raf_render(output)
                serial = run(EXIF, "-s3", "-n", "-FujiFilm:InternalSerialNumber", source).strip()
                assert serial and serial not in data
                assert run(EXIF, "-s3", "-n", "-FujiFilm:InternalSerialNumber", output).strip() == b"0"
            else:
                assert hdr_render(source) == hdr_render(output)
                maker = run(EXIF, "-b", "-MakerNotes", output)
                assert len(maker) == 72, "non-rendering MakerNote fields should be absent"
            print("PASS independent:", case["name"], flush=True)


if __name__ == "__main__":
    sys.exit(main())
