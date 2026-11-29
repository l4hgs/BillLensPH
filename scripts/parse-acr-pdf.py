#!/usr/bin/env python3
"""
BillLens PH — Official PhilHealth ACR Annex PDF Parser
======================================================
Extracts (case_code, procedure_keyword, total_case_rate, hci_fee, prof_fee)
rows from PhilHealth All Case Rates (ACR) Annex A (ICD-10 medical cases) and
Annex B (RVS surgical procedures) PDFs into clean CSV ready for
`npm run import:acr`.

Handles PhilHealth PDF kerning quirks such as spaces inside peso figures
(e.g. "1 7,355.00", "8 ,190.00") and trailing/glued currency columns on
description cells (e.g. "ABDOMINAL ACTINOMYCOSIS17,355.0012,148.505,206.50").

Usage:
  python scripts/parse-acr-pdf.py --input data/AnnexA-ListofMedicalCaseRates.pdf --output data/annex_a.csv --annex icd10
  python scripts/parse-acr-pdf.py --input data/AnnexB-ListofProcedureCaseRates.pdf --output data/annex_b.csv --annex rvs

Requirements:
  pip install pdfplumber
"""

from __future__ import annotations

import argparse
import csv
import re
import sys
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

try:
    import pdfplumber
except ImportError as exc:  # pragma: no cover
    sys.stderr.write(
        "Missing dependency: pdfplumber. Install it with `pip install pdfplumber`.\n"
    )
    raise SystemExit(1) from exc

# Matches 5-digit RVS codes (e.g., 44950) or ICD-10 codes (e.g., J18.9, A97.1, I10, E11.10)
RVS_CODE_RE = re.compile(r"^\d{5}$")
ICD10_CODE_RE = re.compile(r"^[A-TV-Z][0-9]{2}(?:\.[0-9A-Z]{1,4})?$", re.IGNORECASE)

# Exact money cell after stripping internal PDF kerning spaces (e.g., "1 7,355.00" -> "17,355.00")
MONEY_EXACT_RE = re.compile(
    r"^[₱P]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?$"
)

# Currency token with explicit 2-decimal centavos, allowing PDF kerning spaces
# inside the integer/comma portion (e.g., "1 7,355.00", "8 ,190.00", "5,206.50")
DECIMAL_MONEY_TOKEN_RE = re.compile(
    r"[₱P]?(?:\d(?:\s?\d){0,2}(?:\s?,\s?\d{3})+|\d+)\.\d{2}"
)

# Trailing currency decimal check on cleaned procedure_keyword
TRAILING_CURRENCY_RE = re.compile(r"(?:[₱P]\s*)?\d[\d\s,]*\.\d{2}\s*$")


def clean_cell(value: Optional[str]) -> str:
    if value is None:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def parse_money(value: str) -> Optional[float]:
    cleaned = clean_cell(value).replace("PHP", "").replace("Php", "").strip()
    if not cleaned or cleaned in {"-", "—", "N/A", "n/a"}:
        return None
    # PhilHealth Annex A PDFs often insert kerning spaces inside numbers:
    # "1 7,355.00", "8 ,190.00", "1 2,148.50"
    compact = re.sub(r"\s+", "", cleaned)
    if not MONEY_EXACT_RE.match(compact):
        return None
    numeric = compact.lstrip("₱P").replace(",", "")
    try:
        return round(float(numeric), 2)
    except ValueError:
        return None


def extract_trailing_amounts_from_text(text: str) -> Tuple[str, List[float]]:
    """
    Detects and strips trailing decimal peso amounts from a description cell,
    whether space-separated ("ABDOMINAL ACTINOMYCOSIS 1 7,355.00 1 2,148.50")
    or glued without spaces ("ABDOMINAL ACTINOMYCOSIS17,355.0012,148.505,206.50").
    Returns (cleaned_text, extracted_amounts_in_order).
    """
    working = clean_cell(text)
    matches = list(DECIMAL_MONEY_TOKEN_RE.finditer(working))
    if not matches:
        return working, []

    # Walk backwards from the end of the string collecting contiguous trailing amounts
    trailing: List[re.Match[str]] = []
    expected_end = len(working)
    for m in reversed(matches):
        gap = working[m.end() : expected_end]
        if gap.strip() == "":
            trailing.append(m)
            expected_end = m.start()
        else:
            break

    if not trailing:
        return working, []

    trailing.reverse()
    cut_pos = trailing[0].start()
    prefix = working[:cut_pos].rstrip(" ,;:-")
    extracted: List[float] = []
    for m in trailing:
        val = parse_money(m.group(0))
        if val is not None:
            extracted.append(val)

    return clean_cell(prefix), extracted


def is_valid_case_code(code: str, annex: str) -> bool:
    c = code.strip().upper()
    if not c:
        return False
    if annex == "rvs":
        return bool(RVS_CODE_RE.match(c))
    if annex == "icd10":
        return bool(ICD10_CODE_RE.match(c))
    return bool(RVS_CODE_RE.match(c) or ICD10_CODE_RE.match(c))


