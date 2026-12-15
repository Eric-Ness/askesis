"""Builds dist/Askesis.exe, the packaged Windows app, with PyInstaller.

    .venv\\Scripts\\pip install -r requirements-build.txt
    .venv\\Scripts\\python tools/build_windows.py [--version 1.2.0]

One file, no console window, the Askesis icon and chime bundled. The exe has to
stay under 25 MiB to be served as a Cloudflare static asset; the build says if
it doesn't.
"""
import argparse
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
DIST = ROOT / "dist"
NAME = "Askesis"
VERSION = "1.0.0"
LIMIT = 25 * 1024 * 1024

# Standard library parts and Pillow plugins Askesis never uses, left out to keep the exe small.
EXCLUDES = [
    "concurrent.futures.process", "doctest", "email.mime", "ftplib", "idlelib", "lib2to3",
    "multiprocessing", "pdb", "pydoc", "pydoc_data", "sqlite3", "test", "tkinter.test", "turtle",
    "turtledemo", "unittest", "xmlrpc", "distutils", "setuptools", "pkg_resources", "numpy",
    "PIL.ImageQt", "PIL.ImageShow", "PIL.ImageTk", "PIL.ImageMath", "PIL.ImageCms", "PIL._avif",
    "PIL._webp", "PIL.SpiderImagePlugin", "PIL.FpxImagePlugin", "PIL.MicImagePlugin", "PIL.PdfImagePlugin",
    "PIL.WmfImagePlugin", "PIL.PalmImagePlugin", "PIL.PSDraw", "PIL.EpsImagePlugin",
]
HIDDEN = ["pystray._win32", "keyring.backends.Windows"]


def make_icon():
    source = ROOT / "web" / "public" / "icon-512.png"
    if not source.exists():
        source = ROOT / "web" / "icon.png"
    target = BUILD / "askesis.ico"
    Image.open(source).convert("RGBA").save(
        target, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    return target


def make_version_file(version):
    parts = [int(p) for p in version.split(".")] + [0, 0, 0]
    numbers = tuple(parts[:4])
    target = BUILD / "version.txt"
    target.write_text(f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={numbers}, prodvers={numbers}, mask=0x3f, flags=0x0, OS=0x40004,
                    fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'Askesis'),
      StringStruct('FileDescription', 'Askesis habit nudges'),
      StringStruct('FileVersion', '{version}'),
      StringStruct('InternalName', '{NAME}'),
      StringStruct('OriginalFilename', '{NAME}.exe'),
      StringStruct('ProductName', 'Askesis'),
      StringStruct('ProductVersion', '{version}')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
""", encoding="utf-8")
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--version", default=VERSION)
    args = parser.parse_args()

    import PyInstaller.__main__

    BUILD.mkdir(exist_ok=True)
    icon = make_icon()
    version_file = make_version_file(args.version)
    sep = ";"  # PyInstaller's source;destination separator on Windows
    options = [
        str(ROOT / "askesis" / "packaged.py"),
        "--name", NAME,
        "--onefile",
        "--windowed",
        "--noconfirm",
        "--clean",
        "--icon", str(icon),
        "--version-file", str(version_file),
        "--distpath", str(DIST),
        "--workpath", str(BUILD / "pyinstaller"),
        "--specpath", str(BUILD),
        "--paths", str(ROOT),
        "--add-data", f"{ROOT / 'web' / 'icon.png'}{sep}web",
        "--add-data", f"{ROOT / 'askesis' / 'sounds' / 'alert.wav'}{sep}askesis/sounds",
    ]
    for module in HIDDEN:
        options += ["--hidden-import", module]
    for module in EXCLUDES:
        options += ["--exclude-module", module]
    PyInstaller.__main__.run(options)

    exe = DIST / f"{NAME}.exe"
    size = exe.stat().st_size
    print(f"\n{exe}: {size / 1024 / 1024:.1f} MiB ({size:,} bytes)")
    if size >= LIMIT:
        print("Too big for a Cloudflare static asset (25 MiB).")
        sys.exit(1)


if __name__ == "__main__":
    main()
