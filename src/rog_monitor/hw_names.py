"""Short, recognisable names of processors and graphics cards, for showing to a person.

Whatever matches on a name (chip code, tables) keeps the text the system gives."""

from __future__ import annotations

import re

_RULES = tuple((re.compile(pattern), with_) for pattern, with_ in (
    (r"(?i)\((?:r|tm|c)\)|[®™©]", ""),
    (r"/PCIe\b.*$|/SSE2$", ""),  # OpenGL renderer: the bus it came through
    (r"^Mesa (?:DRI )?", ""),
    (r"\s*\((?:RADV|radeonsi)\b[^)]*\)$", ""),  # driver and chip code after a card name
    (r"^(Intel\b.*?)\s*\([A-Z]{2,4}\d?(?:-[A-Z0-9]+)?(?: GT?\d+)?\)$", r"\1"),
    (r"^\d+(?:st|nd|rd|th) Gen (?=Intel\b)", ""),
    (r"\s*@\s*[\d.]+\s*[GM]Hz$", ""),
    (r"^(Intel\b.*?) CPU\b", r"\1"),
    (r"\s+(?:\d+|[A-Z][a-z]+)-Core Processor$", ""),
    (r"^(AMD\b.*?)\s+(?:with|w/) Radeon\b.*$", r"\1"),
    # PCI database: "chip [marketing name]", the marketing name wins
    (r"^[^\[\]]*\[([^\[\]]+)\](?:\s*\(rev \w+\))?$", r"\1"),
    (r"^[A-Z]\w+ Lake(?:-\w+)*(?: GT[\d.]+)? (?=(?:U?HD|Iris)\b)", ""),
    (r"^(?=(?:U?HD Graphics|Iris|Arc)\b)", "Intel "),
    (r"\b(Arc A\d+M?) Graphics$", r"\1"),
    (r"^(?:NVIDIA )?GeForce (?=(?:RTX|GTX|GT|MX)[ \d])", ""),
    (r"^NVIDIA (?=(?:RTX|GTX|Quadro) )", ""),
    (r" Laptop GPU$", " Laptop"),
    (r"\s{2,}", " "),
))


def clean(name: str | None) -> str | None:
    """The short name; None and "" stay as they are, and cleaning twice changes nothing."""
    if not name:
        return name
    out = name.strip()
    for pattern, with_ in _RULES:
        out = pattern.sub(with_, out)
    return out.strip() or name
