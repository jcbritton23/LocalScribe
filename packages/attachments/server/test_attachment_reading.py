"""Content that attachments used to lose without a warning. All documents here are made up."""
import io

import docx
import pytest
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls

import main

W = nsdecls("w")


def word(*blocks, tables=()):
    """A Word file from raw paragraph XML, with python-docx tables appended."""
    document = docx.Document()
    last = document.element.body[-1]
    for block in blocks:
        last.addprevious(parse_xml(block))
    for rows in tables:
        table = document.add_table(len(rows), len(rows[0]))
        for r, row in enumerate(rows):
            for c, cell in enumerate(row):
                table.cell(r, c).text = cell
    out = io.BytesIO()
    document.save(out)
    return out.getvalue()


def run(text):
    return f'<w:r><w:t xml:space="preserve">{text}</w:t></w:r>'


def para(inner):
    return f"<w:p {W}>{inner}</w:p>"


def text_of(content):
    return "\n".join(main.extract_text_from_docx(content).byPage.values())


def test_tracked_changes_read_as_the_accepted_text():
    content = word(para(run("Client is ") + f'<w:ins w:id="1" w:author="a">{run("not ")}</w:ins>'
                        + '<w:del w:id="2" w:author="a"><w:r><w:delText>clearly </w:delText></w:r></w:del>' + run("at risk.")))
    assert text_of(content) == "Client is not at risk."


def test_form_fields_are_read():
    content = word(para(run("Safety: ") + f"<w:sdt><w:sdtContent>{run('denies suicidal ideation')}</w:sdtContent></w:sdt>"),
                   f"<w:sdt {W}><w:sdtContent><w:p>{run('Reason for visit: panic attacks')}</w:p></w:sdtContent></w:sdt>")
    assert text_of(content) == "Safety: denies suicidal ideation\nReason for visit: panic attacks"


def test_text_box_is_read_once():
    box = f"<w:txbxContent><w:p>{run('Allergy: penicillin')}</w:p></w:txbxContent>"
    mc = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
    content = word(f'<w:p {W} {mc}>{run("Before")}<w:r><mc:AlternateContent><mc:Choice Requires="wps">{box}</mc:Choice>'
                   f"<mc:Fallback>{box}</mc:Fallback></mc:AlternateContent></w:r></w:p>")
    assert text_of(content) == "Before\nAllergy: penicillin"


def test_word_tables_are_in_the_text_and_listed_once():
    rows = [["Subtest", "Scaled", "Percentile"]] + [[f"Subtest {n}", str(n), str(n + 30)] for n in range(1, 26)]
    content = word(tables=[rows, [["Presenting concern: panic attacks since May.", "Denies suicidal ideation."]]])
    text = text_of(content)
    assert "Subtest 25 | 25 | 55" in text
    assert "Presenting concern: panic attacks since May. | Denies suicidal ideation." in text
    listed = main.extract_tables_from_docx(content)["tables"]
    assert len(listed) == 2 and listed[0]["rows"][-1] == ["Subtest 25", "25", "55"]


def test_merged_and_nested_cells_are_not_repeated():
    document = docx.Document()
    table = document.add_table(2, 3)
    table.cell(0, 0).merge(table.cell(0, 1)).text = "Scale"
    table.cell(0, 2).text = "T"
    table.cell(1, 0).text = "Mood"
    inner = table.cell(1, 1).add_table(1, 1)
    inner.cell(0, 0).text = "inner note"
    table.cell(1, 2).text = "61"
    out = io.BytesIO()
    document.save(out)
    listed = main.extract_tables_from_docx(out.getvalue())["tables"]
    assert len(listed) == 1
    assert [listed[0]["headers"]] + listed[0]["rows"] == [["Scale", "", "T"], ["Mood", "inner note", "61"]]


