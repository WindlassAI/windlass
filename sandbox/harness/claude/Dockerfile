ARG SANDBOX_IMAGE=windlass-platform-sandbox:latest
FROM ${SANDBOX_IMAGE}
USER root

# socat bridges Claude Code's command sandbox to its proxy on Strict (bubblewrap is in the base image).
RUN apt-get update \
 && apt-get install -y --no-install-recommends socat \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/*

# package-lock.json pins the npm archives, including Anthropic's unmodified Claude Code CLI.
# claude-agent-acp 0.109.0: SHA-1 b162c045f6d58a259bbfaadef5ad65f963c3c56c
#   sha512-6JkcDZg4Zx2FbTcQaUHUCGUwyvqJRM4oIw1+zA1xjOO+uB50BOZS3iNLK3wWZ6UKFrY7L31zqryqHM2DB+wU6Q==
# claude-agent-sdk 0.3.328 (Claude Code 2.1.328):
#   sha512-YcOWlpXVm7etPjPVrvSJEfynDksMiG11zvEybSBnk1EVWji6rSjU75HbbhJ8XPEB2ECEwRRP597Udu6IWMtsDw==
# claude-agent-sdk-linux-arm64 0.3.328:
#   sha512-VvsUzOEf7r3ZtOPfliNGxqknsIvxEmnUOtQnq4+uw7MsfiALKR4s0bx2SP32UuXpqbmqxR1gn456D27XgsAmnA==
# claude-agent-sdk-linux-x64 0.3.328:
#   sha512-saP4fWgVZj1n7MYCqvTKADHXIc/hIAMRDpLVpXD5xB0IT68vhWgIMkzIrsg5P02P6zA49TDuoijbP1YBUEXT4A==
COPY package.json package-lock.json /opt/wlp-claude/
RUN cd /opt/wlp-claude \
 && npm ci --omit=dev --ignore-scripts --no-fund --no-audit --cache=/tmp/wlp-claude-npm \
 && rm -rf /tmp/wlp-claude-npm
# SHA-256 from https://downloads.claude.ai/claude-code-releases/2.1.328/manifest.json
# These also match package/claude in the corresponding npm archives. The checked executable moves to
# /opt/wlp-claude/claude-cli and wlp-claude-cli takes its place, so every program here starts the CLI through it
# (the adapter's sessions, its `auth status` probe, `--cli`); the script says what it does on Strict.
COPY --chmod=0755 wlp-claude-cli /tmp/wlp-claude-cli
RUN --network=none set -eu; \
    arch=$(node -p 'process.arch'); \
    case "$arch" in \
      arm64) sha=307f8bada27b37db7553fac75e86004e3dbff5a931ffc611b54fe710ce1eb521 ;; \
      x64) sha=a982d38030b97e750848add2cbb2df6d9a70d5544a22ca9b216a349ba25865e8 ;; \
      *) echo "Unsupported Claude CLI architecture: $arch" >&2; exit 1 ;; \
    esac; \
    cli="/opt/wlp-claude/node_modules/@anthropic-ai/claude-agent-sdk-linux-$arch/claude"; \
    printf '%s  %s\n' "$sha" "$cli" | sha256sum -c -; \
    mv "$cli" /opt/wlp-claude/claude-cli; \
    mv /tmp/wlp-claude-cli "$cli"; \
    chown root:root /opt/wlp-claude/claude-cli "$cli"; \
    chmod 0755 /opt/wlp-claude/claude-cli "$cli"
# Two policies, both root-owned. The managed-settings file of 2.1.328 is /etc/claude-code/managed-settings.json: its
# folder is fixed in this build (CLAUDE_CODE_MANAGED_SETTINGS_PATH is not read). The CLI has other managed sources,
# each closed on Strict: server-managed settings are not fetched where ANTHROPIC_BASE_URL is not Anthropic's (it is
# always the relay's) and their cached copy in the home is removed before each start; managed settings named on the
# command line (--managed-settings, or in the initialize request) are dropped (wlp-claude-cli); and no variable
# outside wlp-claude-acp's list reaches the CLI. The image leaves Strict's file there, so a container whose policy
# nobody chose runs sandboxed. The platform puts Open's there as root for an Open profile (wlp-claude-policy,
# server/src/sandbox/harnesses.ts `rootSetup`); the agent's user can write none of these folders. Strict's is Open's,
# the image's user-scope defaults (Strict reads no user settings) and strict-settings.json, with their deny lists joined.
COPY --chmod=0644 managed-settings.json /etc/claude-code-open/managed-settings.json
COPY --chmod=0644 settings.json /tmp/wlp-claude-user.json
COPY --chmod=0644 strict-settings.json /tmp/wlp-claude-strict.json
COPY --chmod=0755 wlp-claude-policy /usr/local/sbin/wlp-claude-policy
RUN mkdir -p /etc/claude-code /etc/claude-code-strict \
 && jq -s '. as $all | (.[0] * .[1] * .[2]) | .permissions.deny = ([$all[].permissions.deny // []] | add | unique)' \
      /etc/claude-code-open/managed-settings.json /tmp/wlp-claude-user.json /tmp/wlp-claude-strict.json \
      > /etc/claude-code-strict/managed-settings.json \
 && cp /etc/claude-code-strict/managed-settings.json /etc/claude-code/managed-settings.json \
 && rm /tmp/wlp-claude-user.json /tmp/wlp-claude-strict.json \
 && chown -R root:root /etc/claude-code /etc/claude-code-open /etc/claude-code-strict /usr/local/sbin/wlp-claude-policy \
 && chmod 0755 /etc/claude-code /etc/claude-code-open /etc/claude-code-strict \
 && chmod 0644 /etc/claude-code/managed-settings.json /etc/claude-code-strict/managed-settings.json
# The agent's shell startup files as the image made them, which wlp-claude-cli puts back on Strict.
RUN mkdir -p /opt/wlp-claude/home \
 && for f in .bashrc .bash_profile .bash_login .bash_logout .bash_aliases .profile .zshenv .zprofile .zshrc .zlogin .zlogout .envrc; do \
      if [ -f "/home/agent/$f" ]; then cp "/home/agent/$f" "/opt/wlp-claude/home/$f"; fi; \
    done \
 && chmod 0755 /opt/wlp-claude/home && chmod -R a+r,go-w /opt/wlp-claude/home
COPY --chmod=0755 wlp-claude-acp /usr/local/bin/wlp-claude-acp
USER agent
# User-scope defaults; on Open a repository can supply its own Claude settings beside them.
RUN mkdir -p /home/agent/.claude
COPY --chown=agent:agent --chmod=0644 settings.json /home/agent/.claude/settings.json
RUN --network=none set -eu; \
    jq -e '.sandbox.enabled and .sandbox.failIfUnavailable and .sandbox.allowUnsandboxedCommands == false and .allowManagedMcpServersOnly and .strictKnownMarketplaces == [] and ([.sandbox.credentials.envVars[] | select(.mode == "deny") | .name] | index("CLAUDE_CODE_OAUTH_TOKEN") != null) and ([.sandbox.credentials.files[] | select(.mode == "deny") | .path] | index("~/.claude/.credentials.json") != null) and .disableBundledSkills and (.permissions.deny | index("ReportFindings")) and (.permissions.deny | index("WebFetch"))' /etc/claude-code/managed-settings.json >/dev/null; \
    jq -e '.sandbox == null and .allowManagedMcpServersOnly' /etc/claude-code-open/managed-settings.json >/dev/null; \
    cmp -s /etc/claude-code/managed-settings.json /etc/claude-code-strict/managed-settings.json; \
    if wlp-claude-policy open 2>/dev/null; then echo 'the agent user chose a policy' >&2; exit 1; fi; \
    cmp -s /etc/claude-code/managed-settings.json /etc/claude-code-strict/managed-settings.json; \
    command -v socat >/dev/null; \
    test "$(wlp-claude-acp --version)" = '0.109.0'; \
    test "$(wlp-claude-acp --cli --version)" = '2.1.328 (Claude Code)'
LABEL dev.windlass-platform=1 dev.windlass-platform.harness=claude dev.windlass-platform.adapter="claude-agent-acp 0.109.0"
