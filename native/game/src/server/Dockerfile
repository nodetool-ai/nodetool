# Reproducible Linux container build for the Qt-free NodeTool dedicated game server.
# Build from repository root:
#   docker build -f native/game/src/server/Dockerfile -t nodetool-game-server:latest .

FROM debian:bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    cmake \
    g++ \
    git \
    ninja-build \
    xz-utils \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY native/game /src/native/game

RUN cmake -S /src/native/game -B /build -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DGAME_BUILD_PLAYER=OFF \
    -DGAME_BUILD_EDITOR=OFF \
    -DGAME_BUILD_DEPENDENCY_PROBES=OFF \
    -DBUILD_TESTING=OFF \
  && cmake --build /build --target game-server -j "$(nproc)" \
  && strip /build/game-server

FROM debian:bookworm-slim AS runtime

RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin gameserver

COPY --from=builder /build/game-server /usr/local/bin/game-server

USER gameserver
WORKDIR /srv/match
EXPOSE 7777/tcp

ENTRYPOINT ["/usr/local/bin/game-server"]
CMD ["--host", "0.0.0.0", "--port", "7777"]