def test_table_page_matches_the_text_page_so_excluding_it_works():
    page_break = para('<w:r><w:br w:type="page"/></w:r>')
    content = word(para(run("First page")), page_break, tables=[[["Scale", "T"], ["Mood", "61"]]])
    pages = main.extract_text_from_docx(content).byPage
    assert len(pages) == 2 and "Mood | 61" in pages[2]
    assert main.extract_tables_from_docx(content)["tables"][0]["page"] == 2
    assert main._docx_split_pages(content)["pages"] == list(pages.values())


def test_long_word_file_without_breaks_is_split_without_losing_lines():
    content = word(*[para(run(f"Line {n} " + "word " * 30)) for n in range(80)])
    pages = main.extract_text_from_docx(content).byPage
    assert len(pages) > 2
    assert [f"Line {n} " in "\n".join(pages.values()) for n in range(80)] == [True] * 80


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "cp1252", "utf-16"])
def test_accents_and_curly_quotes_survive(encoding):
    text = "José said “I’m fine”"
    assert main.extract_text_from_txt(text.encode(encoding)).byPage[1] == text
    assert "José" in main.extract_text_from_csv(f"Name,Note\nJosé,ok".encode(encoding)).byPage[1]


def test_long_sheets_are_read_and_a_cut_is_announced():
    import openpyxl
    for count, cut in ((180, False), (700, True)):
        book = openpyxl.Workbook()
        book.active.append(["Date", "Score"])
        for n in range(count):
            book.active.append([f"day {n}", f"score {n}x"])
        out = io.BytesIO()
        book.save(out)
        sheet = main.extract_text_from_excel(out.getvalue()).byPage[1]
        csv = main.extract_text_from_csv(("Date,Score\n" + "\n".join(f"d{n},score {n}x" for n in range(count))).encode()).byPage[1]
        for text in (sheet, csv):
            assert "score 179x" in text and ("more rows" in text) is cut


def scan_pdf(tilt=0, stamp=None):
    import ctypes

    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    from PIL import Image, ImageDraw
    from test_image_attachments import _font
    image = Image.new("RGB", (1275, 1650), "white")
    draw = ImageDraw.Draw(image)
    for n, line in enumerate(("Psychological Evaluation", "Client denied suicidal ideation, intent or plan.", "Anxiety T-Score 68")):
        draw.text((120, 200 + n * 60), line, fill="black", font=_font(24))
    out = io.BytesIO()
    image.rotate(tilt, resample=Image.BICUBIC, fillcolor="white").save(out, "PDF", resolution=150)
    if not stamp:
        return out.getvalue()
    document = pdfium.PdfDocument(out.getvalue())
    page = document[0]
    typed = raw.FPDFPageObj_CreateTextObj(document.raw, raw.FPDFText_LoadStandardFont(document.raw, b"Helvetica"), 10.0)
    buffer = ctypes.create_string_buffer(stamp.encode("utf-16-le") + b"\0\0")
    raw.FPDFText_SetText(typed, ctypes.cast(buffer, raw.FPDF_WIDESTRING))
    raw.FPDFPageObj_Transform(typed, 1, 0, 0, 1, 40, 770)
    raw.FPDFPage_InsertObject(page.raw, typed)
    raw.FPDFPage_GenerateContent(page.raw)
    out = io.BytesIO()
    document.save(out)
    return out.getvalue()


@pytest.mark.skipif(not main._tesseract_available(), reason="Tesseract is not installed")
@pytest.mark.parametrize("tilt,stamp", [(0, None), (2, None), (0, "FAX 03/14/2025 10:22 Page 3 of 12")])
def test_scanned_page_is_read_even_with_a_typed_fax_line(tilt, stamp):
    content = scan_pdf(tilt, stamp)
    readers = (main.extract_text_from_pdf(content).byPage[1], main.extract_text_from_pdf_capped(content)["byPage"][1],
               main.extract_text_from_pdf_page(content, 1)["text"])
    for text in readers:
        assert "Client denied suicidal ideation, intent or plan." in text and "68" in text
        assert not stamp or text.count("Page 3 of 12") >= 1


