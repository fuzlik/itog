"""Bundle the offline transcriber from the development or macOS 14 release runtime."""
import json
import os
from pathlib import Path
import platform
import re
import runpy
import shutil
import subprocess
import sys
import sysconfig
from tempfile import TemporaryDirectory
from zipfile import ZipFile

PROJECT = Path(__file__).resolve().parents[1]
AUDIO = PROJECT / 'local-data' / 'audio'
RELEASE_ARCH = os.environ.get('ITOG_RELEASE_ARCH')
RELEASE_DIR = Path(os.environ.get('ITOG_RELEASE_DIR', PROJECT / 'local-data/release/audio')).resolve()
SYSTEM_LIBS = ('/usr/lib/', '/System/Library/')
LOAD_COMMAND = re.compile(
    r'cmd (LC_(?:\w+_DYLIB|RPATH))\s+cmdsize \d+\s+(?:name|path) (.*?) \(offset \d+\)'
)
# The shell is replaced by the recognizer. Swift can cancel that process directly.
LAUNCHER = '''#!/bin/sh
set -eu
root=${0%/*}
exec "$root/bin/python3" -IBS -X utf8 "$root/transcribe.py" --bundled "$@"
'''


def command(*args):
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(result.stderr.strip() or f'Ошибка {args[0]} ({result.returncode})')
    return result.stdout


def copy(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)


