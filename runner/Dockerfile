# The multi-platform Docker Official Image contains the static release CLI.
# The manifest-list checksum pins the download and both architecture-specific layers.
FROM docker:29.10.1-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25 AS cli
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
# The slim Node image has no CA bundle; the Docker client needs one to inspect pinned indexes on a registry.
COPY --from=cli /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY sandbox-layout.json /usr/local/bin/
COPY --chmod=0755 runner.cjs /usr/local/bin/windlass-runner
LABEL dev.windlass-platform=1
ENTRYPOINT ["windlass-runner"]
CMD ["run"]