def test_typed_page_is_not_read_twice():
    assert main._merge_typed_and_ocr_text("Session note. Client is well.", "Session note. Client is weII.") == "Session note. Client is well."


def test_a_table_over_two_pages_is_listed_by_page():
    rows = [["Scale", "T"]] + [[f"Synthetic scale number {n} " + "x" * 90, str(n)] for n in range(1, 61)]
    content = word(tables=[rows])
    pages = main.extract_text_from_docx(content).byPage
    listed = main.extract_tables_from_docx(content)["tables"]
    assert len(pages) == len(listed) > 1
    for table in listed:
        assert table["headers"] == ["Scale", "T"] and table["header_page"] == 1
        for row in table["rows"]:
            assert " | ".join(row) in pages[table["page"]]
    assert sum(len(t["rows"]) for t in listed) == 60


def test_a_page_break_inside_a_paragraph_splits_it_there():
    content = word(para(run("Risk: No") + '<w:r><w:br w:type="page"/></w:r>' + run("risk reported today")))
    assert main.extract_text_from_docx(content).byPage == {1: "Risk: No", 2: "risk reported today"}


def test_typed_columns_keep_their_page():
    page_break = para('<w:r><w:br w:type="page"/></w:r>')
    content = word(para(run("One")), page_break, para(run("Two")))
    assert main._read_docx(content)["prose"] == {1: "One", 2: "Two"}


def test_checkboxes_dropdowns_and_symbols_are_read():
    w14 = 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"'

    def modern(value):
        return (f'<w:sdt {w14}><w:sdtPr><w14:checkbox><w14:checked w14:val="{value}"/></w14:checkbox></w:sdtPr>'
                f"<w:sdtContent>{run('?')}</w:sdtContent></w:sdt>")

    def legacy(inner):
        return f'<w:r><w:fldChar w:fldCharType="begin"><w:ffData>{inner}</w:ffData></w:fldChar></w:r>'

    content = word(
        para(modern(1) + run(" Denies SI ") + modern(0) + run(" Reports SI")),
        para(legacy('<w:checkBox><w:default w:val="0"/><w:checked/></w:checkBox>') + run(" Panic ")
             + legacy('<w:checkBox><w:default w:val="0"/></w:checkBox>') + run(" Mania")),
        para(run("Risk: ") + legacy('<w:ddList><w:result w:val="1"/><w:listEntry w:val="Low"/><w:listEntry w:val="High"/></w:ddList>')),
        para('<w:r><w:sym w:font="Wingdings" w:char="F0FE"/></w:r>' + run(" Yes ") + '<w:r><w:sym w:font="Wingdings" w:char="F0A8"/></w:r>'
             + run(" No, T ") + '<w:r><w:sym w:font="Symbol" w:char="F0B3"/></w:r>' + run(" 65 ") + '<w:r><w:sym w:font="Odd" w:char="F001"/></w:r>'))
    assert text_of(content) == ("[x] Denies SI [ ] Reports SI\n[x] Panic [ ] Mania\nRisk: High\n"
                                "[x] Yes [ ] No, T \u2265 65 [symbol]")


def test_tracked_changes_inside_a_table():
    cell = f'<w:tc><w:p>{run("Client is ")}<w:ins w:id="1" w:author="a">{run("not ")}</w:ins>{run("at risk")}</w:p></w:tc>'
    content = word(f'<w:tbl {W}><w:tr><w:tc><w:p>{run("Risk")}</w:p></w:tc>{cell}</w:tr></w:tbl>')
    assert text_of(content) == "Risk | Client is not at risk"


