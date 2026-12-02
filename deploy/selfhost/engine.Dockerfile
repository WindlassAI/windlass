# The Rivet engine for the self-host stack. Nothing of the target's architecture runs during the build, so one
# builder makes the images for both linux/amd64 and linux/arm64.
FROM --platform=$BUILDPLATFORM node:25-bookworm-slim AS binary
ARG TARGETARCH
# The static engine binary for this target. 3.1.2-rc.9 rather than the SDK's locked 3.1.1: its start-up index
# reconciliation is budgeted and resumable, where 3.1.1's could loop and keep a restarted server from registering.
RUN arch="$TARGETARCH" && [ "$arch" != amd64 ] || arch=x64; \
    npm pack "@rivetkit/engine-cli-linux-${arch}-musl@3.1.2-rc.9" --pack-destination /tmp && \
    tar -xzf /tmp/rivetkit-engine-cli-linux-*-musl-3.1.2-rc.9.tgz -C /tmp package/rivet-engine && \
    mkdir -p /data/log /data/objects

FROM debian:bookworm-slim
COPY --from=binary --chmod=755 /tmp/package/rivet-engine /usr/local/bin/rivet-engine
COPY --from=binary --chown=1000:1000 /data /var/lib/rivet
COPY deploy/selfhost/engine.json /etc/rivet/engine.json
# The Compose healthcheck runs this. A checkout's compose.yaml mounts its own copy over it.
COPY --chmod=755 deploy/selfhost/engine-ready.sh /usr/local/lib/windlass/engine-ready.sh
USER 1000:1000
ENTRYPOINT ["rivet-engine","--config","/etc/rivet/engine.json"]
