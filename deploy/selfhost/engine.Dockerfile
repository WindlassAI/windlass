# The Rivet engine for the self-host stack. Nothing of the target's architecture runs during the build, so one
# builder makes the images for both linux/amd64 and linux/arm64.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS binary
ARG TARGETARCH
# Install the same static binary package the locked SDK resolves for this target.
RUN arch="$TARGETARCH" && [ "$arch" != amd64 ] || arch=x64; \
    npm pack "@rivetkit/engine-cli-linux-${arch}-musl@3.1.1" --pack-destination /tmp && \
    tar -xzf /tmp/rivetkit-engine-cli-linux-*-musl-3.1.1.tgz -C /tmp package/rivet-engine && \
    mkdir -p /data/log /data/objects

FROM debian:bookworm-slim
COPY --from=binary --chmod=755 /tmp/package/rivet-engine /usr/local/bin/rivet-engine
COPY --from=binary --chown=1000:1000 /data /var/lib/rivet
COPY deploy/selfhost/engine.json /etc/rivet/engine.json
# The Compose healthcheck runs this. A checkout's compose.yaml mounts its own copy over it.
COPY --chmod=755 deploy/selfhost/engine-ready.sh /usr/local/lib/windlass/engine-ready.sh
USER 1000:1000
ENTRYPOINT ["rivet-engine","--config","/etc/rivet/engine.json"]