def resolve_fee_triplet(amounts: List[float]) -> Tuple[float, float, float]:
    """
    Maps 1, 2, or 3 extracted peso values to (total_case_rate, hci_fee, prof_fee).
    PhilHealth Annex tables order columns as:
      [Case Rate (Total), Health Facility Fee (HCI), Professional Fee (PF)]
    """
    if len(amounts) >= 3:
        # Check the last 3 amounts first (in case a description had an inline number),
        # or the first 3 amounts.
        candidates = [amounts[:3]]
        if len(amounts) > 3:
            candidates.insert(0, amounts[-3:])

        for a, b, c in candidates:
            if a > 0 and abs((b + c) - a) <= 1.0:
                return (round(a, 2), round(b, 2), round(c, 2))
            if c > 0 and abs((a + b) - c) <= 1.0:
                return (round(c, 2), round(a, 2), round(b, 2))

        a, b, c = amounts[-3:]
        total_rate = max(a, b, c)
        others = sorted([a, b, c], reverse=True)[1:]
        return (round(total_rate, 2), round(others[0], 2), round(others[1], 2))

    if len(amounts) == 2:
        a, b = amounts[0], amounts[1]
        if a >= b:
            return (round(a, 2), round(b, 2), round(max(0.0, a - b), 2))
        return (round(b, 2), round(a, 2), round(max(0.0, b - a), 2))

    return (round(amounts[0], 2), 0.0, 0.0)


def extract_row_from_cells(
    cells: List[Optional[str]], annex: str
) -> Optional[Tuple[str, str, float, float, float]]:
    cleaned = [clean_cell(c) for c in cells]
    non_empty = [c for c in cleaned if c]
    if len(non_empty) < 2:
        return None

    # Locate the first cell that starts with a valid RVS or ICD-10 code
    code_idx = -1
    for i, cell in enumerate(cleaned[:3]):
        if not cell:
            continue
        token = cell.split(" ")[0].strip().upper().rstrip("+*")
        if is_valid_case_code(token, annex):
            code_idx = i
            break

    if code_idx == -1:
        return None

    case_code = cleaned[code_idx].split(" ")[0].strip().upper().rstrip("+*")
    remaining = cleaned[code_idx + 1 :]

    # Separate standalone money cells from description cells, and strip any
    # trailing/glued peso columns embedded in description cells.
    desc_parts: List[str] = []
    amounts: List[float] = []

    for cell in remaining:
        if not cell:
            continue
        exact_val = parse_money(cell)
        if exact_val is not None:
            amounts.append(exact_val)
            continue

        # Check if multiple spaced/glued amounts are packed into one cell
        prefix, embedded = extract_trailing_amounts_from_text(cell)
        if embedded:
            if prefix:
                desc_parts.append(prefix)
            amounts.extend(embedded)
        else:
            desc_parts.append(cell)

    if not amounts:
        return None

    procedure_keyword = clean_cell(" ".join(desc_parts))
    # Final safety pass in case joining parts left trailing decimals
    procedure_keyword, extra_trailing = extract_trailing_amounts_from_text(
        procedure_keyword
    )
    if extra_trailing:
        amounts = extra_trailing + amounts

    if not procedure_keyword or len(procedure_keyword) < 2:
        return None

    total_rate, hci_fee, prof_fee = resolve_fee_triplet(amounts)
    if total_rate <= 0:
        return None

    # Validation assertions: no trailing currency decimals in keyword, and
    # explicit HCI + PF must sum to Total Case Rate within ₱1.00.
    assert not TRAILING_CURRENCY_RE.search(
        procedure_keyword
    ), f"Trailing currency decimal remained in procedure_keyword for {case_code}: {procedure_keyword!r}"

    if hci_fee > 0 or prof_fee > 0:
        assert (
            abs((hci_fee + prof_fee) - total_rate) <= 1.0
        ), f"Split mismatch for {case_code}: hci={hci_fee}, pf={prof_fee}, total={total_rate}"

    return (case_code, procedure_keyword, total_rate, hci_fee, prof_fee)


def parse_pdf(
    pdf_path: Path, annex: str
) -> Iterable[Tuple[str, str, float, float, float]]:
    seen: dict[str, Tuple[str, str, float, float, float]] = {}

    with pdfplumber.open(str(pdf_path)) as pdf:
        for page in pdf.pages:
            tables = page.extract_tables() or []
            for table in tables:
                for row in table:
                    if not row:
                        continue
                    parsed = extract_row_from_cells(row, annex)
                    if parsed:
                        code = parsed[0]
                        if code not in seen:
                            seen[code] = parsed

    return seen.values()


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Extract PhilHealth ACR Annex A/B PDF tables into CSV."
    )
    parser.add_argument("--input", required=True, help="Path to PhilHealth Annex PDF")
    parser.add_argument("--output", required=True, help="Output CSV path")
    parser.add_argument(
        "--annex",
        choices=["auto", "icd10", "rvs"],
        default="auto",
        help="Annex type: icd10 (Annex A), rvs (Annex B), or auto (default)",
    )
    args = parser.parse_args()

    input_path = Path(args.input)
    if not input_path.exists():
        sys.stderr.write(f"Input PDF not found: {input_path}\n")
        return 1

    rows = list(parse_pdf(input_path, args.annex))
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    with output_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(
            ["case_code", "procedure_keyword", "total_case_rate", "hci_fee", "prof_fee"]
        )
        for row in rows:
            writer.writerow(row)

    print(f"Extracted {len(rows)} PhilHealth ACR rows -> {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
