"""Подготовить исходники πR Doc локально, без обращения к GitHub."""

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


def historical(root):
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
    vendor = LEGACY_VENDOR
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


# Включаем только материалы самого редактора. Данные, история прежних версий,
# рабочее окружение, установленные пакеты и сборка в исходники не попадают.
SUPPORT_FILES = (
    "README.md", "package-lock.json", "vite.config.mjs", "Dockerfile", "docker-compose.yml",
    ".dockerignore", ".gitignore", ".env.example", "scripts/release.py",
    "scripts/smoke.sh", "scripts/docker-check.sh", "scripts/mcp-check.mjs",
    "test/fixtures/contract.docx", "test/e2e.mjs", "test/endurance.mjs",
    "test/unit/distribution.test.mjs", "test/unit/access.test.mjs", "test/unit/base-path.test.mjs",
    "test/unit/changes.test.mjs", "test/unit/release.test.mjs",
    "test/integration/base-path.test.mjs", "test/integration/changes.test.mjs", "test/integration/flow.test.mjs",
)
PROGRAM = ("LICENSE", "NOTICE.md", "package.json",
           "server/agent.mjs", "server/auth.mjs", "server/changes.mjs", "server/cli.mjs",
           "server/config.mjs", "server/export.mjs", "server/http.mjs", "server/index.mjs", "server/mcp.mjs",
           "server/rooms.mjs", "server/store.mjs",
           "web/app.js", "web/contract-review.js", "web/doc.html", "web/doc.js",
           "web/editor-appearance.js", "web/index.html", "web/invitations.js",
           "web/shared.js", "web/style.css", "web/superdoc-ru.js")
ARCHIVE = "web/dist/pir-doc-source.tar.gz"


def check_engine(sources, files, lock):
    """Проверяем происхождение движка отдельно от номеров обёрток SDK и CLI."""
    web = sources["superdoc"]
    sdk = sources["@superdoc-dev/sdk"]
    if web["file"] != sdk["file"] or web["commit"] != sdk["commit"]:
        raise ValueError("Для веб-редактора и SDK нужны общие исходники SuperDoc")
    root = "superdoc-" + web["version"] + "/"
    with tarfile.open(fileobj=io.BytesIO(files[web["file"]]), mode="r:gz") as archive:
        for path, version in (("packages/superdoc", web["version"]),
                              ("packages/sdk/langs/node", sdk["version"]),
                              ("apps/cli", sdk["cli"])):
            manifest = archive.extractfile(root + path + "/package.json")
            if not manifest or json.load(manifest)["version"] != version:
                raise ValueError("Неверная версия в исходниках " + path)
    for path, entry in lock["packages"].items():
        if path.startswith("node_modules/@superdoc-dev/sdk-") and entry["version"] != sdk["version"]:
            raise ValueError("Версия платформенного пакета SDK отличается от общей")


def snapshot(root):
    if root.is_symlink():
        raise ValueError("Ссылка вместо каталога выпуска")
    root = root.resolve(strict=True)
    if not (root / "server/index.mjs").is_file():
        return historical(root)

    def read(name):
        path = root / name
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Ссылка или отсутствующий файл выпуска {name}")
        return path.read_bytes()

    # У прежних независимых выпусков не было обработки обсуждений при выгрузке.
    version = json.loads(read("package.json"))["version"]
    previous = version in {"0.1.1", "0.1.2"}
    program = tuple(name for name in PROGRAM if not previous or name != "server/export.mjs")
    support = SUPPORT_FILES
    if number(version) >= (0, 1, 4):
        support += ("test/integration/storage.test.mjs",)
    files = {name: read(name) for name in program + support}
    pkg = json.loads(files["package.json"])
    lock = json.loads(files["package-lock.json"])
    # Первая автономная редакция сохраняется только для сверки предыдущего выпуска.
    if version != "0.1.1":
        for name in ("upstream/sources.json", "scripts/build-upstream.sh"):
            files[name] = read(name)
        pending = {"superdoc", "@superdoc-dev/sdk"}
        sources = json.loads(files["upstream/sources.json"])["sources"]
        for item in sources:
            name, dependency = item["file"], item["name"]
            if (dependency not in pending or not re.fullmatch(r"upstream/[a-z0-9.-]+", name)
                    or not re.fullmatch("[a-f0-9]{40}", item["commit"])
                    or pkg["dependencies"].get(dependency) != item["version"]
                    or lock["packages"]["node_modules/" + dependency]["version"] != item["version"]):
                raise ValueError("Исходники SuperDoc не соответствуют зависимостям")
            pending.remove(dependency)
            files[name] = read(name)
            if digest(files[name]) != item["sha256"]:
                raise ValueError("Не совпадает хеш исходников " + dependency)
        if pending:
            raise ValueError("Неполный комплект исходников SuperDoc")
        if number(version) >= (0, 1, 5):
            check_engine({item["name"]: item for item in sources}, files, lock)
    if (pkg["name"] != "pir-doc" or pkg["license"] != "AGPL-3.0-only"
            or pkg["dependencies"] != lock["packages"][""]["dependencies"]
            or lock["version"] != version or lock["packages"][""]["version"] != version):
        raise ValueError("Манифест и зависимости πR Doc расходятся")
    for folder in ("web", "server"):
        for path in (root / folder).iterdir():
            name = path.relative_to(root).as_posix()
            if name != "web/dist" and name not in program:
                raise ValueError(f"Расширьте список файлов программы для {name}")

    hashes = {name: digest(data) for name, data in files.items()}
    for path in (root / "web/dist").rglob("*"):
        name = path.relative_to(root).as_posix()
        if path.is_symlink():
            raise ValueError(f"Ссылка в сборке {name}")
        if path.is_dir() or name == ARCHIVE:
            continue
        if not re.fullmatch(OUTPUT, name):
            raise ValueError(f"Неизвестный результат сборки {name}")
        hashes[name] = digest(read(name))
    if not {"web/dist/index.html", "web/dist/doc.html"} <= hashes.keys():
        raise ValueError("Сначала соберите страницы командой npm run build")
    files["SHA256SUMS"] = "".join(f"{sha}  {name}\n" for name, sha in sorted(hashes.items())).encode()
    if (root / "SHA256SUMS").exists() and read("SHA256SUMS") != files["SHA256SUMS"]:
        raise ValueError("Файлы программы или сборка отличаются от SHA256SUMS")
    return version, files