@pytest.mark.parametrize("typed, read, expected", [
    ("FAX CONFIDENTIAL Page 1 of 4", "FAX CONFIDENTIAL Page 1 of 4\nNo SI", "FAX CONFIDENTIAL Page 1 of 4\nNo SI"),
    ("FAX CONFIDENTIAL Page 1 of 4", "FAX CONF1DENTIAL Page 1 of 4\nNo SI", None),
    ("FAX CONFIDENTIAL Page 1 of 4", "FAX CONFIDENTAL Page 1 of 4\nNo SI", "FAX CONFIDENTIAL Page 1 of 4\nNo SI"),
    ("Reports SI. No plan stated.", "No SI", "Reports SI. No plan stated.\nNo SI"),
    ("PHQ-9 score 14 on Monday", "PHQ-9 score 19 on Monday", "PHQ-9 score 14 on Monday\nPHQ-9 score 19 on Monday"),
])
def test_scan_lines_missing_from_the_typed_text_are_kept(typed, read, expected):
    merged = main._merge_typed_and_ocr_text(typed, read)
    assert merged.endswith("No SI") if expected is None else merged == expected


@pytest.mark.skipif(not main._tesseract_available(), reason="Tesseract is not installed")
@pytest.mark.parametrize("blur,readable", [(0, True), (3, False)])
def test_blurred_scores_under_sharp_headings_are_not_sent_to_the_model(blur, readable):
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
    font = ImageFont.load_default(size=20)
    words, scores = Image.new("L", (1000, 760), 255), Image.new("L", (1000, 760), 255)
    for line in range(8):
        ImageDraw.Draw(words).text((40, 30 + 32 * line), "The client completed every measure with good effort today", font=font, fill=0)
    names = ["Attention", "Memory", "Hostility", "Language", "Planning", "Fatigue", "Worry"]
    for column, heading in enumerate(["Scale", "Raw", "Standard", "Percentile"]):
        ImageDraw.Draw(words).text((40 + 240 * column, 320), heading, font=font, fill=0)
    for row, name in enumerate(names):
        ImageDraw.Draw(words).text((40, 370 + 48 * row), name, font=font, fill=0)
        for column in (1, 2, 3):
            ImageDraw.Draw(scores).text((40 + 240 * column, 370 + 48 * row), str(43 + 7 * row + 11 * column), font=font, fill=0)
    out = io.BytesIO()
    ImageChops.darker(words, scores.filter(ImageFilter.GaussianBlur(blur))).save(out, "PNG")
    entry = {}
    main.extract_text_from_image(out.getvalue(), entry)
    assert bool(entry.get("_image_legible")) is readable


def test_spreadsheets_and_previews_are_never_written_to_disk(monkeypatch):
    import openpyxl
    import tempfile

    def refuse(*_args, **_kwargs):
        raise AssertionError("client content was written to a temporary file")
    monkeypatch.setattr(tempfile, "NamedTemporaryFile", refuse)
    book = openpyxl.Workbook()
    book.active.append(["Scale", "T"])
    book.active.append(["Mood", 74])
    out = io.BytesIO()
    book.save(out)
    rows = main._extract_excel_sheet_rows(out.getvalue(), 100, 100)[0]["raw_rows"]
    assert [[str(cell) for cell in row if cell is not None] for row in rows] == [["Scale", "T"], ["Mood", "74"]]
    entry = {"type": "excel", "content": out.getvalue(), "name": "scores.xlsx", "mime": ""}
    first = main._ensure_thumbnail_cached(entry, 1)
    assert first[:2] == b"\xff\xd8" and main._ensure_thumbnail_cached(entry, 1) is first


def test_temporary_files_go_to_a_private_folder_that_is_emptied_at_startup(monkeypatch, tmp_path):
    import os
    import tempfile
    monkeypatch.setattr(tempfile, "tempdir", None)
    monkeypatch.setattr(main, "_default_app_data_dir", lambda: str(tmp_path))
    (tmp_path / "private_temp").mkdir()
    (tmp_path / "private_temp" / "left-by-a-crash.pdf").write_bytes(b"client")
    main._use_private_temp_folder()
    assert tempfile.gettempdir() == str(tmp_path / "private_temp") and not os.listdir(tempfile.gettempdir())
    if os.name != "nt":
        assert (os.stat(tempfile.gettempdir()).st_mode & 0o777) == 0o700
