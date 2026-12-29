"""Prepare the macOS 14 audio runtime without installing anything on the host.

On an Apple Silicon Mac with Command Line Tools and Rosetta, run with the
Python 3.12 interpreter from setup:audio. Set ITOG_RELEASE_ARCH to arm64 or
x86_64, then pass the same variables to scripts/bundle-audio.sh.
"""
import argparse
from hashlib import file_digest
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo

PROJECT = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get('ITOG_RELEASE_DIR', PROJECT / 'local-data/release/audio')).resolve()
ARCH = os.environ.get('ITOG_RELEASE_ARCH')
PYTHON = 'Python-3.12.16'
FFMPEG = 'ffmpeg-9.0.3'
JOBS = min(6, os.cpu_count() or 2)

# Pin the exact source archives and wheels. No package installer executes their setup hooks.
SOURCES = {
    'Python-3.12.16.tar.xz': (
        'https://www.python.org/ftp/python/3.12.16/',
        'b5796915dc45ff745cfb4e990a7e7c93d6f546328a102ce31448d69ebc37575c'),
    'ffmpeg-9.0.3.tar.xz': (
        'https://ffmpeg.org/releases/',
        'ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da'),
}
WHEELS = {
    'numpy-2.4.6-cp312-cp312-macosx_14_0_arm64.whl': (
        'ad/fe/c0a6b7b2ca128a8fb228575147073b660656734b8ebe4d76c8fd748dcc79',
        '3213d622a0283a39a93d188f3cf72b26862df52fbb4ca3697f51705016523d41'),
    'numpy-2.4.6-cp312-cp312-macosx_14_0_x86_64.whl': (
        'f3/d4/9770d14ba719432bb90a421bfd443872ed0f70f7264b64bec12ea363d5fd',
        '357cc07a6d7b0b182ff02249616a03742827ebb1277546b5c7cd7f7620a45698'),
    'sherpa_onnx-2.0.3-cp312-cp312-macosx_10_15_universal2.whl': (
        'a7/91/ac8d57bc548a96ddf3e62d4354e71bdd524a986837a53761544237d8ed62',
        'e2c65b89e971ee21300cbb559aee1b4c0414b13cbcabb2bce0d83cac42d35bf5'),
    'sherpa_onnx_core-2.0.3-py3-none-macosx_10_15_universal2.whl': (
        '83/90/0af5d093ce521af8009cfa9b7dbdc7566309bbd294ee6744f3c72418ef12',
        '867f910966e7eb22b6e7a52227b469eb6acd9a98536562655e4bc404cf017c9c'),
}


def fetch(path, base, expected):
    def checked(candidate):
        with candidate.open('rb') as stream:
            return file_digest(stream, 'sha256').hexdigest() == expected

    if path.exists():
        if not checked(path):
            raise SystemExit(f'Неверная сумма SHA-256 в кэше {path.name}.')
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=path.parent) as temp:
        downloaded = Path(temp) / path.name
        subprocess.run(['/usr/bin/curl', '--fail', '--location', '--proto', '=https',
                        '--proto-redir', '=https', '--connect-timeout', '20', '--max-time', '300',
                        '--retry', '3', '--output', downloaded, base + path.name], check=True)
        if not checked(downloaded):
            raise SystemExit(f'Неверная сумма SHA-256 для {path.name}.')
        downloaded.replace(path)


def compile_source(build, name):
    source = build / name
    if source.exists():
        raise SystemExit(f'{source} уже существует. Выберите новый ITOG_RELEASE_DIR для чистой сборки.')
    with tarfile.open(ROOT / (name + '.tar.xz')) as archive:
        archive.extractall(build, filter='data')
    # Clang response files preserve spaces in the project path. The path itself
    # should never enter the binaries, their configuration or any exported logs.
    prefix = 'python' if name == PYTHON else 'ffmpeg'
    (source / 'prefix.rsp').write_text(
        f'"-ffile-prefix-map={source}=/usr/src/{prefix}" "-fdebug-prefix-map={source}=/usr/src/{prefix}"\n')
    env = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'MACOSX_DEPLOYMENT_TARGET': '14.0', 'LC_ALL': 'C'}
    flags = '-mmacosx-version-min=14.0'
    link = flags + ' -Wl,-headerpad_max_install_names'
    if name == PYTHON:
        env.update(CC=f'clang -arch {ARCH}', CFLAGS=f'-O2 -g0 {flags} @prefix.rsp', LDFLAGS=link)
        args = ['--prefix=/usr/local', '--without-ensurepip', '--disable-test-modules', '--with-pkg-config=no']
    else:
        args = [
            '--prefix=/usr/local/itog', f'--arch={ARCH}', '--target-os=darwin', '--cc=clang', '--host-cc=clang',
            f'--extra-cflags=-arch {ARCH} {flags} @prefix.rsp', f'--extra-ldflags=-arch {ARCH} {link}',
            '--disable-static', '--enable-shared', '--disable-autodetect', '--disable-network', '--disable-debug',
            '--disable-doc', '--disable-ffplay', '--disable-everything',
            '--enable-protocol=fd,file,pipe', '--enable-indev=lavfi',
            '--enable-demuxer=wav,aiff,mp3,mov,aac,ogg,flac,matroska',
            '--enable-muxer=pcm_s16le,ipod,mov,mp4,wav',
            '--enable-decoder=aac,aac_latm,ac3,eac3,alac,mp1,mp2,mp3,mp3float,opus,vorbis,flac,adpcm_ima_wav,'
            'adpcm_ms,pcm_alaw,pcm_mulaw,pcm_f32le,pcm_f64le,pcm_f32be,pcm_f64be,pcm_s16be,pcm_s16le,'
            'pcm_s24be,pcm_s24le,pcm_s32be,pcm_s32le,pcm_s8,pcm_u8,wrapped_avframe,mpeg4',
            '--enable-encoder=aac,pcm_s16le,mpeg4,wrapped_avframe',
            '--enable-parser=aac,aac_latm,mpegaudio,opus,vorbis,flac,ac3,mpeg4video',
            '--enable-filter=abuffer,abuffersink,aresample,aformat,anull,asetpts,atrim,volume,color,format,'
            'scale,trim,setpts,buffer,buffersink,anullsrc,sine',
            '--enable-pthreads',
        ]
        if ARCH == 'x86_64':
            args.append('--disable-x86asm')
        if ARCH != platform.machine():
            args.append('--enable-cross-compile')
    subprocess.run(['./configure', *args], cwd=source, env=env, check=True)
    subprocess.run(['/usr/bin/make', f'-j{JOBS}'], cwd=source, env=env, check=True)
    if name == FFMPEG:
        subprocess.run(['/usr/bin/make', 'DESTDIR=stage', 'install-libs', 'install-progs'],
                       cwd=source, env=env, check=True)


