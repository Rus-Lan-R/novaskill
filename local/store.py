"""Read rows or append a single validated address to the local preview workbook."""
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from zoneinfo import ZoneInfo

from openpyxl import load_workbook


def store(path, email):
    book = load_workbook(path, rich_text=True)
    sheet = book["Задача 2"]
    if sheet["A1"].value != "Email":
        raise ValueError("Missing Email column")

    # The template already formats 1,000 empty rows, so max_row is not the end of data.
    rows = []
    last = 1
    for index, (address, timestamp) in enumerate(
        sheet.iter_rows(min_row=2, max_col=2, values_only=True), start=2
    ):
        if address is not None or timestamp is not None:
            last = index
            rows.append([address, timestamp])
    if email is None:
        return {"rows": rows}

    time = datetime.now(ZoneInfo("Europe/Moscow")).strftime("%d.%m.%Y %H:%M:%S")
    for column, text in enumerate([email, time], start=1):
        cell = sheet.cell(last + 1, column)
        cell.value = text
        cell.data_type = "s"  # Valid addresses may start with "=".
        cell.number_format = "@"

    with NamedTemporaryFile(dir=path.parent, suffix=".xlsx", delete=False) as temp:
        draft = Path(temp.name)
    try:
        book.save(draft)
        os.replace(draft, path)
    finally:
        draft.unlink(missing_ok=True)
    return {"saved": True}


if __name__ == "__main__":
    print(json.dumps(store(Path(sys.argv[1]), json.load(sys.stdin))))
