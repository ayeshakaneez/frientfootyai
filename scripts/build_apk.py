"""Build and sign the Android app locally. The APK contains the React Native frontend."""
from pathlib import Path
import hashlib
import os
import secrets
import shutil
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TOOLS = Path(r'D:\FootyTools')
SDK = TOOLS / 'sdk'
JDK = TOOLS / 'jdk'
SIGNER = SDK / 'build-tools' / '37.0.0' / 'apksigner.bat'
APK = ROOT / 'Footy-AI.apk'
KEYS = TOOLS / 'signing'
KEYSTORE = KEYS / 'footy.p12'
PASSWORD = KEYS / 'password.txt'


def configure():
    os.environ.update(
        JAVA_HOME=str(JDK),
        ANDROID_HOME=str(SDK),
        ANDROID_SDK_ROOT=str(SDK),
        ANDROID_USER_HOME=str(TOOLS / 'android-user'),
        GRADLE_USER_HOME=str(TOOLS / 'gradle'),
        GRADLE_OPTS='-Dorg.gradle.internal.http.connectionTimeout=120000 -Dorg.gradle.internal.http.socketTimeout=180000',
        NODE_ENV='production', EXPO_NO_TELEMETRY='1', CI='1',
        EXPO_PUBLIC_API_URL='http://127.0.0.1:8002',
    )
    node = r'C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Microsoft\VisualStudio\NodeJs'
    os.environ['PATH'] = os.pathsep.join([str(JDK / 'bin'), str(ROOT / 'tools' / 'platform-tools'), os.environ['PATH'], node])
    if not shutil.which('node.exe'):
        raise RuntimeError('Node.js is required to build the APK.')
    if not (JDK / 'bin' / 'keytool.exe').exists():
        raise RuntimeError('JDK 21 is missing from D:\\FootyTools\\jdk.')
    if not SIGNER.exists():
        raise RuntimeError('Android Build Tools 37 are missing.')


def signing_key():
    # The same private key is needed for future updates on this device.
    if KEYSTORE.exists() and PASSWORD.exists():
        return
    if KEYSTORE.exists() or PASSWORD.exists():
        raise RuntimeError('Restore the missing signing file from your private backup.')
    KEYS.mkdir(exist_ok=True)
    user = subprocess.check_output(['whoami.exe'], text=True).strip()
    subprocess.run(['icacls.exe', KEYS, '/inheritance:r', '/grant:r', user + ':(OI)(CI)F'], check=True)
    PASSWORD.write_text(secrets.token_urlsafe(36), encoding='ascii')
    subprocess.run(['keytool.exe', '-genkeypair', '-storetype', 'PKCS12', '-keystore', KEYSTORE,
                    '-storepass:file', PASSWORD, '-alias', 'footyai', '-keyalg', 'RSA',
                    '-keysize', '3072', '-validity', '10000', '-dname', 'CN=Footy AI Android'], check=True)


def build():
    android = ROOT / 'android'
    if not (android / 'gradlew.bat').exists():
        subprocess.run([ROOT / 'node_modules' / '.bin' / 'expo.cmd', 'prebuild', '--platform', 'android',
                        '--no-install'], cwd=ROOT, check=True)
    subprocess.run([android / 'gradlew.bat', ':app:assembleRelease', '-PreactNativeArchitectures=arm64-v8a',
                    '-Pandroid.enableMinifyInReleaseBuilds=false', '-Pexpo.useLegacyPackaging=true',
                    '--no-daemon', '--no-parallel', '--max-workers=2', '--console=plain'], cwd=android, check=True)

    release = android / 'app' / 'build' / 'outputs' / 'apk' / 'release' / 'app-release.apk'
    with zipfile.ZipFile(release) as archive:
        archive.getinfo('assets/index.android.bundle')
        archive.getinfo('lib/arm64-v8a/libreactnative.so')

    subprocess.run([SIGNER, 'sign', '--ks', KEYSTORE, '--ks-key-alias', 'footyai', '--ks-pass',
                    'file:' + str(PASSWORD), '--out', APK, release], check=True)
    subprocess.run([SIGNER, 'verify', '--verbose', '--print-certs', APK], check=True)
    print('Verified', APK, hashlib.sha256(APK.read_bytes()).hexdigest())


if __name__ == '__main__':
    configure()
    signing_key()
    build()
