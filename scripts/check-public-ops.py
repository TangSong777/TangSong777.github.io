"""Check public deployment notes without displaying values."""
import argparse
import ipaddress
from pathlib import Path
import re

IP = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])")
IPV6 = re.compile(r"(?<![\w:])(?:[0-9a-f]{1,4}:){2,}[0-9a-f:]{1,35}(?![\w:])", re.I)
MAC = re.compile(r"(?i)(?<![a-z0-9:])(?:[0-9a-f]{2}:){5}[0-9a-f]{2}(?![a-z0-9:])")
TAILNET = re.compile(r"\b[A-Za-z0-9][A-Za-z0-9.-]*\.ts\.net\b", re.I)
OP_ID = re.compile(r"(?im)(\b(?:zerotier-cli\s+(?:join|leave)\s+|\b(?:network[_ ]?id|网络\s*id|设备\s*id|node[_ ]?id|tunnel[_ ]?id)[\s:=：\x60'\"\\]+))([a-f0-9]{10,16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?![a-f0-9-])")
PROFILE_LINK = re.compile(r"(?im)(\b(?:HostName|ssh[ \t]+(?:[a-z0-9_-]+@)?))([a-z0-9][a-z0-9.-]*\.local)\b")
TEXT = frozenset({".md", ".txt", ".yml", ".yaml", ".ps1", ".py", ".cpp", ".h", ".cs",
                  ".js", ".mjs", ".sh", ".json", ".html", ".toml", ".ini", ".lua", ".iss", ".service"})


def ops_path(path: str) -> bool:
    name = path.lower()
    return (name.startswith("source/") and
            (any(match in name for match in ("rock5b", "rock5b-services", "ssh专项", "ssh学习"))
             or ("zerotier" in name and ("openwrt" in name or "虚拟局域网" in name)))) or \
           name == "tools/article-studio/public/__fakeapi.js"


# Python also classifies the three RFC 5737 documentation ranges as private.
EXAMPLE_BLOCKS = tuple(map(ipaddress.ip_network, (
    "192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24",
)))


def scrub_ip(match):
    try:
        ip = ipaddress.ip_address(match[0])
    except ValueError:
        return match[0]
    if ip.is_loopback or ip.is_unspecified or ip.is_multicast:
        return match[0]
    if ip.version == 6:
        return match[0] if ip in ipaddress.ip_network("2001:db8::/32") else "2001:db8::20"
    if not (ip.is_private or ip in ipaddress.ip_network("100.64.0.0/10")):
        return match[0]
    first, _, _, last = match[0].split(".")
    if last in {"0", "255"} or first == "0" or any(ip in block for block in EXAMPLE_BLOCKS):
        return match[0]
    return "192.0.2.20"


def scrub_ops(text: str) -> str:
    text = IP.sub(scrub_ip, text)
    text = MAC.sub("02:00:00:00:00:00", text)
    text = IPV6.sub(scrub_ip, text)
    text = TAILNET.sub("device.example.invalid", text)
    text = OP_ID.sub(r"\1<id>", text)
    return PROFILE_LINK.sub(r"\1device.example.invalid", text)



def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sanitize-export", type=Path)
    args = parser.parse_args()
    if args.sanitize_export:
        root = args.sanitize_export.resolve(strict=True)
        for page in root.rglob("*.md"):
            name = Path("source/siyuan") / page.relative_to(root)
            if ops_path(name.as_posix()):
                text = page.read_text(encoding="utf-8")
                cleaned = scrub_ops(text)
                if scrub_ops(cleaned) != cleaned:
                    raise SystemExit("Unstable public redaction")
                if cleaned != text:
                    page.write_text(cleaned, encoding="utf-8")
        return
    sources = list(Path("source").rglob("*.md"))
    sources.append(Path("tools/article-studio/public/__fakeapi.js"))
    matches = []
    for source in sources:
        if not source.is_file() or not ops_path(source.as_posix()):
            continue
        text = source.read_text(encoding="utf-8-sig")
        if scrub_ops(text) != text:
            matches.append(source.as_posix())
    if matches:
        raise SystemExit("Use example addresses and identifiers in public deployment notes:\n" + "\n".join(matches))
    print("Public deployment notes checked.")


if __name__ == "__main__":
    main()