def inputs(files):
    # Номера приложений, одни лишь номера версии редактора и повторная
    # сборка не требуют ещё одного выпуска программы.
    legacy = LEGACY_VENDOR + "package.json" in files
    prefix = LEGACY_VENDOR if legacy else ""
    result = {k: v for k, v in files.items() if k.startswith(prefix + "server/") or
              k.startswith(prefix + "web/") or k.startswith(("build/", "upstream/")) or
              k in ("scripts/build-upstream.sh", prefix + "LICENSE", prefix + "NOTICE.md", "vite.config.mjs",
                    "scripts/release.py", "Dockerfile", "docker-compose.yml")}
    if legacy:
        for page in ("web/index.html", "web/doc.html"):
            key = prefix + page
            result[key] = re.sub(rb'download="pir-doc-paralegal-\d+\.\d+\.\d+\.tar\.gz"',
                                 b'download="pir-doc-source.tar.gz"', result[key])
        notice = prefix + "NOTICE.md"
        result[notice] = re.sub(rb"Paralegal \d+\.\d+\.\d+", b"Paralegal", result[notice])
    for name in {prefix + "package.json", "package.json", "package-lock.json"}:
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
    url = FIRST["url"] if version == FIRST["version"] else f"{DOWNLOAD}v{version}/{prefix}.tar.gz"
    return {"version": version, "sha256": digest(payload), "url": url}, payload


def export_runtime(root, target, files, payload):
    """Переносим готовую программу без повторной сборки и изменения байтов."""
    sums = dict(line.split("  ", 1)[::-1] for line in files["SHA256SUMS"].decode().splitlines())
    for name, sha in sums.items():
        if not (name.startswith(("server/", "web/dist/")) or
                name in ("package.json", "package-lock.json", "LICENSE", "NOTICE.md", "README.md")):
            continue
        data = (root / name).read_bytes() if name.startswith("web/dist/") else files[name]
        if digest(data) != sha:
            raise ValueError(f"Файл изменился после сборки {name}")
        path = target / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    if (root / ARCHIVE).read_bytes() != payload:
        raise ValueError("Исходники изменились после сборки страниц")
    (target / ARCHIVE).write_bytes(payload)


def plan(args):
    version, files = snapshot(args.snapshot)
    pinned = json.loads(args.previous_json.read_bytes()) if args.previous_json else FIRST
    if args.build:
        if "server/index.mjs" not in files:
            raise ValueError("Для сборки нужен корень πR Doc")
        meta, payload = archive(version, files)
        target = args.snapshot / ARCHIVE
        if target.is_symlink():
            raise ValueError("Ссылка вместо архива")
        target.write_bytes(payload)
        return {"action": "build", **meta}
    if args.audit:
        action = "audit"
        meta, payload = archive(version, files)
        if "server/index.mjs" in files and (args.snapshot / ARCHIVE).read_bytes() != payload:
            raise ValueError("Архив в каталоге страниц не совпадает с исходниками πR Doc")
        if meta != pinned:
            raise ValueError("Архив не совпадает с pir-doc.json")
    else:
        old, prior = snapshot(args.previous)
        if archive(old, prior)[0] != pinned:
            raise ValueError("Предыдущий снимок не совпадает с pir-doc.json")
        if inputs(files) == inputs(prior):
            return {"action": "reuse", **pinned}
        if number(version) <= number(old):
            raise ValueError("После изменения исходников увеличьте версию πR Doc в package.json")
        if "server/index.mjs" not in files:
            raise ValueError("Новый выпуск собирается только из корня πR Doc")
        action = "prepare"
        meta, payload = archive(version, files)
    if args.out:
        args.out.mkdir()
        if "server/index.mjs" in files:
            export_runtime(args.snapshot, args.out / "pir-doc", files, payload)
        (args.out / meta["url"].split("/")[-1]).write_bytes(payload)
        (args.out / "pir-doc.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return {"action": action, **meta}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("snapshot", type=Path, nargs="?", default=Path.cwd(), help="Корень собранного πR Doc")
    cli.add_argument("--build", action="store_true", help="Добавить исходники к результату сборки страниц")
    cli.add_argument("--previous", type=Path, help="Снимок последнего опубликованного редактора")
    cli.add_argument("--previous-json", type=Path, help="Доверенный pir-doc.json последней публикации")
    cli.add_argument("--out", type=Path, help="Новый каталог результата. Без него выводится только план")
    cli.add_argument("--audit", action="store_true", help="Воспроизвести и сверить закреплённый архив")
    args = cli.parse_args()
    if args.build and (args.previous or args.previous_json or args.audit or args.out):
        cli.error("Сборка выполняется отдельно от сравнения выпусков")
    if not (args.audit or args.build) and not (args.previous and args.previous_json):
        cli.error("Для сравнения нужны --previous и --previous-json последнего выпуска редактора")
    try:
        print(json.dumps(plan(args), ensure_ascii=False))
    except (OSError, ValueError, KeyError, TypeError) as error:
        cli.error(str(error))
