"""End-to-end checks for standalone image attachments against a running sidecar.

Run (server already started on a spare port with a token):
  LS_TEST_PORT=43991 LS_TEST_TOKEN=abc .venv/bin/python -m pytest test_image_attachments.py -q
Skipped when LS_TEST_PORT is not set. Uses synthetic images only.
"""
import io
import os
import time
import uuid

import pytest

PORT = os.environ.get("LS_TEST_PORT")
TOKEN = os.environ.get("LS_TEST_TOKEN", "")
pytestmark = pytest.mark.skipif(not PORT, reason="LS_TEST_PORT not set")

FORM_LINES = [
    "Sample Rating Scale Results",
    "Total Score: 42",
    "Anxiety T-Score: 68",
    "Percentile: 95",
    "Reviewed on 03/14/2025",
]


def _http():
    import httpx
    return httpx.Client(base_url=f"http://127.0.0.1:{PORT}", headers={"x-localscribe-sidecar-token": TOKEN}, timeout=120)


def _font(size=34):
    from PIL import ImageFont
    for p in ("/System/Library/Fonts/Supplemental/Arial.ttf", "/Library/Fonts/Arial.ttf",
              "C:/Windows/Fonts/arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def make_form(lines=FORM_LINES, size=(1100, 520)):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", size, "white")
    d = ImageDraw.Draw(img)
    y = 30
    for ln in lines:
        d.text((40, y), ln, fill="black", font=_font())
        y += 70
    return img


def to_bytes(img, fmt, **kw):
    b = io.BytesIO()
    img.save(b, format=fmt, **kw)
    return b.getvalue()


def upload(client, data, name, mime):
    aid = str(uuid.uuid4())
    r = client.post("/attachments/prepare", json={"attachmentId": aid, "mime": mime, "size": len(data), "name": name})
    r.raise_for_status()
    r = client.put(f"/attachments/{aid}/content", content=data, headers={"content-type": mime})
    r.raise_for_status()
    for _ in range(120):
        st = client.get(f"/attachments/{aid}/status").json()
        if st["textStatus"] in ("completed", "failed"):
            return aid, st
        time.sleep(0.5)
    raise AssertionError("timeout")


def text_of(client, aid):
    r = client.get(f"/attachments/{aid}/text")
    return (r.json() or {}).get("byPage", {}).get("1", "")


def test_png_form_reads_known_text():
    with _http() as c:
        aid, st = upload(c, to_bytes(make_form(), "PNG"), "form.png", "image/png")
        assert st["textStatus"] == "completed"
        t = text_of(c, aid)
        for needle in ("Total Score: 42", "Anxiety T-Score: 68", "Percentile: 95"):
            assert needle in t, t
        assert c.get(f"/attachments/{aid}/pages/1/image").status_code == 200
        assert c.get(f"/attachments/{aid}/pages/1/thumb").status_code == 200


def test_exif_rotated_jpeg_is_upright():
    from PIL import Image
    img = make_form().rotate(90, expand=True)  # pixels stored sideways
    exif = Image.Exif()
    exif[0x0112] = 6  # viewer must rotate 90 CW to display upright
    with _http() as c:
        aid, st = upload(c, to_bytes(img, "JPEG", exif=exif), "scan.jpg", "image/jpeg")
        assert st["textStatus"] == "completed"
        assert "Total Score: 42" in text_of(c, aid)


def test_blank_page_is_reported_not_inserted():
    from PIL import Image
    with _http() as c:
        aid, st = upload(c, to_bytes(Image.new("RGB", (800, 600), "white"), "PNG"), "blank.png", "image/png")
        assert st["textStatus"] == "failed"
        assert "no readable text" in st["textError"].lower()


def test_corrupt_file():
    with _http() as c:
        aid, st = upload(c, b"\x89PNG\r\n\x1a\nnot really a png", "bad.png", "image/png")
        assert st["textStatus"] == "failed"
        assert "could not be opened" in st["textError"]