def copy(path, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(path, target)


def python_runtime(build, dest):
    source = build / PYTHON
    copy(source / 'python.exe', dest / 'bin/python3')
    copy(source / 'LICENSE', dest / 'licenses/Python.txt')
    modules = source / (source / 'pybuilddir.txt').read_text().strip()
    for path in modules.glob('*.so'):
        if not path.name.startswith(('_test', '_xx', 'xx', '_ctypes_test', '_sqlite3', '_tkinter')):
            copy(path, dest / 'lib/lib-dynload' / path.name)
    skip = {'test', 'tests', '__pycache__', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip', 'site-packages'}
    with ZipFile(dest / 'lib/python.zip', 'w') as archive:
        for path in sorted((source / 'Lib').rglob('*.py')):
            relative = path.relative_to(source / 'Lib')
            if not skip.intersection(relative.parts) and not path.name.startswith('_sysconfigdata_'):
                archive.writestr(ZipInfo(relative.as_posix()), path.read_bytes())


def package_wheels(dest):
    # The only Python source that differs between NumPy's two macOS wheels
    # is the generated compiler/CPU report. Keep both in the universal app.
    for name in WHEELS:
        selected = name.endswith(('universal2.whl', ARCH + '.whl'))
        with ZipFile(ROOT / 'wheels' / name) as archive:
            for entry in archive.namelist():
                if entry.endswith('/'):
                    continue
                path = Path(entry)
                if entry == 'numpy/__config__.py':
                    cpu = 'arm64' if name.endswith('_arm64.whl') else 'x86_64'
                    config = archive.read(entry).decode()
                    target = dest / 'modules/numpy' / f'_config_{cpu}.py'
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(re.sub(r'r"/private/var/folders/[^"]+/bin/python"', '"python3.12"', config))
                    continue
                if not selected:
                    continue
                if '.dist-info/licenses/' in entry:
                    target = dest / 'licenses' / name.split('-', 1)[0] / Path(*path.parts[2:])
                elif path.parts[0] in ('numpy', 'sherpa_onnx') and path.suffix in ('.py', '.so', '.dylib') and not (
                        {'tests', 'include', '__pycache__'} & set(path.parts)):
                    target = dest / 'modules' / path
                else:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.read(entry))
    (dest / 'modules/numpy/__config__.py').write_text(
        'import os\nif os.uname().machine == "arm64":\n'
        '    from ._config_arm64 import CONFIG, DisplayModes, show, show_config, _built_with_meson\nelse:\n'
        '    from ._config_x86_64 import CONFIG, DisplayModes, show, show_config, _built_with_meson\n')


def ffmpeg_runtime(build, dest):
    source = build / FFMPEG
    installed = source / 'stage/usr/local/itog'
    copy(source / 'COPYING.LGPLv2.1', dest / 'licenses/ffmpeg/COPYING.LGPLv2.1')
    copy(source / 'LICENSE.md', dest / 'licenses/ffmpeg/LICENSE.md')
    for name in ('ffmpeg', 'ffprobe'):
        copy(installed / 'bin' / name, dest / 'bin' / name)
    for path in (installed / 'lib').glob('*.dylib'):
        if re.fullmatch(r'lib\w+\.\d+\.dylib', path.name):
            copy(path, dest / 'lib' / path.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reuse-build', action='store_true', help='Use previously compiled CPython and FFmpeg.')
    args = parser.parse_args()
    if platform.system() != 'Darwin' or ARCH not in ('arm64', 'x86_64'):
        raise SystemExit('На macOS укажите ITOG_RELEASE_ARCH=arm64 или ITOG_RELEASE_ARCH=x86_64.')
    build = ROOT / ARCH
    build.mkdir(parents=True, exist_ok=True)
    runtime = build / 'runtime'
    if runtime.exists():
        raise SystemExit(f'Папка {runtime} уже существует. Выберите новый ITOG_RELEASE_DIR.')
    for name, (base, digest) in SOURCES.items():
        fetch(ROOT / name, base, digest)
    for name, (path, digest) in WHEELS.items():
        fetch(ROOT / 'wheels' / name, f'https://files.pythonhosted.org/packages/{path}/', digest)
    if not args.reuse_build:
        for name in (PYTHON, FFMPEG):
            compile_source(build, name)
    with TemporaryDirectory(dir=build) as temp:
        dest = Path(temp) / 'runtime'
        python_runtime(build, dest)
        package_wheels(dest)
        ffmpeg_runtime(build, dest)
        dest.replace(runtime)
    print(f'Подготовлено для {ARCH}: {runtime}')


if __name__ == '__main__':
    main()
