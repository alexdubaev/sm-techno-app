"""Client-facing supply lead times, without free-text purchasing information."""
import re


_DURATION = re.compile(
    r"\d{1,3}(?:\s*[-–—]\s*\d{1,3})?\s*"
    r"(?:(?:рабочих|календарных|раб\.|кал\.)\s*)?"
    r"(?:дн(?:я|ей|\.)?|день|недел(?:я|и|ь)|нед\.|месяц(?:а|ев)?|мес\.|"
    r"час(?:а|ов)?|ч\.|days?|weeks?|months?|hours?)",
    re.IGNORECASE,
)
_DATE = re.compile(r"(?:до\s+)?(?:\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})", re.IGNORECASE)


def customer_lead_time(value: str) -> str:
    text = " ".join(value.split())
    if (
        text.casefold() in {"в наличии", "со склада", "сегодня", "завтра", "неделя", "месяц", "in stock"}
        or _DURATION.fullmatch(text)
        or _DATE.fullmatch(text)
    ):
        return text
    return ""