def test_pixel_limit():
    from PIL import Image
    big = Image.new("L", (9000, 9000), 255)  # 81 MP > 50 MP limit, compresses to a tiny PNG
    with _http() as c:
        aid, st = upload(c, to_bytes(big, "PNG", optimize=False, compress_level=9), "huge.png", "image/png")
        assert st["textStatus"] == "failed"
        assert "too large" in st["textError"]


def test_multipage_tiff_rejected():
    a, b = make_form(), make_form()
    data = to_bytes(a, "TIFF", save_all=True, append_images=[b], compression="tiff_lzw")
    with _http() as c:
        aid, st = upload(c, data, "two.tif", "image/tiff")
        assert st["textStatus"] == "failed"
        assert "Multi-page TIFF" in st["textError"]


def test_single_page_tiff_ok():
    with _http() as c:
        aid, st = upload(c, to_bytes(make_form(), "TIFF", compression="tiff_lzw"), "one.tiff", "image/tiff")
        assert st["textStatus"] == "completed"
        assert "Total Score: 42" in text_of(c, aid)


def test_oversize_upload_rejected_by_existing_limit():
    with _http() as c:
        aid = str(uuid.uuid4())
        c.post("/attachments/prepare", json={"attachmentId": aid, "mime": "image/png", "size": 1, "name": "x.png"})
        limit = int(os.environ.get("LOCALSCRIBE_ATTACHMENTS_MAX_BYTES", str(100 * 1024 * 1024)))
        r = c.put(f"/attachments/{aid}/content", content=b"0" * (limit + 1), headers={"content-type": "image/png"})
        assert r.status_code == 413


def test_facts_keep_short_ocr_lines():
    with _http() as c:
        aid, st = upload(c, to_bytes(make_form(), "PNG"), "form.png", "image/png")
        facts = c.get(f"/attachments/{aid}/facts").json()["facts"]
        joined = "\n".join(f["text"] for f in facts)
        for needle in ("Total Score: 42", "Anxiety T-Score: 68", "Percentile: 95"):
            assert needle in joined


def test_correction_replaces_every_server_copy():
    with _http() as c:
        aid, st = upload(c, to_bytes(make_form(), "PNG"), "form.png", "image/png")
        assert "Total Score: 42" in "\n".join(f["text"] for f in c.get(f"/attachments/{aid}/facts").json()["facts"])
        corrected = text_of(c, aid).replace("Total Score: 42", "Total Score: 24")
        assert c.put(f"/attachments/{aid}/text/page/1", json={"text": corrected}).status_code == 200
        assert "Total Score: 24" in text_of(c, aid) and "Total Score: 42" not in text_of(c, aid)
        assert "Total Score: 24" in c.get(f"/attachments/{aid}/pages/1/text").json()["text"]
        facts = "\n".join(f["text"] for f in c.get(f"/attachments/{aid}/facts").json()["facts"])
        assert "Total Score: 24" in facts and "Total Score: 42" not in facts
        # Smart Retrieval index (forced, built after the correction) must only contain the new value.
        r = c.post(f"/attachments/{aid}/rag/index?force=true")
        if r.status_code == 200 and r.json().get("rag_ready"):
            ctx = c.get(f"/attachments/{aid}/rag/retrieve", params={"section_key": "content", "section_instruction": "scores"}).json()
            blob = "\n".join(ch["text"] for ch in ctx["chunks"])
            assert "Total Score: 42" not in blob


def test_revert_brings_back_the_first_reading_after_several_corrections():
    with _http() as c:
        aid, st = upload(c, to_bytes(make_form(), "PNG"), "form.png", "image/png")
        original = text_of(c, aid)
        for value in ("24", "25"):
            r = c.put(f"/attachments/{aid}/text/page/1", json={"text": original.replace("Total Score: 42", f"Total Score: {value}")})
            assert r.status_code == 200
        assert "Total Score: 25" in text_of(c, aid)
        assert c.delete(f"/attachments/{aid}/text/corrections").status_code == 200
        assert text_of(c, aid) == original
        facts = "\n".join(f["text"] for f in c.get(f"/attachments/{aid}/facts").json()["facts"])
        assert "Total Score: 42" in facts and "Total Score: 25" not in facts


