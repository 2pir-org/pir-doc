"""Подготовить исходники встроенного πR Doc локально, без обращения к GitHub."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile


DOWNLOAD = "https://github.com/2pir-org/pir-doc/releases/download/"
FIRST = {
    "version": "0.1.0",
    "sha256": "5c639fe467b89eae98c82134b8fc4245d06219a6f73e4beb6584de304dbbfe8c",
    "url": DOWNLOAD + "paralegal-1.3.112/pir-doc-paralegal-1.3.112.tar.gz",
}
VENDOR = "vendor/pir-doc/"
LEGACY_VENDOR = "vendor/svod/"
SUPPORT = ("README.md", "SHA256SUMS", "package.json", "package-lock.json", "verify.test.mjs",
           "build/build-web.mjs", "build/vite.config.mjs")
SOURCE = r"(?:LICENSE|NOTICE\.md|package\.json|server/[\w-]+\.mjs|web/[\w-]+\.(?:js|css|html))"
OUTPUT = r"web/dist/(?:[\w-]+\.html|assets/[\w.-]+\.(?:js|css))"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def number(version):
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version):
        raise ValueError("Ожидалась версия редактора X.Y.Z")
    return tuple(map(int, version.split(".")))


def snapshot(root):
    if root.is_symlink():
        raise ValueError("Ссылка вместо каталога снимка")
    root = root.resolve(strict=True)

    def read(name):
        path = root / name
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Ссылка или отсутствующий файл снимка {name}")
        return path.read_bytes()

    files = {name: read(name) for name in SUPPORT}
    # У прежних архивов неизменны и пути файлов, и байты описи.
    roots = [prefix for prefix in (VENDOR, LEGACY_VENDOR) if (root / prefix).exists()]
    if len(roots) != 1:
        raise ValueError("Ожидался один каталог редактора")
    vendor = roots[0]
    dist = vendor + "web/dist/"
    source = re.compile(re.escape(vendor) + SOURCE)
    output = re.compile(re.escape(vendor) + OUTPUT)
    listed = {}
    for line in files["SHA256SUMS"].decode().splitlines():
        sha, _, name = line.partition("  ")
        if not (source.fullmatch(name) or output.fullmatch(name)) or name in listed:
            raise ValueError(f"Недопустимый или повторный путь в SHA256SUMS {name}")
        if not re.fullmatch("[a-f0-9]{64}", sha):
            raise ValueError("Некорректная запись SHA256SUMS")
        listed[name] = sha
        if name.startswith(dist) and not (root / dist).exists():
            continue  # В репозитории хранятся исходники, dist появляется после npm run build.
        data = read(name)
        if digest(data) != sha:
            raise ValueError(f"Не совпадает SHA256SUMS для {name}")
        if not name.startswith(dist):
            files[name] = data
    required = {vendor + p for p in ("LICENSE", "NOTICE.md", "package.json", "server/index.mjs",
                                     "web/doc.html", "web/index.html", "web/dist/doc.html", "web/dist/index.html")}
    if not required <= listed.keys() or digest(files["SHA256SUMS"]).encode() not in files["verify.test.mjs"]:
        raise ValueError("Неполная опись SHA256SUMS или её хеш не закреплён в verify.test.mjs")
    for path in (root / vendor).rglob("*"):
        name = path.relative_to(root).as_posix()
        if (source.fullmatch(name) or output.fullmatch(name)) and name not in listed:
            raise ValueError(f"Файл отсутствует в SHA256SUMS {name}")
    version = json.loads(files[vendor + "package.json"])["version"]
    number(version)
    return version, files


def inputs(files):
    # Сравниваем исходники, настройки сборки и зависимости. Номер сам по себе
    # не повод публиковать ещё одну копию. Сборка и её опись проверяются отдельно.
    files = {VENDOR + k[len(LEGACY_VENDOR):] if k.startswith(LEGACY_VENDOR) else k: v
             for k, v in files.items()}
    result = {k: v for k, v in files.items() if k.startswith((VENDOR, "build/"))}
    # В первом снимке номер приложения попал в подпись поставки и имя скачивания.
    # Эти метки не меняют редактор. Сами архивы и их описи остаются неизменными.
    for page in ("web/index.html", "web/doc.html"):
        key = VENDOR + page
        result[key] = re.sub(rb'download="pir-doc-paralegal-\d+\.\d+\.\d+\.tar\.gz"',
                             b'download="pir-doc-source.tar.gz"', result[key])
    notice = VENDOR + "NOTICE.md"
    result[notice] = re.sub(rb"Paralegal \d+\.\d+\.\d+", b"Paralegal", result[notice])
    for name in (VENDOR + "package.json", "package.json", "package-lock.json"):
        data = json.loads(files[name])
        data.pop("version", None)
        if name == "package-lock.json":
            data["packages"][""].pop("version", None)
        result[name] = data
    return result


def archive(version, files):
    prefix = "pir-doc-paralegal-1.3.112" if version == FIRST["version"] else "pir-doc-" + version
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, filename="", mode="wb", mtime=0, compresslevel=9) as stream:
        with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as tar:
            for name, body in sorted(files.items()):
                item = tarfile.TarInfo(f"{prefix}/{name}")
                item.mode, item.size = 0o644, len(body)
                tar.addfile(item, io.BytesIO(body))
    payload = out.getvalue()
    url = FIRST["url"] if version == FIRST["version"] else f"{DOWNLOAD}embedded-v{version}/{prefix}.tar.gz"
    return {"version": version, "sha256": digest(payload), "url": url}, payload


def plan(args):
    version, files = snapshot(args.snapshot)
    pinned = json.loads(args.previous_json.read_bytes()) if args.previous_json else FIRST
    if args.audit:
        action = "audit"
        meta, payload = archive(version, files)
        if meta != pinned:
            raise ValueError("Архив не совпадает с pir-doc.json")
    else:
        old, prior = snapshot(args.previous)
        if archive(old, prior)[0] != pinned:
            raise ValueError("Предыдущий снимок не совпадает с pir-doc.json")
        if inputs(files) == inputs(prior):
            return {"action": "reuse", **pinned}
        if number(version) <= number(old):
            raise ValueError("После изменения исходников увеличьте версию vendor/pir-doc/package.json")
        action = "prepare"
        meta, payload = archive(version, files)
    if args.out:
        args.out.mkdir()
        (args.out / meta["url"].split("/")[-1]).write_bytes(payload)
        (args.out / "pir-doc.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return {"action": action, **meta}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("snapshot", type=Path, help="Снимок встроенного редактора")
    cli.add_argument("--previous", type=Path, help="Снимок последнего опубликованного редактора")
    cli.add_argument("--previous-json", type=Path, help="Доверенный pir-doc.json последней публикации")
    cli.add_argument("--out", type=Path, help="Новый каталог результата. Без него выводится только план")
    cli.add_argument("--audit", action="store_true", help="Воспроизвести и сверить закреплённый архив")
    args = cli.parse_args()
    if not args.audit and not (args.previous and args.previous_json):
        cli.error("Для сравнения нужны --previous и --previous-json последнего выпуска редактора")
    try:
        print(json.dumps(plan(args), ensure_ascii=False))
    except (OSError, ValueError, KeyError, TypeError) as error:
        cli.error(str(error))
