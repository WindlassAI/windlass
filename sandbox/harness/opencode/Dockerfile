ARG SANDBOX_IMAGE
FROM ${SANDBOX_IMAGE}
USER root
RUN set -eu; case "$(dpkg --print-architecture)" in \
      arm64) arch=arm64; sha=5b68c1f4c5e75b4134e664cc8f36d634d64208d4fcfe5bcf3b48bab699c2dbac ;; \
      amd64) arch=x64; sha=47734e08968b30cc22a0bffb6d9feeed76ad4aa743213a12122040392d09a057 ;; \
      *) exit 1 ;; esac; \
    curl -fsSL --retry 3 "https://github.com/anomalyco/opencode/releases/download/v1.19.6/opencode-linux-$arch.tar.gz" -o /tmp/opencode.tar.gz; \
    echo "$sha  /tmp/opencode.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/opencode.tar.gz -C /usr/local/bin opencode; rm /tmp/opencode.tar.gz
COPY LICENSE /usr/local/share/doc/opencode/LICENSE
COPY config.json /etc/wlp-opencode/opencode/opencode.json
# OpenCode's managed config (1.19.6 config/managed.ts), merged after every other file: the same ask rules again, over
# any config file a command could write. An agent's own permission (from a file under its home) still comes after it,
# which is why that home is one root owns (wlp-opencode-acp). It also defines `full`, an agent whose own permission
# allows what those rules ask about: the mode a person's session runs in without questions (agent/agent.ts merges an
# agent's permission after the global one; acp/service.ts lists each primary agent as a mode).
COPY managed.json /etc/opencode/opencode.json
COPY --chmod=0755 wlp-opencode-acp /usr/local/bin/
# The home OpenCode reads a .opencode/ from (wlp-opencode-acp): empty, and not the agent user's to write.
RUN install -d -o root -g root -m 0755 /etc/wlp-opencode/home
# Serves OpenCode the MCP server the platform declares over ACP (the platform's report and ask_person).
COPY --from=shared --chmod=0755 wlp-acp-mcp.mjs /usr/local/bin/
USER agent
RUN --network=none test "$(opencode --version)" = 1.19.6 && node --check /usr/local/bin/wlp-acp-mcp.mjs \
    && test ! -w /etc/wlp-opencode/home && test -z "$(ls -A /etc/wlp-opencode/home)" \
    && test ! -w /etc/wlp-opencode/opencode && test ! -w /etc/wlp-opencode/opencode/opencode.json \
    && test ! -w /etc/opencode && test ! -w /etc/opencode/opencode.json
LABEL dev.windlass-platform=1 dev.windlass-platform.harness=opencode dev.windlass-platform.adapter="OpenCode 1.19.6"
