#!/bin/sh
set -eu

# 在经签名验证并解压的 FFmpeg 源码目录执行；发布包包含原始源码和本脚本。
test "$(cat VERSION)" = "7.1.5"
./configure \
  --prefix=../ffmpeg-win32-x64 \
  --target-os=mingw32 --arch=x86_64 --enable-shared --disable-static \
  --disable-autodetect --disable-network --disable-x86asm --disable-debug --disable-doc \
  --disable-ffplay --disable-ffprobe --disable-avdevice --disable-postproc \
  --disable-everything \
  --enable-protocol=file,pipe \
  --enable-demuxer=aac,aiff,flac,matroska,mov,mp3,ogg,pcm_s16le,wav \
  --enable-decoder='aac,alac,flac,mp3,opus,vorbis,pcm_*' \
  --enable-encoder=pcm_f32le,pcm_s16le,pcm_s24le \
  --enable-muxer=pcm_f32le,pcm_s16le,wav \
  --enable-filter=abuffer,abuffersink,aformat,anull,aresample,atempo,asetpts,atrim
# Windows 普通账户可以用副本创建构建所需的 DLL 别名。
make -j "${FFMPEG_BUILD_JOBS:-4}" LN_S='cp -f'
make install LN_S='cp -f'