def test_correction_refused_for_non_image():
    with _http() as c:
        aid, st = upload(c, b"hello world, plain text file", "a.txt", "text/plain")
        assert c.put(f"/attachments/{aid}/text/page/1", json={"text": "x"}).status_code == 400


def _phone_photo(img, rot=1.0, blur=0.6, contrast=0.85, q=70):
    """Slight rotation, blur, uneven lighting, low contrast, JPEG noise."""
    import numpy as np
    from PIL import Image, ImageFilter
    img = img.rotate(rot, resample=Image.BICUBIC, expand=True, fillcolor=(235, 235, 230)).filter(ImageFilter.GaussianBlur(blur))
    a = np.asarray(img).astype(float)
    w, h = img.size
    a = a * np.linspace(0.65, 1.05, w)[None, :, None] * np.linspace(0.9, 1.0, h)[:, None, None]
    a = 128 + (a - 128) * contrast
    rng = np.random.default_rng(7)
    a += rng.normal(0, 4, a.shape)
    return Image.fromarray(np.clip(a, 0, 255).astype("uint8"))


def test_phone_photo_with_uneven_light_keeps_numbers():
    with _http() as c:
        aid, st = upload(c, to_bytes(_phone_photo(make_form()), "JPEG", quality=70), "photo.jpg", "image/jpeg")
        assert st["textStatus"] == "completed"
        t = text_of(c, aid)
        for needle in ("42", "68", "95"):
            assert needle in t, t


def test_tilted_small_print_keeps_its_numbers():
    """A tilt of 1 to 2 degrees used to lose most of the numbers in small-print results tables."""
    import main
    from PIL import Image, ImageDraw
    if not main._tesseract_available():
        pytest.skip("Tesseract is not installed")
    rows = [("Anxiety", "42", "68", "95"), ("Depression", "37", "61", "86"), ("Somatic", "18", "54", "66"), ("Sleep", "22", "59", "78")]
    img = Image.new("RGB", (900, 240), "white")
    draw = ImageDraw.Draw(img)
    for r, row in enumerate(rows):
        for c, cell in enumerate(row):
            draw.text((20 + c * 210, 20 + r * 45), cell, fill="black", font=_font(16))
    for tilt in (-2, 1.5):
        turned = img.rotate(tilt, resample=Image.BICUBIC, expand=True, fillcolor="white")
        text = " ".join(main.extract_text_from_image(to_bytes(turned, "PNG")).byPage.values())
        found = sum(n in text.split() for row in rows for n in row[1:])
        assert found >= 11, (tilt, text)


def test_unreadable_pictures_are_never_given_to_the_drafting_model():
    # Shown a hopeless photo, the drafting model invents a believable table. The preview still works.
    from PIL import Image, ImageDraw, ImageFilter
    img = Image.new("RGB", (1000, 420), "white")
    draw = ImageDraw.Draw(img)
    for r, row in enumerate([["Scale", "Raw", "Percentile"], ["Anxiety", "64", "92"], ["Memory", "71", "18"], ["Attention", "55", "37"]]):
        for c, cell in enumerate(row):
            draw.text((40 + c * 300, 30 + r * 60), cell, fill="black", font=_font(24))
    with _http() as client:
        for picture, expected in ((img, 200), (img.filter(ImageFilter.GaussianBlur(9)), 422)):
            aid, _ = upload(client, to_bytes(picture, "PNG"), "scores.png", "image/png")
            assert client.get(f"/attachments/{aid}/pages/1/image", params={"reading": "true"}).status_code == expected
            assert client.get(f"/attachments/{aid}/pages/1/image").status_code == 200