class Bundle:
    def __init__(self, root):
        self.root = root.resolve()
        self.copied = {}
        self.arch = RELEASE_ARCH or 'arm64'
        self.release = RELEASE_DIR / self.arch / 'runtime' if RELEASE_ARCH else None
        self.minimum = (0, 0, 0)
        self.formulas = set()

    def binary(self, source, destination):
        """Resolve transitive dependencies and sign only the requested architecture's copy."""
        source = source.resolve(strict=True)
        if destination in self.copied:
            if source != self.copied[destination]:
                raise SystemExit(f'Конфликт библиотек {source} и {self.copied[destination]}')
            return
        self.copied[destination] = source
        if source.parent.name in ('bin', 'lib') and 'Cellar' in source.parts:
            self.formulas.add(source.parent.parent)
        destination.parent.mkdir(parents=True, exist_ok=True)
        with source.open('rb') as binary:
            magic = binary.read(4)
        if magic in (b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf'):
            command('/usr/bin/lipo', source, '-thin', self.arch, '-output', destination)
        else:
            copy(source, destination)
        destination.chmod(0o755)
        info = command('/usr/bin/otool', '-arch', self.arch, '-l', destination)
        if not info or 'LC_SEGMENT_64' not in info:
            raise SystemExit(f'Нет версии {self.arch} для {source}')
        versions = re.findall(r'(?:\bminos|LC_VERSION_MIN_MACOSX\s+cmdsize \d+\s+version) (\d+\.\d+(?:\.\d+)?)', info)
        if self.release and not versions:
            raise SystemExit(f'Не определена минимальная версия macOS для {source.name}.')
        for version in versions:
            minimum = tuple(map(int, version.split('.')))
            minimum += (0,) * (3 - len(minimum))
            if self.release and minimum > (14, 0, 0):
                raise SystemExit(f'{source.name} требует macOS {version}, нужно 14.0 или ниже.')
            self.minimum = max(self.minimum, minimum)
        edits = []
        for kind, name in LOAD_COMMAND.findall(info):
            if kind == 'LC_RPATH':
                # Replace @rpath imports directly, also removing stale wheel build paths.
                edits.extend(['-delete_rpath', name])
            elif kind == 'LC_ID_DYLIB':
                edits.extend(['-id', '@rpath/' + destination.name])
            elif name.startswith(SYSTEM_LIBS):
                continue
            else:
                if name.startswith(('@rpath/', '@loader_path/')):
                    # sherpa-onnx ships its dylibs alongside the extension.
                    relative = name.split('/', 1)[1]
                    if '/' in relative:
                        raise SystemExit(f'Неизвестный путь {name} в {source}')
                    library = source.parent / relative
                    target = destination.parent / relative
                elif self.release and name.startswith('/usr/local/itog/lib/'):
                    library = self.release / 'lib' / Path(name).name
                    target = self.root / 'lib' / library.name
                elif not self.release and name.startswith('/'):
                    library = Path(name)
                    target = self.root / 'lib' / library.name
                else:
                    raise SystemExit(f'Неизвестный путь {name} в {source}')
                self.binary(library, target)
                rewritten = '@loader_path/' + os.path.relpath(target, destination.parent)
                if rewritten != name:
                    edits.extend(['-change', name, rewritten])
        if edits:
            command('/usr/bin/install_name_tool', *edits, destination)
            info = command('/usr/bin/otool', '-arch', self.arch, '-l', destination)
        for kind, name in LOAD_COMMAND.findall(info):
            if kind == 'LC_ID_DYLIB' or name.startswith(SYSTEM_LIBS):
                continue
            target = (destination.parent / name.removeprefix('@loader_path/')).resolve()
            if not (name.startswith('@loader_path/') and target.is_relative_to(self.root) and target.is_file()):
                raise SystemExit(f'Внешняя зависимость {destination.name}: {name}')
        command('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', destination)

    def runtime(self):
        if self.release:
            if not (self.release / 'bin/python3').is_file():
                raise SystemExit(f'Сначала запустите scripts/prepare-release-audio.py для {self.arch}.')
            for path in sorted(self.release.rglob('*')):
                if not path.is_file():
                    continue
                target = self.root / path.relative_to(self.release)
                if path.suffix in ('.so', '.dylib') or path.parent.name == 'bin':
                    self.binary(path, target)
                else:
                    copy(path, target)
                data = target.read_bytes()
                if any(os.fsencode(key) in data for key in (PROJECT, Path.home(), '/opt/homebrew/')):
                    raise SystemExit(f'Локальный путь в публичном пакете: {target.name}')
            for name in ('ffmpeg', 'ffprobe'):
                protocols = command(self.root / 'bin' / name, '-v', 'error', '-protocols')
                inputs, _, outputs = protocols.partition('Input:')[2].partition('Output:')
                if not set(inputs.split()) == set(outputs.split()) == {'fd', 'file', 'pipe'}:
                    raise SystemExit(f'Проверьте отключение сети и протоколы {name}.')
            return
        # The public python3 executable of a framework installation is a
        # trampoline back into its original framework. Copy the real interpreter.
        prefix = Path(sys.base_prefix)
        executable = prefix / 'Resources/Python.app/Contents/MacOS/Python'
        if not executable.is_file():
            raise SystemExit('Для сборки нужен macOS Python.framework в окружении setup:audio.')
        self.binary(executable, self.root / 'bin/python3')
        # CPython reads ._pth before importing anything. No user site, project,
        # developer Python or current working directory participates in imports.
        stdlib = Path(sysconfig.get_path('stdlib'))
        skip = {'test', 'tests', '__pycache__', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip', 'site-packages'}
        with ZipFile(self.root / 'lib/python.zip', 'w') as archive:
            for path in sorted(stdlib.rglob('*.py')):
                if not skip.intersection(path.relative_to(stdlib).parts) and not path.name.startswith('_sysconfigdata_'):
                    archive.write(path, path.relative_to(stdlib))
        copy(stdlib / 'LICENSE.txt', self.root / 'licenses/Python.txt')
        for path in (stdlib / 'lib-dynload').glob('*.so'):
            if not path.name.startswith(('_test', '_xx', 'xx', '_ctypes_test', '_sqlite3')):
                self.binary(path, self.root / 'lib/lib-dynload' / path.name)
        packages = Path(sysconfig.get_path('platlib'))
        for package in ('numpy', 'sherpa_onnx'):
            for path in (packages / package).rglob('*'):
                relative = path.relative_to(packages)
                if {'tests', 'include', '__pycache__'}.intersection(relative.parts):
                    continue
                destination = self.root / 'modules' / relative
                if path.suffix in ('.so', '.dylib'):
                    self.binary(path, destination)
                elif path.suffix == '.py':
                    copy(path, destination)
            for license_dir in packages.glob(package + '-*.dist-info/licenses'):
                shutil.copytree(license_dir, self.root / 'licenses' / package)

    def build(self):
        setup = runpy.run_path(str(PROJECT / 'scripts/setup-audio.py'))
        for _, name, expected in setup['FILES']:
            if setup['sha256'](AUDIO / name) != expected:
                raise SystemExit(f'Проверьте {name} командой npm run setup:audio.')
            copy(AUDIO / name, self.root / name)
        self.runtime()
        (self.root / 'bin/python3._pth').write_text('../lib/python.zip\n../lib/lib-dynload\n../modules\n')
        for name in (() if self.release else ('ffmpeg', 'ffprobe')):
            tool = shutil.which(name)
            if not tool:
                raise SystemExit(f'Для сборки нужен {name}.')
            self.binary(Path(tool), self.root / 'bin' / name)
        for directory in self.formulas:
            for path in directory.iterdir():
                if path.name.startswith(('COPYING', 'LICENSE', 'NOTICE')) and path.is_file():
                    copy(path, self.root / 'licenses' / directory.parent.name / path.name)

        copy(PROJECT / 'server/transcribe.py', self.root / 'transcribe.py')
        launcher = self.root / 'transcribe'
        launcher.write_text(LAUNCHER)
        launcher.chmod(0o755)
        result = subprocess.run([launcher, '--check'], cwd='/', env={'PATH': ''},
                                capture_output=True, text=True, timeout=90)
        if result.returncode or not json.loads(result.stdout).get('available'):
            raise SystemExit(f'Ошибка проверки Audio: {result.stderr} {result.stdout}')
        print(f'Audio: {len(self.copied)} Mach-O ({self.arch}), macOS {self.minimum[0]}.{self.minimum[1]}+')


def main():
    if RELEASE_ARCH is not None and RELEASE_ARCH not in ('arm64', 'x86_64'):
        raise SystemExit('ITOG_RELEASE_ARCH должен быть arm64 или x86_64.')
    if len(sys.argv) != 2 or sys.platform != 'darwin' or platform.machine() != 'arm64':
        raise SystemExit('macOS arm64: scripts/bundle-audio.sh <Contents/Resources/Audio>')
    output = Path(sys.argv[1]).absolute()
    if output.is_symlink() or output.exists() and (not output.is_dir() or any(output.iterdir())):
        raise SystemExit(f'Для сборки нужна пустая папка: {output}')
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.Audio-', dir=output.parent) as temp:
        stage = Path(temp) / 'Audio'
        Bundle(stage).build()
        stage.replace(output)


if __name__ == '__main__':
    main()
