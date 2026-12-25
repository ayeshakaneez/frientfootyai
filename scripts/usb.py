"""Connect one Android phone by USB. This only uses the D drive project."""
from pathlib import Path
import json
import socket
import subprocess
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
ADB = ROOT / 'tools' / 'platform-tools' / 'adb.exe'
PACKAGE = 'com.friendfooty.ai'


def adb(*args, required=True):
    command = [str(ADB), '-d', *args]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode and required:
        raise RuntimeError(result.stderr or result.stdout or 'Check the USB cable and debugging permission.')
    return result.stdout.strip()


def ready():
    try:
        with urllib.request.urlopen('http://127.0.0.1:8002/api/features', timeout=3) as response:
            return 'flags' in json.load(response)
    except (OSError, ValueError):
        return False


def start_backend():
    if ready():
        return
    with socket.socket() as port:
        port.settimeout(2)
        if port.connect_ex(('127.0.0.1', 8002)) == 0:
            raise RuntimeError('Port 8002 is busy. Wait until the backend is ready and try again.')

    print('Starting Footy AI on port 8002 ...')
    logs = ROOT / 'logs'
    logs.mkdir(exist_ok=True)
    with (logs / 'backend.out.log').open('ab') as output, (logs / 'backend.err.log').open('ab') as errors:
        subprocess.Popen(['cmd.exe', '/d', '/c', 'Start-Backend.cmd'], cwd=ROOT,
                         stdin=subprocess.DEVNULL, stdout=output, stderr=errors,
                         creationflags=subprocess.CREATE_NO_WINDOW)
    for _ in range(90):
        time.sleep(1)
        if ready():
            return
    raise RuntimeError('Server did not start. See logs\\backend.err.log.')


def connect():
    if adb('get-state', required=False) != 'device':
        raise RuntimeError('Connect one phone by USB. Unlock it and allow USB debugging for this computer.')
    start_backend()
    for row in adb('reverse', '--list').splitlines():
        ports = row.split()
        if len(ports) >= 2 and ports[-2] == 'tcp:8002' and ports[-1] != 'tcp:8002':
            raise RuntimeError('Another USB connection is using phone port 8002.')
    adb('reverse', 'tcp:8002', 'tcp:8002')
    print('Phone connected to Footy AI on port 8002.')


def open_app():
    if not adb('shell', 'pm', 'path', PACKAGE, required=False):
        apk = ROOT / 'Footy-AI.apk'
        if not apk.exists():
            raise RuntimeError('Footy-AI.apk is missing. Build it with Build-APK.cmd.')
        print('Installing Footy AI. Check the phone for an installation prompt.')
        print(adb('install', '--no-streaming', '--no-incremental', str(apk)))
    print(adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/.MainActivity'))
    print('Keep your phone connected while using Footy AI.')


if __name__ == '__main__':
    try:
        connect()
        open_app()
    except (OSError, RuntimeError) as error:
        print(error)
        raise SystemExit(1)
