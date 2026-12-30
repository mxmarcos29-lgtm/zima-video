#!/usr/bin/env bash
# Monta e assina o APK de Android TV (sem Gradle e sem Android Studio) e grava em public/zima-video-tv.apk.
#   Ubuntu/Debian: apt install aapt dalvik-exchange apksigner zipalign default-jdk-headless curl
#   ZIMA_TV_KEY=/caminho/zima-tv.p12 ZIMA_TV_KEY_PASS=senha ./build.sh
# A chave NÃO fica no repositório (ele é público). Sem a mesma chave, a TV recusa o APK novo por cima do antigo:
# seria preciso desinstalar antes. Ao mudar o app, aumente os dois números de VERSION (nome e código).
set -euo pipefail
cd "$(dirname "$0")"
: "${ZIMA_TV_KEY:?informe o arquivo da chave em ZIMA_TV_KEY}" "${ZIMA_TV_KEY_PASS:?informe a senha em ZIMA_TV_KEY_PASS}"
export ZIMA_TV_KEY_PASS
read -r NAME CODE < VERSION
OUT="${BUILD_DIR:-build}"; mkdir -p "$OUT/gen/br/zimavideo/tv" "$OUT/cls"
# classes do Android para compilar (só compilação; nada disto vai no APK)
JAR="${ANDROID_JAR:-$OUT/android.jar}"
[ -s "$JAR" ] || curl -fsSL -o "$JAR" https://repo1.maven.org/maven2/org/robolectric/android-all/14-robolectric-10818077/android-all-14-robolectric-10818077.jar
echo "package br.zimavideo.tv; final class BuildInfo { static final String VERSION = \"$NAME\"; }" > "$OUT/gen/br/zimavideo/tv/BuildInfo.java"
javac -nowarn -Xlint:none --release 8 -encoding UTF-8 -classpath "$JAR" -d "$OUT/cls" src/br/zimavideo/tv/*.java "$OUT"/gen/br/zimavideo/tv/*.java
dalvik-exchange --dex --min-sdk-version=21 --output="$OUT/classes.dex" "$OUT/cls"
aapt package -f -0 arsc -M AndroidManifest.xml -S res -I "$JAR" --min-sdk-version 21 --target-sdk-version 34 --version-code "$CODE" --version-name "$NAME" -F "$OUT/app.apk"
(cd "$OUT" && aapt add app.apk classes.dex >/dev/null)
zipalign -f 4 "$OUT/app.apk" "$OUT/aligned.apk"
apksigner sign --ks "$ZIMA_TV_KEY" --ks-pass env:ZIMA_TV_KEY_PASS --out "$OUT/zima-video-tv.apk" "$OUT/aligned.apk"
apksigner verify --min-sdk-version 21 "$OUT/zima-video-tv.apk"
cp "$OUT/zima-video-tv.apk" ../public/zima-video-tv.apk
echo "Pronto: public/zima-video-tv.apk ($NAME, código $CODE)"
