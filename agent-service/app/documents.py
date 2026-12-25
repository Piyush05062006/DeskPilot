"""Reads the text out of an uploaded PDF or Word file."""
import io

from docx import Document
from pypdf import PdfReader


class UnreadableFile(Exception):
    pass


def _pdf(data):
    return "\n\n".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(data)).pages)


def _docx(data):
    document = Document(io.BytesIO(data))
    lines = [p.text for p in document.paragraphs]
    for table in document.tables:
        lines += [" | ".join(cell.text for cell in row.cells) for row in table.rows]
    return "\n\n".join(line for line in lines if line.strip())


READERS = {".pdf": _pdf, ".docx": _docx}


def extract_text(name: str, data: bytes) -> str:
    reader = next((read for ext, read in READERS.items() if name.lower().endswith(ext)), None)
    if reader is None:
        raise UnreadableFile("Only PDF and Word (.docx) files can be read")
    try:
        text = reader(data).strip()
    except Exception as error:
        raise UnreadableFile("This file is damaged or password protected") from error
    if not text:
        raise UnreadableFile("No text found. Scanned pages (pictures of text) are not supported")
    return text
