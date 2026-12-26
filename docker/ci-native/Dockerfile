# syntax=docker/dockerfile:1
#
# The Linux image the native CI jobs run in: the native timeline build,
# release and sanitizer legs, the native UI primitives, the VST host, the
# graph runner, the daemon, native game, realtime, account helper and the GPU
# preview. It carries the system packages plus pinned LGPL FFmpeg, graph-runner
# native dependencies (libwebp, libvips, Tesseract) and Qt 6.12 so Linux jobs
# start immediately without rebuilding or downloading them per run.
# See docker/ci/README.md for the tag scheme and container options.

# clazy, the Qt checker scripts/native-lint.mjs runs. Ubuntu's clazy package
# is built on Clang 15, which cannot parse libstdc++ 13's <ranges>, so this
# stage builds clazy 1.12 against the image's LLVM 18 (clazy 1.16 and later
# require LLVM 19). The final stage keeps only the install prefix.
FROM ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852 AS clazy
ARG DEBIAN_FRONTEND=noninteractive
# The commit tag v1.12 points to.
ARG CLAZY_COMMIT=f3fb82cb8cd82664e5e5a546aa2a73d3a297d1bd
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates git g++ cmake ninja-build llvm-18-dev libclang-18-dev clang-18 \
 && rm -rf /var/lib/apt/lists/*
RUN git init -q /src \
 && git -C /src fetch -q --depth 1 https://github.com/KDE/clazy.git "$CLAZY_COMMIT" \
 && git -C /src checkout -q FETCH_HEAD \
 && test "$(git -C /src rev-parse HEAD)" = "$CLAZY_COMMIT" \
 && cmake -S /src -B /build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCLAZY_MAN_PAGE=OFF \
      -DLLVM_ROOT=/usr/lib/llvm-18 -DCMAKE_INSTALL_PREFIX=/opt/clazy \
 && cmake --build /build \
 && cmake --install /build

# Pinned LGPL FFmpeg 8.0 shared libraries matching native/timeline/scripts/build-ffmpeg-lgpl.sh.
FROM ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852 AS ffmpeg-lgpl
ARG DEBIAN_FRONTEND=noninteractive
ARG FFMPEG_VERSION=8.0
ARG FFMPEG_SHA256=b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils build-essential nasm pkg-config \
      zlib1g-dev libmp3lame-dev libopus-dev libvpx-dev libva-dev \
 && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    mkdir -p /tmp/ffmpeg/src /tmp/ffmpeg/obj /opt/nt-ffmpeg-lgpl; \
    tarball="/tmp/ffmpeg/ffmpeg-${FFMPEG_VERSION}.tar.xz"; \
    curl -sSfL --retry 3 --retry-all-errors -o "$tarball" "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
      || curl -sSfL --retry 3 --retry-all-errors -o "$tarball" "https://ftp.osuosl.org/pub/blfs/conglomeration/ffmpeg/ffmpeg-${FFMPEG_VERSION}.tar.xz"; \
    echo "${FFMPEG_SHA256}  ${tarball}" | sha256sum -c -; \
    tar xf "$tarball" -C /tmp/ffmpeg/src; \
    codec_cflags="$(pkg-config --cflags lame opus vpx) -I$(pkg-config --variable=includedir lame)"; \
    codec_ldflags="$(pkg-config --libs-only-L lame opus vpx)"; \
    cd /tmp/ffmpeg/obj; \
    configure_args="--prefix=/opt/nt-ffmpeg-lgpl --enable-shared --disable-static --disable-ffplay --disable-ffprobe --enable-zlib --enable-libmp3lame --enable-libopus --enable-libvpx --disable-doc --disable-avdevice --disable-network --enable-vaapi"; \
    { printf '%s\n' "$configure_args"; "../src/ffmpeg-${FFMPEG_VERSION}/configure" $configure_args \
      --extra-cflags="$codec_cflags" --extra-ldflags="$codec_ldflags"; } \
      | tee /opt/nt-ffmpeg-lgpl/configure.log; \
    grep -q "^License: LGPL version 2.1 or later" /opt/nt-ffmpeg-lgpl/configure.log; \
    if grep -qE -- '--enable-(gpl|nonfree|libopenh264)' /opt/nt-ffmpeg-lgpl/configure.log; then echo "error: disallowed FFmpeg configure option present" >&2; exit 1; fi; \
    make -j"$(nproc)"; \
    make install; \
    printf '%s\n' "${FFMPEG_VERSION}" > /opt/nt-ffmpeg-lgpl/.version; \
    rm -rf /tmp/ffmpeg

# Pinned libwebp, libvips and Tesseract matching .github/actions/graph-runner-deps/action.yml.
FROM ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852 AS graph-runner-deps
ARG DEBIAN_FRONTEND=noninteractive
ARG WEBP_VERSION=1.6.0
ARG WEBP_SHA256=e4ab7009bf0629fd11982d4c2aa83964cf244cffba7347ecd39019a9e38c4564
ARG VIPS_VERSION=8.18.7
ARG VIPS_SHA256=5baaead3b0bb20ffdb9e9ff09aa9fda08620923df77b63b436654cb5e0b3bf94
ARG TESSERACT_VERSION=5.5.3
ARG TESSERACT_SHA256=9218e62793116d42a9f6d14cd9348518b27f382096eea3d0f2d1a24616bb5884
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils build-essential cmake ninja-build pkg-config meson \
      libicu-dev libcurl4-openssl-dev libssl-dev \
      libavformat-dev libavcodec-dev libavutil-dev libavfilter-dev libswscale-dev libswresample-dev \
      libcairo2-dev libpango1.0-dev libglib2.0-dev libexpat1-dev libjpeg-turbo8-dev libpng-dev \
      libtiff-dev librsvg2-dev libgif-dev liblcms2-dev libexif-dev libarchive-dev \
      libleptonica-dev \
 && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    prefix=/opt/nt-graph-runner-deps; \
    mkdir -p /tmp/deps-src "$prefix"; cd /tmp/deps-src; \
    export PKG_CONFIG_PATH="$prefix/lib/pkgconfig:$prefix/lib/x86_64-linux-gnu/pkgconfig"; \
    curl -sfL -o webp.tar.gz "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-${WEBP_VERSION}.tar.gz"; \
    echo "${WEBP_SHA256}  webp.tar.gz" | sha256sum -c -; \
    tar -xzf webp.tar.gz; \
    cmake -S "libwebp-${WEBP_VERSION}" -B webp-build -G Ninja -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_INSTALL_LIBDIR=lib -DBUILD_SHARED_LIBS=ON \
      -DWEBP_BUILD_ANIM_UTILS=OFF -DWEBP_BUILD_CWEBP=OFF -DWEBP_BUILD_DWEBP=OFF \
      -DWEBP_BUILD_GIF2WEBP=OFF -DWEBP_BUILD_IMG2WEBP=OFF -DWEBP_BUILD_VWEBP=OFF \
      -DWEBP_BUILD_WEBPINFO=OFF -DWEBP_BUILD_WEBPMUX=OFF -DWEBP_BUILD_EXTRAS=OFF; \
    cmake --build webp-build && cmake --install webp-build; \
    curl -sfL -o vips.tar.xz "https://github.com/libvips/libvips/releases/download/v${VIPS_VERSION}/vips-${VIPS_VERSION}.tar.xz"; \
    echo "${VIPS_SHA256}  vips.tar.xz" | sha256sum -c -; \
    tar -xJf vips.tar.xz; \
    meson setup vips-build "vips-${VIPS_VERSION}" --prefix="$prefix" --libdir=lib \
      --buildtype=release -Dintrospection=disabled -Dmodules=disabled -Dexamples=false \
      -Dcfitsio=disabled -Dexif=disabled -Dfftw=disabled -Dhighway=disabled \
      -Dimagequant=disabled -Dlcms=disabled -Dmagick=disabled -Dpoppler=disabled -Draw=disabled; \
    meson install -C vips-build; \
    curl -sfL -o tesseract.tar.gz "https://github.com/tesseract-ocr/tesseract/archive/refs/tags/${TESSERACT_VERSION}.tar.gz"; \
    echo "${TESSERACT_SHA256}  tesseract.tar.gz" | sha256sum -c -; \
    tar -xzf tesseract.tar.gz; \
    cmake -S "tesseract-${TESSERACT_VERSION}" -B tess-build -G Ninja -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_INSTALL_LIBDIR=lib -DBUILD_SHARED_LIBS=ON \
      -DBUILD_TRAINING_TOOLS=OFF \
      -DDISABLE_CURL=ON -DDISABLE_ARCHIVE=ON -DGRAPHICS_DISABLED=ON -DOPENMP_BUILD=OFF; \
    cmake --build tess-build && cmake --install tess-build; \
    printf 'v2-vips%s-webp%s-tess%s\n' "${VIPS_VERSION}" "${WEBP_VERSION}" "${TESSERACT_VERSION}" > "$prefix/.stamp"; \
    rm -rf /tmp/deps-src

# Pinned Qt 6.12.0 SDK with the modules used by timeline, node-editor, ui_primitives, game and gpu-preview.
FROM ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852 AS qt
ARG DEBIAN_FRONTEND=noninteractive
ARG QT_VERSION=6.12.0
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3 python3-pip \
 && rm -rf /var/lib/apt/lists/*
RUN pip3 install --no-cache-dir --break-system-packages aqtinstall==3.3.0 \
 && aqt install-qt linux desktop "${QT_VERSION}" linux_gcc_64 -m qtshadertools qtwebsockets qtmultimedia -O /opt/qt

FROM ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852

ARG DEBIAN_FRONTEND=noninteractive

# General tools the jobs call (git, jq, pipx for aqtinstall, zstd for
# actions/cache) and both toolchains: GCC for the release build, Clang with
# its runtime libraries for the ASan and TSan presets, clang-tidy for
# scripts/native-lint.mjs, and lld, which links
# the many test executables faster than GNU ld for both. llvm puts
# llvm-symbolizer on PATH: without it sanitizer stacks have no function names
# and the name-based suppressions in tools/sanitizers/lsan.supp match nothing.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg git openssh-client sudo \
      jq zstd xz-utils unzip zip file rsync procps psmisc lsof \
      build-essential clang clang-tidy libclang-rt-dev llvm lld cmake ninja-build pkg-config nasm ccache gdb \
      python3 python3-venv python3-pip pipx \
 && rm -rf /var/lib/apt/lists/*

# Native timeline: FFmpeg (the command line tool for test media, and the codec
# libraries the LGPL build links), Vulkan on Mesa lavapipe, audio, text (a
# color emoji font for tst_render2d's fallback test), and the X11/xcb
# libraries Qt's xcb platform loads under Xvfb.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ffmpeg libmp3lame-dev libopus-dev libvpx-dev libva-dev \
      libvulkan-dev mesa-vulkan-drivers vulkan-tools libgl1-mesa-dev libegl1 libopengl0 \
      libxkbcommon-dev libfontconfig1-dev fontconfig fonts-dejavu-core fonts-noto-color-emoji \
      libasound2-dev libpulse-dev libharfbuzz-dev libfreetype-dev \
      libglib2.0-0t64 libdbus-1-3 \
      xvfb xauth libx11-xcb1 libxkbcommon-x11-0 libxcb-cursor0 libxcb-icccm4 libxcb-image0 \
      libxcb-keysyms1 libxcb-randr0 libxcb-render-util0 libxcb-shape0 libxcb-xfixes0 \
      libxcb-xinerama0 libxcb-xkb1 libfuse2t64 \
 && rm -rf /var/lib/apt/lists/*

# VST host: JUCE's build libraries, and a window manager for its editor test.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libx11-dev libxext-dev libxinerama-dev libxrandr-dev libxcursor-dev libfreetype6-dev \
      xfwm4 dbus-x11 x11-utils \
 && rm -rf /var/lib/apt/lists/*

# Graph runner: clang-scan-deps (clang-tools), which CMake runs to scan its
# C++20 sources for modules under Clang, Meson and the libraries the pinned libvips, libwebp and
# Tesseract builds link (FFmpeg, Cairo, Pango, image codecs, Leptonica), the
# English Tesseract data its OCR tests read, and libsecret for the keychain
# the backend packages load. libssl-dev for the OpenSSL crypto of
# native/secrets, which app-host and the daemon link on Linux.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      clang-tools meson libsecret-1-0 libsecret-1-dev libicu-dev libcurl4-openssl-dev libssl-dev \
      libavformat-dev libavcodec-dev libavutil-dev libavfilter-dev libswscale-dev libswresample-dev \
      libcairo2-dev libpango1.0-dev libglib2.0-dev libexpat1-dev libjpeg-turbo8-dev libpng-dev \
      libtiff-dev librsvg2-dev libgif-dev liblcms2-dev libexif-dev libarchive-dev \
      libleptonica-dev tesseract-ocr-eng \
 && rm -rf /var/lib/apt/lists/*

# GPU preview: libclang for bindgen in the wgpu-native build, the Vulkan
# validation layer, and the xcb libraries Qt's xcb platform loads.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libclang-dev vulkan-validationlayers libxcb-sync1 libxcb-shm0 libxcb-glx0 \
 && rm -rf /var/lib/apt/lists/*

# clazy and prebuilt native dependencies from the stages above.
COPY --from=clazy /opt/clazy /opt/clazy
COPY --from=ffmpeg-lgpl /opt/nt-ffmpeg-lgpl /opt/nt-ffmpeg-lgpl
COPY --from=graph-runner-deps /opt/nt-graph-runner-deps /opt/nt-graph-runner-deps
COPY --from=qt /opt/qt /opt/qt
RUN ln -s /opt/clazy/bin/clazy-standalone /usr/local/bin/clazy-standalone \
 && clazy-standalone --version

# Jobs run as the hosted runner's user (uid 1001), which owns the mounted
# workspace, tool cache and home, as in the Node CI image.
RUN groupadd --gid 1001 runner \
 && useradd --uid 1001 --gid 1001 --create-home --shell /bin/bash runner \
 && echo "runner ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/runner \
 && chmod 0440 /etc/sudoers.d/runner

# Steps can tell they run in a CI image. A container has no FUSE device, so
# AppImages (linuxdeploy in package-linux.sh) extract themselves and run.
ENV NODETOOL_CI_IMAGE=1 \
    APPIMAGE_EXTRACT_AND_RUN=1

LABEL org.opencontainers.image.source="https://github.com/nodetool-ai/nodetool" \
      org.opencontainers.image.description="NodeTool native CI image: system packages for the Linux native jobs"
