"""Combine independently built offline transcribers without duplicating models."""
from pathlib import Path
import filecmp
import hashlib
import json
import re
import runpy
import shutil
import subprocess
import sys
import zipfile

ARCHS = ('arm64', 'x86_64')
MACH_O = {bytes.fromhex(m) for m in ['cffaedfe', 'feedfacf', 'cafebabe', 'cafebabf']}


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def inventory(root):
    paths = set()
    for path in root.rglob('*'):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise SystemExit(f'Unexpected file: {path}')
        if path.is_file():
            paths.add(path.relative_to(root))
    return paths


def is_binary(path):
    with path.open('rb') as f:
        return f.read(4) in MACH_O


def python_files(path):
    with zipfile.ZipFile(path) as archive:
        return {name: hashlib.sha256(archive.read(name)).digest() for name in archive.namelist()}


def build(root, dest):
    sources = [root / arch / 'Audio' for arch in ARCHS]
    trees = [inventory(source) for source in sources]
    if trees[0] != trees[1]:
        raise SystemExit(f'Runtime file sets differ: {trees[0] ^ trees[1]}')
    dest.mkdir()
    merged = 0
    for relative in sorted(trees[0]):
        pair = [source / relative for source in sources]
        target = dest / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if is_binary(pair[0]):
            for path, arch in zip(pair, ARCHS):
                if run('/usr/bin/lipo', '-archs', path) != arch:
                    raise SystemExit(f'Expected a thin {arch} Mach-O at {path}')
                info = run('/usr/bin/otool', '-l', path)
                versions = re.findall(r'cmd LC_(?:BUILD_VERSION|VERSION_MIN_MACOSX)\s+cmdsize \d+\s+(?:platform \S+\s+minos|version) (\S+)', info)
                if not versions or any(tuple(map(int, v.split('.')[:2])) > (14, 0) for v in versions):
                    raise SystemExit(f'Check deployment version on {path.name} ({arch}): {versions}')
            run('/usr/bin/lipo', '-create', *pair, '-output', target)
            run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', target,
                stderr=subprocess.PIPE)
            run('/usr/bin/codesign', '--verify', '--strict', '--all-architectures', target)
            merged += 1
        else:
            equal = filecmp.cmp(*pair, shallow=False)
            if not equal and relative.name == 'python.zip':
                equal = python_files(pair[0]) == python_files(pair[1])
            if not equal:
                raise SystemExit(f'Different resources in universal runtime: {relative}')
            shutil.copy(pair[0], target)
    setup = runpy.run_path(str(Path(__file__).with_name('setup-audio.py')))
    for _, name, expected in setup['FILES']:
        if setup['sha256'](dest / name) != expected:
            raise SystemExit(f'Invalid model or vocabulary: {name}')
    for arch in ARCHS:
        reply = run('/usr/bin/arch', '-' + arch, dest / 'bin/python3', '-IBS', '-X', 'utf8',
                    dest / 'transcribe.py', '--bundled', '--check', cwd='/', env={'PATH': ''}, timeout=120)
        if not json.loads(reply).get('available'):
            raise SystemExit(f'Offline speech runtime check failed ({arch}): {reply}')
    print(f'Audio: {merged} universal Mach-O binaries, both offline checks passed.')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: merge-audio.py <directory with arm64/Audio and x86_64/Audio> <destination>')
    build(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).absolute())
